export type Operator = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with' |
  'greater_than' | 'less_than' | 'between' | 'in_list' | 'is_empty' | 'is_not_empty' | 'regex';

export type LogicalOperator = 'AND' | 'OR';

export interface Condition {
  id: string;
  field: string;
  operator: Operator;
  value: string;
  value2?: string;
}

export interface ConditionGroup {
  id: string;
  logicalOperator: LogicalOperator;
  conditions: (Condition | ConditionGroup)[];
}

export interface FieldDefinition {
  value: string;
  label: string;
  type: 'text' | 'number' | 'date';
}

export type DataSource = 'contributions' | 'expenditures' | 'filers' | 'reports';

export const FIELDS: Record<DataSource, FieldDefinition[]> = {
  contributions: [
    { value: 'contributor_name', label: 'Contributor Name', type: 'text' },
    { value: 'filer_name', label: 'Recipient (Filer)', type: 'text' },
    { value: 'filer_id', label: 'Filer ID', type: 'text' },
    { value: 'amount', label: 'Amount', type: 'number' },
    { value: 'date', label: 'Contribution Date', type: 'date' },
    { value: 'contributor_type', label: 'Contributor Type', type: 'text' },
    { value: 'contributor_city', label: 'Contributor City', type: 'text' },
    { value: 'contributor_state', label: 'Contributor State', type: 'text' },
    { value: 'contributor_zip', label: 'Contributor Zip', type: 'text' },
    { value: 'contributor_employer', label: 'Employer', type: 'text' },
    { value: 'contributor_occupation', label: 'Occupation', type: 'text' },
    { value: 'description', label: 'Description', type: 'text' },
    { value: 'contribution_type', label: 'Contribution Type', type: 'text' },
    { value: 'in_kind_description', label: 'In-Kind Description', type: 'text' },
    { value: 'received_date', label: 'Report Filed Date', type: 'date' },
  ],
  expenditures: [
    { value: 'payee_name', label: 'Payee Name', type: 'text' },
    { value: 'filer_name', label: 'Payer (Filer)', type: 'text' },
    { value: 'filer_id', label: 'Filer ID', type: 'text' },
    { value: 'amount', label: 'Amount', type: 'number' },
    { value: 'date', label: 'Expenditure Date', type: 'date' },
    { value: 'category', label: 'Category', type: 'text' },
    { value: 'expenditure_type', label: 'Expenditure Type', type: 'text' },
    { value: 'payee_city', label: 'Payee City', type: 'text' },
    { value: 'payee_state', label: 'Payee State', type: 'text' },
    { value: 'payee_zip', label: 'Payee Zip', type: 'text' },
    { value: 'description', label: 'Description', type: 'text' },
    { value: 'reimbursement_expected', label: 'Reimbursement Expected', type: 'text' },
    { value: 'received_date', label: 'Report Filed Date', type: 'date' },
  ],
  filers: [
    { value: 'name', label: 'Filer Name', type: 'text' },
    { value: 'id', label: 'Filer ID', type: 'text' },
    { value: 'type', label: 'Filer Type', type: 'text' },
    { value: 'party', label: 'Party', type: 'text' },
    { value: 'office_held', label: 'Office Held', type: 'text' },
    { value: 'office_sought', label: 'Office Sought', type: 'text' },
    { value: 'district_held', label: 'District Held', type: 'text' },
    { value: 'district_sought', label: 'District Sought', type: 'text' },
    { value: 'office_district', label: 'Office/District', type: 'text' },
    { value: 'status', label: 'Status', type: 'text' },
    { value: 'city', label: 'City', type: 'text' },
    { value: 'state', label: 'State', type: 'text' },
    { value: 'effective_start', label: 'Effective Start', type: 'date' },
    { value: 'effective_stop', label: 'Effective Stop', type: 'date' },
  ],
  reports: [
    { value: 'filer_name', label: 'Filer Name', type: 'text' },
    { value: 'filer_id', label: 'Filer ID', type: 'text' },
    { value: 'report_type', label: 'Report Type', type: 'text' },
    { value: 'period_start', label: 'Period Start', type: 'date' },
    { value: 'period_end', label: 'Period End', type: 'date' },
    { value: 'filed_date', label: 'Filed Date', type: 'date' },
    { value: 'total_contributions', label: 'Total Contributions', type: 'number' },
    { value: 'total_expenditures', label: 'Total Expenditures', type: 'number' },
    { value: 'cash_on_hand', label: 'Cash on Hand', type: 'number' },
    { value: 'loans_outstanding', label: 'Loans Outstanding', type: 'number' },
    { value: 'beginning_balance', label: 'Beginning Balance', type: 'number' },
  ],
};

export const DEFAULT_ORDER_BY: Record<DataSource, string> = {
  contributions: 'date DESC',
  expenditures: 'date DESC',
  filers: 'name ASC',
  reports: 'period_end DESC',
};

const OPERATOR_TYPES: Record<Operator, ('text' | 'number' | 'date')[]> = {
  equals: ['text', 'number', 'date'],
  not_equals: ['text', 'number', 'date'],
  contains: ['text'],
  not_contains: ['text'],
  starts_with: ['text'],
  ends_with: ['text'],
  greater_than: ['number', 'date'],
  less_than: ['number', 'date'],
  between: ['number', 'date'],
  in_list: ['text'],
  is_empty: ['text', 'number', 'date'],
  is_not_empty: ['text', 'number', 'date'],
  regex: ['text'],
};

export function escapeSql(value: string): string {
  return value.replace(/'/g, "''");
}

export function dateToInt(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid date: ${value || '(empty)'}`);
  }

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Invalid date: ${value}`);
  }

  return year * 10000 + month * 100 + day;
}

export function clampLimit(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(10_000, Math.max(1, Math.trunc(value)));
}

function getField(dataSource: DataSource, fieldName: string): FieldDefinition {
  const field = FIELDS[dataSource].find((candidate) => candidate.value === fieldName);
  if (!field) throw new Error(`Unknown field "${fieldName}" for ${dataSource}`);
  return field;
}

export function validateRegex(pattern: string): void {
  try {
    // DuckDB has its own regex implementation; this catches malformed patterns
    // before a query starts, while execution errors are surfaced by the caller.
    new RegExp(pattern);
  } catch {
    throw new Error('Invalid regular expression pattern');
  }
}

export function buildSqlCondition(condition: Condition, dataSource: DataSource): string {
  const field = getField(dataSource, condition.field);
  if (!OPERATOR_TYPES[condition.operator].includes(field.type)) {
    throw new Error(`Operator "${condition.operator}" cannot be used with ${field.type} fields`);
  }

  const { operator, value, value2 } = condition;
  if (operator === 'is_empty') return `${field.value} IS NULL`;
  if (operator === 'is_not_empty') return `${field.value} IS NOT NULL`;

  if (operator === 'regex') validateRegex(value);

  const literal = (input: string): string => field.type === 'date'
    ? String(dateToInt(input))
    : `'${escapeSql(input)}'`;

  switch (operator) {
    case 'equals': return `${field.value} = ${literal(value)}`;
    case 'not_equals': return `${field.value} != ${literal(value)}`;
    case 'contains': return `contains(lower(${field.value}), lower('${escapeSql(value)}'))`;
    case 'not_contains': return `NOT contains(lower(${field.value}), lower('${escapeSql(value)}'))`;
    case 'starts_with': return `${field.value} ILIKE '${escapeSql(value)}%'`;
    case 'ends_with': return `${field.value} ILIKE '%${escapeSql(value)}'`;
    case 'greater_than': return `${field.value} > ${literal(value)}`;
    case 'less_than': return `${field.value} < ${literal(value)}`;
    case 'between':
      if (!value2) throw new Error('Both values are required for a between condition');
      return `${field.value} BETWEEN ${literal(value)} AND ${literal(value2)}`;
    case 'in_list': {
      const items = value.split(',').map((item) => item.trim()).filter(Boolean);
      if (items.length === 0) throw new Error('At least one value is required for an IN condition');
      return `${field.value} IN (${items.map((item) => literal(item)).join(', ')})`;
    }
    case 'regex': return `regexp_matches(${field.value}, '${escapeSql(value)}')`;
  }
}

export function buildWhereClause(group: ConditionGroup, dataSource: DataSource): string {
  const parts: string[] = [];
  for (const item of group.conditions) {
    if ('conditions' in item) {
      const nested = buildWhereClause(item, dataSource);
      if (nested) parts.push(`(${nested})`);
    } else if (item.value || item.operator === 'is_empty' || item.operator === 'is_not_empty') {
      parts.push(buildSqlCondition(item, dataSource));
    }
  }
  return parts.join(` ${group.logicalOperator} `);
}

export interface SortSpec {
  column: string;
  direction: 'asc' | 'desc';
}

export interface AggregationSpec {
  enabled: boolean;
  groupBy: string[];
  metrics: ('sum' | 'count' | 'avg' | 'min' | 'max')[];
  sortBy: string;
  sortDir: 'asc' | 'desc';
}

export interface BuiltQuery {
  sql: string;
  countSql: string;
  limit: number;
}

function validateIdentifier(dataSource: DataSource, identifier: string): void {
  if (!FIELDS[dataSource].some((field) => field.value === identifier)) {
    throw new Error(`Unknown field "${identifier}" for ${dataSource}`);
  }
}

export function buildQuerySql(
  dataSource: DataSource,
  rootGroup: ConditionGroup,
  aggregation: AggregationSpec,
  requestedLimit: number,
  sortState?: SortSpec | null,
): BuiltQuery {
  const limit = clampLimit(requestedLimit);
  const where = buildWhereClause(rootGroup, dataSource);
  const whereSql = where ? `WHERE ${where}` : '';

  if (aggregation.enabled && aggregation.groupBy.length > 0) {
    aggregation.groupBy.forEach((field) => validateIdentifier(dataSource, field));
    const groupBy = aggregation.groupBy.join(', ');
    const metrics: string[] = [];
    if (aggregation.metrics.includes('sum')) metrics.push('SUM(amount) as _sum');
    if (aggregation.metrics.includes('count')) metrics.push('COUNT(*) as _count');
    if (aggregation.metrics.includes('avg')) metrics.push('AVG(amount) as _avg');
    if (aggregation.metrics.includes('min')) metrics.push('MIN(amount) as _min');
    if (aggregation.metrics.includes('max')) metrics.push('MAX(amount) as _max');
    const metricSql = metrics.length > 0 ? `, ${metrics.join(', ')}` : '';
    const aggregateSortColumns = new Set([
      ...aggregation.groupBy,
      ...aggregation.metrics.map((metric) => `_${metric}`),
    ]);
    const orderBy = sortState
      ? (() => {
          if (!aggregateSortColumns.has(sortState.column)) {
            throw new Error(`Unknown aggregation sort field "${sortState.column}"`);
          }
          return `ORDER BY ${sortState.column} ${sortState.direction === 'asc' ? 'ASC' : 'DESC'}`;
        })()
      : (() => {
          const sortColumn = `_${aggregation.sortBy}`;
          if (!aggregateSortColumns.has(sortColumn)) {
            throw new Error(`Unknown aggregation sort field "${aggregation.sortBy}"`);
          }
          return `ORDER BY ${sortColumn} ${aggregation.sortDir.toUpperCase()}`;
        })();

    return {
      sql: `SELECT ${groupBy}${metricSql} FROM ${dataSource} ${whereSql} GROUP BY ${groupBy} ${orderBy} LIMIT ${limit}`,
      countSql: `SELECT COUNT(DISTINCT (${groupBy})) as count FROM ${dataSource} ${whereSql}`,
      limit,
    };
  }

  const orderBy = sortState
    ? (() => {
        validateIdentifier(dataSource, sortState.column);
        return `ORDER BY ${sortState.column} ${sortState.direction === 'asc' ? 'ASC' : 'DESC'}`;
      })()
    : `ORDER BY ${DEFAULT_ORDER_BY[dataSource]}`;

  return {
    sql: `SELECT * FROM ${dataSource} ${whereSql} ${orderBy} LIMIT ${limit}`,
    countSql: `SELECT COUNT(*) as count FROM ${dataSource} ${whereSql}`,
    limit,
  };
}
