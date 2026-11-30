#!/usr/bin/env python3
"""Schema-v2 contract test for locally produced TEC parquet files."""

import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"

EXPECTED_COLUMNS = {
    "filers.parquet": [
        "id", "name", "type", "party", "office_sought", "district_sought",
        "office_held", "district_held", "street_addr1", "street_addr2", "city",
        "state", "county", "country", "postal_code", "zip5", "region",
        "mailing_addr1", "mailing_addr2", "mailing_city", "mailing_state",
        "mailing_county", "mailing_country", "mailing_postal_code", "mailing_region",
        "phone", "phone_ext", "status", "committee_status", "judicial_declaration_code",
        "unexpended_contributions_flag", "modified_election_cycle_flag", "name_type",
        "name_organization", "name_prefix", "name_first", "name_last", "name_suffix",
        "name_short", "treasurer_type", "treasurer_name_organization",
        "treasurer_name_prefix", "treasurer_name_first", "treasurer_name_last",
        "treasurer_name_suffix", "treasurer_name_short", "treasurer_status",
        "treasurer_effective_start", "treasurer_effective_stop", "treasurer_phone",
        "treasurer_phone_ext", "contest_office_sought", "contest_district_sought",
        "office_held_place", "office_held_description", "office_sought_place",
        "office_sought_description", "effective_start", "effective_stop", "is_conduit",
    ],
    "reports.parquet": [
        "filer_id", "filer_name", "report_id", "form_type", "report_type",
        "report_type_2", "report_type_3", "report_type_4", "report_type_5",
        "report_type_6", "report_type_7", "report_type_8", "report_type_9",
        "report_type_10", "source_category", "received_date", "due_date", "filed_date",
        "period_start", "period_end", "total_contributions", "total_expenditures",
        "loan_balance", "cash_on_hand", "no_activity_flag", "political_party",
        "political_division", "political_party_county", "timely_correction_flag",
        "semiannual_flag", "election_type", "election_date", "filer_type",
        "filer_name_organization", "filer_name_prefix", "filer_name_first",
        "filer_name_last", "filer_name_suffix", "filer_name_short", "filer_street_addr1",
        "filer_street_addr2", "filer_city", "filer_state", "filer_country",
        "filer_postal_code", "filer_zip5", "filer_region",
    ],
    "reports_by_filer.parquet": [
        "filer_id", "report_id", "form_type", "period_start", "period_end",
        "filed_date", "received_date", "total_contributions", "total_expenditures",
        "loan_balance", "cash_on_hand",
    ],
    "contributions_2020.parquet": [
        "report_id", "form_type", "schedule", "schedule_type", "filer_id", "filer_name",
        "contribution_id", "date", "received_date", "amount", "description",
        "itemized_flag", "travel_flag", "contributor_type", "contributor_name_organization",
        "contributor_name_prefix", "contributor_name_first", "contributor_name_middle",
        "contributor_name_last", "contributor_name_suffix", "contributor_name_short",
        "contributor_name", "contributor_city", "contributor_state", "contributor_county",
        "contributor_country", "contributor_postal_code", "contributor_zip5",
        "contributor_zip", "contributor_region", "contributor_employer",
        "contributor_occupation", "contributor_job_title", "contributor_pac_fein",
        "contributor_oos_pac_flag", "contributor_law_firm_name",
        "contributor_spouse_law_firm_name", "contributor_parent1_law_firm_name",
        "contributor_parent2_law_firm_name", "in_kind", "contribution_type",
        "in_kind_description", "via_conduit_filer",
    ],
    "pre2020_contributions.parquet": [
        "report_id", "form_type", "schedule", "schedule_type", "filer_id", "filer_name",
        "contribution_id", "date", "received_date", "amount", "description",
        "itemized_flag", "travel_flag", "contributor_type", "contributor_name_organization",
        "contributor_name_prefix", "contributor_name_first", "contributor_name_middle",
        "contributor_name_last", "contributor_name_suffix", "contributor_name_short",
        "contributor_name", "contributor_city", "contributor_state", "contributor_county",
        "contributor_country", "contributor_postal_code", "contributor_zip5",
        "contributor_zip", "contributor_region", "contributor_employer",
        "contributor_occupation", "contributor_job_title", "contributor_pac_fein",
        "contributor_oos_pac_flag", "contributor_law_firm_name",
        "contributor_spouse_law_firm_name", "contributor_parent1_law_firm_name",
        "contributor_parent2_law_firm_name", "in_kind", "contribution_type",
        "in_kind_description", "via_conduit_filer",
    ],
    "expenditures.parquet": [
        "report_id", "form_type", "schedule", "filer_id", "filer_name", "expenditure_id",
        "date", "received_date", "amount", "description", "category_code", "category",
        "itemized_flag", "travel_flag", "political_expenditure_flag",
        "reimbursement_intended_flag", "source_corporate_funds_flag",
        "capital_living_expense_flag", "payee_type", "payee_name_organization",
        "payee_name_prefix", "payee_name_first", "payee_name_middle", "payee_name_last",
        "payee_name_suffix", "payee_name_short", "payee_name", "payee_city", "payee_state",
        "payee_county", "payee_country", "payee_postal_code", "payee_zip5", "payee_zip",
        "payee_region", "credit_card_issuer", "repayment_date", "expenditure_type",
        "reimbursement_expected",
    ],
    "expenditure_addresses.parquet": [
        "expenditure_id", "payee_street_1", "payee_street_2", "payee_city", "payee_state",
        "payee_postal_code",
    ],
    "loans.parquet": [
        "report_id", "form_type", "schedule", "filer_id", "filer_name", "loan_id", "date",
        "amount", "description", "interest_rate", "maturity_date", "collateral_flag",
        "collateral_description", "loan_status", "payment_made_flag", "payment_amount",
        "payment_source", "guaranteed_flag", "financial_institution_flag", "guarantee_amount",
        "lender_type", "lender_name_organization", "lender_name_prefix", "lender_name_first",
        "lender_name_last", "lender_name_suffix", "lender_name_short", "lender_name",
        "lender_city", "lender_state", "lender_country", "lender_postal_code", "lender_zip5",
        "lender_region", "lender_employer", "lender_occupation", "lender_job_title",
        "lender_pac_fein", "lender_oos_pac_flag", "guarantor_count", "is_candidate_loan",
    ],
    "candidate_links.parquet": [
        "link_id", "transaction_id", "transaction_type", "report_id", "received_date",
        "filer_id", "beneficiary_filer_id", "beneficiary_candidate_id", "beneficiary_type",
        "beneficiary_name_organization", "beneficiary_name_prefix", "beneficiary_name_first",
        "beneficiary_name_last", "beneficiary_name_suffix", "beneficiary_name_short",
        "beneficiary_name", "office", "district", "office_sought", "district_sought",
        "office_held", "district_held", "date", "amount", "description", "category_code",
        "category", "political_expenditure_flag",
    ],
    "contributor_index.parquet": [
        "normalized_name", "last_name_key", "source_names", "middle_initial", "contributor_zip5",
        "contributor_city", "contributor_state", "contributor_type", "gift_count",
        "total_amount", "first_date", "last_date", "is_alias",
    ],
    "contributor_surname_index.parquet": [
        "last_name_key", "normalized_name", "middle_initial", "contributor_zip5",
        "contributor_city", "contributor_state", "contributor_type", "gift_count",
        "total_amount", "first_date", "last_date",
    ],
    "payee_index.parquet": [
        "normalized_name", "source_names", "payee_zip5", "payee_city", "payee_state",
        "payee_type", "gift_count", "total_amount", "first_date", "last_date",
    ],
    "identity_links.parquet": [
        "link_type", "source_name", "source_city", "source_state", "target_name",
        "target_city", "target_state", "target_filer_id", "target_payee_key",
    ],
    "contributions_by_contributor.parquet": [
        "report_id", "form_type", "schedule", "schedule_type", "filer_id", "filer_name",
        "contribution_id", "date", "received_date", "amount", "description", "itemized_flag",
        "travel_flag", "contributor_type", "contributor_name_organization", "contributor_name_prefix",
        "contributor_name_first", "contributor_name_middle", "contributor_name_last", "contributor_name_suffix",
        "contributor_name_short", "contributor_name", "contributor_city", "contributor_state",
        "contributor_county", "contributor_country", "contributor_postal_code", "contributor_zip5",
        "contributor_zip", "contributor_region", "contributor_employer", "contributor_occupation",
        "contributor_job_title", "contributor_pac_fein", "contributor_oos_pac_flag", "contributor_law_firm_name",
        "contributor_spouse_law_firm_name", "contributor_parent1_law_firm_name", "contributor_parent2_law_firm_name",
        "in_kind", "contribution_type", "in_kind_description", "via_conduit_filer", "contributor_name_key",
    ],
    "expenditures_by_payee.parquet": [
        "report_id", "form_type", "schedule", "filer_id", "filer_name", "expenditure_id", "date", "received_date",
        "amount", "description", "category_code", "category", "itemized_flag", "travel_flag",
        "political_expenditure_flag", "reimbursement_intended_flag", "source_corporate_funds_flag",
        "capital_living_expense_flag", "payee_type", "payee_name_organization", "payee_name_prefix", "payee_name_first",
        "payee_name_middle", "payee_name_last", "payee_name_suffix", "payee_name_short", "payee_name", "payee_city",
        "payee_state", "payee_county", "payee_country", "payee_postal_code", "payee_zip5", "payee_zip", "payee_region",
        "credit_card_issuer", "repayment_date", "expenditure_type", "reimbursement_expected", "payee_name_key",
    ],
    "filer_summary.parquet": [
        "filer_id", "year", "contributor_type", "summary_kind", "contribution_total", "contribution_count",
        "in_kind_total", "loans_total", "expenditure_total", "expenditure_count", "first_date", "last_date",
    ],
    "filer_top_contributors.parquet": [
        "filer_id", "rank", "contributor_name_key", "contributor_name", "total_amount", "gift_count",
        "first_date", "last_date", "via_conduit_filer",
    ],
}


def duckdb_binary() -> str | None:
    extra = os.environ.get("TEC_BIN_DIR")
    if extra and (Path(extra) / "duckdb").exists():
        return str(Path(extra) / "duckdb")
    return shutil.which("duckdb")


@unittest.skipUnless(DATA_DIR.exists(), "local data/ is absent; build data before running the contract test")
class SchemaContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.duckdb = duckdb_binary()
        if not cls.duckdb:
            raise unittest.SkipTest("duckdb CLI is unavailable")
        manifest_path = DATA_DIR / "manifest.json"
        if not manifest_path.exists():
            raise AssertionError("data/ exists but data/manifest.json is missing")
        cls.manifest = json.loads(manifest_path.read_text())

    def test_manifest_lists_every_expected_table(self):
        names = {entry["name"] for entry in self.manifest["files"]}
        self.assertEqual(names, set(EXPECTED_COLUMNS))

    def test_columns_match_contract(self):
        for name, expected in EXPECTED_COLUMNS.items():
            path = DATA_DIR / name
            self.assertTrue(path.exists(), name)
            sql = f"SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('{path}'))"
            result = subprocess.run(
                [self.duckdb, "-json", "-c", sql],
                check=True, capture_output=True, text=True,
            )
            actual = [row["column_name"] for row in json.loads(result.stdout)]
            self.assertEqual(actual, expected, name)

    def test_conduit_flags_are_consistent(self):
        sql = f"""
          SELECT
            (SELECT is_conduit FROM read_parquet('{DATA_DIR / 'filers.parquet'}') WHERE id = '00059791') AS filer_flag,
            (SELECT COUNT(*) FROM read_parquet('{DATA_DIR / 'contributions_2020.parquet'}') WHERE filer_id = '00059791' AND via_conduit_filer) AS conduit_rows,
            (SELECT COUNT(*) FROM read_parquet('{DATA_DIR / 'contributions_2020.parquet'}') WHERE filer_id <> '00059791' AND via_conduit_filer) AS false_positive_rows
        """
        result = subprocess.run([self.duckdb, '-json', '-c', sql], check=True, capture_output=True, text=True)
        row = json.loads(result.stdout)[0]
        self.assertTrue(row['filer_flag'])
        self.assertGreater(row['conduit_rows'], 0)
        self.assertEqual(row['false_positive_rows'], 0)


if __name__ == "__main__":
    unittest.main()
