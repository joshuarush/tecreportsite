#!/usr/bin/env python3
"""Per-legislator campaign-finance rollups for consumers that can't load the full parquet set
(the BetterLege browser extension shows them on Texas Legislature member pages).

Writes, into --out:
  legislators/index.json          seat -> candidate filers ("H-54": [{filer_id, name, last, first, current, last_report}])
  legislators/<filer_id>.json     one file per filer in the index:
      latest     the most recent report's totals
      timeline   every report since 2019 (deduped exactly like the site's report timeline)
      windows    itemized-contribution totals and top 15 donors per period:
                 latest report, each calendar year, each two-year cycle (odd+even year), and all data (2020+)

Seat rule: a filer belongs to a seat through TEC's office_held/district_held for State Rep / State Sen, or,
when no seat is held (e.g. the Speaker's account, candidates and members-elect), through office_sought/
district_sought. Only filers with a report ending in the last three years are kept. A seat can list several
filers (a resigned member TEC still marks current, a member-elect); consumers pick by the official member's
name within the seat. Donor grouping and the report de-duplication match src/lib/duckdb.ts and
scripts/build_parquet.sql so numbers agree with the site.

Usage:
  python3 scripts/refresh/legislator_rollups.py --data data --out data/rollups [--duckdb duckdb]
  python3 scripts/refresh/legislator_rollups.py --data https://tec-data.joshuaru.sh --out tmp/rollups   (remote, for dev)

Dependencies: python3 (stdlib only) and a duckdb CLI binary, like tec_refresh.py.
"""
import argparse
import json
import subprocess
import sys
from collections import defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

TOP_N = 15
KEY = "UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(contributor_name, '')), '[^A-Za-z0-9]+', ' ', 'g')))"


def q(duckdb_bin: str, sql: str, remote: bool) -> list:
    prelude = "INSTALL httpfs; LOAD httpfs; " if remote else ""
    out = subprocess.run([duckdb_bin, "-json", "-c", prelude + sql], capture_output=True, text=True)
    if out.returncode != 0:
        sys.exit(f"duckdb failed: {out.stderr.strip()[:2000]}")
    text = out.stdout.strip()
    # duckdb -json prints one JSON array per statement that returns rows; we run one SELECT per call.
    return json.loads(text) if text else []


def build(duckdb_bin: str, data: str, out_dir: Path) -> dict:
    remote = data.startswith("http")
    src = lambda name: f"'{data.rstrip('/')}/{name}'" if remote else f"'{Path(data) / name}'"
    cutoff = int((date.today().replace(year=date.today().year - 3)).strftime("%Y%m%d"))

    pool_sql = f"""
      WITH f AS (
        SELECT id AS filer_id, name, name_last, name_first, status, type,
          CASE WHEN office_held IN ('STATEREP','STATESEN') THEN office_held ELSE office_sought END AS office,
          TRY_CAST(CASE WHEN office_held IN ('STATEREP','STATESEN') THEN district_held ELSE district_sought END AS INTEGER) AS district
        FROM read_parquet({src('filers.parquet')})
        WHERE type IN ('COH', 'SPK')
          AND (office_held IN ('STATEREP','STATESEN') OR office_sought IN ('STATEREP','STATESEN'))
      ), last AS (
        SELECT filer_id, MAX(TRY_CAST(period_end AS INTEGER)) AS last_report
        FROM read_parquet({src('reports.parquet')})
        WHERE filer_id IN (SELECT filer_id FROM f)
        GROUP BY filer_id
      )
      SELECT f.filer_id, f.name, f.name_last AS last, f.name_first AS first,
        CASE f.office WHEN 'STATEREP' THEN 'H' ELSE 'S' END AS chamber, f.district,
        f.status = 'CURRENT_OFFICEHOLDER' AS current, last.last_report
      FROM f JOIN last USING (filer_id)
      WHERE f.district IS NOT NULL AND f.office IN ('STATEREP','STATESEN') AND last.last_report >= {cutoff}
      ORDER BY chamber, district, current DESC, last_report DESC
    """
    pool = q(duckdb_bin, pool_sql, remote)
    ids = sorted({p["filer_id"] for p in pool})
    if not ids:
        sys.exit("no legislator filers found")
    id_list = ", ".join(f"'{i}'" for i in ids)

    timeline = q(duckdb_bin, f"""
      SELECT filer_id, period_start, period_end, form_type, report_id,
        total_contributions AS raised, total_expenditures AS spent, cash_on_hand AS coh, loan_balance AS loans
      FROM read_parquet({src('reports.parquet')})
      WHERE filer_id IN ({id_list}) AND TRY_CAST(period_end AS INTEGER) >= 20190101
      QUALIFY ROW_NUMBER() OVER (PARTITION BY filer_id, period_start, period_end, form_type
                                 ORDER BY received_date DESC, report_id DESC) = 1
      ORDER BY filer_id, period_end
    """, remote)

    # Latest report per filer (same ordering as getLatestReport on the site).
    latest = {}
    for r in timeline:
        cur = latest.get(r["filer_id"])
        if cur is None or (r["period_end"] or "") >= (cur["period_end"] or ""):
            latest[r["filer_id"]] = r
    latest_ids = ", ".join(f"('{f}', {int(r['report_id'])})" for f, r in latest.items() if r.get("report_id") is not None) or "('', 0)"

    window_sql = f"""
      WITH c AS (
        SELECT filer_id, date, amount, report_id, contributor_type, contributor_name,
          contributor_city, contributor_state, contributor_employer, contributor_occupation,
          {KEY} AS k, CAST(SUBSTR(CAST(date AS VARCHAR), 1, 4) AS INTEGER) AS yr
        FROM read_parquet({src('contributions_2020.parquet')})
        WHERE filer_id IN ({id_list}) AND contributor_name IS NOT NULL AND TRIM(contributor_name) <> ''
      ), lr AS (SELECT * FROM (VALUES {latest_ids}) t(filer_id, report_id)),
      w AS (
        SELECT filer_id, 'year' AS kind, CAST(yr AS VARCHAR) AS wkey, * EXCLUDE (filer_id) FROM c
        UNION ALL SELECT filer_id, 'cycle', CAST(yr - (CASE WHEN yr % 2 = 0 THEN 1 ELSE 0 END) AS VARCHAR), * EXCLUDE (filer_id) FROM c
        UNION ALL SELECT filer_id, 'all', 'all', * EXCLUDE (filer_id) FROM c
        UNION ALL SELECT c.filer_id, 'latest', 'latest', c.* EXCLUDE (filer_id) FROM c JOIN lr ON lr.filer_id = c.filer_id AND lr.report_id = c.report_id
      ), totals AS (
        SELECT filer_id, kind, wkey, SUM(amount) AS total, COUNT(*) AS gifts,
          SUM(CASE WHEN contributor_type = 'INDIVIDUAL' THEN amount ELSE 0 END) AS individual,
          SUM(CASE WHEN contributor_type <> 'INDIVIDUAL' THEN amount ELSE 0 END) AS entity,
          MIN(date) AS first_date, MAX(date) AS last_date
        FROM w GROUP BY ALL
      ), donors AS (
        SELECT filer_id, kind, wkey, k, ANY_VALUE(contributor_name) AS name, SUM(amount) AS total, COUNT(*) AS gifts,
          ANY_VALUE(contributor_type) AS type, MODE(contributor_city) AS city, MODE(contributor_state) AS state,
          MODE(NULLIF(TRIM(contributor_employer), '')) AS employer, MODE(NULLIF(TRIM(contributor_occupation), '')) AS occupation,
          MAX(date) AS last_date
        FROM w GROUP BY filer_id, kind, wkey, k
        QUALIFY ROW_NUMBER() OVER (PARTITION BY filer_id, kind, wkey ORDER BY total DESC, gifts DESC, k) <= {TOP_N}
      )
      SELECT t.filer_id, t.kind, t.wkey, t.total, t.gifts, t.individual, t.entity, t.first_date, t.last_date,
        to_json(LIST(STRUCT_PACK(name := d.name, total := d.total, gifts := d.gifts, type := d.type, city := d.city, state := d.state,
                         employer := d.employer, occupation := d.occupation, last := d.last_date) ORDER BY d.total DESC, d.gifts DESC)) AS top
      FROM totals t JOIN donors d USING (filer_id, kind, wkey)
      GROUP BY ALL
      ORDER BY t.filer_id, t.kind, t.wkey
    """
    windows = q(duckdb_bin, window_sql, remote)

    through = q(duckdb_bin, f"SELECT MAX(received_date) AS d FROM read_parquet({src('reports.parquet')})", remote)[0]["d"]
    built = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    by_tl, by_w = defaultdict(list), defaultdict(list)
    for r in timeline:
        by_tl[r["filer_id"]].append([r["period_end"], r["period_start"], round(r["raised"] or 0, 2), round(r["spent"] or 0, 2),
                                     None if r["coh"] is None else round(r["coh"], 2), None if r["loans"] is None else round(r["loans"], 2), r["form_type"]])
    order = {"latest": 0, "cycle": 1, "year": 2, "all": 3}
    for w in windows:
        kind, key = w["kind"], w["wkey"]
        if kind == "cycle" and int(key) < 2021:   # contributions start in 2020, so a 2019-2020 "cycle" would really be 2020 alone
            continue
        label = ("Latest report" if kind == "latest" else "All (2020+)" if kind == "all"
                 else f"{key}–{int(key) + 1} cycle" if kind == "cycle" else key)
        by_w[w["filer_id"]].append({
            "kind": w["kind"], "key": w["wkey"], "label": label, "total": round(w["total"], 2), "gifts": w["gifts"],
            "individual": round(w["individual"], 2), "entity": round(w["entity"], 2),
            "first": w["first_date"], "last": w["last_date"],
            "top": [{**d, "total": round(d["total"], 2)} for d in (json.loads(w["top"]) if isinstance(w["top"], str) else w["top"])],
        })
    for lst in by_w.values():
        lst.sort(key=lambda x: (order[x["kind"]], -int(x["key"]) if x["key"].isdigit() else 0))

    leg_dir = out_dir / "legislators"
    leg_dir.mkdir(parents=True, exist_ok=True)
    index = {"schema": 1, "built_at": built, "data_through": through, "seats": defaultdict(list)}
    meta = {p["filer_id"]: p for p in pool}
    for p in pool:
        index["seats"][f"{p['chamber']}-{p['district']}"].append({k: p[k] for k in ("filer_id", "name", "last", "first", "current", "last_report")})
    for fid in ids:
        lr = latest.get(fid)
        body = {
            "schema": 1, "built_at": built, "data_through": through, "filer_id": fid,
            "name": meta[fid]["name"], "chamber": meta[fid]["chamber"], "district": meta[fid]["district"],
            "latest": lr and {"period_start": lr["period_start"], "period_end": lr["period_end"], "form_type": lr["form_type"],
                              "raised": lr["raised"], "spent": lr["spent"], "coh": lr["coh"], "loans": lr["loans"]},
            "timeline_fields": ["period_end", "period_start", "raised", "spent", "coh", "loans", "form_type"],
            "timeline": by_tl.get(fid, []),
            "windows": by_w.get(fid, []),
        }
        (leg_dir / f"{fid}.json").write_text(json.dumps(body, separators=(",", ":")))
    (leg_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    return {"filers": len(ids), "seats": len(index["seats"]), "dir": str(leg_dir)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, help="directory with the parquet files, or the R2 base URL for dev")
    ap.add_argument("--out", required=True)
    ap.add_argument("--duckdb", default="duckdb")
    a = ap.parse_args()
    print(json.dumps(build(a.duckdb, a.data, Path(a.out))))


if __name__ == "__main__":
    main()
