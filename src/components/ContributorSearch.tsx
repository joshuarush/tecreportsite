import { useState, useEffect, useCallback, useRef } from 'react';
import FacetedFilters, { type FilterValues } from './FacetedFilters';
import DataTable, { exportToCSV, type SortState, type Column } from './DataTable';
import DatabaseLoader from './DatabaseLoader';
import { searchContributorGroups, formatCurrency, formatDate, type SearchFilters, type ContributorSearchGroup, type SortParams } from '../lib/search';

interface ContributorSearchProps {
  initialQuery?: string;
}

const COLUMNS: Column<ContributorSearchGroup>[] = [
  {
    key: 'contributor_name',
    header: 'Contributor',
    render: (row) => (
      <div>
        <a
          href={`/contributor/?name=${encodeURIComponent(row.contributor_name || '')}${row.contributor_zip5 ? `&zip=${encodeURIComponent(row.contributor_zip5)}` : ''}`}
          className="font-medium text-texas-blue hover:text-blue-700 text-sm block"
        >
          {row.contributor_name || 'Unknown'}
        </a>
      </div>
    ),
  },
  {
    key: 'contributor_city',
    header: 'Location',
    render: (row) => <span className="text-slate-600">{[row.contributor_city, row.contributor_state, row.contributor_zip5].filter(Boolean).join(', ') || '—'}</span>,
  },
  {
    key: 'gift_count',
    header: 'Gifts',
    align: 'right',
    render: (row) => row.gift_count.toLocaleString(),
  },
  {
    key: 'total_amount',
    header: 'Total',
    align: 'right',
    render: (row) => <span className="font-medium text-green-700 text-sm">{formatCurrency(row.total_amount)}</span>,
  },
  {
    key: 'first_date',
    header: 'First gift',
    render: (row) => <span className="text-slate-600">{formatDate(row.first_date)}</span>,
  },
  {
    key: 'last_date',
    header: 'Last gift',
    render: (row) => <span className="text-slate-600">{formatDate(row.last_date)}</span>,
  },
];

export default function ContributorSearch({ initialQuery = '' }: ContributorSearchProps) {
  const [query, setQuery] = useState(initialQuery);
  const [filters, setFilters] = useState<FilterValues>({
    dateFrom: '',
    dateTo: '',
    amountMin: '',
    amountMax: '',
    contributorType: '',
    party: '',
    officeType: '',
    filerType: '',
  });
  const [results, setResults] = useState<ContributorSearchGroup[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [capped, setCapped] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [slowSearch, setSlowSearch] = useState(false);
  const readyMarked = useRef(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlQuery = params.get('q');
      if (urlQuery) {
        setQuery(urlQuery);
      }
      setInitialized(true);
    }
  }, []);

  const performSearch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const searchFilters: SearchFilters = {
        query: query || undefined,
        containsNames: slowSearch,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        amountMin: filters.amountMin ? parseFloat(filters.amountMin) : undefined,
        amountMax: filters.amountMax ? parseFloat(filters.amountMax) : undefined,
        contributorType: filters.contributorType || undefined,
      };

      const result = await searchContributorGroups(
        searchFilters,
        sortState as SortParams | undefined
      );

      setResults(result.data);
      setTotalCount(result.totalCount);
      setCapped(result.capped);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Contributor search failed';
      console.error('Search error:', error);
      setError(message);
    } finally {
      setLoading(false);
      setHasSearched(true);
    }
  }, [query, filters, sortState, slowSearch]);

  useEffect(() => {
    const hasFilter = Object.values(filters).some(value => Boolean(value));
    if (initialized && (query.trim() || hasFilter)) {
      performSearch();
    }
  }, [initialized, filters, sortState, slowSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!readyMarked.current && initialized && query.trim() && hasSearched && !loading) {
      performance.mark('armadollar:ready');
      console.info('armadollar:ready');
      readyMarked.current = true;
    }
  }, [initialized, query, hasSearched, loading, results]);

  const handleFilterChange = (newFilters: FilterValues) => {
    setFilters(newFilters);
  };

  const handleSort = useCallback((sort: SortState) => {
    setSortState(sort);
  }, []);

  const handleExportCSV = useCallback(() => {
    exportToCSV(results, COLUMNS, `tec-contributions-${new Date().toISOString().split('T')[0]}.csv`);
  }, [results]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performSearch();
  };

  return (
    <DatabaseLoader>
    <div className="space-y-6">
      {/* Search Input */}
      <form onSubmit={handleSubmit} className="flex gap-3">
        <div className="relative flex-1">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by contributor name..."
            className="w-full px-4 py-3 pr-12 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-texas-blue focus:border-transparent"
          />
          <svg
            className="absolute right-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
        </div>
        <button
          type="submit"
          className="px-6 py-3 bg-texas-blue text-white font-medium rounded-xl hover:bg-blue-800 transition-colors"
        >
          Search
        </button>
      </form>

      {/* Filters */}
      <FacetedFilters
        filters={filters}
        onChange={handleFilterChange}
        showContributorFilters={true}
      />

      <label className="flex items-center gap-2 text-sm text-slate-600">
        <input
          type="checkbox"
          checked={slowSearch}
          onChange={(event) => setSlowSearch(event.target.checked)}
          className="rounded border-slate-300 text-texas-blue focus:ring-texas-blue"
        />
        Search inside names (slow)
      </label>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">
          <div><strong>Search failed:</strong> {error}</div>
          <button type="button" onClick={performSearch} disabled={loading} className="mt-2 font-medium underline">Retry</button>
        </div>
      )}

      {/* Results Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {capped && !loading && (
          <div className="px-4 py-2 text-sm text-amber-700 bg-amber-50 border-b border-amber-100">
            Showing top 200 of {totalCount.toLocaleString()} donor groups.
          </div>
        )}
        <DataTable
          columns={COLUMNS}
          data={results}
          loading={loading}
          sortState={sortState}
          onSort={handleSort}
          onExportCSV={handleExportCSV}
          rowKey={(row) => `${row.normalized_name}-${row.contributor_zip5 || ''}-${row.contributor_city || ''}-${row.contributor_state || ''}`}
          totalCount={capped ? results.length : totalCount}
          resultCap={200}
          emptyMessage="No contributions found. Try adjusting your search criteria."
        />
      </div>
    </div>
    </DatabaseLoader>
  );
}
