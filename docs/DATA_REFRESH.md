# Armadollar TEC data refresh

The refresh pipeline downloads the Texas Ethics Commission electronic campaign-finance export, builds schema-v2 Parquet files with DuckDB, validates them, copies them to `data/`, and uploads them to R2. It publishes `manifest.json` last so a reader never receives a manifest for files that have not landed.

```text
python3 scripts/refresh/tec_refresh.py --base-dir . --work-dir tmp/tec_refresh --skip-upload
```

Dependencies are Python 3 (stdlib only), `curl`, the DuckDB CLI, and `rclone` for upload. The pipeline uses a 6 GB DuckDB memory limit by default, `preserve_insertion_order=false`, and a spill directory under the work directory. Override memory and thread counts with `TEC_DUCKDB_MEMORY` and `TEC_DUCKDB_THREADS`.

## Inclusion and validation rules

- Regular contribution and expenditure rows are retained when their own report has `infoOnlyFlag` other than `Y`. This is the amendment rule: superseded rows are excluded, and no filer-period-form deduplication is attempted.
- Every transaction retains `report_id`, which is the TEC `reportInfoIdent`. The validation pass requires every transaction report ID to exist in the active `reports.parquet` set.
- Zero-amount rows remain excluded, as in the prior pipeline. Negative amounts remain when TEC reports them.
- Contributions are split at `20200101`: the core file is 2020+, and `pre2020_contributions.parquet` contains valid nonzero rows before 2020-01-01.
- Contributions, pre-2020 contributions, and expenditures are sorted by `(filer_id, date)` and use 32,768-row row groups. Expenditure addresses are sorted by `expenditure_id`. Parquet uses ZSTD. The smaller groups are intentional: equality filters on a filer/date key can discard more row groups before decoding.
- Filer registrations are reduced to one row per `filerIdent` by latest parseable `filerEffStartDt`, then latest source row order. This is deterministic and intentionally does not prefer an open-ended registration over a later stopped registration.
- The TEC contribution layout has no contributor street-address line fields. The build publishes contributor city/state/country/postal fields and ZIP5, but no invented or empty street-address columns.
- `in_kind` is derived from the TEC `schedFormTypeCd`: it is true for `A2`, `AS2`, `C2`, and `C4`, the in-kind schedule codes identified in the audit, and false otherwise. `schedule` retains the original schedule code.
- `is_candidate_loan` is true only when the documented `filerTypeCd` is `COH` or `CTA`, the lender has individual first and last names, and both normalized lender name parts occur in the normalized filer name. It is a conservative derivation of a candidate/officeholder lending to their own filer; the source has no standalone lender-is-candidate flag.
- `candidate_links.parquet` uses active regular-report links from `cand.csv`. The 19,634 active-looking links tied only to `cover_t.csv` special pre-election reports are excluded because those reports are outside the regular active report set. `link_id` is the deterministic `expendInfoId:expendPersentId` pair; TEC does not provide a separate link ID.

Special-session and special pre-election files remain excluded from the main transaction tables because TEC says their activity is re-reported in later regular reports. The audit measured 482,090 rows in `cont_ss.csv` plus `cont_t.csv`, 16,433 in `expn_t.csv`, 17,518 cover rows in `cover_ss.csv` plus `cover_t.csv`, and 385 pledge rows in `pldg_ss.csv` plus `pldg_t.csv`. The current build also excludes the 19,634 `cand.csv` links whose only cover is special pre-election.

Credits and travel are not yet published. The audit counted 98,601 credit rows and 17,310 travel rows. Pledges, purpose, SPAC, final-report, notice, debt, and asset files are also not yet published.

## Schema v2 tables

All fields are nullable in Parquet because TEC publishes blanks. `INTEGER` dates are TEC `YYYYMMDD` values for compatibility; amounts are `DOUBLE` as required by the browser data contract. `VARCHAR` retains leading zeroes in account IDs and postal codes.

### `filers.parquet` (20,297 rows; eager)

| Column | Type | Meaning |
|---|---|---|
| `id` | VARCHAR | TEC filer account (`filerIdent`). |
| `name` | VARCHAR | TEC filer display name. |
| `type` | VARCHAR | TEC filer type code. |
| `party` | VARCHAR | Compatibility field; null in the source build and filled by the frontend party-tag layer when available. |
| `office_sought`, `district_sought` | VARCHAR | CTA office and district sought. |
| `office_held`, `district_held` | VARCHAR | Office and district held. |
| `street_addr1`, `street_addr2` | VARCHAR | Filer street address lines. |
| `city`, `state`, `county`, `country`, `postal_code`, `zip5`, `region` | VARCHAR | Filer street locality, postal code, validated first five ZIP digits, and non-US region. |
| `mailing_addr1`, `mailing_addr2`, `mailing_city`, `mailing_state`, `mailing_county`, `mailing_country`, `mailing_postal_code`, `mailing_region` | VARCHAR | Filer mailing address fields. |
| `phone`, `phone_ext` | VARCHAR | Filer primary phone and extension. |
| `status` | VARCHAR | TEC filer status. |
| `committee_status` | VARCHAR | Committee status code. |
| `judicial_declaration_code` | VARCHAR | Judicial declaration-of-intent code. |
| `unexpended_contributions_flag` | VARCHAR | TEC unexpended-contributions indicator. |
| `modified_election_cycle_flag` | VARCHAR | Modified-election-cycle indicator. |
| `name_type` | VARCHAR | Filer name person/entity type. |
| `name_organization`, `name_prefix`, `name_first`, `name_last`, `name_suffix`, `name_short` | VARCHAR | Filer name components. |
| `treasurer_type` | VARCHAR | Treasurer person/entity type. |
| `treasurer_name_organization`, `treasurer_name_prefix`, `treasurer_name_first`, `treasurer_name_last`, `treasurer_name_suffix`, `treasurer_name_short` | VARCHAR | Treasurer name components. |
| `treasurer_status` | VARCHAR | Treasurer status. |
| `treasurer_effective_start`, `treasurer_effective_stop` | INTEGER | Treasurer registration dates. |
| `treasurer_phone`, `treasurer_phone_ext` | VARCHAR | Treasurer primary phone and extension. |
| `contest_office_sought`, `contest_district_sought` | VARCHAR | Contest office and district sought. |
| `office_held_place`, `office_held_description` | VARCHAR | Office-held place and description. |
| `office_sought_place`, `office_sought_description` | VARCHAR | Office-sought place and description. |
| `effective_start`, `effective_stop` | VARCHAR | Original filer registration start and stop values; retained as strings for frontend compatibility. |
| `is_conduit` | BOOLEAN | True for filer IDs in the committed `scripts/refresh/conduits.json` list. |

### `reports.parquet` (394,645 rows; eager)

| Column | Type | Meaning |
|---|---|---|
| `filer_id`, `filer_name` | VARCHAR | Filing account and display name. |
| `report_id` | BIGINT | TEC report key (`reportInfoIdent`). |
| `form_type` | VARCHAR | TEC form code. |
| `report_type`, `report_type_2` … `report_type_10` | VARCHAR | Up to ten TEC report-type codes covered by the filing. |
| `source_category` | VARCHAR | Report source, such as electronic or keyed. |
| `received_date`, `due_date`, `filed_date`, `election_date` | INTEGER | Report received, due, filed, and election dates as `YYYYMMDD`. |
| `period_start`, `period_end` | VARCHAR | Covered period dates, retained as strings for existing frontend compatibility. |
| `total_contributions`, `total_expenditures`, `loan_balance`, `cash_on_hand` | DOUBLE | TEC cover totals and balances. |
| `no_activity_flag` | VARCHAR | No-activity indicator. |
| `political_party`, `political_division`, `political_party_county` | VARCHAR | Cover party and political-division fields. |
| `timely_correction_flag`, `semiannual_flag` | VARCHAR | Correction and semiannual indicators. |
| `election_type` | VARCHAR | Election type code. |
| `filer_type` | VARCHAR | Filer person/entity type on the report. |
| `filer_name_organization`, `filer_name_prefix`, `filer_name_first`, `filer_name_last`, `filer_name_suffix`, `filer_name_short` | VARCHAR | Filer name components copied from the cover. |
| `filer_street_addr1`, `filer_street_addr2`, `filer_city`, `filer_state`, `filer_country`, `filer_postal_code`, `filer_zip5`, `filer_region` | VARCHAR | Filer street address and validated ZIP5 on the report. |

### `contributions_2020.parquet` (18,169,116 rows; eager)

### `pre2020_contributions.parquet` (15,623,678 rows; lazy; 289,261,080 bytes in the local build)

These two tables have the same 42-column schema. The second contains the active, nonzero regular contribution rows dated before 2020-01-01.

| Column | Type | Meaning |
|---|---|---|
| `report_id` | BIGINT | TEC report key. |
| `form_type` | VARCHAR | TEC form code. |
| `schedule`, `schedule_type` | VARCHAR | TEC schedule/form code; `schedule_type` is a compatibility alias. |
| `filer_id`, `filer_name` | VARCHAR | Recipient filer account and name. |
| `contribution_id` | BIGINT | TEC contribution key. |
| `date`, `received_date` | INTEGER | Contribution and report-received dates as `YYYYMMDD`. |
| `amount` | DOUBLE | Reported contribution amount. |
| `description` | VARCHAR | Contribution description. |
| `itemized_flag`, `travel_flag` | VARCHAR | TEC itemization and associated-travel indicators. |
| `contributor_type` | VARCHAR | Contributor person/entity type. |
| `contributor_name_organization` | VARCHAR | Organization name for entity contributors. |
| `contributor_name_prefix`, `contributor_name_first`, `contributor_name_middle`, `contributor_name_last`, `contributor_name_suffix`, `contributor_name_short` | VARCHAR | Contributor name components. TEC has no middle-name field, so `contributor_name_middle` is always null rather than inferred. |
| `contributor_name` | VARCHAR | Display name: organization for entities, otherwise concatenated prefix, first, last, and suffix. |
| `contributor_city`, `contributor_state`, `contributor_county`, `contributor_country`, `contributor_postal_code`, `contributor_zip5`, `contributor_zip`, `contributor_region` | VARCHAR | TEC contributor locality/postal fields; `*_zip5` and compatibility `*_zip` are populated only for a valid ZIP or ZIP+4. No contributor street lines are published. |
| `contributor_employer`, `contributor_occupation`, `contributor_job_title` | VARCHAR | Contributor employment fields. |
| `contributor_pac_fein`, `contributor_oos_pac_flag` | VARCHAR | Out-of-state PAC FEC ID and indicator. |
| `contributor_law_firm_name`, `contributor_spouse_law_firm_name`, `contributor_parent1_law_firm_name`, `contributor_parent2_law_firm_name` | VARCHAR | Contributor law-firm relationship fields. |
| `in_kind` | BOOLEAN | True for schedules `A2`, `AS2`, `C2`, or `C4`; false for other schedules. |
| `contribution_type` | VARCHAR | Compatibility alias for the schedule code. |
| `in_kind_description` | VARCHAR | Description when `in_kind` is true; otherwise null. |
| `via_conduit_filer` | BOOLEAN | True when the recipient filer is a listed conduit. |

### `expenditures.parquet` (4,514,741 rows; eager)

| Column | Type | Meaning |
|---|---|---|
| `report_id` | BIGINT | TEC report key. |
| `form_type`, `schedule` | VARCHAR | TEC form and schedule codes. |
| `filer_id`, `filer_name` | VARCHAR | Paying filer account and name. |
| `expenditure_id` | BIGINT | TEC expenditure key. |
| `date`, `received_date` | INTEGER | Expenditure and report-received dates as `YYYYMMDD`. |
| `amount` | DOUBLE | Reported expenditure amount. |
| `description` | VARCHAR | Expenditure description. |
| `category_code`, `category` | VARCHAR | TEC expenditure category code and description. |
| `itemized_flag`, `travel_flag`, `political_expenditure_flag`, `reimbursement_intended_flag`, `source_corporate_funds_flag`, `capital_living_expense_flag` | VARCHAR | TEC expenditure indicators. |
| `payee_type` | VARCHAR | Payee person/entity type. |
| `payee_name_organization`, `payee_name_prefix`, `payee_name_first`, `payee_name_middle`, `payee_name_last`, `payee_name_suffix`, `payee_name_short` | VARCHAR | Payee name components; middle name is a null placeholder because TEC has no field. |
| `payee_name` | VARCHAR | Display name: organization for entities, otherwise concatenated person name components. |
| `payee_city`, `payee_state`, `payee_county`, `payee_country`, `payee_postal_code`, `payee_zip5`, `payee_zip`, `payee_region` | VARCHAR | Payee locality and validated ZIP5. Full street address is in the lazy sidecar. |
| `credit_card_issuer` | VARCHAR | TEC credit-card issuer field. |
| `repayment_date` | INTEGER | Repayment date as `YYYYMMDD`. |
| `expenditure_type` | VARCHAR | Compatibility alias for the schedule code. |
| `reimbursement_expected` | VARCHAR | Compatibility alias for the reimbursement-intended flag. |

### Derived access-pattern and summary files

`contributions_by_contributor.parquet` has the contribution columns plus
`contributor_name_key`. It is sorted by `(contributor_zip5,
contributor_name_key, date)` and is used for contributor pages and
contributor-scoped searches. `expenditures_by_payee.parquet` is the analogous
payee-sorted copy with `payee_name_key`; it is available for payee-scoped
queries. The key expression is the uppercase, punctuation-to-space
normalization covered by `scripts/refresh/name_normalization_fixture.json` and
`src/lib/name-normalization.test.ts`.

`filer_summary.parquet` stores compact per-filer/year totals and counts for
contributions by contributor type, in-kind contributions, expenditures, and
loans, with first/last dates. `filer_top_contributors.parquet` stores the top
200 normalized contributors per filer, including gift counts, totals, dates,
and `via_conduit_filer`. Profile headline cards and top-donor lists read these
files; transaction tables still read the detail files.

Local schema-v2 rebuild sizes (manifest version `66b686a8c0e2`):

| File | Rows | Size |
|---|---:|---:|
| `contributions_by_contributor.parquet` | 18,169,116 | 344.6 MB |
| `expenditures_by_payee.parquet` | 4,514,741 | 124.9 MB |
| `filer_summary.parquet` | 98,656 | 1.35 MB |
| `filer_top_contributors.parquet` | 434,871 | 9.00 MB |

The refresh manifest includes all four files with their `lazy` flags. The
conduit list is committed at `scripts/refresh/conduits.json`; the current list
contains ActBlue Texas (`00059791`) and its source note. Default statewide,
advanced, contributor-record, and top-donor-across-filers queries filter
`via_conduit_filer = false`. The ActBlue Texas filer profile itself includes
its receipts and displays a pass-through banner. Contributor records and
Advanced Search expose an explicit include-conduit toggle.

### `expenditure_addresses.parquet` (4,514,741 rows; lazy)

| Column | Type | Meaning |
|---|---|---|
| `expenditure_id` | BIGINT | Join key to `expenditures.parquet`. |
| `payee_street_1`, `payee_street_2` | VARCHAR | TEC payee street address lines. |
| `payee_city`, `payee_state` | VARCHAR | Payee city and state. |
| `payee_postal_code` | VARCHAR | Full TEC postal code, including ZIP+4 where supplied. |

### `loans.parquet` (17,202 rows; eager)

| Column | Type | Meaning |
|---|---|---|
| `report_id` | BIGINT | TEC report key. |
| `form_type`, `schedule` | VARCHAR | TEC form and loan schedule codes. |
| `filer_id`, `filer_name` | VARCHAR | Borrowing filer account and name. |
| `loan_id` | BIGINT | TEC loan key. |
| `date`, `maturity_date` | INTEGER | Loan and maturity dates as `YYYYMMDD`. |
| `amount`, `payment_amount`, `guarantee_amount` | DOUBLE | Loan, payment, and guarantee amounts. |
| `description` | VARCHAR | Loan description. |
| `interest_rate` | DOUBLE | Reported interest rate when numeric. |
| `collateral_flag`, `collateral_description`, `loan_status`, `payment_made_flag`, `payment_source`, `guaranteed_flag`, `financial_institution_flag` | VARCHAR | TEC loan terms, status, payment, guarantee, and institution fields. |
| `lender_type` | VARCHAR | Lender person/entity type. |
| `lender_name_organization`, `lender_name_prefix`, `lender_name_first`, `lender_name_last`, `lender_name_suffix`, `lender_name_short`, `lender_name` | VARCHAR | Lender identity components and display name. |
| `lender_city`, `lender_state`, `lender_country`, `lender_postal_code`, `lender_zip5`, `lender_region` | VARCHAR | Lender locality/postal fields and validated ZIP5. |
| `lender_employer`, `lender_occupation`, `lender_job_title` | VARCHAR | Lender employment fields. |
| `lender_pac_fein`, `lender_oos_pac_flag` | VARCHAR | Out-of-state PAC lender FEC ID and indicator. |
| `guarantor_count` | INTEGER | Count of populated TEC guarantor slots, up to five. |
| `is_candidate_loan` | BOOLEAN | Conservative derived candidate/officeholder self-lending flag described above. |

### `candidate_links.parquet` (211,162 rows; eager)

| Column | Type | Meaning |
|---|---|---|
| `link_id` | VARCHAR | Synthetic stable pair `transaction_id:beneficiary_candidate_id`; TEC supplies no separate link ID. |
| `transaction_id` | BIGINT | Expenditure ID referenced by the link. |
| `transaction_type` | VARCHAR | Always `expenditure` for this TEC file. |
| `report_id`, `received_date` | BIGINT / INTEGER | TEC report key and report-received date. |
| `filer_id` | VARCHAR | Spending filer account. |
| `beneficiary_filer_id`, `beneficiary_candidate_id` | VARCHAR | TEC `expendPersentId`, the candidate unique identifier; retained under both semantic names for consumers. |
| `beneficiary_type` | VARCHAR | Candidate person/entity type. |
| `beneficiary_name_organization`, `beneficiary_name_prefix`, `beneficiary_name_first`, `beneficiary_name_last`, `beneficiary_name_suffix`, `beneficiary_name_short`, `beneficiary_name` | VARCHAR | Beneficiary candidate identity components and display name. |
| `office`, `district` | VARCHAR | Preferred office/district, seeking office first and held office second. |
| `office_sought`, `district_sought`, `office_held`, `district_held` | VARCHAR | Candidate office and district fields. |
| `date` | INTEGER | Referenced expenditure date as `YYYYMMDD`. |
| `amount` | DOUBLE | Referenced expenditure amount. |
| `description` | VARCHAR | Referenced expenditure description. |
| `category_code`, `category` | VARCHAR | Referenced expenditure category. |
| `political_expenditure_flag` | VARCHAR | Referenced political-expenditure indicator. |

## Manifest v2

The manifest retains the schema-1 keys `schema`, `version`, `built_at`, `data_through`, `source`, `files`, and `stats`. `schema` is now `2`; each `files` entry adds `lazy`, and the existing stats object adds `loans` and `candidate_links`. The `tables` object contains per-file diagnostics and remains additive. A schema-1 frontend can continue using the existing file names, sizes, hashes, row counts, and four original stats keys.

`lazy: true` is set for `pre2020_contributions.parquet`, `expenditure_addresses.parquet`, and `identity_links.parquet`; all other published files are eager. The manifest is uploaded after all Parquet files.

## Validation and local output

The refresh rejects structural failures even with `--force`: empty tables, null or duplicate transaction IDs, exact duplicate rows, and transaction report IDs missing from active `reports.parquet`. It also warns/rejects table shrinkage over 2% and any `data_through` regression, with the existing three-dump auto-accept behavior for repeated real TEC restatements. The schema contract is checked with:

```bash
TEC_BIN_DIR="$PWD/tmp/d1/duckdb-bin" python3 scripts/refresh/test_schema_contract.py
```

The completed local build is in `data/`. It is gitignored, as are the downloaded archive and DuckDB scratch files under `tmp/`.

## Browser delivery and search indexes

The browser registers published Parquet files with DuckDB-WASM's HTTP file
protocol. Queries therefore read the Parquet footer and only the required
columns and row groups through HTTP `Range` requests; the frontend no longer
downloads every file into IndexedDB before a search can start. The data origin
can be overridden for local testing with `PUBLIC_DATA_BASE_URL`, for example:

```bash
PUBLIC_DATA_BASE_URL=http://127.0.0.1:8787 bun run dev
```

The manifest now includes three schema-v2 search/identity artifacts:

- `contributor_index.parquet` expands the vendored Carlton Northern nickname
  pairs into normalized display-name aliases, retaining source names, ZIP5,
  city, state, contributor type, gift count, total, and first/last dates.
- `payee_index.parquet` provides the equivalent compact lookup for payees.
- `identity_links.parquet` is lazy and contains only exact normalized-name
  matches with compatible city/state values. Its `link_type` is either
  `entity_filer` or `contributor_payee`.

`pre2020_contributions.parquet` and `expenditure_addresses.parquet` remain
lazy. The contributor page requests pre-2020 rows only when the user checks
“Include pre-2020 records”; expenditure street lines are requested only when
an individual row is expanded.

The nickname source is vendored at
`scripts/refresh/vendor/nicknames.csv` under the Apache-2.0 license in the
adjacent `nicknames-LICENSE.txt` file. The index build copies it into the
temporary DuckDB staging directory.

## Persistent range block cache

`public/sw.js` implements a 1 MiB Cache Storage block cache with versioned
keys (`?v=<sha256-prefix>`), 206 response reconstruction, and a 500 MB
least-recently-used cap. It handles range GETs and falls back to the original
request if the browser/server cannot satisfy the range. `src/lib/duckdb.ts`
also enables DuckDB's object cache when supported and deduplicates identical
concurrent SQL strings.

A service worker is origin-scoped. Chromium can intercept DuckDB-WASM worker
requests only when the data URL is same-origin with the app (for local QA this
was `/data`). The current production data URL is a separate R2 custom domain,
so the browser correctly falls back to direct range requests there unless the
deployment adds a same-origin data proxy or serves the worker from that same
origin. This is a browser security boundary, not a cache miss.

## R2 CORS

DuckDB-WASM needs the response `Content-Length` exposed when it probes a
remote Parquet file with a range request. `Content-Range` and `Accept-Ranges`
are also exposed for diagnostics and browser compatibility. The current R2
configuration does not expose these headers, so apply this bucket CORS policy
before relying on production range reads:

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range", "Origin", "Accept"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"],
    "MaxAgeSeconds": 86400
  }
]
```

Do not upload or change this policy from the refresh job. Verify a production
origin with an `OPTIONS` request and a `Range: bytes=0-0` GET after applying it.

## Local range-read measurement

The local comparison uses the schema-v2 files in `data/`, a static server
that returns `206 Partial Content`, and a headless Chromium run. “Before” is
the old startup behavior, estimated as the sum of all published Parquet file
sizes because it buffered every file before rendering. “After” counts browser
response bodies while DuckDB-WASM uses HTTP ranges. Record the measured values
in this table whenever the local dataset is rebuilt:

| Checkpoint | Target | Cold result | Warm result | Status / method |
|---|---:|---:|---:|---|
| Homepage usable | 0 B / 5 s | 0 B / 2.3 s | 0 B / 2.3 s | Pass; Chromium screenshot `tmp/d3-screens/home.png` |
| Typical candidate profile | ≤15 MB / 5 s | Not measured in this wave | Not measured | Browser remained in DuckDB-WASM bootstrap while using the local headless harness; see note below |
| Top-20 filer profile | ≤40 MB | Not measured | Not measured | Same harness limitation |
| ActBlue Texas profile (`00059791`) | ≤80 MB | Not measured | Not measured | Same harness limitation; SQL row-group probe is recorded in `tmp/d3-explain.txt` |
| Contributor name search returns | ≤5 MB | Not measured | Not measured | Same harness limitation; access copy is 344.6 MB on disk and sorted by ZIP/key/date |
| Contributor records matching | ≤10 MB | Not measured | Not measured | Same harness limitation |
| Advanced Search with filer filter | ≤20 MB | Not measured | Not measured | Same harness limitation |
| Advanced Search with name filter | ≤10 MB | Not measured | Not measured | Uses literal `contributor_name_key` on the access copy when exact |
| Repeat visit | ≤1 MB | Not measured | Not measured | Same harness limitation; versioned SW path is implemented |

The headless browser did render the production pages and saved screenshots,
but this machine's Chrome run stalled while bootstrapping the remote DuckDB
WASM worker before issuing a manifest/parquet request. Therefore no cold/warm
browser byte/time claim is made for those rows. The local DuckDB checks do
show the intended pruning: `contributions_2020.parquet` has 555 row groups and
the `00059791` equality range intersects 111; the contributor access file's
ZIP+name conjunction intersects 2 of 555 row groups. `EXPLAIN ANALYZE` shows
literal filters in `tmp/d3-explain.txt`; the request log was empty because
the WASM bootstrap did not reach the range layer.
