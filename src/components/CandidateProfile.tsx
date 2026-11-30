import { useState, useEffect, useCallback, useRef } from 'react';
import TopDonorsChart from './TopDonorsChart';
import ReportTimeline from './ReportTimeline';
import DataTable, { exportToCSV, type SortState, type Column } from './DataTable';
import DatabaseLoader from './DatabaseLoader';
import {
  getFilerById,
  getLatestReport,
  getTopDonorsFiltered,
  getReportTimeline,
  getFilerStatsFiltered,
  getContributionsForFilerFull,
  getExpendituresForFilerFull,
  getLedgerForFilerFull,
  getLoansForFiler,
  getCandidateLinksForFiler,
  getExpenditureAddress,
  formatCurrency,
  formatDateInt,
} from '../lib/search';
import { CONTRIBUTION_COLUMNS, EXPENDITURE_COLUMNS, LEDGER_COLUMNS } from '../lib/transaction-columns';
import { getPartyTag, type PartyTag } from '../lib/party-tags';
import type { Filer, Contribution, Expenditure, LedgerTransaction, LatestReport, ReportTimelinePoint, SortParams, Loan, CandidateLink, ExpenditureAddress } from '../lib/search';

interface CandidateProfileProps {
  filerId: string;
}

interface TopDonor {
  name: string;
  total: number;
  count: number;
}

type DatePreset = 'all' | 'custom' | string;
type TransactionTab = 'contributions' | 'expenditures' | 'ledger';

const PARTY_LABELS: Record<string, string> = {
  DEMOCRAT: 'Democrat',
  REPUBLICAN: 'Republican',
  LIBERTARIAN: 'Libertarian',
  GREEN: 'Green',
  INDEPENDENT: 'Independent',
};

function partyLabel(party: string): string {
  return PARTY_LABELS[party] || 'Untagged';
}

function ExpenditureDetails({ expenditureId }: { expenditureId: string }) {
  const [address, setAddress] = useState<ExpenditureAddress | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    getExpenditureAddress(expenditureId).then(setAddress).finally(() => setLoading(false));
  }, [expenditureId]);
  if (loading) return <span className="text-sm text-slate-500">Loading payee address…</span>;
  if (!address || (!address.payee_street_1 && !address.payee_city && !address.payee_postal_code)) return <span className="text-sm text-slate-500">No payee address reported.</span>;
  return <div className="text-sm text-slate-700"><strong>Payee address:</strong> {[address.payee_street_1, address.payee_street_2, [address.payee_city, address.payee_state, address.payee_postal_code].filter(Boolean).join(', ')].filter(Boolean).map((line, index) => <div key={index}>{line}</div>)}</div>;
}

export default function CandidateProfile({ filerId }: CandidateProfileProps) {
  const [filer, setFiler] = useState<Filer | null>(null);
  const [latestReport, setLatestReport] = useState<LatestReport | null>(null);
  const [topDonors, setTopDonors] = useState<TopDonor[]>([]);
  const [reportTimeline, setReportTimeline] = useState<ReportTimelinePoint[]>([]);
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [expenditures, setExpenditures] = useState<Expenditure[]>([]);
  const [ledger, setLedger] = useState<LedgerTransaction[]>([]);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [candidateLinks, setCandidateLinks] = useState<CandidateLink[]>([]);
  const [contributionsTotal, setContributionsTotal] = useState(0);
  const [expendituresTotal, setExpendituresTotal] = useState(0);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [contribLoading, setContribLoading] = useState(false);
  const [expendLoading, setExpendLoading] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [transactionsLoaded, setTransactionsLoaded] = useState(false);
  const [relatedRecordsLoaded, setRelatedRecordsLoaded] = useState(false);
  const [reportHistoryLoaded, setReportHistoryLoaded] = useState(false);

  // Stats from itemized data
  const [totalContributions, setTotalContributions] = useState(0);
  const [totalExpended, setTotalExpended] = useState(0);
  const [contributionCount, setContributionCount] = useState(0);
  const [expenditureCount, setExpenditureCount] = useState(0);
  const [dataDateRange, setDataDateRange] = useState<{ earliest: number | null; latest: number | null }>({
    earliest: null,
    latest: null,
  });

  // Date filtering
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customDateFrom, setCustomDateFrom] = useState('');
  const [customDateTo, setCustomDateTo] = useState('');
  const [filterLoading, setFilterLoading] = useState(false);
  const [filtersApplied, setFiltersApplied] = useState(false);
  const readyMarked = useRef(false);

  const [activeTransactionTab, setActiveTransactionTab] = useState<TransactionTab>('contributions');
  const [contributionSortState, setContributionSortState] = useState<SortState | null>(null);
  const [expenditureSortState, setExpenditureSortState] = useState<SortState | null>(null);
  const [ledgerSortState, setLedgerSortState] = useState<SortState | null>(null);

  // Party tagging
  const [partyTag, setPartyTag] = useState<PartyTag | null>(null);

  const getDateRange = useCallback((preset: DatePreset = datePreset): { from?: string; to?: string } => {
    if (/^\d{4}$/.test(preset)) {
      return { from: `${preset}-01-01`, to: `${preset}-12-31` };
    }
    switch (preset) {
      case 'custom':
        return {
          from: customDateFrom || undefined,
          to: customDateTo || undefined,
        };
      default:
        return {};
    }
  }, [datePreset, customDateFrom, customDateTo]);

  const latestYear = dataDateRange.latest ? Math.floor(dataDateRange.latest / 10000) : new Date().getFullYear();
  const yearPresets = Array.from({ length: 4 }, (_, index) => String(latestYear - index));

  // Load filer info and latest report (doesn't change with date filter)
  useEffect(() => {
    async function loadFiler() {
      setLoading(true);
      try {
        const [profileData, tag] = await Promise.all([
          getFilerById(filerId),
          getPartyTag(filerId),
        ]);
        if (profileData) {
          setFiler(profileData.filer);
        }
        setPartyTag(tag);
      } catch (error) {
        console.error('Error loading filer:', error);
      } finally {
        setLoading(false);
      }
    }
    loadFiler();
  }, [filerId]);

  const loadReportHistory = useCallback(async () => {
    try {
      const [report, timeline] = await Promise.all([
        getLatestReport(filerId),
        getReportTimeline(filerId),
      ]);
      setLatestReport(report);
      setReportTimeline(timeline);
      setReportHistoryLoaded(true);
    } catch (error) {
      console.error('Error loading report history:', error);
    }
  }, [filerId]);

  // Get the display party (official or user-tagged)
  const displayParty = filer?.party || partyTag?.party;
  const isUserTagged = !filer?.party && !!partyTag;

  const loadTransactions = useCallback(async () => {
    if (!filer) return;
    setFilterLoading(true);
    try {
      const { from, to } = getDateRange();
      const [contribResult, expendResult, ledgerResult] = await Promise.all([
        getContributionsForFilerFull(filerId, contributionSortState as SortParams | undefined, from, to),
        getExpendituresForFilerFull(filerId, expenditureSortState as SortParams | undefined, from, to),
        getLedgerForFilerFull(filerId, ledgerSortState as SortParams | undefined, from, to),
      ]);
      setContributions(contribResult.data);
      setContributionsTotal(contribResult.totalCount);
      setExpenditures(expendResult.data);
      setExpendituresTotal(expendResult.totalCount);
      setLedger(ledgerResult.data);
      setLedgerTotal(ledgerResult.totalCount);
      setTransactionsLoaded(true);
    } catch (error) {
      console.error('Error loading itemized transactions:', error);
    } finally {
      setFilterLoading(false);
    }
  }, [filer, filerId, getDateRange, contributionSortState, expenditureSortState, ledgerSortState]);

  const loadRelatedRecords = useCallback(async () => {
    try {
      const [filerLoans, links] = await Promise.all([
        getLoansForFiler(filerId),
        getCandidateLinksForFiler(filerId),
      ]);
      setLoans(filerLoans);
      setCandidateLinks(links);
      setRelatedRecordsLoaded(true);
    } catch (error) {
      console.error('Error loading related records:', error);
    }
  }, [filerId]);

  // Load profile summaries first; itemized transaction files are loaded on demand.
  const applyFilters = useCallback(async (presetOverride?: DatePreset) => {
    if (!filer) return;

    setFilterLoading(true);

    try {
      const { from, to } = getDateRange(presetOverride);

      const [stats, donors] = await Promise.all([
        getFilerStatsFiltered(filerId, from, to),
        getTopDonorsFiltered(filerId, 10, from, to, Boolean(filer.is_conduit)),
      ]);

      setTotalContributions(stats.totalContributions);
      setTotalExpended(stats.totalExpended);
      setContributionCount(stats.contributionCount);
      setExpenditureCount(stats.expenditureCount);
      setDataDateRange(stats.dateRange);
      setTopDonors(donors);
      setFiltersApplied(true);
      if (transactionsLoaded) await loadTransactions();
    } catch (error) {
      console.error('Error applying filters:', error);
    } finally {
      setFilterLoading(false);
    }
  }, [filer, filerId, getDateRange, transactionsLoaded, loadTransactions]);

  const handlePresetChange = useCallback((preset: DatePreset) => {
    setDatePreset(preset);
    if (preset !== 'custom') void applyFilters(preset);
  }, [applyFilters]);

  // Load initial data when filer is loaded (with default "all" filter)
  useEffect(() => {
    if (filer && !filtersApplied) {
      applyFilters();
    }
  }, [filer, filtersApplied, applyFilters]);

  useEffect(() => {
    if (!readyMarked.current && filer && filtersApplied) {
      performance.mark('armadollar:ready');
      console.info('armadollar:ready');
      readyMarked.current = true;
    }
  }, [filer, filtersApplied]);

  // Re-query active profile tables when their sort changes
  useEffect(() => {
    if (!filer || !filtersApplied || !transactionsLoaded) return;

    async function reloadContributions() {
      setContribLoading(true);
      try {
        const { from, to } = getDateRange();
        const result = await getContributionsForFilerFull(
          filerId,
          contributionSortState as SortParams | undefined,
          from,
          to
        );
        setContributions(result.data);
        setContributionsTotal(result.totalCount);
      } catch (error) {
        console.error('Error reloading contributions:', error);
      } finally {
        setContribLoading(false);
      }
    }
    reloadContributions();
  }, [contributionSortState]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!filer || !filtersApplied || !transactionsLoaded) return;

    async function reloadExpenditures() {
      setExpendLoading(true);
      try {
        const { from, to } = getDateRange();
        const result = await getExpendituresForFilerFull(
          filerId,
          expenditureSortState as SortParams | undefined,
          from,
          to
        );
        setExpenditures(result.data);
        setExpendituresTotal(result.totalCount);
      } catch (error) {
        console.error('Error reloading expenditures:', error);
      } finally {
        setExpendLoading(false);
      }
    }
    reloadExpenditures();
  }, [expenditureSortState]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!filer || !filtersApplied || !transactionsLoaded) return;

    async function reloadLedger() {
      setLedgerLoading(true);
      try {
        const { from, to } = getDateRange();
        const result = await getLedgerForFilerFull(
          filerId,
          ledgerSortState as SortParams | undefined,
          from,
          to
        );
        setLedger(result.data);
        setLedgerTotal(result.totalCount);
      } catch (error) {
        console.error('Error reloading ledger:', error);
      } finally {
        setLedgerLoading(false);
      }
    }
    reloadLedger();
  }, [ledgerSortState]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSort = useCallback((sort: SortState) => {
    if (activeTransactionTab === 'expenditures') {
      setExpenditureSortState(sort);
    } else if (activeTransactionTab === 'ledger') {
      setLedgerSortState(sort);
    } else {
      setContributionSortState(sort);
    }
  }, [activeTransactionTab]);

  const handleExportCSV = useCallback(() => {
    const date = new Date().toISOString().split('T')[0];
    if (activeTransactionTab === 'expenditures') {
      exportToCSV(expenditures, EXPENDITURE_COLUMNS, `tec-expenditures-${filerId}-${date}.csv`);
    } else if (activeTransactionTab === 'ledger') {
      exportToCSV(ledger, LEDGER_COLUMNS, `tec-ledger-${filerId}-${date}.csv`);
    } else {
      exportToCSV(contributions, CONTRIBUTION_COLUMNS, `tec-contributions-${filerId}-${date}.csv`);
    }
  }, [activeTransactionTab, contributions, expenditures, ledger, filerId]);

  // Format date range for display
  const getDateRangeLabel = () => {
    if (dataDateRange.earliest && dataDateRange.latest) {
      const from = formatDateInt(dataDateRange.earliest);
      const to = formatDateInt(dataDateRange.latest);
      return `${from} - ${to}`;
    }
    return 'Since 2020';
  };

  const activeColumns: Column<any>[] = (
    activeTransactionTab === 'expenditures'
      ? EXPENDITURE_COLUMNS
      : activeTransactionTab === 'ledger'
        ? LEDGER_COLUMNS
        : CONTRIBUTION_COLUMNS
  ).map(col =>
    // Every row on a profile names this filer, so drop that column on phones
    col.key === 'filer_name' ? { ...col, hidden: 'mobile' as const } : col
  ) as Column<any>[];
  const activeRows =
    activeTransactionTab === 'expenditures'
      ? expenditures
      : activeTransactionTab === 'ledger'
        ? ledger
        : contributions;
  const activeLoading =
    activeTransactionTab === 'expenditures'
      ? expendLoading
      : activeTransactionTab === 'ledger'
        ? ledgerLoading
        : contribLoading;
  const activeSortState =
    activeTransactionTab === 'expenditures'
      ? expenditureSortState
      : activeTransactionTab === 'ledger'
        ? ledgerSortState
        : contributionSortState;
  const activeTotal =
    activeTransactionTab === 'expenditures'
      ? expendituresTotal
      : activeTransactionTab === 'ledger'
        ? ledgerTotal
        : contributionsTotal;
  const activeEmptyMessage =
    activeTransactionTab === 'expenditures'
      ? 'No expenditures found for this candidate.'
      : activeTransactionTab === 'ledger'
        ? 'No transaction activity found for this candidate.'
        : 'No contributions found for this candidate.';

  const transactionTabs: { key: TransactionTab; label: string }[] = [
    { key: 'contributions', label: 'Contributions' },
    { key: 'expenditures', label: 'Expenditures' },
    { key: 'ledger', label: 'Ledger' },
  ];

  // Format report period
  const formatReportPeriod = (dateStr: string) => {
    if (!dateStr || dateStr.length !== 8) return dateStr;
    const year = dateStr.slice(0, 4);
    const month = dateStr.slice(4, 6);
    const day = dateStr.slice(6, 8);
    const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="bg-white rounded-xl border border-slate-200 p-8">
          <div className="h-8 bg-slate-200 rounded w-1/3 mb-4"></div>
          <div className="h-4 bg-slate-200 rounded w-1/4 mb-8"></div>
          <div className="grid grid-cols-3 gap-6">
            <div className="h-20 bg-slate-200 rounded"></div>
            <div className="h-20 bg-slate-200 rounded"></div>
            <div className="h-20 bg-slate-200 rounded"></div>
          </div>
        </div>
      </div>
    );
  }

  if (!filer) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <p className="text-slate-500">Candidate not found</p>
      </div>
    );
  }

  return (
    <DatabaseLoader>
      <div className="space-y-6">
        {/* Header Card */}
        <div className="bg-white rounded-xl border border-slate-200 p-6">
          {filer.id === '00059791' && <div className="mb-5 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">ActBlue Texas is identified as a conduit filer. Its receipts are shown here; statewide and contributor totals exclude these gifts by default because recipient campaigns report them again.</div>}
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-slate-900">{filer.name}</h1>
              <div className="flex flex-wrap gap-2 mt-2">
                {filer.type && (
                  <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded-full bg-slate-100 text-slate-800">
                    {filer.type}
                  </span>
                )}
                {/* Party Badge - Official or community-tagged */}
                {displayParty && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full ${
                      displayParty === 'REPUBLICAN'
                        ? 'bg-red-100 text-red-800'
                        : displayParty === 'DEMOCRAT'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-slate-100 text-slate-800'
                    }`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                    {partyLabel(displayParty)}
                    {isUserTagged && (
                      <span className="text-[10px] opacity-70" title="Tagged by community">
                        (community)
                      </span>
                    )}
                  </span>
                )}
                {filer.office_held && (
                  <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 text-green-800">
                    {filer.office_held}
                    {filer.office_district && ` - District ${filer.office_district}`}
                  </span>
                )}
              </div>
            </div>
            <div className="text-right">
              <p className="text-sm text-slate-500">Filer ID</p>
              <p className="filing-tag mt-1">{filer.id}</p>
            </div>
          </div>

          {!reportHistoryLoaded && (
            <div className="mt-6 border-t border-slate-200 pt-6">
              <p className="text-sm text-slate-600">Report history and the latest filing are available on demand.</p>
              <button type="button" onClick={() => void loadReportHistory()} className="mt-3 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">Load report history</button>
            </div>
          )}

          {/* Latest Report Summary */}
          {latestReport && (
            <div className="mt-6 pt-6 border-t border-slate-200">
              <div className="flex items-center gap-2 mb-4">
                <h3 className="text-sm font-semibold text-slate-700">Latest Report</h3>
                <span className="text-xs text-slate-500">
                  (Period: {formatReportPeriod(latestReport.periodStart)} - {formatReportPeriod(latestReport.periodEnd)})
                </span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                <div>
                  <p className="text-sm text-slate-500 mb-1">Raised (this period)</p>
                  <p className="text-xl font-semibold text-slate-900 tabular-nums">{formatCurrency(latestReport.totalContributions)}</p>
                </div>
                <div>
                  <p className="text-sm text-slate-500 mb-1">Spent (this period)</p>
                  <p className="text-xl font-semibold text-slate-900 tabular-nums">{formatCurrency(latestReport.totalExpenditures)}</p>
                </div>
                <div>
                  <p className="text-sm text-slate-500 mb-1">Cash on Hand</p>
                  {latestReport.cashOnHand != null ? (
                    <p className={`text-xl font-bold ${latestReport.cashOnHand >= 0 ? 'text-texas-blue' : 'text-red-600'}`}>
                      {formatCurrency(latestReport.cashOnHand)}
                    </p>
                  ) : (
                    <p className="text-xl font-bold text-slate-400">N/A</p>
                  )}
                </div>
                {latestReport.loanBalance != null && latestReport.loanBalance > 0 && (
                  <div>
                    <p className="text-sm text-slate-500 mb-1">Loan Balance</p>
                    <p className="text-xl font-bold text-amber-600">{formatCurrency(latestReport.loanBalance)}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Date Filter */}
          <div className="mt-6 pt-6 border-t border-slate-200">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-medium text-slate-700">Filter data</span>
              <div className="flex flex-wrap gap-2">
                {(['all', ...yearPresets, 'custom'] as DatePreset[]).map((preset) => (
                  <button
                    key={preset}
                    onClick={() => handlePresetChange(preset)}
                    className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                      datePreset === preset
                        ? 'bg-texas-blue text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {preset === 'all' ? 'All time' : preset === 'custom' ? 'Custom range' : preset}
                  </button>
                ))}
              </div>
              {datePreset === 'custom' && (
                <div className="flex items-center gap-2 ml-2">
                  <input
                    type="date"
                    value={customDateFrom}
                    onChange={(e) => setCustomDateFrom(e.target.value)}
                    className="px-2 py-1 text-sm border border-slate-300 rounded-lg"
                    placeholder="From"
                  />
                  <span className="text-slate-400">to</span>
                  <input
                    type="date"
                    value={customDateTo}
                    onChange={(e) => setCustomDateTo(e.target.value)}
                    className="px-2 py-1 text-sm border border-slate-300 rounded-lg"
                    placeholder="To"
                  />
                </div>
              )}
              {datePreset === 'custom' && (
                <button
                  onClick={() => void applyFilters()}
                  disabled={filterLoading}
                  className="px-4 py-1.5 text-sm font-medium bg-texas-blue text-white rounded-lg hover:bg-blue-900 disabled:opacity-50 transition-colors"
                >
                  {filterLoading ? 'Loading…' : 'Apply range'}
                </button>
              )}
            </div>
          </div>

          {/* Itemized Data Stats */}
          <div className="mt-6 pt-6 border-t border-slate-200">
            <div className="flex items-center gap-2 mb-4">
              <h3 className="text-sm font-semibold text-slate-700">Itemized records</h3>
              <span className="text-xs text-slate-500">({getDateRangeLabel()})</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
              <div>
                <p className="text-sm text-slate-500 mb-1">Total contributions</p>
                <p className="text-xl font-semibold text-slate-900 tabular-nums">{formatCurrency(totalContributions)}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500 mb-1">Total expenditures</p>
                <p className="text-xl font-semibold text-slate-900 tabular-nums">{formatCurrency(totalExpended)}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500 mb-1">Contribution count</p>
                <p className="text-xl font-bold text-slate-900">{contributionCount.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500 mb-1">Expenditure count</p>
                <p className="text-xl font-bold text-slate-900">{expenditureCount.toLocaleString()}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Filer address */}
        {(filer.street_addr1 || filer.city || filer.state || filer.zip5) && (
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold text-slate-900">Filer address</h2>
            <p className="mt-2 text-sm text-slate-700">
              {[filer.street_addr1, filer.street_addr2, [filer.city, filer.state, filer.zip5 || filer.postal_code].filter(Boolean).join(', ')].filter(Boolean).map((line, index) => <span key={index} className="block">{line}</span>)}
            </p>
          </section>
        )}

        {!relatedRecordsLoaded ? (
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold text-slate-900">Related records</h2>
            <p className="mt-2 text-sm text-slate-600">Loans and spending by other filers are loaded on demand.</p>
            <button onClick={loadRelatedRecords} className="mt-4 rounded-lg bg-texas-blue px-4 py-2 text-sm font-medium text-white hover:bg-blue-900">Load related records</button>
          </section>
        ) : loans.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold text-slate-900">Loans</h2>
            <div className="mt-4 overflow-x-auto"><table className="min-w-full text-left text-sm"><thead className="border-b border-slate-200 text-sm text-slate-500"><tr><th className="px-3 py-2">Lender</th><th className="px-3 py-2">Date</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Terms</th></tr></thead><tbody>{loans.map(loan => <tr key={loan.loan_id} className="border-b border-slate-100"><td className="px-3 py-2">{loan.lender_name || 'Unknown'} {loan.is_candidate_loan && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Candidate self-loan</span>}</td><td className="px-3 py-2">{formatDateInt(loan.date)}</td><td className="px-3 py-2 text-right font-medium tabular-nums">{formatCurrency(loan.amount)}</td><td className="px-3 py-2 text-slate-600">{loan.interest_rate != null ? `${loan.interest_rate}% interest` : 'Interest not reported'}{loan.maturity_date ? ` · matures ${formatDateInt(loan.maturity_date)}` : ''}</td></tr>)}</tbody></table></div>
          </section>
        )}

        {relatedRecordsLoaded && candidateLinks.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold text-slate-900">Spending by others for/against this candidate</h2>
            <div className="mt-4 overflow-x-auto"><table className="min-w-full text-left text-sm"><thead className="border-b border-slate-200 text-sm text-slate-500"><tr><th className="px-3 py-2">Spender</th><th className="px-3 py-2">Date</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Description</th></tr></thead><tbody>{candidateLinks.map((link, index) => <tr key={`${link.filer_id}-${link.date}-${link.amount}-${index}`} className="border-b border-slate-100"><td className="px-3 py-2"><a className="text-texas-blue hover:text-blue-700" href={`/candidate?id=${link.filer_id}`}>{link.spender_name || link.filer_id}</a></td><td className="px-3 py-2">{formatDateInt(link.date)}</td><td className="px-3 py-2 text-right font-medium tabular-nums">{formatCurrency(link.amount)}</td><td className="px-3 py-2 text-slate-600">{link.description || '—'}</td></tr>)}</tbody></table></div>
          </section>
        )}

        {/* Charts Row */}
        <div className={reportHistoryLoaded ? 'grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]' : ''}>
          <TopDonorsChart donors={topDonors} />
          {reportHistoryLoaded && <ReportTimeline data={reportTimeline} title="Financial history from reports" />}
        </div>

        {/* Transaction Tables */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Itemized transactions
              {datePreset !== 'all' && (
                <span className="text-sm font-normal text-slate-500 ml-2">
                  ({datePreset === 'custom' ? 'Custom range' : datePreset})
                </span>
              )}
            </h2>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
              {transactionTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTransactionTab(tab.key)}
                  className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                    activeTransactionTab === tab.key
                      ? 'bg-white text-texas-blue shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          {!transactionsLoaded ? (
            <div className="p-8 text-center">
              <p className="text-sm text-slate-600">Itemized transaction files are loaded only when you need them.</p>
              <button type="button" onClick={() => void loadTransactions()} disabled={filterLoading} className="mt-3 rounded-lg bg-texas-blue px-4 py-2 text-sm font-medium text-white hover:bg-blue-900 disabled:opacity-50">
                {filterLoading ? 'Loading transactions…' : 'Load itemized transactions'}
              </button>
            </div>
          ) : <DataTable
              columns={activeColumns}
              data={activeRows as any[]}
              loading={activeLoading}
              sortState={activeSortState}
              onSort={handleSort}
              onExportCSV={handleExportCSV}
              rowKey={(row: any) => row.transaction_type ? `${row.transaction_type}-${row.id}` : row.contribution_id || row.expenditure_id || row.id || `${row.date}-${row.amount}-${row.name}`}
              totalCount={activeTotal}
              emptyMessage={activeEmptyMessage}
              renderDetails={activeTransactionTab === 'expenditures' ? (row: Expenditure) => <ExpenditureDetails expenditureId={row.expenditure_id} /> : undefined}
            />}
        </div>
      </div>
    </DatabaseLoader>
  );
}
