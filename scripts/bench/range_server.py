#!/usr/bin/env python3
"""Small CORS/range server used by the browser benchmark."""

import argparse
import json
import mimetypes
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import socketserver
from pathlib import Path
from urllib.parse import urlsplit


class RangeHandler(BaseHTTPRequestHandler):
    root: Path
    log_path: Path

    def log_message(self, _format, *_args):
        return

    def _write_log(self, method: str, path: str, range_header: str | None, status: int, size: int) -> None:
        record = {"method": method, "path": path, "range": range_header, "status": status, "bytes": size}
        with self.log_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, separators=(",", ":")) + "\n")

    def _serve(self, include_body: bool) -> None:
        requested = urlsplit(self.path).path.lstrip("/")
        file_path = (self.root / requested).resolve()
        if file_path.is_dir():
            file_path = file_path / "index.html"
        if (self.root not in file_path.parents and file_path != self.root) or not file_path.is_file():
            self.send_error(404)
            self._write_log(self.command, self.path, self.headers.get("Range"), 404, 0)
            return

        file_size = file_path.stat().st_size
        range_header = self.headers.get("Range")
        start, end = 0, file_size - 1
        status = 200
        if range_header:
            try:
                spec = range_header.removeprefix("bytes=")
                first, last = spec.split("-", 1)
                start = int(first or 0)
                end = min(int(last) if last else file_size - 1, file_size - 1)
                if start < 0 or start >= file_size or end < start:
                    raise ValueError("unsatisfiable range")
                status = 206
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self._write_log(self.command, self.path, range_header, 416, 0)
                return

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", mimetypes.guess_type(str(file_path))[0] or "application/octet-stream")
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
        self.end_headers()
        if include_body and length:
            with file_path.open("rb") as handle:
                handle.seek(start)
                self.wfile.write(handle.read(length))
        self._write_log(self.command, self.path, range_header, status, length if include_body else 0)

    def do_GET(self):  # noqa: N802
        self._serve(True)

    def do_HEAD(self):  # noqa: N802
        self._serve(False)


class NoReverseDnsHTTPServer(ThreadingHTTPServer):
    """Avoid macOS's slow/unavailable reverse-DNS lookup during bind."""

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    RangeHandler.root = args.root.resolve()
    RangeHandler.log_path = args.log.resolve()
    args.log.parent.mkdir(parents=True, exist_ok=True)
    args.log.touch()
    server = NoReverseDnsHTTPServer(("127.0.0.1", args.port), RangeHandler)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
