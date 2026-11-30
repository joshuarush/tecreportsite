import * as duckdb from '@duckdb/duckdb-wasm';
import { buildPartyTagsValuesSql, getAllPartyTags } from './party-tags';
import { normalizeDisplayName } from './name-normalization';

// R2 bucket URL (custom domain with CDN caching). Astro exposes PUBLIC_*
// variables to browser builds, so local Range-capable data servers can be used
// for development and performance testing.
export const DATA_BASE_URL = (import.meta.env.PUBLIC_DATA_BASE_URL || 'https://tec-data.joshuaru.sh').replace(/\/$/, '');

/**
 * Data manifest published to R2 by scripts/refresh/tec_refresh.py alongside
 * the parquet files. Drives per-file cache invalidation (sha256 versions)
 * and data-freshness display. The hardcoded list below is only a fallback
 * for when the manifest fetch fails (e.g. offline with a warm cache).
 */
export interface DataManifest {
  schema: number;
  version: string;
  built_at: string;
  data_through: number; // YYYYMMDD
  files: { name: string; size: number; sha256: string; rows: number; lazy?: boolean }[];
  stats: {
    filers: number;
    reports: number;
    reports_by_filer?: number;
    contributions: number;
    expenditures: number;
    loans?: number;
    candidate_links?: number;
    contributor_index?: number;
    contributor_surname_index?: number;
    payee_index?: number;
    identity_links?: number;
    contributions_by_contributor?: number;
    expenditures_by_payee?: number;
    filer_summary?: number;
    filer_top_contributors?: number;
  };
}

interface ParquetFileEntry {
  name: string;
  size: number;
  version?: string;
}

const FALLBACK_PARQUET_FILES: ParquetFileEntry[] = [
  { name: 'filers.parquet', size: 0 },
  { name: 'reports.parquet', size: 0 },
  { name: 'reports_by_filer.parquet', size: 0 },
  { name: 'expenditures.parquet', size: 0 },
  { name: 'contributions_2020.parquet', size: 0 },
  { name: 'loans.parquet', size: 0 },
  { name: 'candidate_links.parquet', size: 0 },
  { name: 'contributor_index.parquet', size: 0 },
  { name: 'contributor_surname_index.parquet', size: 0 },
  { name: 'payee_index.parquet', size: 0 },
  { name: 'identity_links.parquet', size: 0 },
  { name: 'contributions_by_contributor.parquet', size: 0 },
  { name: 'expenditures_by_payee.parquet', size: 0 },
  { name: 'filer_summary.parquet', size: 0 },
  { name: 'filer_top_contributors.parquet', size: 0 },
];

let manifestPromise: Promise<DataManifest | null> | null = null;

export function parseDataManifest(value: unknown): DataManifest {
  if (!value || typeof value !== 'object') throw new Error('manifest is not an object');
  const manifest = value as Partial<DataManifest>;
  if (manifest.schema !== 2) throw new Error(`unsupported data schema ${String(manifest.schema)}`);
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error('manifest has no files');
  for (const file of manifest.files) {
    if (!file || typeof file.name !== 'string' || typeof file.size !== 'number' || typeof file.rows !== 'number') {
      throw new Error('manifest contains an invalid file entry');
    }
  }
  return manifest as DataManifest;
}

export function getDataManifest(): Promise<DataManifest | null> {
  if (!manifestPromise) {
    manifestPromise = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`${DATA_BASE_URL}/manifest.json`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return parseDataManifest(await res.json());
      } catch (error) {
        console.warn('Data manifest unavailable, using built-in file list:', error);
        return null;
      }
    })();
  }
  return manifestPromise;
}

async function assertRangeDataServer(fileName: string): Promise<void> {
  const response = await fetch(`${DATA_BASE_URL}/${fileName}`, {
    headers: { Range: 'bytes=0-0' },
    cache: 'no-store',
  });
  // A 206 proves the server honors Range. Content-Range is only readable
  // cross-origin when the server lists it in Access-Control-Expose-Headers,
  // and DuckDB-WASM sizes files from HEAD Content-Length (CORS-safelisted),
  // so a hidden Content-Range is not fatal.
  if (response.status !== 206) {
    throw new Error(
      `Data server must support byte-range requests for ${fileName} (expected 206, got ${response.status}).`,
    );
  }
}

/** Format a YYYYMMDD integer like 20260702 as "Jul 2, 2026" */
export function formatDataDate(yyyymmdd: number): string {
  const s = String(yyyymmdd);
  if (s.length !== 8) return s;
  const date = new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Singleton instances
let db: duckdb.AsyncDuckDB | null = null;
let connection: duckdb.AsyncDuckDBConnection | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;
const queryPromises = new Map<string, Promise<unknown[]>>();
let availableParquetFiles = new Set<string>();
const createdLazyViews = new Set<string>();
const lazyViewPromises = new Map<string, Promise<boolean>>();
let filersViewPromise: Promise<boolean> | null = null;

// Initialization status tracking
export type InitStatus =
  | 'idle'
  | 'loading-wasm'
  | 'checking-cache'
  | 'downloading'
  | 'loading-data'
  | 'ready'
  | 'error';

export interface InitProgress {
  status: InitStatus;
  error: string | null;
  currentFile?: string;
  fileProgress?: number; // 0-100
  totalProgress?: number; // 0-100
  downloadedBytes?: number;
  totalBytes?: number;
  cached?: boolean;
}

let initProgress: InitProgress = { status: 'idle', error: null };
const progressListeners: Set<(progress: InitProgress) => void> = new Set();

function setProgress(updates: Partial<InitProgress>) {
  initProgress = { ...initProgress, ...updates };
  progressListeners.forEach(listener => listener(initProgress));
}

export function getInitProgress(): InitProgress {
  return { ...initProgress };
}

export function onInitProgressChange(callback: (progress: InitProgress) => void): () => void {
  progressListeners.add(callback);
  callback(initProgress);
  return () => progressListeners.delete(callback);
}

// Legacy status API for compatibility
export type InitStatusLegacy = 'idle' | 'loading-wasm' | 'loading-data' | 'ready' | 'error';
export function getInitStatus(): { status: InitStatusLegacy; error: string | null } {
  const statusMap: Record<InitStatus, InitStatusLegacy> = {
    'idle': 'idle',
    'loading-wasm': 'loading-wasm',
    'checking-cache': 'loading-data',
    'downloading': 'loading-data',
    'loading-data': 'loading-data',
    'ready': 'ready',
    'error': 'error',
  };
  return { status: statusMap[initProgress.status], error: initProgress.error };
}

export function onInitStatusChange(callback: (status: InitStatusLegacy, error?: string) => void): () => void {
  return onInitProgressChange((progress) => {
    const { status, error } = getInitStatus();
    callback(status, error || undefined);
  });
}

// Type definitions
export interface Filer {
  id: string;
  name: string;
  type: string;
  party?: string;
  office_held?: string;
  office_sought?: string;
  district_held?: string;
  district_sought?: string;
  office_district?: string;
  city?: string;
  state?: string;
  street_addr1?: string;
  street_addr2?: string;
  zip5?: string;
  postal_code?: string;
  status?: string;
  is_conduit?: boolean;
}

export interface Contribution {
  contribution_id: string;
  id?: string;
  filer_id: string;
  filer_name?: string;
  contributor_name: string;
  contributor_type?: string;
  contributor_city?: string;
  contributor_state?: string;
  contributor_employer?: string;
  contributor_occupation?: string;
  amount: number;
  date: number;
  received_date: number;
  description?: string;
  report_id?: number;
  contributor_zip5?: string;
  contributor_name_first?: string;
  contributor_name_middle?: string;
  contributor_name_last?: string;
  contributor_name_suffix?: string;
  contributor_job_title?: string;
  in_kind?: boolean;
  entity_filer_id?: string;
  via_conduit_filer?: boolean;
  contributor_name_key?: string;
}

export interface Expenditure {
  expenditure_id: string;
  id?: string;
  filer_id: string;
  filer_name?: string;
  payee_name: string;
  payee_city?: string;
  payee_state?: string;
  amount: number;
  date: number;
  received_date: number;
  category?: string;
  category_code?: string;
  description?: string;
  report_id?: number;
  payee_zip5?: string;
  payee_type?: string;
  payee_street_1?: string;
  payee_street_2?: string;
  payee_postal_code?: string;
}

export interface LedgerTransaction {
  id: string;
  transaction_type: 'contribution' | 'expenditure';
  direction: 'in' | 'out';
  filer_id: string;
  filer_name?: string;
  name: string;
  counterparty_city?: string;
  counterparty_state?: string;
  amount: number;
  date: number;
  received_date: number;
  category?: string;
  description?: string;
}

export interface Report {
  report_id: string;
  filer_id: string;
  filer_name?: string;
  form_type?: string;
  period_start?: number;
  period_end?: number;
  filed_date?: number;
  received_date?: number;
  total_contributions?: number;
  total_expenditures?: number;
  cash_on_hand?: number;
  loan_balance?: number;
}

// Initialize DuckDB-WASM
async function initDuckDB(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      setProgress({ status: 'loading-wasm' });
      console.log('Initializing DuckDB-WASM...');

      // Get the bundle from jsDelivr CDN
      const localAssetBase = (import.meta.env.PUBLIC_DUCKDB_ASSET_BASE_URL || '').replace(/\/$/, '');
      const JSDELIVR_BUNDLES = localAssetBase
        ? { mvp: { mainModule: `${localAssetBase}/duckdb-mvp.wasm`, mainWorker: `${localAssetBase}/duckdb-browser-mvp.worker.js` } }
        : duckdb.getJsDelivrBundles();
      const bundle = await duckdb.selectBundle(JSDELIVR_BUNDLES);

      // Create worker
      const worker_url = URL.createObjectURL(
        new Blob([`importScripts("${bundle.mainWorker!}");`], { type: 'text/javascript' })
      );
      const worker = new Worker(worker_url);
      const logger = new duckdb.ConsoleLogger();

      db = new duckdb.AsyncDuckDB(logger, worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      // R2 and the local test server both support byte ranges. Keep the
      // runtime on its range-capable path; the preflight below rejects a
      // server whose exposed metadata would otherwise trigger a full read.
      await db.open({
        filesystem: {
          // DuckDB's browser runtime uses a one-byte GET for the metadata
          // probe. Keep HEAD probing disabled because common static servers
          // correctly answer HEAD with 200 even when GET supports ranges.
          reliableHeadRequests: false,
          allowFullHTTPReads: true,
          forceFullHTTPReads: false,
        },
      });

      connection = await db.connect();
      // DuckDB-WASM exposes the object cache in current releases. Keep this
      // best-effort so older pinned runtimes still initialize.
      await connection.query(`SET enable_object_cache=true`).catch(() => undefined);

      setProgress({ status: 'checking-cache' });
      console.log(`Registering range-backed parquet files from ${DATA_BASE_URL}...`);

      // The manifest tells us the current file versions; without it we
      // fall back to the built-in list and accept whatever is cached.
      const manifest = await getDataManifest();
      const parquetFiles: ParquetFileEntry[] = manifest
        ? manifest.files.map(f => ({ name: f.name, size: f.size, version: f.sha256 }))
        : FALLBACK_PARQUET_FILES;

      // Do this before DuckDB opens a file. Without exposed range metadata,
      // this DuckDB-WASM version can fall back to a full GET. A clear startup
      // error is safer than silently downloading a gigabyte of campaign data.
      await assertRangeDataServer(parquetFiles[0].name);

      setProgress({ status: 'loading-data', totalProgress: 10, cached: false });

      // HTTP registration leaves Parquet remote. DuckDB-WASM reads only the
      // footer, required row groups, and required columns through Range
      // requests instead of buffering the whole table in IndexedDB.
      for (let i = 0; i < parquetFiles.length; i++) {
        const file = parquetFiles[i];
        setProgress({
          currentFile: file.name,
          totalProgress: 10 + Math.round(((i + 1) / parquetFiles.length) * 20),
        });
        const versionedUrl = file.version
          ? `${DATA_BASE_URL}/${file.name}?v=${encodeURIComponent(file.version.slice(0, 12))}`
          : `${DATA_BASE_URL}/${file.name}`;
        await db.registerFileURL(file.name, versionedUrl, duckdb.DuckDBDataProtocol.HTTP, false);
      }

      availableParquetFiles = new Set(parquetFiles.map(file => file.name));
      // Keep the optional/lazy tables out of startup. Creating a Parquet view
      // causes this DuckDB-WASM build to inspect the complete remote file;
      // defer those views until the corresponding feature is actually used.
      initialized = true;
      setProgress({ status: 'ready' });
      console.log('DuckDB-WASM initialized successfully');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setProgress({ status: 'error', error: message });
      console.error('DuckDB initialization failed:', error);
      throw error;
    }
  })();

  return initPromise;
}

async function ensureParquetView(viewName: string, fileName: string): Promise<boolean> {
  await initDuckDB();
  if (!connection || !availableParquetFiles.has(fileName)) return false;
  if (!createdLazyViews.has(viewName)) {
    const pending = lazyViewPromises.get(viewName);
    if (pending) return pending;
    const create = (async () => {
      const projection = viewName === 'contributions'
        ? 'SELECT *, contribution_id AS id'
        : viewName === 'expenditures'
          ? 'SELECT *, expenditure_id AS id'
          : 'SELECT *';
      await connection!.query(`CREATE VIEW IF NOT EXISTS ${viewName} AS ${projection} FROM read_parquet('${fileName}');`);
      createdLazyViews.add(viewName);
      return true;
    })();
    lazyViewPromises.set(viewName, create);
    return create;
  }
  return true;
}

async function ensureFilersView(): Promise<boolean> {
  await initDuckDB();
  if (!connection || !availableParquetFiles.has('filers.parquet')) return false;
  if (!filersViewPromise) {
    filersViewPromise = (async () => {
      const partyTagsValues = await getAllPartyTags()
        .then(buildPartyTagsValuesSql)
        .catch((error) => {
          console.warn('Party tags unavailable:', error);
          return null;
        });
      const partyTagsCte = partyTagsValues
        ? `party_tags(filer_id, party) AS (VALUES ${partyTagsValues})`
        : `party_tags(filer_id, party) AS (SELECT NULL::VARCHAR AS filer_id, NULL::VARCHAR AS party WHERE false)`;
      await connection!.query(`
        CREATE VIEW IF NOT EXISTS filers AS
        WITH ${partyTagsCte}
        SELECT f.* EXCLUDE (party),
          COALESCE(CASE WHEN f.party IN ('REPUBLICAN', 'DEMOCRAT', 'LIBERTARIAN', 'GREEN', 'INDEPENDENT') THEN f.party END, pt.party) AS party,
          COALESCE(district_held, district_sought) AS office_district
        FROM read_parquet('filers.parquet') f
        LEFT JOIN party_tags pt ON f.id = pt.filer_id
        QUALIFY ROW_NUMBER() OVER (
          PARTITION BY f.id
          ORDER BY (f.effective_stop IS NULL) DESC, f.effective_start DESC NULLS LAST, f.name
        ) = 1;
      `);
      return true;
    })();
  }
  return filersViewPromise;
}

async function contributorSearchView(_normalizedName: string): Promise<string | null> {
  await initDuckDB();
  return (await ensureParquetView('contributions_by_contributor', 'contributions_by_contributor.parquet'))
    ? 'contributions_by_contributor'
    : null;
}

// Execute a query and return results
export async function query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const existing = queryPromises.get(sql);
  if (existing) return (await existing) as T[];
  const pending = runQuery<T>(sql);
  queryPromises.set(sql, pending as Promise<unknown[]>);
  try {
    return await pending;
  } finally {
    queryPromises.delete(sql);
  }
}

async function runQuery<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  await initDuckDB();
  if (!connection) throw new Error('DuckDB connection not initialized');

  // Main transaction tables are deliberately opened only when a feature
  // actually asks for them. This prevents startup from reading 500+ MB of
  // remote Parquet just to create a view.
  // Match table references, not string literals such as summary_kind =
  // 'contributions'. The latter used to open the 436 MB transaction file
  // during an otherwise compact summary query.
  if (/(?:FROM|JOIN)\s+contributions\b/i.test(sql)) await ensureParquetView('contributions', 'contributions_2020.parquet');
  if (/(?:FROM|JOIN)\s+expenditures\b/i.test(sql)) await ensureParquetView('expenditures', 'expenditures.parquet');
  if (/(?:FROM|JOIN)\s+reports\b/i.test(sql)) await ensureParquetView('reports', 'reports.parquet');
  if (/(?:FROM|JOIN)\s+pre2020_contributions\b/i.test(sql)) await ensureParquetView('pre2020_contributions', 'pre2020_contributions.parquet');
  if (/(?:FROM|JOIN)\s+contributions_by_contributor\b/i.test(sql)) await ensureParquetView('contributions_by_contributor', 'contributions_by_contributor.parquet');
  if (/(?:FROM|JOIN)\s+contributor_index\b/i.test(sql)) await ensureParquetView('contributor_index', 'contributor_index.parquet');
  if (/(?:FROM|JOIN)\s+contributor_surname_index\b/i.test(sql)) await ensureParquetView('contributor_surname_index', 'contributor_surname_index.parquet');
  if (/(?:FROM|JOIN)\s+expenditures_by_payee\b/i.test(sql)) await ensureParquetView('expenditures_by_payee', 'expenditures_by_payee.parquet');
  if (/(?:FROM|JOIN)\s+reports_by_filer\b/i.test(sql)) await ensureParquetView('reports_by_filer', 'reports_by_filer.parquet');
  if (/(?:FROM|JOIN)\s+filers\b/i.test(sql)) await ensureFilersView();
  if (/(?:FROM|JOIN)\s+filer_summary\b/i.test(sql)) await ensureParquetView('filer_summary', 'filer_summary.parquet');
  if (/(?:FROM|JOIN)\s+filer_top_contributors\b/i.test(sql)) await ensureParquetView('filer_top_contributors', 'filer_top_contributors.parquet');

  const result = await connection.query(sql);
  return result.toArray().map(row => row.toJSON() as T);
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${parseFloat((bytes / (1024 ** index)).toFixed(1))} ${units[index]}`;
}

// Kept for compatibility with the existing loader controls. HTTP ranges do
// not create a full-file browser cache, so there is nothing to clear.
export async function clearCache(): Promise<void> {}
export async function getCacheInfo(): Promise<{ files: string[]; totalSize: number }> {
  return { files: [], totalSize: 0 };
}

// Search filters interface
export interface SearchFilters {
  query?: string;
  containsNames?: boolean;
  dateFrom?: string;
  dateTo?: string;
  amountMin?: number;
  amountMax?: number;
  contributorType?: string;
  city?: string;
  state?: string;
  expenditureCategory?: string;
  filerName?: string;
  party?: string;
  officeType?: string;
  district?: string;
  filerId?: string;
  filerType?: string;
  zipCode?: string;
  includeConduits?: boolean;
}

export interface SortParams {
  column: string;
  direction: 'asc' | 'desc';
}

export interface PaginationParams {
  page: number;
  pageSize: number;
  sort?: SortParams;
}

export interface SearchResult<T> {
  data: T[];
  count: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function dateToInt(dateStr: string): number {
  return parseInt(dateStr.replace(/-/g, ''), 10);
}

export function formatDateInt(dateInt: number): string {
  if (!dateInt) return '';
  const str = dateInt.toString();
  if (str.length !== 8) return str;
  const year = str.slice(0, 4);
  const month = str.slice(4, 6);
  const day = str.slice(6, 8);
  const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function escapeSql(str: string): string {
  return str.replace(/'/g, "''");
}

function conduitPredicate(includeConduits: boolean | undefined, alias = ''): string {
  return includeConduits ? '' : `${alias ? `${alias}.` : ''}via_conduit_filer = false`;
}

// Valid sort columns for contributions
const CONTRIBUTION_SORT_COLUMNS: Record<string, string> = {
  contributor_name: 'contributor_name',
  filer_name: 'filer_name',
  amount: 'amount',
  date: 'date',
  contributor_city: 'contributor_city',
};

// Search contributions
export async function searchContributions(
  filters: SearchFilters,
  pagination: PaginationParams = { page: 1, pageSize: 25 }
): Promise<SearchResult<Contribution>> {
  await initDuckDB();

  const { page, pageSize, sort } = pagination;
  const offset = (page - 1) * pageSize;
  const conditions: string[] = [];
  const normalizedQuery = filters.query ? normalizeDisplayName(filters.query) : '';
  const contributorView = normalizedQuery ? await contributorSearchView(normalizedQuery) : null;
  const useContributorAccessFile = Boolean(contributorView);
  const tableName = contributorView || 'contributions';

  if (filters.query) {
    if (useContributorAccessFile && normalizedQuery) {
      // The access file is sorted by this exact key. Keep the normal UI path
      // to one equality predicate so DuckDB can prune row groups without
      // first scanning the much wider contributor index.
      conditions.push(`contributor_name_key = '${escapeSql(normalizedQuery)}'`);
    } else {
      const indexed = await contributorIndexRows(filters.query, filters.zipCode);
      const sourceNames = indexSourceNames(indexed);
      conditions.push(sourceNames.length
        ? `contributor_name IN (${sqlStringList(sourceNames)})`
        : `contains(lower(contributor_name), lower('${escapeSql(filters.query)}'))`);
    }
  }
  if (filters.dateFrom) {
    conditions.push(`date >= ${dateToInt(filters.dateFrom)}`);
  }
  if (filters.dateTo) {
    conditions.push(`date <= ${dateToInt(filters.dateTo)}`);
  }
  if (filters.amountMin !== undefined) {
    conditions.push(`amount >= ${filters.amountMin}`);
  }
  if (filters.amountMax !== undefined) {
    conditions.push(`amount <= ${filters.amountMax}`);
  }
  if (filters.contributorType) {
    conditions.push(`contributor_type = '${escapeSql(filters.contributorType)}'`);
  }
  if (filters.filerId) {
    conditions.push(`filer_id = '${escapeSql(filters.filerId)}'`);
  }
  const conduit = conduitPredicate(filters.includeConduits);
  if (conduit) conditions.push(conduit);
  if (filters.zipCode && !filters.query) conditions.push(`${useContributorAccessFile ? 'contributor_zip5' : 'contributor_zip5'} LIKE '${escapeSql(filters.zipCode)}%'`);

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const selectColumns = useContributorAccessFile ? '* EXCLUDE (contributor_name_key)' : '*';

  // Build ORDER BY clause - validate column name to prevent SQL injection
  let orderBy = 'ORDER BY date DESC';
  if (sort && CONTRIBUTION_SORT_COLUMNS[sort.column]) {
    const col = CONTRIBUTION_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  const countResult = await query<{ count: number }>(`
    SELECT COUNT(*) as count FROM ${tableName} ${whereClause}
  `);
  const count = Number(countResult[0]?.count || 0);

  const data = await query<Contribution>(`
    SELECT ${selectColumns} FROM ${tableName}
    ${whereClause}
    ${orderBy}
    LIMIT ${pageSize} OFFSET ${offset}
  `);

  return {
    data: await attachEntityFilerIds(data),
    count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  };
}

// Valid sort columns for filers
const FILER_SORT_COLUMNS: Record<string, string> = {
  name: 'name',
  type: 'type',
  office_held: 'office_held',
  party: 'party',
  status: 'status',
};

// Search filers
export async function searchFilers(
  filters: SearchFilters,
  pagination: PaginationParams = { page: 1, pageSize: 25 }
): Promise<SearchResult<Filer>> {
  await initDuckDB();

  const { page, pageSize, sort } = pagination;
  const offset = (page - 1) * pageSize;
  const conditions: string[] = [];

  if (filters.query) {
    conditions.push(`contains(lower(name), lower('${escapeSql(filters.query)}'))`);
  }
  if (filters.party) {
    conditions.push(`party = '${escapeSql(filters.party)}'`);
  }
  if (filters.officeType) {
    conditions.push(`(office_held = '${escapeSql(filters.officeType)}' OR office_sought = '${escapeSql(filters.officeType)}')`);
  }
  if (filters.district) {
    conditions.push(`(district_held = '${escapeSql(filters.district)}' OR district_sought = '${escapeSql(filters.district)}')`);
  }
  if (filters.filerType) {
    conditions.push(`type = '${escapeSql(filters.filerType)}'`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Build ORDER BY clause
  let orderBy = 'ORDER BY name ASC';
  if (sort && FILER_SORT_COLUMNS[sort.column]) {
    const col = FILER_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  const countResult = await query<{ count: number }>(`
    SELECT COUNT(*) as count FROM filers ${whereClause}
  `);
  const count = Number(countResult[0]?.count || 0);

  const data = await query<Filer>(`
    SELECT * FROM filers
    ${whereClause}
    ${orderBy}
    LIMIT ${pageSize} OFFSET ${offset}
  `);

  return {
    data,
    count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  };
}

// Valid sort columns for expenditures
const EXPENDITURE_SORT_COLUMNS: Record<string, string> = {
  filer_name: 'filer_name',
  payee_name: 'payee_name',
  amount: 'amount',
  date: 'date',
  category: 'category',
};

const LEDGER_SORT_COLUMNS: Record<string, string> = {
  date: 'date',
  direction: 'direction',
  name: 'name',
  filer_name: 'filer_name',
  amount: 'amount',
  description: 'description',
};

// Search expenditures
export async function searchExpenditures(
  filters: SearchFilters,
  pagination: PaginationParams = { page: 1, pageSize: 25 }
): Promise<SearchResult<Expenditure>> {
  await initDuckDB();

  const { page, pageSize, sort } = pagination;
  const offset = (page - 1) * pageSize;
  const conditions: string[] = [];

  if (filters.query) {
    conditions.push(`contains(lower(payee_name), lower('${escapeSql(filters.query)}'))`);
  }
  if (filters.dateFrom) {
    conditions.push(`date >= ${dateToInt(filters.dateFrom)}`);
  }
  if (filters.dateTo) {
    conditions.push(`date <= ${dateToInt(filters.dateTo)}`);
  }
  if (filters.amountMin !== undefined) {
    conditions.push(`amount >= ${filters.amountMin}`);
  }
  if (filters.amountMax !== undefined) {
    conditions.push(`amount <= ${filters.amountMax}`);
  }
  if (filters.filerId) {
    conditions.push(`filer_id = '${escapeSql(filters.filerId)}'`);
  }
  if (filters.zipCode) {
    conditions.push(`payee_zip5 LIKE '${escapeSql(filters.zipCode)}%'`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Build ORDER BY clause
  let orderBy = 'ORDER BY date DESC';
  if (sort && EXPENDITURE_SORT_COLUMNS[sort.column]) {
    const col = EXPENDITURE_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  const countResult = await query<{ count: number }>(`
    SELECT COUNT(*) as count FROM expenditures ${whereClause}
  `);
  const count = Number(countResult[0]?.count || 0);

  const data = await query<Expenditure>(`
    SELECT * FROM expenditures
    ${whereClause}
    ${orderBy}
    LIMIT ${pageSize} OFFSET ${offset}
  `);

  return {
    data,
    count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  };
}

// Latest report data for a filer
export interface LatestReport {
  reportId: number;
  formType: string;
  periodStart: string;
  periodEnd: string;
  filedDate: number;
  totalContributions: number;
  totalExpenditures: number;
  cashOnHand: number | null;
  loanBalance: number | null;
}

// Get the most recent report for a filer
export async function getLatestReport(filerId: string): Promise<LatestReport | null> {
  await initDuckDB();

  const results = await query<{
    report_id: number;
    form_type: string;
    period_start: string;
    period_end: string;
    filed_date: number;
    total_contributions: number;
    total_expenditures: number;
    cash_on_hand: number | null;
    loan_balance: number | null;
  }>(`
    SELECT report_id, form_type, period_start, period_end, filed_date,
           total_contributions, total_expenditures, cash_on_hand, loan_balance
    FROM reports_by_filer
    WHERE filer_id = '${escapeSql(filerId)}'
    ORDER BY period_end DESC, filed_date DESC
    LIMIT 1
  `);

  if (results.length === 0) return null;

  const r = results[0];
  return {
    reportId: r.report_id,
    formType: r.form_type || '',
    periodStart: r.period_start || '',
    periodEnd: r.period_end || '',
    filedDate: r.filed_date || 0,
    totalContributions: Number(r.total_contributions || 0),
    totalExpenditures: Number(r.total_expenditures || 0),
    cashOnHand: r.cash_on_hand != null ? Number(r.cash_on_hand) : null,
    loanBalance: r.loan_balance != null ? Number(r.loan_balance) : null,
  };
}

// Get filer by ID with stats
export async function getFilerById(filerId: string): Promise<{
  filer: Filer | null;
  totalContributions: number;
  totalExpended: number;
  contributionCount: number;
} | null> {
  await initDuckDB();

  const filers = await query<Filer>(`
    SELECT * FROM filers WHERE id = '${escapeSql(filerId)}' LIMIT 1
  `);

  if (filers.length === 0) return null;

  const filer = filers[0];

  const summary = await query<{ total: number; count: number; expenditures: number }>(`
    SELECT COALESCE(SUM(contribution_total), 0) AS total,
      COALESCE(SUM(contribution_count), 0) AS count,
      COALESCE(SUM(expenditure_total), 0) AS expenditures
    FROM filer_summary WHERE filer_id = '${escapeSql(filerId)}'
  `).catch(() => []);
  const contribStats = summary.length ? [{ total: summary[0].total, count: summary[0].count }] : await query<{ total: number; count: number }>(`
    SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as count FROM contributions
    WHERE filer_id = '${escapeSql(filerId)}'
  `);
  const expendStats = summary.length ? [{ total: summary[0].expenditures }] : await query<{ total: number }>(`
    SELECT COALESCE(SUM(amount), 0) as total FROM expenditures WHERE filer_id = '${escapeSql(filerId)}'
  `);

  return {
    filer,
    totalContributions: Number(contribStats[0]?.total || 0),
    totalExpended: Number(expendStats[0]?.total || 0),
    contributionCount: Number(contribStats[0]?.count || 0),
  };
}

// Get top donors for a filer
export async function getTopDonors(
  filerId: string,
  limit: number = 10
): Promise<{ name: string; total: number; count: number }[]> {
  await initDuckDB();

  if (await ensureParquetView('filer_top_contributors', 'filer_top_contributors.parquet')) {
    const compact = await query<{ contributor_name: string; total_amount: number; gift_count: number }>(`
      SELECT contributor_name, total_amount, gift_count FROM filer_top_contributors
      WHERE filer_id = '${escapeSql(filerId)}' ORDER BY rank LIMIT ${limit}
    `);
    if (compact.length) return compact.map(row => ({ name: row.contributor_name, total: Number(row.total_amount), count: Number(row.gift_count) }));
  }

  const results = await query<{ name: string; total: number; count: number }>(`
    WITH normalized AS (
      SELECT
        COALESCE(contributor_name, 'Unknown') AS name,
        amount,
        UPPER(TRIM(regexp_replace(COALESCE(contributor_name, 'Unknown'), '\\s+', ' ', 'g'))) AS donor_key
      FROM contributions
      WHERE filer_id = '${escapeSql(filerId)}'
    ), representatives AS (
      SELECT donor_key, name,
        ROW_NUMBER() OVER (PARTITION BY donor_key ORDER BY COUNT(*) DESC, name ASC) AS representative_rank
      FROM normalized
      GROUP BY donor_key, name
    ), aggregated AS (
      SELECT donor_key, SUM(amount) AS total, COUNT(*) AS count
      FROM normalized
      GROUP BY donor_key
    )
    SELECT representatives.name, aggregated.total, aggregated.count
    FROM aggregated
    JOIN representatives ON representatives.donor_key = aggregated.donor_key
      AND representatives.representative_rank = 1
    ORDER BY aggregated.total DESC
    LIMIT ${limit}
  `);

  return results.map(r => ({
    name: r.name,
    total: Number(r.total),
    count: Number(r.count),
  }));
}

// Get contributions for a filer
export async function getContributionsForFiler(
  filerId: string,
  limit: number = 100
): Promise<Contribution[]> {
  await initDuckDB();

  return query<Contribution>(`
    SELECT * FROM contributions
    WHERE filer_id = '${escapeSql(filerId)}'
    ORDER BY date DESC
    LIMIT ${limit}
  `);
}

// Format currency
export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

// Format date
export function formatDate(dateVal: string | number): string {
  if (!dateVal) return '';

  if (typeof dateVal === 'number' || /^\d{8}$/.test(dateVal.toString())) {
    return formatDateInt(Number(dateVal));
  }

  const date = new Date(dateVal);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Verified against TEC report 100775163 on 2026-11-29. */
export function getTecReportUrl(reportId?: number | string, receivedDate?: number): string | null {
  if (!reportId || !receivedDate) return null;
  const year = String(receivedDate).slice(0, 4);
  if (!/^\d{4}$/.test(year)) return null;
  return `https://prd.tecprd.ethicsefile.com/public/cf/${year}/pdfs/ScrubbedReport_${encodeURIComponent(String(reportId))}.PDF`;
}

// Get timeline data for a filer (monthly aggregations)
export interface TimelineDataPoint {
  date: string;
  contributions: number;
  expenditures: number;
  cumulativeContributions: number;
  cumulativeExpenditures: number;
  cashOnHand: number;
}

export async function getTimelineData(
  filerId: string,
  dateFrom?: string,
  dateTo?: string
): Promise<TimelineDataPoint[]> {
  await initDuckDB();

  const dateConditions: string[] = [];
  if (dateFrom) dateConditions.push(`date >= ${dateToInt(dateFrom)}`);
  if (dateTo) dateConditions.push(`date <= ${dateToInt(dateTo)}`);
  const dateWhere = dateConditions.length > 0 ? ` AND ${dateConditions.join(' AND ')}` : '';

  // Get monthly contributions
  const contribResults = await query<{ month: string; total: number }>(`
    SELECT
      strftime(
        make_date(
          CAST(FLOOR(date / 10000) AS INTEGER),
          CAST(FLOOR((date % 10000) / 100) AS INTEGER),
          1
        ),
        '%Y-%m-01'
      ) as month,
      SUM(amount) as total
    FROM contributions
    WHERE filer_id = '${escapeSql(filerId)}'${dateWhere}
    GROUP BY month
    ORDER BY month
  `);

  // Get monthly expenditures
  const expendResults = await query<{ month: string; total: number }>(`
    SELECT
      strftime(
        make_date(
          CAST(FLOOR(date / 10000) AS INTEGER),
          CAST(FLOOR((date % 10000) / 100) AS INTEGER),
          1
        ),
        '%Y-%m-01'
      ) as month,
      SUM(amount) as total
    FROM expenditures
    WHERE filer_id = '${escapeSql(filerId)}'${dateWhere}
    GROUP BY month
    ORDER BY month
  `);

  // Merge into timeline
  const contribMap = new Map(contribResults.map(r => [r.month, Number(r.total)]));
  const expendMap = new Map(expendResults.map(r => [r.month, Number(r.total)]));

  // Get all months
  const allMonths = new Set([...contribMap.keys(), ...expendMap.keys()]);
  const sortedMonths = Array.from(allMonths).sort();

  let cumulativeContrib = 0;
  let cumulativeExpend = 0;

  return sortedMonths.map(month => {
    const contributions = contribMap.get(month) || 0;
    const expenditures = expendMap.get(month) || 0;
    cumulativeContrib += contributions;
    cumulativeExpend += expenditures;

    return {
      date: month,
      contributions,
      expenditures,
      cumulativeContributions: cumulativeContrib,
      cumulativeExpenditures: cumulativeExpend,
      cashOnHand: cumulativeContrib - cumulativeExpend,
    };
  });
}

// Report-based timeline (uses actual reported totals and COH)
export interface ReportTimelinePoint {
  date: string;
  periodStart: string;
  periodEnd: string;
  contributions: number;
  expenditures: number;
  cashOnHand: number | null;
  loanBalance: number | null;
}

export async function getReportTimeline(
  filerId: string,
  dateFrom?: string,
  dateTo?: string
): Promise<ReportTimelinePoint[]> {
  await initDuckDB();

  const conditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (dateFrom) {
    const fromInt = dateToInt(dateFrom);
    conditions.push(`CAST(period_end AS INTEGER) >= ${fromInt}`);
  }
  if (dateTo) {
    const toInt = dateToInt(dateTo);
    conditions.push(`CAST(period_end AS INTEGER) <= ${toInt}`);
  }

  const results = await query<{
    period_start: string;
    period_end: string;
    total_contributions: number;
    total_expenditures: number;
    cash_on_hand: number | null;
    loan_balance: number | null;
  }>(`
    SELECT period_start, period_end, total_contributions, total_expenditures,
           cash_on_hand, loan_balance
    FROM reports_by_filer
    WHERE ${conditions.join(' AND ')}
    -- Some older filings were re-filed without TEC flagging the original as
    -- superseded; keep only the latest copy of each period.
    QUALIFY ROW_NUMBER() OVER (
      PARTITION BY period_start, period_end, form_type
      ORDER BY received_date DESC, report_id DESC
    ) = 1
    ORDER BY period_end ASC
  `);

  return results.map(r => ({
    date: r.period_end || '',
    periodStart: r.period_start || '',
    periodEnd: r.period_end || '',
    contributions: Number(r.total_contributions || 0),
    expenditures: Number(r.total_expenditures || 0),
    cashOnHand: r.cash_on_hand != null ? Number(r.cash_on_hand) : null,
    loanBalance: r.loan_balance != null ? Number(r.loan_balance) : null,
  }));
}

// Get top donors with date filtering
export async function getTopDonorsFiltered(
  filerId: string,
  limit: number = 10,
  dateFrom?: string,
  dateTo?: string,
  includeConduits = false,
): Promise<{ name: string; total: number; count: number }[]> {
  await initDuckDB();

  if (!dateFrom && !dateTo && await ensureParquetView('filer_top_contributors', 'filer_top_contributors.parquet')) {
    const compact = await query<{ contributor_name: string; total_amount: number; gift_count: number }>(`
      SELECT contributor_name, total_amount, gift_count
      FROM filer_top_contributors
      WHERE filer_id = '${escapeSql(filerId)}'${includeConduits ? '' : ' AND via_conduit_filer = false'}
      ORDER BY rank
      LIMIT ${limit}
    `);
    if (compact.length) {
      return compact.map(row => ({ name: row.contributor_name, total: Number(row.total_amount), count: Number(row.gift_count) }));
    }
  }

  const conditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (!includeConduits) conditions.push('via_conduit_filer = false');
  if (dateFrom) conditions.push(`date >= ${dateToInt(dateFrom)}`);
  if (dateTo) conditions.push(`date <= ${dateToInt(dateTo)}`);

  const results = await query<{ name: string; total: number; count: number }>(`
    WITH normalized AS (
      SELECT
        COALESCE(contributor_name, 'Unknown') AS name,
        amount,
        UPPER(TRIM(regexp_replace(COALESCE(contributor_name, 'Unknown'), '\\s+', ' ', 'g'))) AS donor_key
      FROM contributions
      WHERE ${conditions.join(' AND ')}
    ), representatives AS (
      SELECT donor_key, name,
        ROW_NUMBER() OVER (PARTITION BY donor_key ORDER BY COUNT(*) DESC, name ASC) AS representative_rank
      FROM normalized
      GROUP BY donor_key, name
    ), aggregated AS (
      SELECT donor_key, SUM(amount) AS total, COUNT(*) AS count
      FROM normalized
      GROUP BY donor_key
    )
    SELECT representatives.name, aggregated.total, aggregated.count
    FROM aggregated
    JOIN representatives ON representatives.donor_key = aggregated.donor_key
      AND representatives.representative_rank = 1
    ORDER BY aggregated.total DESC
    LIMIT ${limit}
  `);

  return results.map(r => ({
    name: r.name,
    total: Number(r.total),
    count: Number(r.count),
  }));
}

// Get filer stats with date filtering
export async function getFilerStatsFiltered(
  filerId: string,
  dateFrom?: string,
  dateTo?: string
): Promise<{
  totalContributions: number;
  totalExpended: number;
  contributionCount: number;
  expenditureCount: number;
  dateRange: { earliest: number | null; latest: number | null };
}> {
  await initDuckDB();

  if (!dateFrom && !dateTo && await ensureParquetView('filer_summary', 'filer_summary.parquet')) {
    const summary = await query<{ total: number; count: number; expenditures: number; expenditure_count: number; earliest: number; latest: number }>(`
      SELECT
        COALESCE(SUM(contribution_total), 0) AS total,
        COALESCE(SUM(contribution_count), 0) AS count,
        COALESCE(SUM(expenditure_total), 0) AS expenditures,
        COALESCE(SUM(expenditure_count), 0) AS expenditure_count,
        MIN(first_date) AS earliest,
        MAX(last_date) AS latest
      FROM filer_summary
      WHERE filer_id = '${escapeSql(filerId)}' AND summary_kind IN ('contributions', 'expenditures')
    `);
    const row = summary[0];
    if (row) {
      return {
        totalContributions: Number(row.total || 0),
        totalExpended: Number(row.expenditures || 0),
        contributionCount: Number(row.count || 0),
        expenditureCount: Number(row.expenditure_count || 0),
        dateRange: {
          earliest: row.earliest ? Number(row.earliest) : null,
          latest: row.latest ? Number(row.latest) : null,
        },
      };
    }
  }

  const conditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (dateFrom) conditions.push(`date >= ${dateToInt(dateFrom)}`);
  if (dateTo) conditions.push(`date <= ${dateToInt(dateTo)}`);
  const whereClause = conditions.join(' AND ');

  const contribStats = await query<{ total: number; count: number; earliest: number; latest: number }>(`
    SELECT
      COALESCE(SUM(amount), 0) as total,
      COUNT(*) as count,
      MIN(date) as earliest,
      MAX(date) as latest
    FROM contributions
    WHERE ${whereClause}
  `);

  const expendStats = await query<{ total: number; count: number; earliest: number; latest: number }>(`
    SELECT
      COALESCE(SUM(amount), 0) as total,
      COUNT(*) as count,
      MIN(date) as earliest,
      MAX(date) as latest
    FROM expenditures
    WHERE ${whereClause}
  `);

  const earliestDates = [contribStats[0]?.earliest, expendStats[0]?.earliest].filter(Boolean);
  const latestDates = [contribStats[0]?.latest, expendStats[0]?.latest].filter(Boolean);

  return {
    totalContributions: Number(contribStats[0]?.total || 0),
    totalExpended: Number(expendStats[0]?.total || 0),
    contributionCount: Number(contribStats[0]?.count || 0),
    expenditureCount: Number(expendStats[0]?.count || 0),
    dateRange: {
      earliest: earliestDates.length > 0 ? Math.min(...earliestDates.map(Number)) : null,
      latest: latestDates.length > 0 ? Math.max(...latestDates.map(Number)) : null,
    },
  };
}

// ============================================
// UNPAGINATED SEARCH FUNCTIONS
// Return full result sets with SQL-level sorting
// ============================================

export interface FullSearchResult<T> {
  data: T[];
  totalCount: number;
  capped: boolean;
}

const DEFAULT_RESULT_CAP = 5000;

// Fetch one row past the cap first; only pay for a second full scan to
// count matches when the result set is actually larger than the cap.
async function cappedQuery<T>(
  select: string,
  from: string,
  orderBy: string,
  cap: number
): Promise<FullSearchResult<T>> {
  const rows = await query<T>(`${select} ${from} ${orderBy} LIMIT ${cap + 1}`);
  if (rows.length <= cap) {
    return { data: rows, totalCount: rows.length, capped: false };
  }
  const countResult = await query<{ count: number }>(`SELECT COUNT(*) as count ${from}`);
  return { data: rows.slice(0, cap), totalCount: Number(countResult[0]?.count || 0), capped: true };
}

export interface ContributorIndexRow {
  normalized_name: string;
  last_name_key?: string;
  source_names_text?: string;
  source_names?: string[];
  middle_initial?: string;
  contributor_zip5?: string;
  contributor_city?: string;
  contributor_state?: string;
  contributor_type?: string;
  gift_count: number;
  total_amount: number;
  first_date: number;
  last_date: number;
}

export interface ContributorSearchGroup {
  normalized_name: string;
  contributor_name: string;
  contributor_zip5?: string;
  contributor_city?: string;
  contributor_state?: string;
  contributor_type?: string;
  gift_count: number;
  total_amount: number;
  first_date: number;
  last_date: number;
}

export interface ContributorRecipientSummary {
  filer_id: string;
  filer_name: string;
  party: string | null;
  gifts: number;
  total: number;
  first_date: number;
  last_date: number;
}

export interface ContributorPageData {
  name: string;
  zip: string;
  transactions: Contribution[];
  total: number;
  giftCount: number;
  firstDate: number | null;
  lastDate: number | null;
  recipients: ContributorRecipientSummary[];
  yearly: { year: string; total: number }[];
  variants: { employer: string; occupation: string; count: number }[];
  payees: { target_name: string; target_city?: string; target_state?: string }[];
  capped: boolean;
  excludedConduitGifts: number;
}

function sqlStringList(values: string[]): string {
  return values.length ? values.map(value => `'${escapeSql(value)}'`).join(', ') : "''";
}

function indexSourceNames(rows: ContributorIndexRow[]): string[] {
  return Array.from(new Set(rows.flatMap(row => {
    if (row.source_names_text) return row.source_names_text.split('|||').filter(Boolean);
    if (Array.isArray(row.source_names)) return row.source_names;
    return typeof row.source_names === 'string' ? [row.source_names] : [];
  }).filter(Boolean)));
}

function normalizedPrefixUpperBound(prefix: string): string {
  if (!prefix) return '';
  const chars = Array.from(prefix);
  const last = chars.length - 1;
  chars[last] = String.fromCharCode(chars[last].charCodeAt(0) + 1);
  return chars.join('');
}

const CONTRIBUTOR_GROUP_SORT_COLUMNS: Record<string, string> = {
  contributor_name: 'contributor_name',
  contributor_city: 'contributor_city',
  contributor_type: 'contributor_type',
  gift_count: 'gift_count',
  total_amount: 'total_amount',
  first_date: 'first_date',
  last_date: 'last_date',
};

/**
 * Search the compact contributor indexes and return one row per donor name
 * and location. Fast paths use literal range/equality predicates on the
 * sorted keys; the explicit slow mode is the only path that applies contains
 * to an index column.
 */
export async function searchContributorGroups(
  filters: SearchFilters,
  sort?: SortParams,
  cap = 200,
): Promise<FullSearchResult<ContributorSearchGroup>> {
  await initDuckDB();

  const normalizedQuery = filters.query ? normalizeDisplayName(filters.query) : '';
  const indexReady = await ensureParquetView('contributor_index', 'contributor_index.parquet');
  if (!indexReady) return { data: [], totalCount: 0, capped: false };

  const groupConditions: string[] = [];
  if (filters.amountMin !== undefined) groupConditions.push(`total_amount >= ${filters.amountMin}`);
  if (filters.amountMax !== undefined) groupConditions.push(`total_amount <= ${filters.amountMax}`);
  if (filters.contributorType) groupConditions.push(`contributor_type = '${escapeSql(filters.contributorType)}'`);
  if (filters.zipCode) groupConditions.push(`contributor_zip5 LIKE '${escapeSql(filters.zipCode)}%'`);
  // A grouped row is relevant when any of its gifts overlaps the requested
  // date window. Totals remain the published all-time group totals.
  if (filters.dateFrom) groupConditions.push(`last_date >= ${dateToInt(filters.dateFrom)}`);
  if (filters.dateTo) groupConditions.push(`first_date <= ${dateToInt(filters.dateTo)}`);
  const groupWhere = groupConditions.length ? `WHERE ${groupConditions.join(' AND ')}` : '';

  const surnameProjection = `
    SELECT normalized_name,
      normalized_name AS contributor_name,
      contributor_zip5, contributor_city, contributor_state, contributor_type,
      gift_count, total_amount, first_date, last_date
    FROM`;
  // contributor_index also holds nickname expansions (is_alias). Show and link
  // those under the reported name, or the records page would find nothing.
  const projection = `
    SELECT normalized_name,
      CASE WHEN is_alias THEN source_names[1] ELSE normalized_name END AS contributor_name,
      contributor_zip5, contributor_city, contributor_state, contributor_type,
      gift_count, total_amount, first_date, last_date
    FROM`;
  let candidateSql: string;
  if (filters.containsNames && normalizedQuery) {
    candidateSql = `${projection} contributor_index
      WHERE contains(normalized_name, '${escapeSql(normalizedQuery)}')`;
  } else if (normalizedQuery && !normalizedQuery.includes(' ')) {
    const upper = normalizedPrefixUpperBound(normalizedQuery);
    const surnameReady = await ensureParquetView('contributor_surname_index', 'contributor_surname_index.parquet');
    const surname = surnameReady
      ? `${surnameProjection} contributor_surname_index WHERE last_name_key = '${escapeSql(normalizedQuery)}'`
      : `SELECT normalized_name,
          normalized_name AS contributor_name,
          contributor_zip5, contributor_city, contributor_state, contributor_type,
          gift_count, total_amount, first_date, last_date
        FROM contributor_index WHERE false`;
    const prefix = `${projection} contributor_index
      WHERE normalized_name >= '${escapeSql(normalizedQuery)}'
        AND normalized_name < '${escapeSql(upper)}'`;
    candidateSql = `SELECT * FROM (${surname} UNION ALL ${prefix}) candidates`;
  } else if (normalizedQuery) {
    const upper = normalizedPrefixUpperBound(normalizedQuery);
    candidateSql = `${projection} contributor_index
      WHERE normalized_name >= '${escapeSql(normalizedQuery)}'
        AND normalized_name < '${escapeSql(upper)}'`;
  } else {
    candidateSql = `${projection} contributor_index`;
  }

  const groupedFrom = `FROM (
    WITH candidates AS (
      ${candidateSql}
    ), deduped AS (
      SELECT *, ROW_NUMBER() OVER (
        PARTITION BY normalized_name, contributor_zip5, contributor_city, contributor_state
        ORDER BY total_amount DESC, contributor_name
      ) AS row_number
      FROM candidates
    )
    SELECT normalized_name, contributor_name, contributor_zip5, contributor_city,
      contributor_state, contributor_type, gift_count, total_amount, first_date, last_date
    FROM deduped
    WHERE row_number = 1
  ) groups ${groupWhere}`;

  let orderBy = 'ORDER BY total_amount DESC, contributor_name ASC';
  if (sort && CONTRIBUTOR_GROUP_SORT_COLUMNS[sort.column]) {
    const direction = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${CONTRIBUTOR_GROUP_SORT_COLUMNS[sort.column]} ${direction}, contributor_name ASC`;
  }
  return cappedQuery<ContributorSearchGroup>(
    'SELECT *',
    groupedFrom,
    orderBy,
    cap,
  );
}

async function contributorIndexRows(name: string, zip?: string, city?: string): Promise<ContributorIndexRow[]> {
  if (!(await ensureParquetView('contributor_index', 'contributor_index.parquet'))) return [];
  const conditions = [`normalized_name = '${escapeSql(normalizeDisplayName(name))}'`];
  if (zip) conditions.push(`contributor_zip5 = '${escapeSql(zip)}'`);
  if (city) conditions.push(`UPPER(contributor_city) = UPPER('${escapeSql(city)}')`);
  try {
    return await query<ContributorIndexRow>(`SELECT normalized_name, array_to_string(source_names, '|||') AS source_names_text, middle_initial,
      contributor_zip5, contributor_city, contributor_state, contributor_type,
      gift_count, total_amount, first_date, last_date
      FROM contributor_index
      WHERE ${conditions.join(' AND ')}`);
  } catch {
    // A pre-index schema can still serve the transaction search; this fallback
    // is intentionally narrower and is used only when the index is absent.
    return [];
  }
}

async function attachEntityFilerIds(rows: Contribution[]): Promise<Contribution[]> {
  const entityRows = rows.filter(row => row.contributor_type === 'ENTITY' && row.contributor_name);
  if (!entityRows.length || !(await ensureParquetView('identity_links', 'identity_links.parquet'))) return rows;
  const names = Array.from(new Set(entityRows.map(row => row.contributor_name).filter(Boolean))) as string[];
  const links = await query<{ source_name: string; source_city?: string; source_state?: string; target_filer_id?: string }>(`
    SELECT source_name, source_city, source_state, target_filer_id
    FROM identity_links
    WHERE link_type = 'entity_filer' AND source_name IN (${sqlStringList(names)})
  `).catch(() => []);
  const byKey = new Map<string, string>();
  for (const link of links) {
    if (link.target_filer_id) byKey.set(`${link.source_name}|${link.source_city || ''}|${link.source_state || ''}`, link.target_filer_id);
  }
  return rows.map(row => {
    if (row.contributor_type !== 'ENTITY' || !row.contributor_name) return row;
    const exact = byKey.get(`${row.contributor_name}|${row.contributor_city || ''}|${row.contributor_state || ''}`)
      || byKey.get(`${row.contributor_name}||`);
    return exact ? { ...row, entity_filer_id: exact } : row;
  });
}

export async function getContributorPageData(
  name: string,
  zip?: string,
  options: { city?: string; employer?: string; includePre2020?: boolean; includeConduits?: boolean } = {},
): Promise<ContributorPageData> {
  await initDuckDB();
  const normalized = normalizeDisplayName(name);
  const sourceNames = [name];
  const contributorView = normalized ? await contributorSearchView(normalized) : null;
  const sourceCondition = `contributor_name_key = '${escapeSql(normalized)}'`;
  const conditions = [sourceCondition];
  if (zip) conditions.push(`contributor_zip5 = '${escapeSql(zip)}'`);
  if (options.city) conditions.push(`UPPER(contributor_city) = UPPER('${escapeSql(options.city)}')`);
  if (options.employer) conditions.push(`contains(lower(COALESCE(contributor_employer, '')), lower('${escapeSql(options.employer)}'))`);
  const matchWhere = conditions.join(' AND ');
  let tableSql = options.includePre2020
    ? `(SELECT * FROM ${contributorView || 'contributions_by_contributor'} UNION ALL SELECT *, UPPER(TRIM(REGEXP_REPLACE(strip_accents(COALESCE(contributor_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))) AS contributor_name_key FROM pre2020_contributions)`
    : contributorView || 'contributions_by_contributor';
  if (options.includePre2020 && !(await ensureParquetView('pre2020_contributions', 'pre2020_contributions.parquet'))) {
    throw new Error('Pre-2020 records are not available in this data release.');
  }
  const where = options.includeConduits ? matchWhere : `${matchWhere} AND via_conduit_filer = false`;
  let stats: { total: number; gifts: number; first_date: number | null; last_date: number | null }[];
  let excludedConduit: { gifts: number }[];
  let recipients: ContributorRecipientSummary[];
  let yearly: { year: string; total: number }[];
  let variants: { employer: string; occupation: string; count: number }[];
  let transactions: Contribution[];
  let capped: boolean;

  // Exact name/ZIP pages are capped at 5,000 rows. Fetch the narrow display
  // projection once when the match fits, then derive the page summaries in
  // memory instead of rescanning the remote access file for each summary.
  let localMatches: Contribution[] | null = null;
  if (!options.includePre2020 && contributorView) {
    const boundedMatches = await query<Contribution>(`
      SELECT report_id, filer_id, filer_name, contribution_id, date, received_date, amount,
        in_kind, contributor_type, contributor_name, contributor_name_first,
        contributor_zip5, contributor_city, contributor_state, contributor_employer,
        contributor_occupation, via_conduit_filer
      FROM ${tableSql} WHERE ${matchWhere} LIMIT ${DEFAULT_RESULT_CAP + 1}
    `);
    if (boundedMatches.length <= DEFAULT_RESULT_CAP) {
      localMatches = boundedMatches.sort((a, b) => Number(b.date) - Number(a.date));
    }
  }

  if (localMatches) {
    const included = options.includeConduits
      ? localMatches
      : localMatches.filter(row => !row.via_conduit_filer);
    const totals = included.map(row => Number(row.amount || 0));
    const dates = included.map(row => Number(row.date || 0)).filter(Boolean);
    stats = [{
      total: totals.reduce((sum, amount) => sum + amount, 0),
      gifts: included.length,
      first_date: dates.length ? Math.min(...dates) : null,
      last_date: dates.length ? Math.max(...dates) : null,
    }];
    excludedConduit = [{ gifts: localMatches.filter(row => row.via_conduit_filer).length }];

    const filerIds = Array.from(new Set(included.map(row => row.filer_id).filter(Boolean)));
    const filerRows = filerIds.length
      ? await query<{ id: string; party?: string }>(`SELECT id, party FROM filers WHERE id IN (${sqlStringList(filerIds)})`)
      : [];
    const parties = new Map(filerRows.map(row => [row.id, row.party || null]));
    const recipientMap = new Map<string, ContributorRecipientSummary>();
    for (const row of included) {
      const current = recipientMap.get(row.filer_id) || {
        filer_id: row.filer_id,
        filer_name: row.filer_name || row.filer_id,
        party: parties.get(row.filer_id) || null,
        gifts: 0,
        total: 0,
        first_date: Number(row.date),
        last_date: Number(row.date),
      };
      current.gifts += 1;
      current.total += Number(row.amount || 0);
      current.first_date = Math.min(current.first_date, Number(row.date));
      current.last_date = Math.max(current.last_date, Number(row.date));
      recipientMap.set(row.filer_id, current);
    }
    recipients = Array.from(recipientMap.values()).sort((a, b) => b.total - a.total);

    const yearlyMap = new Map<string, number>();
    const variantsMap = new Map<string, { employer: string; occupation: string; count: number }>();
    for (const row of included) {
      const year = String(row.date).slice(0, 4);
      yearlyMap.set(year, (yearlyMap.get(year) || 0) + Number(row.amount || 0));
      const employer = row.contributor_employer?.trim() || 'Not reported';
      const occupation = row.contributor_occupation?.trim() || 'Not reported';
      const key = `${employer}\u0000${occupation}`;
      const variant = variantsMap.get(key) || { employer, occupation, count: 0 };
      variant.count += 1;
      variantsMap.set(key, variant);
    }
    yearly = Array.from(yearlyMap, ([year, total]) => ({ year, total })).sort((a, b) => a.year.localeCompare(b.year));
    variants = Array.from(variantsMap.values()).sort((a, b) => b.count - a.count).slice(0, 50);
    transactions = included;
    capped = false;
  } else {
    const statsRows = await query<{ total: number; gifts: number; first_date: number; last_date: number }>(`
      SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS gifts, MIN(date) AS first_date, MAX(date) AS last_date
      FROM ${tableSql} WHERE ${where}
    `);
    stats = statsRows;
    excludedConduit = await query<{ gifts: number }>(`
      SELECT COUNT(*) AS gifts FROM ${tableSql} WHERE ${matchWhere} AND via_conduit_filer = true
    `).catch(() => [{ gifts: 0 }]);
    recipients = await query<ContributorRecipientSummary>(`
      SELECT c.filer_id, MAX(c.filer_name) AS filer_name, MAX(f.party) AS party,
        COUNT(*) AS gifts, SUM(c.amount) AS total, MIN(c.date) AS first_date, MAX(c.date) AS last_date
      FROM ${tableSql} c LEFT JOIN filers f ON c.filer_id = f.id
      WHERE ${where}
      GROUP BY c.filer_id ORDER BY total DESC
    `);
    yearly = await query<{ year: string; total: number }>(`
      SELECT SUBSTR(CAST(date AS VARCHAR), 1, 4) AS year, SUM(amount) AS total
      FROM ${tableSql} WHERE ${where} GROUP BY year ORDER BY year
    `);
    variants = await query<{ employer: string; occupation: string; count: number }>(`
      SELECT COALESCE(NULLIF(TRIM(contributor_employer), ''), 'Not reported') AS employer,
        COALESCE(NULLIF(TRIM(contributor_occupation), ''), 'Not reported') AS occupation,
        COUNT(*) AS count FROM ${tableSql} WHERE ${where}
      GROUP BY employer, occupation ORDER BY count DESC LIMIT 50
    `);
    transactions = await query<Contribution>(`
      SELECT * FROM ${tableSql} WHERE ${where} ORDER BY date DESC LIMIT ${DEFAULT_RESULT_CAP + 1}
    `);
    capped = transactions.length > DEFAULT_RESULT_CAP;
  }
  await ensureParquetView('identity_links', 'identity_links.parquet');
  const payees = await query<{ target_name: string; target_city?: string; target_state?: string }>(`
    SELECT DISTINCT target_name, target_city, target_state FROM identity_links
    WHERE link_type = 'contributor_payee'
      AND source_name IN (${sqlStringList(sourceNames)})
    ORDER BY target_name LIMIT 100
  `).catch(() => []);

  return {
    name,
    zip: zip || '',
    transactions: await attachEntityFilerIds(transactions.slice(0, DEFAULT_RESULT_CAP)),
    total: Number(stats[0]?.total || 0),
    giftCount: Number(stats[0]?.gifts || 0),
    firstDate: stats[0]?.first_date ? Number(stats[0].first_date) : null,
    lastDate: stats[0]?.last_date ? Number(stats[0].last_date) : null,
    recipients: recipients.map(row => ({ ...row, gifts: Number(row.gifts), total: Number(row.total) })),
    yearly: yearly.map(row => ({ year: row.year, total: Number(row.total) })),
    variants: variants.map(row => ({ ...row, count: Number(row.count) })),
    payees,
    capped,
    excludedConduitGifts: Number(excludedConduit[0]?.gifts || 0),
  };
}

export interface ExpenditureAddress {
  expenditure_id: number;
  payee_street_1?: string;
  payee_street_2?: string;
  payee_city?: string;
  payee_state?: string;
  payee_postal_code?: string;
}

export async function getExpenditureAddress(expenditureId: string | number): Promise<ExpenditureAddress | null> {
  await initDuckDB();
  if (!(await ensureParquetView('expenditure_addresses', 'expenditure_addresses.parquet'))) return null;
  const rows = await query<ExpenditureAddress>(`
    SELECT * FROM expenditure_addresses WHERE expenditure_id = ${Number(expenditureId)} LIMIT 1
  `);
  return rows[0] || null;
}

export interface Loan {
  loan_id: number;
  filer_id: string;
  lender_name?: string;
  date: number;
  amount: number;
  interest_rate?: number;
  maturity_date?: number;
  is_candidate_loan?: boolean;
  description?: string;
}

export interface CandidateLink {
  filer_id: string;
  spender_name?: string;
  beneficiary_candidate_id?: string;
  beneficiary_name?: string;
  date: number;
  amount: number;
  description?: string;
}

export async function getLoansForFiler(filerId: string): Promise<Loan[]> {
  await initDuckDB();
  return query<Loan>(`SELECT * FROM loans WHERE filer_id = '${escapeSql(filerId)}' ORDER BY date DESC`);
}

export async function getCandidateLinksForFiler(filerId: string): Promise<CandidateLink[]> {
  await initDuckDB();
  return query<CandidateLink>(`SELECT l.*, f.name AS spender_name
    FROM candidate_links l LEFT JOIN filers f ON l.filer_id = f.id
    WHERE l.beneficiary_candidate_id = '${escapeSql(filerId)}' OR l.beneficiary_filer_id = '${escapeSql(filerId)}'
    ORDER BY l.date DESC`);
}

// Search contributions — full result set with SQL sorting
export async function searchContributionsFull(
  filters: SearchFilters,
  sort?: SortParams,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<Contribution>> {
  await initDuckDB();

  const conditions: string[] = [];
  const normalizedQuery = filters.query ? normalizeDisplayName(filters.query) : '';
  const contributorView = normalizedQuery ? await contributorSearchView(normalizedQuery) : null;
  const useContributorAccessFile = Boolean(contributorView);
  const tableName = contributorView || 'contributions';

  if (filters.query) {
    if (useContributorAccessFile && normalizedQuery) {
      conditions.push(`contributor_name_key = '${escapeSql(normalizedQuery)}'`);
    } else {
      const indexed = await contributorIndexRows(filters.query, filters.zipCode);
      const sourceNames = indexSourceNames(indexed);
      conditions.push(sourceNames.length
        ? `contributor_name IN (${sqlStringList(sourceNames)})`
        : `contains(lower(contributor_name), lower('${escapeSql(filters.query)}'))`);
    }
  }
  if (filters.dateFrom) {
    conditions.push(`date >= ${dateToInt(filters.dateFrom)}`);
  }
  if (filters.dateTo) {
    conditions.push(`date <= ${dateToInt(filters.dateTo)}`);
  }
  if (filters.amountMin !== undefined) {
    conditions.push(`amount >= ${filters.amountMin}`);
  }
  if (filters.amountMax !== undefined) {
    conditions.push(`amount <= ${filters.amountMax}`);
  }
  if (filters.contributorType) {
    conditions.push(`contributor_type = '${escapeSql(filters.contributorType)}'`);
  }
  if (filters.filerId) {
    conditions.push(`filer_id = '${escapeSql(filters.filerId)}'`);
  }
  const conduit = conduitPredicate(filters.includeConduits);
  if (conduit) conditions.push(conduit);
  if (filters.zipCode && !filters.query) {
    conditions.push(`contributor_zip5 LIKE '${escapeSql(filters.zipCode)}%'`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderBy = 'ORDER BY date DESC';
  if (sort && CONTRIBUTION_SORT_COLUMNS[sort.column]) {
    const col = CONTRIBUTION_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  const result = await cappedQuery<Contribution>(useContributorAccessFile ? `SELECT * EXCLUDE (contributor_name_key)` : `SELECT *`, `FROM ${tableName} ${whereClause}`, orderBy, cap);
  return { ...result, data: await attachEntityFilerIds(result.data) };
}

// Search filers — full result set with SQL sorting
export async function searchFilersFull(
  filters: SearchFilters,
  sort?: SortParams,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<Filer>> {
  await initDuckDB();

  const conditions: string[] = [];

  if (filters.query) {
    conditions.push(`contains(lower(name), lower('${escapeSql(filters.query)}'))`);
  }
  if (filters.party) {
    conditions.push(`party = '${escapeSql(filters.party)}'`);
  }
  if (filters.officeType) {
    conditions.push(`(office_held = '${escapeSql(filters.officeType)}' OR office_sought = '${escapeSql(filters.officeType)}')`);
  }
  if (filters.district) {
    conditions.push(`(district_held = '${escapeSql(filters.district)}' OR district_sought = '${escapeSql(filters.district)}')`);
  }
  if (filters.filerType) {
    conditions.push(`type = '${escapeSql(filters.filerType)}'`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderBy = 'ORDER BY name ASC';
  if (sort && FILER_SORT_COLUMNS[sort.column]) {
    const col = FILER_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  return cappedQuery<Filer>(`SELECT *`, `FROM filers ${whereClause}`, orderBy, cap);
}

// Search expenditures — full result set with SQL sorting
export async function searchExpendituresFull(
  filters: SearchFilters,
  sort?: SortParams,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<Expenditure>> {
  await initDuckDB();

  const conditions: string[] = [];
  const needsJoin = filters.party || filters.filerType || filters.officeType || filters.district;
  const colPrefix = needsJoin ? 'e.' : '';

  if (filters.query) {
    conditions.push(`contains(lower(${colPrefix}payee_name), lower('${escapeSql(filters.query)}'))`);
  }
  if (filters.dateFrom) {
    conditions.push(`${colPrefix}date >= ${dateToInt(filters.dateFrom)}`);
  }
  if (filters.dateTo) {
    conditions.push(`${colPrefix}date <= ${dateToInt(filters.dateTo)}`);
  }
  if (filters.amountMin !== undefined) {
    conditions.push(`${colPrefix}amount >= ${filters.amountMin}`);
  }
  if (filters.amountMax !== undefined) {
    conditions.push(`${colPrefix}amount <= ${filters.amountMax}`);
  }
  if (filters.filerId) {
    conditions.push(`${colPrefix}filer_id = '${escapeSql(filters.filerId)}'`);
  }
  if (filters.zipCode) {
    conditions.push(`${colPrefix}payee_zip5 LIKE '${escapeSql(filters.zipCode)}%'`);
  }
  if (filters.filerName) {
    conditions.push(`contains(lower(${colPrefix}filer_name), lower('${escapeSql(filters.filerName)}'))`);
  }
  if (filters.city) {
    conditions.push(`contains(lower(${colPrefix}payee_city), lower('${escapeSql(filters.city)}'))`);
  }
  if (filters.state) {
    if (filters.state === 'TX') {
      conditions.push(`(${colPrefix}payee_state = 'TX' OR ${colPrefix}payee_state = 'TEXAS' OR ${colPrefix}payee_state ILIKE 'Texas')`);
    } else {
      conditions.push(`${colPrefix}payee_state = '${escapeSql(filters.state)}'`);
    }
  }
  if (filters.expenditureCategory) {
    conditions.push(`(${colPrefix}category = '${escapeSql(filters.expenditureCategory)}' OR ${colPrefix}category_code = '${escapeSql(filters.expenditureCategory)}')`);
  }
  if (filters.party) {
    conditions.push(`f.party = '${escapeSql(filters.party)}'`);
  }
  if (filters.filerType) {
    conditions.push(`f.type = '${escapeSql(filters.filerType)}'`);
  }
  if (filters.officeType) {
    conditions.push(`(f.office_held = '${escapeSql(filters.officeType)}' OR f.office_sought = '${escapeSql(filters.officeType)}')`);
  }
  if (filters.district) {
    conditions.push(`(f.district_held = '${escapeSql(filters.district)}' OR f.district_sought = '${escapeSql(filters.district)}')`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const fromClause = needsJoin ? `expenditures e JOIN filers f ON e.filer_id = f.id` : 'expenditures';
  const selectCols = needsJoin ? 'e.*' : '*';

  let orderBy = 'ORDER BY date DESC';
  if (sort && EXPENDITURE_SORT_COLUMNS[sort.column]) {
    const col = EXPENDITURE_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${colPrefix}${col} ${dir}`;
  }

  return cappedQuery<Expenditure>(`SELECT ${selectCols}`, `FROM ${fromClause} ${whereClause}`, orderBy, cap);
}

// Get contributions for a filer — full result set with SQL sorting
export async function getContributionsForFilerFull(
  filerId: string,
  sort?: SortParams,
  dateFrom?: string,
  dateTo?: string,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<Contribution>> {
  await initDuckDB();

  const conditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (dateFrom) conditions.push(`date >= ${dateToInt(dateFrom)}`);
  if (dateTo) conditions.push(`date <= ${dateToInt(dateTo)}`);
  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  let orderBy = 'ORDER BY date DESC';
  if (sort && CONTRIBUTION_SORT_COLUMNS[sort.column]) {
    const col = CONTRIBUTION_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  const result = await cappedQuery<Contribution>(`SELECT *`, `FROM contributions ${whereClause}`, orderBy, cap);
  return { ...result, data: await attachEntityFilerIds(result.data) };
}

export async function getExpendituresForFilerFull(
  filerId: string,
  sort?: SortParams,
  dateFrom?: string,
  dateTo?: string,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<Expenditure>> {
  await initDuckDB();

  const conditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (dateFrom) conditions.push(`date >= ${dateToInt(dateFrom)}`);
  if (dateTo) conditions.push(`date <= ${dateToInt(dateTo)}`);
  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  let orderBy = 'ORDER BY date DESC';
  if (sort && EXPENDITURE_SORT_COLUMNS[sort.column]) {
    const col = EXPENDITURE_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  return cappedQuery<Expenditure>(`SELECT *`, `FROM expenditures ${whereClause}`, orderBy, cap);
}

export async function getLedgerForFilerFull(
  filerId: string,
  sort?: SortParams,
  dateFrom?: string,
  dateTo?: string,
  cap: number = DEFAULT_RESULT_CAP
): Promise<FullSearchResult<LedgerTransaction>> {
  await initDuckDB();

  const contributionConditions = [`filer_id = '${escapeSql(filerId)}'`];
  const expenditureConditions = [`filer_id = '${escapeSql(filerId)}'`];
  if (dateFrom) {
    const fromInt = dateToInt(dateFrom);
    contributionConditions.push(`date >= ${fromInt}`);
    expenditureConditions.push(`date >= ${fromInt}`);
  }
  if (dateTo) {
    const toInt = dateToInt(dateTo);
    contributionConditions.push(`date <= ${toInt}`);
    expenditureConditions.push(`date <= ${toInt}`);
  }

  const contributionWhere = contributionConditions.join(' AND ');
  const expenditureWhere = expenditureConditions.join(' AND ');

  const ledgerSql = `
    SELECT
      CAST(contribution_id AS VARCHAR) as id,
      'contribution' as transaction_type,
      'in' as direction,
      filer_id,
      filer_name,
      COALESCE(contributor_name, 'Unknown') as name,
      contributor_city as counterparty_city,
      contributor_state as counterparty_state,
      amount,
      date,
      received_date,
      NULL as category,
      description
    FROM contributions
    WHERE ${contributionWhere}
    UNION ALL
    SELECT
      CAST(expenditure_id AS VARCHAR) as id,
      'expenditure' as transaction_type,
      'out' as direction,
      filer_id,
      filer_name,
      COALESCE(payee_name, 'Unknown') as name,
      payee_city as counterparty_city,
      payee_state as counterparty_state,
      amount,
      date,
      received_date,
      COALESCE(category, category_code) as category,
      description
    FROM expenditures
    WHERE ${expenditureWhere}
  `;

  let orderBy = 'ORDER BY date DESC';
  if (sort && LEDGER_SORT_COLUMNS[sort.column]) {
    const col = LEDGER_SORT_COLUMNS[sort.column];
    const dir = sort.direction === 'asc' ? 'ASC' : 'DESC';
    orderBy = `ORDER BY ${col} ${dir}`;
  }

  return cappedQuery<LedgerTransaction>(`SELECT *`, `FROM (${ledgerSql}) ledger`, orderBy, cap);
}

export function isDuckDBReady(): boolean {
  return initialized;
}

export async function waitForInit(): Promise<void> {
  await initDuckDB();
}
