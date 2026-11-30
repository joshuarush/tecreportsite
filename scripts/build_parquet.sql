-- Armadollar TEC schema v2 build.
-- Run from a staging directory containing csv_source/ and data/ directories.
-- The refresh runner sets memory_limit, temp_directory, and
-- preserve_insertion_order before reading this file.

CREATE OR REPLACE TEMP TABLE conduit_filers AS
SELECT CAST(filer_id AS VARCHAR) AS filer_id
FROM read_json_auto('conduits.json');

-- The TEC contribution layout has no contributor street-address lines. It
-- provides city/state/country/postal fields, which are retained below. Do not
-- add invented contributor address lines to this table.

-- === FILERS: one deterministic registration row per filer id ===
COPY (
  WITH raw AS (
    SELECT *, ROW_NUMBER() OVER () AS source_row
    FROM read_csv_auto('csv_source/filers.csv', header=true, all_varchar=true)
  ), ranked AS (
    SELECT
      NULLIF(TRIM(filerIdent), '') AS id,
      NULLIF(TRIM(filerName), '') AS name,
      NULLIF(TRIM(filerTypeCd), '') AS type,
      NULL::VARCHAR AS party,
      NULLIF(TRIM(ctaSeekOfficeCd), '') AS office_sought,
      NULLIF(TRIM(ctaSeekOfficeDistrict), '') AS district_sought,
      NULLIF(TRIM(filerHoldOfficeCd), '') AS office_held,
      NULLIF(TRIM(filerHoldOfficeDistrict), '') AS district_held,
      NULLIF(TRIM(filerStreetAddr1), '') AS street_addr1,
      NULLIF(TRIM(filerStreetAddr2), '') AS street_addr2,
      NULLIF(TRIM(filerStreetCity), '') AS city,
      NULLIF(TRIM(filerStreetStateCd), '') AS state,
      NULLIF(TRIM(filerStreetCountyCd), '') AS county,
      NULLIF(TRIM(filerStreetCountryCd), '') AS country,
      NULLIF(TRIM(filerStreetPostalCode), '') AS postal_code,
      CASE WHEN regexp_matches(TRIM(filerStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
        THEN SUBSTR(TRIM(filerStreetPostalCode), 1, 5) END AS zip5,
      NULLIF(TRIM(filerStreetRegion), '') AS region,
      NULLIF(TRIM(filerMailingAddr1), '') AS mailing_addr1,
      NULLIF(TRIM(filerMailingAddr2), '') AS mailing_addr2,
      NULLIF(TRIM(filerMailingCity), '') AS mailing_city,
      NULLIF(TRIM(filerMailingStateCd), '') AS mailing_state,
      NULLIF(TRIM(filerMailingCountyCd), '') AS mailing_county,
      NULLIF(TRIM(filerMailingCountryCd), '') AS mailing_country,
      NULLIF(TRIM(filerMailingPostalCode), '') AS mailing_postal_code,
      NULLIF(TRIM(filerMailingRegion), '') AS mailing_region,
      NULLIF(TRIM(filerPrimaryPhoneNumber), '') AS phone,
      NULLIF(TRIM(filerPrimaryPhoneExt), '') AS phone_ext,
      NULLIF(TRIM(filerFilerpersStatusCd), '') AS status,
      NULLIF(TRIM(committeeStatusCd), '') AS committee_status,
      NULLIF(TRIM(filerJdiCd), '') AS judicial_declaration_code,
      NULLIF(TRIM(unexpendContribFilerFlag), '') AS unexpended_contributions_flag,
      NULLIF(TRIM(modifiedElectCycleFlag), '') AS modified_election_cycle_flag,
      NULLIF(TRIM(filerPersentTypeCd), '') AS name_type,
      NULLIF(TRIM(filerNameOrganization), '') AS name_organization,
      NULLIF(TRIM(filerNamePrefixCd), '') AS name_prefix,
      NULLIF(TRIM(filerNameFirst), '') AS name_first,
      NULLIF(TRIM(filerNameLast), '') AS name_last,
      NULLIF(TRIM(filerNameSuffixCd), '') AS name_suffix,
      NULLIF(TRIM(filerNameShort), '') AS name_short,
      NULLIF(TRIM(treasPersentTypeCd), '') AS treasurer_type,
      NULLIF(TRIM(treasNameOrganization), '') AS treasurer_name_organization,
      NULLIF(TRIM(treasNamePrefixCd), '') AS treasurer_name_prefix,
      NULLIF(TRIM(treasNameFirst), '') AS treasurer_name_first,
      NULLIF(TRIM(treasNameLast), '') AS treasurer_name_last,
      NULLIF(TRIM(treasNameSuffixCd), '') AS treasurer_name_suffix,
      NULLIF(TRIM(treasNameShort), '') AS treasurer_name_short,
      NULLIF(TRIM(treasFilerpersStatusCd), '') AS treasurer_status,
      TRY_CAST(NULLIF(TRIM(treasEffStartDt), '') AS INTEGER) AS treasurer_effective_start,
      TRY_CAST(NULLIF(TRIM(treasEffStopDt), '') AS INTEGER) AS treasurer_effective_stop,
      NULLIF(TRIM(treasPrimaryPhoneNumber), '') AS treasurer_phone,
      NULLIF(TRIM(treasPrimaryPhoneExt), '') AS treasurer_phone_ext,
      NULLIF(TRIM(contestSeekOfficeCd), '') AS contest_office_sought,
      NULLIF(TRIM(contestSeekOfficeDistrict), '') AS contest_district_sought,
      NULLIF(TRIM(filerHoldOfficePlace), '') AS office_held_place,
      NULLIF(TRIM(filerHoldOfficeDescr), '') AS office_held_description,
      NULLIF(TRIM(ctaSeekOfficePlace), '') AS office_sought_place,
      NULLIF(TRIM(ctaSeekOfficeDescr), '') AS office_sought_description,
      NULLIF(TRIM(filerEffStartDt), '') AS effective_start,
      NULLIF(TRIM(filerEffStopDt), '') AS effective_stop,
      EXISTS (SELECT 1 FROM conduit_filers c WHERE c.filer_id = NULLIF(TRIM(filerIdent), '')) AS is_conduit,
      ROW_NUMBER() OVER (
        PARTITION BY NULLIF(TRIM(filerIdent), '')
        ORDER BY TRY_CAST(NULLIF(TRIM(filerEffStartDt), '') AS INTEGER) DESC NULLS LAST,
                 source_row DESC
      ) AS rn
    FROM raw
  )
  SELECT * EXCLUDE (rn) FROM ranked WHERE rn = 1 AND id IS NOT NULL
  ORDER BY id
) TO 'data/filers.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === CONTRIBUTIONS CORE (2020+, active regular reports only) ===
COPY (
  SELECT
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    NULLIF(TRIM(formTypeCd), '') AS form_type,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule_type,
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(filerName), '') AS filer_name,
    NULLIF(TRIM(contributionInfoId), '')::BIGINT AS contribution_id,
    TRY_CAST(NULLIF(TRIM(contributionDt), '') AS INTEGER) AS date,
    TRY_CAST(NULLIF(TRIM(receivedDt), '') AS INTEGER) AS received_date,
    TRY_CAST(NULLIF(TRIM(contributionAmount), '') AS DOUBLE) AS amount,
    NULLIF(TRIM(contributionDescr), '') AS description,
    NULLIF(TRIM(itemizeFlag), '') AS itemized_flag,
    NULLIF(TRIM(travelFlag), '') AS travel_flag,
    NULLIF(TRIM(contributorPersentTypeCd), '') AS contributor_type,
    NULLIF(TRIM(contributorNameOrganization), '') AS contributor_name_organization,
    NULLIF(TRIM(contributorNamePrefixCd), '') AS contributor_name_prefix,
    NULLIF(TRIM(contributorNameFirst), '') AS contributor_name_first,
    NULL::VARCHAR AS contributor_name_middle,
    NULLIF(TRIM(contributorNameLast), '') AS contributor_name_last,
    NULLIF(TRIM(contributorNameSuffixCd), '') AS contributor_name_suffix,
    NULLIF(TRIM(contributorNameShort), '') AS contributor_name_short,
    CASE WHEN UPPER(TRIM(contributorPersentTypeCd)) = 'ENTITY'
      THEN NULLIF(TRIM(contributorNameOrganization), '')
      ELSE NULLIF(CONCAT_WS(' ', NULLIF(TRIM(contributorNamePrefixCd), ''),
        NULLIF(TRIM(contributorNameFirst), ''), NULLIF(TRIM(contributorNameLast), ''),
        NULLIF(TRIM(contributorNameSuffixCd), '')), '')
    END AS contributor_name,
    NULLIF(TRIM(contributorStreetCity), '') AS contributor_city,
    NULLIF(TRIM(contributorStreetStateCd), '') AS contributor_state,
    NULLIF(TRIM(contributorStreetCountyCd), '') AS contributor_county,
    NULLIF(TRIM(contributorStreetCountryCd), '') AS contributor_country,
    NULLIF(TRIM(contributorStreetPostalCode), '') AS contributor_postal_code,
    CASE WHEN regexp_matches(TRIM(contributorStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(contributorStreetPostalCode), 1, 5) END AS contributor_zip5,
    CASE WHEN regexp_matches(TRIM(contributorStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(contributorStreetPostalCode), 1, 5) END AS contributor_zip,
    NULLIF(TRIM(contributorStreetRegion), '') AS contributor_region,
    NULLIF(TRIM(contributorEmployer), '') AS contributor_employer,
    NULLIF(TRIM(contributorOccupation), '') AS contributor_occupation,
    NULLIF(TRIM(contributorJobTitle), '') AS contributor_job_title,
    NULLIF(TRIM(contributorPacFein), '') AS contributor_pac_fein,
    NULLIF(TRIM(contributorOosPacFlag), '') AS contributor_oos_pac_flag,
    NULLIF(TRIM(contributorLawFirmName), '') AS contributor_law_firm_name,
    NULLIF(TRIM(contributorSpouseLawFirmName), '') AS contributor_spouse_law_firm_name,
    NULLIF(TRIM(contributorParent1LawFirmName), '') AS contributor_parent1_law_firm_name,
    NULLIF(TRIM(contributorParent2LawFirmName), '') AS contributor_parent2_law_firm_name,
    UPPER(TRIM(schedFormTypeCd)) IN ('A2', 'AS2', 'C2', 'C4') AS in_kind,
    NULLIF(TRIM(schedFormTypeCd), '') AS contribution_type,
    CASE WHEN UPPER(TRIM(schedFormTypeCd)) IN ('A2', 'AS2', 'C2', 'C4')
      THEN NULLIF(TRIM(contributionDescr), '') END AS in_kind_description,
    EXISTS (SELECT 1 FROM conduit_filers c WHERE c.filer_id = NULLIF(TRIM(filerIdent), '')) AS via_conduit_filer
  FROM read_csv_auto('csv_source/contribs_*.csv', header=true, all_varchar=true, union_by_name=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
    AND TRY_CAST(NULLIF(TRIM(contributionAmount), '') AS DOUBLE) <> 0
    AND TRY_CAST(NULLIF(TRIM(contributionDt), '') AS INTEGER) >= 20200101
  ORDER BY filer_id, date
) TO 'data/contributions_2020.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === PRE-2020 CONTRIBUTIONS (same schema as the core table) ===
COPY (
  SELECT
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    NULLIF(TRIM(formTypeCd), '') AS form_type,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule_type,
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(filerName), '') AS filer_name,
    NULLIF(TRIM(contributionInfoId), '')::BIGINT AS contribution_id,
    TRY_CAST(NULLIF(TRIM(contributionDt), '') AS INTEGER) AS date,
    TRY_CAST(NULLIF(TRIM(receivedDt), '') AS INTEGER) AS received_date,
    TRY_CAST(NULLIF(TRIM(contributionAmount), '') AS DOUBLE) AS amount,
    NULLIF(TRIM(contributionDescr), '') AS description,
    NULLIF(TRIM(itemizeFlag), '') AS itemized_flag,
    NULLIF(TRIM(travelFlag), '') AS travel_flag,
    NULLIF(TRIM(contributorPersentTypeCd), '') AS contributor_type,
    NULLIF(TRIM(contributorNameOrganization), '') AS contributor_name_organization,
    NULLIF(TRIM(contributorNamePrefixCd), '') AS contributor_name_prefix,
    NULLIF(TRIM(contributorNameFirst), '') AS contributor_name_first,
    NULL::VARCHAR AS contributor_name_middle,
    NULLIF(TRIM(contributorNameLast), '') AS contributor_name_last,
    NULLIF(TRIM(contributorNameSuffixCd), '') AS contributor_name_suffix,
    NULLIF(TRIM(contributorNameShort), '') AS contributor_name_short,
    CASE WHEN UPPER(TRIM(contributorPersentTypeCd)) = 'ENTITY'
      THEN NULLIF(TRIM(contributorNameOrganization), '')
      ELSE NULLIF(CONCAT_WS(' ', NULLIF(TRIM(contributorNamePrefixCd), ''),
        NULLIF(TRIM(contributorNameFirst), ''), NULLIF(TRIM(contributorNameLast), ''),
        NULLIF(TRIM(contributorNameSuffixCd), '')), '')
    END AS contributor_name,
    NULLIF(TRIM(contributorStreetCity), '') AS contributor_city,
    NULLIF(TRIM(contributorStreetStateCd), '') AS contributor_state,
    NULLIF(TRIM(contributorStreetCountyCd), '') AS contributor_county,
    NULLIF(TRIM(contributorStreetCountryCd), '') AS contributor_country,
    NULLIF(TRIM(contributorStreetPostalCode), '') AS contributor_postal_code,
    CASE WHEN regexp_matches(TRIM(contributorStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(contributorStreetPostalCode), 1, 5) END AS contributor_zip5,
    CASE WHEN regexp_matches(TRIM(contributorStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(contributorStreetPostalCode), 1, 5) END AS contributor_zip,
    NULLIF(TRIM(contributorStreetRegion), '') AS contributor_region,
    NULLIF(TRIM(contributorEmployer), '') AS contributor_employer,
    NULLIF(TRIM(contributorOccupation), '') AS contributor_occupation,
    NULLIF(TRIM(contributorJobTitle), '') AS contributor_job_title,
    NULLIF(TRIM(contributorPacFein), '') AS contributor_pac_fein,
    NULLIF(TRIM(contributorOosPacFlag), '') AS contributor_oos_pac_flag,
    NULLIF(TRIM(contributorLawFirmName), '') AS contributor_law_firm_name,
    NULLIF(TRIM(contributorSpouseLawFirmName), '') AS contributor_spouse_law_firm_name,
    NULLIF(TRIM(contributorParent1LawFirmName), '') AS contributor_parent1_law_firm_name,
    NULLIF(TRIM(contributorParent2LawFirmName), '') AS contributor_parent2_law_firm_name,
    UPPER(TRIM(schedFormTypeCd)) IN ('A2', 'AS2', 'C2', 'C4') AS in_kind,
    NULLIF(TRIM(schedFormTypeCd), '') AS contribution_type,
    CASE WHEN UPPER(TRIM(schedFormTypeCd)) IN ('A2', 'AS2', 'C2', 'C4')
      THEN NULLIF(TRIM(contributionDescr), '') END AS in_kind_description,
    EXISTS (SELECT 1 FROM conduit_filers c WHERE c.filer_id = NULLIF(TRIM(filerIdent), '')) AS via_conduit_filer
  FROM read_csv_auto('csv_source/contribs_*.csv', header=true, all_varchar=true, union_by_name=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
    AND TRY_CAST(NULLIF(TRIM(contributionAmount), '') AS DOUBLE) <> 0
    AND TRY_CAST(NULLIF(TRIM(contributionDt), '') AS INTEGER) < 20200101
  ORDER BY filer_id, date
) TO 'data/pre2020_contributions.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === EXPENDITURES CORE (active regular reports only) ===
COPY (
  SELECT
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    NULLIF(TRIM(formTypeCd), '') AS form_type,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule,
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(filerName), '') AS filer_name,
    NULLIF(TRIM(expendInfoId), '')::BIGINT AS expenditure_id,
    TRY_CAST(NULLIF(TRIM(expendDt), '') AS INTEGER) AS date,
    TRY_CAST(NULLIF(TRIM(receivedDt), '') AS INTEGER) AS received_date,
    TRY_CAST(NULLIF(TRIM(expendAmount), '') AS DOUBLE) AS amount,
    NULLIF(TRIM(expendDescr), '') AS description,
    NULLIF(TRIM(expendCatCd), '') AS category_code,
    NULLIF(TRIM(expendCatDescr), '') AS category,
    NULLIF(TRIM(itemizeFlag), '') AS itemized_flag,
    NULLIF(TRIM(travelFlag), '') AS travel_flag,
    NULLIF(TRIM(politicalExpendCd), '') AS political_expenditure_flag,
    NULLIF(TRIM(reimburseIntendedFlag), '') AS reimbursement_intended_flag,
    NULLIF(TRIM(srcCorpContribFlag), '') AS source_corporate_funds_flag,
    NULLIF(TRIM(capitalLivingexpFlag), '') AS capital_living_expense_flag,
    NULLIF(TRIM(payeePersentTypeCd), '') AS payee_type,
    NULLIF(TRIM(payeeNameOrganization), '') AS payee_name_organization,
    NULLIF(TRIM(payeeNamePrefixCd), '') AS payee_name_prefix,
    NULLIF(TRIM(payeeNameFirst), '') AS payee_name_first,
    NULL::VARCHAR AS payee_name_middle,
    NULLIF(TRIM(payeeNameLast), '') AS payee_name_last,
    NULLIF(TRIM(payeeNameSuffixCd), '') AS payee_name_suffix,
    NULLIF(TRIM(payeeNameShort), '') AS payee_name_short,
    CASE WHEN UPPER(TRIM(payeePersentTypeCd)) = 'ENTITY'
      THEN NULLIF(TRIM(payeeNameOrganization), '')
      ELSE NULLIF(CONCAT_WS(' ', NULLIF(TRIM(payeeNamePrefixCd), ''),
        NULLIF(TRIM(payeeNameFirst), ''), NULLIF(TRIM(payeeNameLast), ''),
        NULLIF(TRIM(payeeNameSuffixCd), '')), '')
    END AS payee_name,
    NULLIF(TRIM(payeeStreetCity), '') AS payee_city,
    NULLIF(TRIM(payeeStreetStateCd), '') AS payee_state,
    NULLIF(TRIM(payeeStreetCountyCd), '') AS payee_county,
    NULLIF(TRIM(payeeStreetCountryCd), '') AS payee_country,
    NULLIF(TRIM(payeeStreetPostalCode), '') AS payee_postal_code,
    CASE WHEN regexp_matches(TRIM(payeeStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(payeeStreetPostalCode), 1, 5) END AS payee_zip5,
    CASE WHEN regexp_matches(TRIM(payeeStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(payeeStreetPostalCode), 1, 5) END AS payee_zip,
    NULLIF(TRIM(payeeStreetRegion), '') AS payee_region,
    NULLIF(TRIM(creditCardIssuer), '') AS credit_card_issuer,
    TRY_CAST(NULLIF(TRIM(repaymentDt), '') AS INTEGER) AS repayment_date,
    NULLIF(TRIM(schedFormTypeCd), '') AS expenditure_type,
    NULLIF(TRIM(reimburseIntendedFlag), '') AS reimbursement_expected
  FROM read_csv_auto('csv_source/expend_*.csv', header=true, all_varchar=true, union_by_name=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
    AND TRY_CAST(NULLIF(TRIM(expendAmount), '') AS DOUBLE) <> 0
  ORDER BY filer_id, date
) TO 'data/expenditures.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === PAYEE ADDRESS SIDECAR (same active/nonzero rows as expenditures) ===
COPY (
  SELECT
    NULLIF(TRIM(expendInfoId), '')::BIGINT AS expenditure_id,
    NULLIF(TRIM(payeeStreetAddr1), '') AS payee_street_1,
    NULLIF(TRIM(payeeStreetAddr2), '') AS payee_street_2,
    NULLIF(TRIM(payeeStreetCity), '') AS payee_city,
    NULLIF(TRIM(payeeStreetStateCd), '') AS payee_state,
    NULLIF(TRIM(payeeStreetPostalCode), '') AS payee_postal_code
  FROM read_csv_auto('csv_source/expend_*.csv', header=true, all_varchar=true, union_by_name=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
    AND TRY_CAST(NULLIF(TRIM(expendAmount), '') AS DOUBLE) <> 0
  ORDER BY expenditure_id
) TO 'data/expenditure_addresses.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === LOANS (active reports only) ===
COPY (
  SELECT
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    NULLIF(TRIM(formTypeCd), '') AS form_type,
    NULLIF(TRIM(schedFormTypeCd), '') AS schedule,
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(filerName), '') AS filer_name,
    NULLIF(TRIM(loanInfoId), '')::BIGINT AS loan_id,
    TRY_CAST(NULLIF(TRIM(loanDt), '') AS INTEGER) AS date,
    TRY_CAST(NULLIF(TRIM(loanAmount), '') AS DOUBLE) AS amount,
    NULLIF(TRIM(loanDescr), '') AS description,
    TRY_CAST(NULLIF(TRIM(interestRate), '') AS DOUBLE) AS interest_rate,
    TRY_CAST(NULLIF(TRIM(maturityDt), '') AS INTEGER) AS maturity_date,
    NULLIF(TRIM(collateralFlag), '') AS collateral_flag,
    NULLIF(TRIM(collateralDescr), '') AS collateral_description,
    NULLIF(TRIM(loanStatusCd), '') AS loan_status,
    NULLIF(TRIM(paymentMadeFlag), '') AS payment_made_flag,
    TRY_CAST(NULLIF(TRIM(paymentAmount), '') AS DOUBLE) AS payment_amount,
    NULLIF(TRIM(paymentSource), '') AS payment_source,
    NULLIF(TRIM(loanGuaranteedFlag), '') AS guaranteed_flag,
    NULLIF(TRIM(financialInstitutionFlag), '') AS financial_institution_flag,
    TRY_CAST(NULLIF(TRIM(loanGuaranteeAmount), '') AS DOUBLE) AS guarantee_amount,
    NULLIF(TRIM(lenderPersentTypeCd), '') AS lender_type,
    NULLIF(TRIM(lenderNameOrganization), '') AS lender_name_organization,
    NULLIF(TRIM(lenderNamePrefixCd), '') AS lender_name_prefix,
    NULLIF(TRIM(lenderNameFirst), '') AS lender_name_first,
    NULLIF(TRIM(lenderNameLast), '') AS lender_name_last,
    NULLIF(TRIM(lenderNameSuffixCd), '') AS lender_name_suffix,
    NULLIF(TRIM(lenderNameShort), '') AS lender_name_short,
    CASE WHEN UPPER(TRIM(lenderPersentTypeCd)) = 'ENTITY'
      THEN NULLIF(TRIM(lenderNameOrganization), '')
      ELSE NULLIF(CONCAT_WS(' ', NULLIF(TRIM(lenderNamePrefixCd), ''),
        NULLIF(TRIM(lenderNameFirst), ''), NULLIF(TRIM(lenderNameLast), ''),
        NULLIF(TRIM(lenderNameSuffixCd), '')), '')
    END AS lender_name,
    NULLIF(TRIM(lenderStreetCity), '') AS lender_city,
    NULLIF(TRIM(lenderStreetStateCd), '') AS lender_state,
    NULLIF(TRIM(lenderStreetCountryCd), '') AS lender_country,
    NULLIF(TRIM(lenderStreetPostalCode), '') AS lender_postal_code,
    CASE WHEN regexp_matches(TRIM(lenderStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(lenderStreetPostalCode), 1, 5) END AS lender_zip5,
    NULLIF(TRIM(lenderStreetRegion), '') AS lender_region,
    NULLIF(TRIM(lenderEmployer), '') AS lender_employer,
    NULLIF(TRIM(lenderOccupation), '') AS lender_occupation,
    NULLIF(TRIM(lenderJobTitle), '') AS lender_job_title,
    NULLIF(TRIM(lenderPacFein), '') AS lender_pac_fein,
    NULLIF(TRIM(lenderOosPacFlag), '') AS lender_oos_pac_flag,
    (CASE WHEN NULLIF(TRIM(guarantorPersentTypeCd1), '') IS NOT NULL THEN 1 ELSE 0 END
      + CASE WHEN NULLIF(TRIM(guarantorPersentTypeCd2), '') IS NOT NULL THEN 1 ELSE 0 END
      + CASE WHEN NULLIF(TRIM(guarantorPersentTypeCd3), '') IS NOT NULL THEN 1 ELSE 0 END
      + CASE WHEN NULLIF(TRIM(guarantorPersentTypeCd4), '') IS NOT NULL THEN 1 ELSE 0 END
      + CASE WHEN NULLIF(TRIM(guarantorPersentTypeCd5), '') IS NOT NULL THEN 1 ELSE 0 END) AS guarantor_count,
    (UPPER(TRIM(filerTypeCd)) IN ('COH', 'CTA')
      AND NULLIF(TRIM(lenderNameFirst), '') IS NOT NULL
      AND NULLIF(TRIM(lenderNameLast), '') IS NOT NULL
      AND CONTAINS(REGEXP_REPLACE(UPPER(TRIM(filerName)), '[^A-Z0-9]', '', 'g'),
                   REGEXP_REPLACE(UPPER(TRIM(lenderNameFirst)), '[^A-Z0-9]', '', 'g'))
      AND CONTAINS(REGEXP_REPLACE(UPPER(TRIM(filerName)), '[^A-Z0-9]', '', 'g'),
                   REGEXP_REPLACE(UPPER(TRIM(lenderNameLast)), '[^A-Z0-9]', '', 'g'))) AS is_candidate_loan
  FROM read_csv_auto('csv_source/loans.csv', header=true, all_varchar=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
  ORDER BY filer_id, date
) TO 'data/loans.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === CANDIDATE BENEFICIARY LINKS (active reports only) ===
COPY (
  SELECT
    CONCAT_WS(':', NULLIF(TRIM(expendInfoId), ''), NULLIF(TRIM(expendPersentId), '')) AS link_id,
    NULLIF(TRIM(expendInfoId), '')::BIGINT AS transaction_id,
    'expenditure'::VARCHAR AS transaction_type,
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    TRY_CAST(NULLIF(TRIM(receivedDt), '') AS INTEGER) AS received_date,
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(expendPersentId), '') AS beneficiary_filer_id,
    NULLIF(TRIM(expendPersentId), '') AS beneficiary_candidate_id,
    NULLIF(TRIM(candidatePersentTypeCd), '') AS beneficiary_type,
    NULLIF(TRIM(candidateNameOrganization), '') AS beneficiary_name_organization,
    NULLIF(TRIM(candidateNamePrefixCd), '') AS beneficiary_name_prefix,
    NULLIF(TRIM(candidateNameFirst), '') AS beneficiary_name_first,
    NULLIF(TRIM(candidateNameLast), '') AS beneficiary_name_last,
    NULLIF(TRIM(candidateNameSuffixCd), '') AS beneficiary_name_suffix,
    NULLIF(TRIM(candidateNameShort), '') AS beneficiary_name_short,
    CASE WHEN UPPER(TRIM(candidatePersentTypeCd)) = 'ENTITY'
      THEN NULLIF(TRIM(candidateNameOrganization), '')
      ELSE NULLIF(CONCAT_WS(' ', NULLIF(TRIM(candidateNamePrefixCd), ''),
        NULLIF(TRIM(candidateNameFirst), ''), NULLIF(TRIM(candidateNameLast), ''),
        NULLIF(TRIM(candidateNameSuffixCd), '')), '')
    END AS beneficiary_name,
    COALESCE(NULLIF(TRIM(candidateSeekOfficeCd), ''), NULLIF(TRIM(candidateHoldOfficeCd), '')) AS office,
    COALESCE(NULLIF(TRIM(candidateSeekOfficeDistrict), ''), NULLIF(TRIM(candidateHoldOfficeDistrict), '')) AS district,
    NULLIF(TRIM(candidateSeekOfficeCd), '') AS office_sought,
    NULLIF(TRIM(candidateSeekOfficeDistrict), '') AS district_sought,
    NULLIF(TRIM(candidateHoldOfficeCd), '') AS office_held,
    NULLIF(TRIM(candidateHoldOfficeDistrict), '') AS district_held,
    TRY_CAST(NULLIF(TRIM(expendDt), '') AS INTEGER) AS date,
    TRY_CAST(NULLIF(TRIM(expendAmount), '') AS DOUBLE) AS amount,
    NULLIF(TRIM(expendDescr), '') AS description,
    NULLIF(TRIM(expendCatCd), '') AS category_code,
    NULLIF(TRIM(expendCatDescr), '') AS category,
    NULLIF(TRIM(politicalExpendCd), '') AS political_expenditure_flag
  FROM read_csv_auto('csv_source/cand.csv', header=true, all_varchar=true) AS cand
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
    -- cand.csv also contains links from the separate special pre-election
    -- store. Those reports are intentionally outside the regular published
    -- transaction/report set because TEC says they are re-reported later.
    AND EXISTS (
      SELECT 1
      FROM read_csv_auto('csv_source/cover.csv', header=true, all_varchar=true) c
      WHERE TRIM(c.reportInfoIdent) = TRIM(cand.reportInfoIdent)
        AND COALESCE(NULLIF(TRIM(c.infoOnlyFlag), ''), 'N') <> 'Y'
    )
  ORDER BY filer_id, date
) TO 'data/candidate_links.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === ACTIVE REPORTS ===
COPY (
  SELECT
    NULLIF(TRIM(filerIdent), '') AS filer_id,
    NULLIF(TRIM(filerName), '') AS filer_name,
    NULLIF(TRIM(reportInfoIdent), '')::BIGINT AS report_id,
    NULLIF(TRIM(formTypeCd), '') AS form_type,
    NULLIF(TRIM(reportTypeCd1), '') AS report_type,
    NULLIF(TRIM(reportTypeCd2), '') AS report_type_2,
    NULLIF(TRIM(reportTypeCd3), '') AS report_type_3,
    NULLIF(TRIM(reportTypeCd4), '') AS report_type_4,
    NULLIF(TRIM(reportTypeCd5), '') AS report_type_5,
    NULLIF(TRIM(reportTypeCd6), '') AS report_type_6,
    NULLIF(TRIM(reportTypeCd7), '') AS report_type_7,
    NULLIF(TRIM(reportTypeCd8), '') AS report_type_8,
    NULLIF(TRIM(reportTypeCd9), '') AS report_type_9,
    NULLIF(TRIM(reportTypeCd10), '') AS report_type_10,
    NULLIF(TRIM(sourceCategoryCd), '') AS source_category,
    TRY_CAST(NULLIF(TRIM(receivedDt), '') AS INTEGER) AS received_date,
    TRY_CAST(NULLIF(TRIM(dueDt), '') AS INTEGER) AS due_date,
    TRY_CAST(NULLIF(TRIM(filedDt), '') AS INTEGER) AS filed_date,
    NULLIF(TRIM(periodStartDt), '') AS period_start,
    NULLIF(TRIM(periodEndDt), '') AS period_end,
    TRY_CAST(NULLIF(TRIM(totalContribAmount), '') AS DOUBLE) AS total_contributions,
    TRY_CAST(NULLIF(TRIM(totalExpendAmount), '') AS DOUBLE) AS total_expenditures,
    TRY_CAST(NULLIF(TRIM(loanBalanceAmount), '') AS DOUBLE) AS loan_balance,
    TRY_CAST(NULLIF(TRIM(contribsMaintainedAmount), '') AS DOUBLE) AS cash_on_hand,
    NULLIF(TRIM(noActivityFlag), '') AS no_activity_flag,
    NULLIF(TRIM(politicalPartyCd), '') AS political_party,
    NULLIF(TRIM(politicalDivisionCd), '') AS political_division,
    NULLIF(TRIM(politicalPartyCountyCd), '') AS political_party_county,
    NULLIF(TRIM(timelyCorrectionFlag), '') AS timely_correction_flag,
    NULLIF(TRIM(semiannualCheckboxFlag), '') AS semiannual_flag,
    NULLIF(TRIM(electionTypeCd), '') AS election_type,
    TRY_CAST(NULLIF(TRIM(electionDt), '') AS INTEGER) AS election_date,
    NULLIF(TRIM(filerTypeCd), '') AS filer_type,
    NULLIF(TRIM(filerNameOrganization), '') AS filer_name_organization,
    NULLIF(TRIM(filerNamePrefixCd), '') AS filer_name_prefix,
    NULLIF(TRIM(filerNameFirst), '') AS filer_name_first,
    NULLIF(TRIM(filerNameLast), '') AS filer_name_last,
    NULLIF(TRIM(filerNameSuffixCd), '') AS filer_name_suffix,
    NULLIF(TRIM(filerNameShort), '') AS filer_name_short,
    NULLIF(TRIM(filerStreetAddr1), '') AS filer_street_addr1,
    NULLIF(TRIM(filerStreetAddr2), '') AS filer_street_addr2,
    NULLIF(TRIM(filerStreetCity), '') AS filer_city,
    NULLIF(TRIM(filerStreetStateCd), '') AS filer_state,
    NULLIF(TRIM(filerStreetCountryCd), '') AS filer_country,
    NULLIF(TRIM(filerStreetPostalCode), '') AS filer_postal_code,
    CASE WHEN regexp_matches(TRIM(filerStreetPostalCode), '^[0-9]{5}([ -][0-9]{4})?$')
      THEN SUBSTR(TRIM(filerStreetPostalCode), 1, 5) END AS filer_zip5,
    NULLIF(TRIM(filerStreetRegion), '') AS filer_region
  FROM read_csv_auto('csv_source/cover.csv', header=true, all_varchar=true)
  WHERE COALESCE(NULLIF(TRIM(infoOnlyFlag), ''), 'N') <> 'Y'
  ORDER BY report_id
) TO 'data/reports.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- Keep the profile's report history narrow and sorted by filer. The full
-- report table remains available for report-detail features.
COPY (
  SELECT filer_id, report_id, form_type, period_start, period_end,
    filed_date, received_date, total_contributions, total_expenditures,
    loan_balance, cash_on_hand
  FROM read_parquet('data/reports.parquet')
  ORDER BY filer_id, period_end, filed_date, report_id
) TO 'data/reports_by_filer.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === COMPACT CONTRIBUTOR SEARCH INDEX ===
-- The transaction table keeps the original source name. This small index
-- expands the vendored Carlton Northern nickname pairs into searchable
-- aliases, while retaining source_name so the browser can fetch only the
-- matching transactions from the range-backed main parquet file.
COPY (
  WITH base AS (
    SELECT
      contributor_name AS source_name,
      UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(contributor_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS source_name_normalized,
      UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(contributor_name_last, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS source_last_name,
      contributor_zip5,
      contributor_city,
      contributor_state,
      contributor_type,
      amount,
      date
    FROM read_parquet('data/contributions_2020.parquet')
    WHERE contributor_name IS NOT NULL AND TRIM(contributor_name) <> ''
  ), groups AS (
    SELECT
      source_name,
      source_name_normalized,
      source_last_name,
      contributor_zip5,
      contributor_city,
      contributor_state,
      contributor_type,
      CASE WHEN UPPER(TRIM(contributor_type)) = 'INDIVIDUAL'
        THEN source_last_name
        ELSE REGEXP_EXTRACT(source_name_normalized, '^([^ ]+)', 1)
      END AS last_name_key,
      COUNT(*) AS gift_count,
      SUM(amount) AS total_amount,
      MIN(date) AS first_date,
      MAX(date) AS last_date
    FROM base
    GROUP BY ALL
  ), variants AS (
    SELECT g.*, g.source_name_normalized AS normalized_name, FALSE AS is_alias
    FROM groups g
    UNION
    SELECT g.*, TRIM(n.name2 || SUBSTR(g.source_name_normalized, LENGTH(n.name1) + 1)) AS normalized_name, TRUE AS is_alias
    FROM groups g
    JOIN read_csv_auto('nicknames.csv', header=true, all_varchar=true) n
      ON g.contributor_type = 'INDIVIDUAL'
      AND REGEXP_EXTRACT(LOWER(g.source_name_normalized), '^([^ ]+)', 1) = LOWER(n.name1)
  )
  SELECT
    normalized_name,
    last_name_key,
    LIST(DISTINCT source_name) AS source_names,
    CASE WHEN REGEXP_MATCHES(normalized_name, '^[^ ]+ [A-Z] [^ ]+$')
      THEN REGEXP_EXTRACT(normalized_name, '^[^ ]+ ([A-Z]) ', 1) ELSE NULL END AS middle_initial,
    contributor_zip5,
    contributor_city,
    contributor_state,
    contributor_type,
    SUM(gift_count) AS gift_count,
    SUM(total_amount) AS total_amount,
    MIN(first_date) AS first_date,
    MAX(last_date) AS last_date,
    -- TRUE only when every row behind this name is a nickname expansion.
    BOOL_AND(is_alias) AS is_alias
  FROM variants
  WHERE normalized_name <> ''
  GROUP BY ALL
  ORDER BY normalized_name, contributor_zip5, contributor_city, contributor_state
) TO 'data/contributor_index.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 8192, WRITE_BLOOM_FILTER false);

-- === SURNAME CONTRIBUTOR SEARCH INDEX ===
-- Keep the same grouped rows as contributor_index, but put the literal
-- surname key first so one-word surname searches prune row groups. The
-- source_names is omitted because the UI displays the normalized name.
COPY (
  SELECT
    last_name_key,
    normalized_name,
    middle_initial,
    contributor_zip5,
    contributor_city,
    contributor_state,
    contributor_type,
    gift_count,
    total_amount,
    first_date,
    last_date
  FROM read_parquet('data/contributor_index.parquet')
  -- Nickname expansions would list one donor several times under a surname.
  WHERE NOT is_alias
  ORDER BY last_name_key, total_amount DESC, normalized_name, contributor_zip5,
    contributor_city, contributor_state
) TO 'data/contributor_surname_index.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 8192, WRITE_BLOOM_FILTER false);

-- === COMPACT PAYEE SEARCH INDEX ===
COPY (
  SELECT
    UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(payee_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS normalized_name,
    LIST(DISTINCT payee_name) AS source_names,
    payee_zip5,
    payee_city,
    payee_state,
    payee_type,
    COUNT(*) AS gift_count,
    SUM(amount) AS total_amount,
    MIN(date) AS first_date,
    MAX(date) AS last_date
  FROM read_parquet('data/expenditures.parquet')
  WHERE payee_name IS NOT NULL AND TRIM(payee_name) <> ''
  GROUP BY normalized_name, payee_zip5, payee_city, payee_state, payee_type
  ORDER BY normalized_name, payee_zip5, payee_city, payee_state
) TO 'data/payee_index.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === CONTRIBUTOR IDENTITY LINKS ===
-- A link is emitted only for an exact normalized name match and compatible
-- non-empty city/state values. Empty locality fields are treated as unknown,
-- not as proof of identity.
COPY (
  WITH contributors AS (
    SELECT DISTINCT
      contributor_name AS source_name,
      contributor_city AS source_city,
      contributor_state AS source_state,
      UPPER(REGEXP_REPLACE(COALESCE(contributor_name, ''), '[^A-Za-z0-9]+', '', 'g')) AS normalized_name
    FROM read_parquet('data/contributions_2020.parquet')
    WHERE contributor_name IS NOT NULL AND TRIM(contributor_name) <> ''
  ), filer_names AS (
    SELECT id AS target_filer_id, name AS target_name, city AS target_city, state AS target_state,
      UPPER(REGEXP_REPLACE(COALESCE(name, ''), '[^A-Za-z0-9]+', '', 'g')) AS normalized_name
    FROM read_parquet('data/filers.parquet')
  ), payees AS (
    SELECT DISTINCT payee_name AS target_name, payee_city AS target_city, payee_state AS target_state,
      UPPER(REGEXP_REPLACE(COALESCE(payee_name, ''), '[^A-Za-z0-9]+', '', 'g')) AS normalized_name,
      CONCAT_WS('|', UPPER(REGEXP_REPLACE(COALESCE(payee_name, ''), '[^A-Za-z0-9]+', '', 'g')),
        UPPER(TRIM(COALESCE(payee_city, ''))), UPPER(TRIM(COALESCE(payee_state, '')))) AS target_payee_key
    FROM read_parquet('data/expenditures.parquet')
    WHERE payee_name IS NOT NULL AND TRIM(payee_name) <> ''
  )
  SELECT DISTINCT
    'entity_filer' AS link_type,
    c.source_name,
    c.source_city,
    c.source_state,
    f.target_name,
    f.target_city,
    f.target_state,
    f.target_filer_id,
    NULL::VARCHAR AS target_payee_key
  FROM contributors c
  JOIN filer_names f ON c.normalized_name = f.normalized_name
    AND (NULLIF(TRIM(c.source_city), '') IS NULL OR NULLIF(TRIM(f.target_city), '') IS NULL OR UPPER(TRIM(c.source_city)) = UPPER(TRIM(f.target_city)))
    AND (NULLIF(TRIM(c.source_state), '') IS NULL OR NULLIF(TRIM(f.target_state), '') IS NULL OR UPPER(TRIM(c.source_state)) = UPPER(TRIM(f.target_state)))
  WHERE c.normalized_name <> ''
  UNION ALL
  SELECT DISTINCT
    'contributor_payee' AS link_type,
    c.source_name,
    c.source_city,
    c.source_state,
    p.target_name,
    p.target_city,
    p.target_state,
    NULL::VARCHAR AS target_filer_id,
    p.target_payee_key
  FROM contributors c
  JOIN payees p ON c.normalized_name = p.normalized_name
    AND (NULLIF(TRIM(c.source_city), '') IS NULL OR NULLIF(TRIM(p.target_city), '') IS NULL OR UPPER(TRIM(c.source_city)) = UPPER(TRIM(p.target_city)))
    AND (NULLIF(TRIM(c.source_state), '') IS NULL OR NULLIF(TRIM(p.target_state), '') IS NULL OR UPPER(TRIM(c.source_state)) = UPPER(TRIM(p.target_state)))
  WHERE c.normalized_name <> ''
  ORDER BY link_type, source_name, target_name
) TO 'data/identity_links.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === ACCESS-PATTERN COPIES ===
-- These retain the transaction schema and add the same normalized key used by
-- src/lib/name-normalization.ts. Literal key/ZIP predicates let DuckDB skip
-- row groups instead of applying a function to the sorted column.
COPY (
  SELECT c.*, UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(c.contributor_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS contributor_name_key
  FROM read_parquet('data/contributions_2020.parquet') c
  ORDER BY contributor_name_key, contributor_zip5, date
) TO 'data/contributions_by_contributor.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

COPY (
  SELECT e.*, UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(e.payee_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS payee_name_key
  FROM read_parquet('data/expenditures.parquet') e
  ORDER BY payee_zip5, payee_name_key, date
) TO 'data/expenditures_by_payee.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === FILER SUMMARY ===
COPY (
  SELECT filer_id, SUBSTR(CAST(date AS VARCHAR), 1, 4) AS year,
    contributor_type, 'contributions' AS summary_kind,
    SUM(amount) AS contribution_total, COUNT(*) AS contribution_count,
    SUM(CASE WHEN in_kind THEN amount ELSE 0 END) AS in_kind_total,
    0.0::DOUBLE AS loans_total, 0.0::DOUBLE AS expenditure_total,
    0::BIGINT AS expenditure_count, MIN(date) AS first_date, MAX(date) AS last_date
  FROM read_parquet('data/contributions_2020.parquet')
  GROUP BY filer_id, year, contributor_type
  UNION ALL
  SELECT filer_id, SUBSTR(CAST(date AS VARCHAR), 1, 4), NULL, 'expenditures',
    0.0, 0, 0.0, 0.0, SUM(amount), COUNT(*), MIN(date), MAX(date)
  FROM read_parquet('data/expenditures.parquet')
  GROUP BY filer_id, SUBSTR(CAST(date AS VARCHAR), 1, 4)
  UNION ALL
  SELECT filer_id, SUBSTR(CAST(date AS VARCHAR), 1, 4), NULL, 'loans',
    0.0, 0, 0.0, SUM(amount), 0.0, 0, MIN(date), MAX(date)
  FROM read_parquet('data/loans.parquet')
  GROUP BY filer_id, SUBSTR(CAST(date AS VARCHAR), 1, 4)
  ORDER BY filer_id, year, summary_kind, contributor_type
) TO 'data/filer_summary.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);

-- === FILER TOP CONTRIBUTORS ===
COPY (
  WITH grouped AS (
    SELECT filer_id,
      UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(contributor_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS contributor_name_key,
      ANY_VALUE(contributor_name) AS contributor_name,
      SUM(amount) AS total_amount, COUNT(*) AS gift_count,
      MIN(date) AS first_date, MAX(date) AS last_date,
      BOOL_OR(via_conduit_filer) AS via_conduit_filer
    FROM read_parquet('data/contributions_2020.parquet')
    WHERE contributor_name IS NOT NULL AND TRIM(contributor_name) <> ''
    GROUP BY filer_id, contributor_name_key
  ), ranked AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY filer_id ORDER BY total_amount DESC, gift_count DESC, contributor_name_key) AS rank
    FROM grouped
  )
  SELECT filer_id, rank, contributor_name_key, contributor_name, total_amount, gift_count,
    first_date, last_date, via_conduit_filer
  FROM ranked WHERE rank <= 10
  ORDER BY filer_id, rank
) TO 'data/filer_top_contributors.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768, WRITE_BLOOM_FILTER false);
