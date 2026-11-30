#!/usr/bin/env python3
"""Build and benchmark Armadollar's browser range-read scenarios."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import random
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import time
import urllib.request
from urllib.parse import quote
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[2]
DUCKDB = ROOT / "tmp/d1/duckdb-bin/duckdb"
CHROME = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
RANGE_PORT = 18765
SITE_PORT = 18766
CDP_PORT = 18767


def run_json_query(sql: str) -> list[dict[str, Any]]:
    result = subprocess.run(
        [str(DUCKDB), str(ROOT / "data/contributions_2020.parquet"), "-json", "-c", sql],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(result.stdout)


def choose_inputs() -> dict[str, Any]:
    median = run_json_query(
        "WITH c AS (SELECT filer_id, COUNT(*) AS n FROM read_parquet('data/contributions_2020.parquet') "
        "GROUP BY filer_id HAVING COUNT(*) >= 500), r AS (SELECT *, ROW_NUMBER() OVER (ORDER BY n) AS rn, "
        "COUNT(*) OVER () AS total FROM c) SELECT filer_id, n FROM r WHERE rn = (total + 1) / 2 LIMIT 1"
    )[0]
    top20 = run_json_query(
        "SELECT filer_id, COUNT(*) AS n FROM read_parquet('data/contributions_2020.parquet') "
        "WHERE filer_id = '00084976' GROUP BY filer_id"
    )[0]
    common = run_json_query(
        "SELECT normalized_name, contributor_zip5, SUM(gift_count) AS gift_count FROM "
        "read_parquet('data/contributor_index.parquet') WHERE normalized_name = 'WILLIAMS' "
        "GROUP BY normalized_name, contributor_zip5 ORDER BY gift_count DESC LIMIT 1"
    )[0]
    garcia = run_json_query(
        "SELECT COUNT(*) AS groups FROM read_parquet('data/contributor_index.parquet') "
        "WHERE last_name_key = 'GARCIA'"
    )[0]
    organization = run_json_query(
        "SELECT COUNT(*) AS groups FROM read_parquet('data/contributor_index.parquet') "
        "WHERE normalized_name >= 'VALERO' AND normalized_name < 'VALERP'"
    )[0]
    full = run_json_query(
        "SELECT normalized_name, contributor_zip5, SUM(gift_count) AS gift_count FROM "
        "read_parquet('data/contributor_index.parquet') WHERE contributor_type = 'INDIVIDUAL' AND NOT is_alias "
        "AND array_length(string_split(normalized_name, ' ')) >= 3 GROUP BY normalized_name, contributor_zip5 "
        "ORDER BY gift_count DESC, normalized_name LIMIT 1"
    )[0]
    full_prefix = " ".join(full["normalized_name"].split()[:2])
    return {
        "typical": {"filer_id": median["filer_id"], "rows": int(median["n"])},
        "top20": {"filer_id": top20["filer_id"], "rows": int(top20["n"])},
        "actblue": {"filer_id": "00059791", "rows": 3577942},
        "common_search": {"query": "WILLIAMS", "zip": common["contributor_zip5"]},
        "garcia_search": {"query": "GARCIA", "index_groups": int(garcia["groups"])},
        "organization_search": {"query": "VALERO", "index_groups": int(organization["groups"])},
        # Keep this as a two-token prefix so benchmark output never includes
        # the complete name selected from the data.
        "full_search": {"query": full_prefix, "zip": full["contributor_zip5"]},
        # The records page needs the exact name. bench.json stays in gitignored tmp/.
        "records_page": {"name": full["normalized_name"], "zip": full["contributor_zip5"]},
    }


class CDP:
    def __init__(self, websocket_url: str):
        parsed = websocket_url.removeprefix("ws://")
        host_port, path = parsed.split("/", 1)
        host, port = host_port.split(":", 1)
        self.sock = socket.create_connection((host, int(port)), timeout=10)
        self.sock.settimeout(2)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            f"GET /{path} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(request.encode())
        response = b""
        while b"\r\n\r\n" not in response:
            response += self.sock.recv(4096)
        if b"101" not in response.split(b"\r\n", 1)[0]:
            raise RuntimeError(f"CDP websocket handshake failed: {response[:200]!r}")
        self.next_id = 0
        self.events: list[dict[str, Any]] = []

    def _frame(self, payload: bytes) -> bytes:
        mask = os.urandom(4)
        length = len(payload)
        if length < 126:
            header = bytes([0x81, 0x80 | length])
        elif length < 65536:
            header = bytes([0x81, 0x80 | 126]) + struct.pack(">H", length)
        else:
            header = bytes([0x81, 0x80 | 127]) + struct.pack(">Q", length)
        return header + mask + bytes(value ^ mask[i % 4] for i, value in enumerate(payload))

    def _recv(self) -> bytes:
        def receive_exact(size: int) -> bytes:
            chunks = bytearray()
            while len(chunks) < size:
                chunk = self.sock.recv(size - len(chunks))
                if not chunk:
                    raise RuntimeError("CDP websocket closed")
                chunks.extend(chunk)
            return bytes(chunks)

        header = receive_exact(2)
        first, second = header
        opcode = first & 0x0F
        length = second & 0x7F
        if length == 126:
            length = struct.unpack(">H", receive_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", receive_exact(8))[0]
        masked = second & 0x80
        mask = receive_exact(4) if masked else b""
        payload = bytearray(receive_exact(length))
        if masked:
            payload = bytearray(value ^ mask[i % 4] for i, value in enumerate(payload))
        if opcode == 9:
            self.sock.sendall(bytes([0x8A, len(payload)]) + payload)
            return self._recv()
        if opcode == 8:
            raise RuntimeError("CDP websocket closed")
        return bytes(payload)

    def command(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self.next_id += 1
        command_id = self.next_id
        payload = json.dumps({"id": command_id, "method": method, "params": params or {}}).encode()
        self.sock.sendall(self._frame(payload))
        while True:
            message = json.loads(self._recv())
            if message.get("id") == command_id:
                if "error" in message:
                    raise RuntimeError(f"{method}: {message['error']}")
                return message.get("result", {})
            self.events.append(message)

    def clear_events(self) -> None:
        self.events.clear()

    def wait_for_console(self, text: str, timeout: float = 90, started_at: float | None = None) -> float | None:
        started = started_at if started_at is not None else time.perf_counter()

        def is_ready(event: dict[str, Any]) -> bool:
            if event.get("method") != "Runtime.consoleAPICalled":
                return False
            params = event.get("params", {})
            if params.get("type") != "info":
                return False
            return any(
                argument.get("value") == text or argument.get("description") == text
                for argument in params.get("args", [])
                if isinstance(argument, dict)
            )

        while time.perf_counter() - started < timeout:
            for index, event in enumerate(self.events):
                if is_ready(event):
                    self.events.pop(index)
                    return (time.perf_counter() - started) * 1000
            try:
                event = json.loads(self._recv())
            except socket.timeout:
                continue
            if is_ready(event):
                return (time.perf_counter() - started) * 1000
            self.events.append(event)
        return None

    def evaluate(self, expression: str) -> Any:
        result = self.command("Runtime.evaluate", {"expression": expression, "returnByValue": True, "awaitPromise": True})
        return result.get("result", {}).get("value")

    def close(self) -> None:
        self.sock.close()


def cdp_page() -> CDP:
    deadline = time.time() + 15
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/list", timeout=2) as response:
                pages = json.load(response)
            page = next(page for page in pages if page.get("type") == "page")
            return CDP(page["webSocketDebuggerUrl"])
        except (OSError, StopIteration, KeyError):
            time.sleep(0.1)
    raise RuntimeError("Chrome DevTools page did not become available")


def read_log(path: Path) -> tuple[int, int, int]:
    total_bytes = 0
    get_requests = 0
    head_requests = 0
    if not path.exists():
        return 0, 0, 0
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line:
            continue
        row = json.loads(line)
        if row.get("status") in (200, 206):
            if row.get("method") == "HEAD":
                head_requests += 1
            elif row.get("method") == "GET":
                total_bytes += int(row.get("bytes", 0))
                get_requests += 1
    return total_bytes, get_requests, head_requests


def clear_log(path: Path) -> None:
    path.write_text("", encoding="utf-8")


def run_scenario(cdp: CDP, log_path: Path, name: str, url: str, condition: str, profile_note: str = "cold") -> dict[str, Any]:
    clear_log(log_path)
    navigation_started = time.perf_counter()
    cdp.clear_events()
    cdp.command("Page.navigate", {"url": url})
    ready_ms = cdp.wait_for_console("armadollar:ready", started_at=navigation_started)
    bytes_read, get_requests, head_requests = read_log(log_path)
    page_text = cdp.evaluate("document.body?.innerText || ''") or ''
    result_match = re.search(r"([0-9,]+) results?", page_text, re.IGNORECASE)
    table_rows = cdp.evaluate("document.querySelectorAll('table tbody tr').length")
    safe_name = "".join(char.lower() if char.isalnum() else "_" for char in name).strip("_")
    shutil.copy2(log_path, log_path.parent / f"{safe_name}.log")
    return {
        "name": name,
        "profile": profile_note,
        "url": url,
        "bytes": bytes_read,
        "get_requests": get_requests,
        "head_requests": head_requests,
        "ready_ms": round(ready_ms, 1) if ready_ms is not None else None,
        "result_count": int(result_match.group(1).replace(',', '')) if result_match else (int(table_rows) if table_rows is not None else None),
        "navigation_seconds": round(time.perf_counter() - navigation_started, 3),
    }


def launch_chrome(profile: Path) -> tuple[subprocess.Popen, CDP]:
    process = subprocess.Popen([str(CHROME), "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check", f"--remote-debugging-port={CDP_PORT}", f"--user-data-dir={profile}", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cdp = cdp_page()
    cdp.command("Page.enable")
    cdp.command("Runtime.enable")
    return process, cdp


def wait_for_http(url: str) -> None:
    deadline = time.time() + 15
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"HTTP server did not become ready: {url}")


def close_chrome(process: subprocess.Popen, cdp: CDP, profile: Path) -> None:
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
    shutil.rmtree(profile, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--no-build", action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = ROOT / "tmp/d5"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    log_path = tmp_dir / "range.log"
    inputs = choose_inputs()

    env = os.environ.copy()
    env["PUBLIC_DATA_BASE_URL"] = f"http://127.0.0.1:{RANGE_PORT}"
    if not args.no_build:
        subprocess.run(["npm", "run", "build"], cwd=ROOT, env=env, check=True)

    range_proc = subprocess.Popen(["python3", str(ROOT / "scripts/bench/range_server.py"), "--root", str(ROOT / "data"), "--log", str(log_path), "--port", str(RANGE_PORT)], cwd=ROOT)
    site_proc = subprocess.Popen(["python3", str(ROOT / "scripts/bench/range_server.py"), "--root", str(ROOT / "dist"), "--log", str(tmp_dir / "site.log"), "--port", str(SITE_PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    wait_for_http(f"http://127.0.0.1:{SITE_PORT}/candidate/index.html")
    active: list[tuple[subprocess.Popen, CDP, Path]] = []
    results: list[dict[str, Any]] = []
    try:
        base = f"http://127.0.0.1:{SITE_PORT}"
        candidate_condition = "(() => (document.body?.innerText || '').includes('Total Contributions'))()"
        search_condition = "(() => !!document.querySelector('table'))()"
        contributor_condition = "(() => { const t = document.body?.innerText || ''; return t.includes('Recipients') || t.includes('No records matched'); })()"
        a_profile = Path(tempfile.mkdtemp(prefix="armadollar-bench-a-"))
        a_process, a_cdp = launch_chrome(a_profile)
        active.append((a_process, a_cdp, a_profile))
        results.append(run_scenario(a_cdp, log_path, "A typical candidate profile", f"{base}/candidate/index.html?id={inputs['typical']['filer_id']}", candidate_condition))
        for name, url, condition in [
            ("B top-20 filer profile", f"{base}/candidate/index.html?id={inputs['top20']['filer_id']}", candidate_condition),
            ("C ActBlue Texas profile", f"{base}/candidate/index.html?id={inputs['actblue']['filer_id']}", candidate_condition),
            ("D surname WILLIAMS", f"{base}/search/contributors/index.html?q={quote(inputs['common_search']['query'])}", search_condition),
            ("E surname GARCIA", f"{base}/search/contributors/index.html?q={quote(inputs['garcia_search']['query'])}", search_condition),
            ("F organization prefix VALERO", f"{base}/search/contributors/index.html?q={quote(inputs['organization_search']['query'])}", search_condition),
            ("G partial full-name prefix", f"{base}/search/contributors/index.html?q={quote(inputs['full_search']['query'])}", search_condition),
            ("H contributor records page", f"{base}/contributor/index.html?name={quote(inputs['records_page']['name'])}&zip={quote(inputs['records_page']['zip'])}", contributor_condition),
        ]:
            profile = Path(tempfile.mkdtemp(prefix="armadollar-bench-cold-"))
            process, scenario_cdp = launch_chrome(profile)
            active.append((process, scenario_cdp, profile))
            results.append(run_scenario(scenario_cdp, log_path, name, url, condition))
            active.remove((process, scenario_cdp, profile))
            close_chrome(process, scenario_cdp, profile)
        # Leave the page first so the warm repeat is a real second page load.
        a_cdp.command("Page.navigate", {"url": "about:blank"})
        time.sleep(1)
        results.append(run_scenario(a_cdp, log_path, "I warm repeat of A", f"{base}/candidate/index.html?id={inputs['typical']['filer_id']}", candidate_condition, "warm"))
    finally:
        for process, cdp, profile in active:
            close_chrome(process, cdp, profile)
        for process in (site_proc, range_proc):
            process.terminate()
        for process in (site_proc, range_proc):
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()

    payload = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "inputs": inputs, "browser": "Google Chrome --headless=new via Chrome DevTools Protocol", "results": results}
    output.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print("scenario\tbytes\tget_requests\thead_requests\tready_ms\tresult_count\tprofile")
    for row in results:
        print(f"{row['name']}\t{row['bytes']}\t{row['get_requests']}\t{row['head_requests']}\t{row['ready_ms']}\t{row['result_count']}\t{row['profile']}")


if __name__ == "__main__":
    main()
