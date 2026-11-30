import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DatabaseLoader from './DatabaseLoader';
import DataTable, { type Column } from './DataTable';
import {
  formatCurrency,
  formatDate,
  getContributorPageData,
  getTecReportUrl,
  type Contribution,
  type ContributorPageData,
} from '../lib/search';

interface Props {
  initialName: string;
  initialZip: string;
}

const PARTY_LABELS: Record<string, string> = {
  DEMOCRAT: 'Democrat',
  REPUBLICAN: 'Republican',
  LIBERTARIAN: 'Libertarian',
  GREEN: 'Green',
  INDEPENDENT: 'Independent',
};

const columns: Column<Contribution>[] = [
  {
    key: 'contributor_name',
    header: 'Contributor',
    render: row => (
      <div>
        {row.contributor_type === 'INDIVIDUAL' ? <a className="font-medium text-texas-blue hover:text-blue-700" href={`/contributor?name=${encodeURIComponent(row.contributor_name || '')}${row.contributor_zip5 ? `&zip=${encodeURIComponent(row.contributor_zip5)}` : ''}`}>{row.contributor_name || 'Unknown'}</a> : row.entity_filer_id ? <a className="font-medium text-texas-blue hover:text-blue-700" href={`/candidate?id=${encodeURIComponent(row.entity_filer_id)}`}>{row.contributor_name || 'Unknown'}</a> : <span className="font-medium text-slate-900">{row.contributor_name || 'Unknown'}</span>}
        {row.in_kind && <span className="ml-2 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">In-kind</span>}
        {row.contributor_employer && <div className="text-xs text-slate-500">{row.contributor_employer}</div>}
      </div>
    ),
  },
  {
    key: 'filer_name',
    header: 'Recipient',
    render: row => <a className="text-texas-blue hover:text-blue-700" href={`/candidate?id=${row.filer_id}`}>{row.filer_name || row.filer_id}</a>,
  },
  { key: 'amount', header: 'Amount', align: 'right', render: row => <span className="font-medium text-slate-900 tabular-nums">{formatCurrency(row.amount)}</span> },
  { key: 'date', header: 'Date', render: row => <span className="text-slate-600">{formatDate(row.date)}</span> },
  {
    key: 'report_id',
    header: 'Source',
    render: row => row.report_id ? <a className="filing-tag hover:bg-slate-200" target="_blank" rel="noreferrer" href={getTecReportUrl(row.report_id ?? undefined, row.received_date ? Number(row.received_date) : undefined) || undefined}>Report {row.report_id}</a> : <span>—</span>,
  },
];

function chartWidth(value: number, max: number): string {
  return `${max ? Math.max(3, (value / max) * 100) : 0}%`;
}

export default function ContributorPage({ initialName, initialZip }: Props) {
  const [name, setName] = useState(initialName);
  const [zip, setZip] = useState(initialZip);
  const [city, setCity] = useState('');
  const [employer, setEmployer] = useState('');
  const [includePre2020, setIncludePre2020] = useState(false);
  const [includeConduits, setIncludeConduits] = useState(false);
  const [data, setData] = useState<ContributorPageData | null>(null);
  const [loading, setLoading] = useState(Boolean(initialName));
  const [error, setError] = useState<string | null>(null);
  const readyMarked = useRef(false);

  const load = useCallback(async () => {
    if (!name.trim()) return;
    setLoading(true);
    setError(null);
    try {
      setData(await getContributorPageData(name, zip || undefined, { city: city || undefined, employer: employer || undefined, includePre2020, includeConduits }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Contributor records failed to load');
    } finally {
      setLoading(false);
    }
  }, [name, zip, city, employer, includePre2020, includeConduits]);

  useEffect(() => {
    if (initialName || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const queryName = params.get('name') || '';
    if (queryName) {
      setName(queryName);
      setZip(params.get('zip') || '');
    }
  }, [initialName]);

  useEffect(() => { if (name) void load(); }, [name]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!readyMarked.current && data && !loading) {
      performance.mark('armadollar:ready');
      console.info('armadollar:ready');
      readyMarked.current = true;
    }
  }, [data, loading]);

  const groups = useMemo(() => {
    const byMiddle = new Map<string, Contribution[]>();
    for (const row of data?.transactions || []) {
      const middle = (row.contributor_name_first || '').match(/\b([A-Za-z])\.?$/)?.[1]?.toUpperCase() || 'No middle initial reported';
      const rows = byMiddle.get(middle) || [];
      rows.push(row);
      byMiddle.set(middle, rows);
    }
    return Array.from(byMiddle.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const maxYear = Math.max(...(data?.yearly || []).map(point => point.total), 0);

  return (
    <DatabaseLoader>
      {!name ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-600">Choose a contributor from search results to view matching records.</div>
      ) : (
        <div className="space-y-6">
          <header>
            <p className="text-sm font-medium text-slate-500">Contributor records</p>
            <h1 className="mt-1 text-3xl font-bold text-slate-900">Contributions from records matching {name} {zip && `in ${zip}`}</h1>
            <p className="mt-2 max-w-3xl text-slate-600">These are records matching the reported name and location. They may represent more than one person.</p>
          </header>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="grid gap-3 md:grid-cols-4">
              <label className="text-sm font-medium text-slate-700">ZIP5<input value={zip} onChange={event => setZip(event.target.value.replace(/\D/g, '').slice(0, 5))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
              <label className="text-sm font-medium text-slate-700">Widen to city<input value={city} onChange={event => setCity(event.target.value)} placeholder="Any city" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
              <label className="text-sm font-medium text-slate-700">Narrow by employer<input value={employer} onChange={event => setEmployer(event.target.value)} placeholder="Any employer" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
              <div className="flex items-end"><button type="button" onClick={() => void load()} className="w-full rounded-lg bg-texas-blue px-4 py-2 font-medium text-white hover:bg-blue-800">Update records</button></div>
            </div>
            <label className="mt-4 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={includePre2020} onChange={event => setIncludePre2020(event.target.checked)} /> Include pre-2020 records (loaded on demand)</label>
            <label className="mt-2 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={includeConduits} onChange={event => setIncludeConduits(event.target.checked)} /> Include gifts received by conduit filers, including ActBlue Texas</label>
          </div>

          {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">{error}</div>}
          {loading && <div className="rounded-xl border border-slate-200 bg-white p-8 text-slate-600">Loading matching records…</div>}

          {data && !loading && <>
            {!includeConduits && data.excludedConduitGifts > 0 && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Excludes {data.excludedConduitGifts.toLocaleString()} gifts to ActBlue Texas, which passes contributions through to candidates who report them again. <button type="button" className="font-semibold underline" onClick={() => setIncludeConduits(true)}>Include them</button></div>}
            <div className="grid gap-4 md:grid-cols-4">
              {[['Total', formatCurrency(data.total)], ['Gifts', data.giftCount.toLocaleString()], ['First reported', data.firstDate ? formatDate(data.firstDate) : '—'], ['Last reported', data.lastDate ? formatDate(data.lastDate) : '—']].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-white p-5"><p className="text-sm text-slate-500">{label}</p><p className="mt-1 text-xl font-bold text-slate-900 tabular-nums">{value}</p></div>)}
            </div>

            {groups.length > 1 && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Middle-initial variants are shown as separate sections so records with different initials are not silently merged.</div>}

            <div className="grid gap-6 lg:grid-cols-2">
              <section className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-semibold text-slate-900">Yearly totals</h2><div className="mt-4 space-y-3">{data.yearly.map(point => <div key={point.year} className="grid grid-cols-[4rem_1fr_6rem] items-center gap-3 text-sm"><span className="text-slate-600">{point.year}</span><div className="h-3 rounded-full bg-slate-100"><div className="h-3 rounded-full bg-texas-blue" style={{ width: chartWidth(point.total, maxYear) }} /></div><span className="text-right font-medium">{formatCurrency(point.total)}</span></div>)}</div></section>
              <section className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-semibold text-slate-900">Employer and occupation variants</h2><div className="mt-4 space-y-2 text-sm">{data.variants.map(variant => <div key={`${variant.employer}-${variant.occupation}`} className="flex justify-between gap-3 border-b border-slate-100 pb-2"><span><strong>{variant.employer}</strong><span className="text-slate-500"> · {variant.occupation}</span></span><span className="text-slate-500">{variant.count.toLocaleString()}</span></div>)}</div></section>
            </div>

            <section className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-semibold text-slate-900">Recipients</h2><div className="mt-4 overflow-x-auto"><table className="min-w-full text-left text-sm"><thead className="border-b border-slate-200 text-sm text-slate-500"><tr><th className="px-3 py-2">Recipient</th><th className="px-3 py-2">Party</th><th className="px-3 py-2 text-right">Gifts</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2">Dates</th></tr></thead><tbody>{data.recipients.map(row => <tr key={row.filer_id} className="border-b border-slate-100"><td className="px-3 py-2"><a className="text-texas-blue hover:text-blue-700" href={`/candidate?id=${row.filer_id}`}>{row.filer_name || row.filer_id}</a></td><td className="px-3 py-2"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />{PARTY_LABELS[row.party || ''] || 'Untagged'}</span></td><td className="px-3 py-2 text-right tabular-nums">{row.gifts.toLocaleString()}</td><td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatCurrency(row.total)}</td><td className="px-3 py-2 text-slate-600">{formatDate(row.first_date)} – {formatDate(row.last_date)}</td></tr>)}</tbody></table></div></section>

            {data.payees.length > 0 && <section className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-semibold text-slate-900">Also paid by campaigns</h2><p className="mt-1 text-sm text-slate-600">Exact-name, compatible-location matches in campaign expenditures.</p><ul className="mt-3 grid gap-2 md:grid-cols-2">{data.payees.map(payee => <li key={`${payee.target_name}-${payee.target_city}-${payee.target_state}`} className="rounded-lg bg-slate-50 px-3 py-2 text-sm">{payee.target_name}<span className="text-slate-500">{payee.target_city ? ` · ${payee.target_city}` : ''}{payee.target_state ? `, ${payee.target_state}` : ''}</span></li>)}</ul></section>}

            {groups.length > 0 ? groups.map(([middle, group]) => <section key={middle} className="rounded-xl border border-slate-200 bg-white"><div className="border-b border-slate-200 p-5"><h2 className="text-lg font-semibold text-slate-900">{middle === 'No middle initial reported' ? middle : `Middle initial ${middle}`}</h2><p className="mt-1 text-sm text-slate-500">{group.length.toLocaleString()} displayed records</p></div><DataTable columns={columns} data={group} loading={false} sortState={null} onSort={() => {}} rowKey={row => row.contribution_id || `${row.filer_id}-${row.date}-${row.amount}`} totalCount={group.length} emptyMessage="No records found." /></section>) : <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-600">No records matched these filters.</div>}
            {data.capped && <p className="text-sm text-slate-500">The transaction table shows the first 5,000 matching records; totals include all matches.</p>}
          </>}
        </div>
      )}
    </DatabaseLoader>
  );
}
