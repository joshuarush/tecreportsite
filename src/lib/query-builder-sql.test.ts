import { describe, expect, test } from 'bun:test';
import {
  buildQuerySql,
  buildSqlCondition,
  buildWhereClause,
  clampLimit,
  dateToInt,
  escapeSql,
  type ConditionGroup,
} from './query-builder-sql';

const condition = (overrides: Partial<ConditionGroup['conditions'][number]> = {}) => ({
  id: 'condition',
  field: 'contributor_name',
  operator: 'equals' as const,
  value: 'O\'Brien',
  ...overrides,
});

describe('query builder SQL compiler', () => {
  test('escapes SQL string literals', () => {
    expect(escapeSql("O'Brien")).toBe("O''Brien");
    expect(buildSqlCondition(condition(), 'contributions')).toBe("contributor_name = 'O''Brien'");
  });

  test('whitelists fields for the selected data source', () => {
    expect(() => buildSqlCondition({ ...condition(), field: 'name' }, 'contributions')).toThrow('Unknown field');
    expect(() => buildQuerySql('filers', {
      id: 'root', logicalOperator: 'AND', conditions: [condition()],
    }, { enabled: false, groupBy: [], metrics: [], sortBy: 'sum', sortDir: 'desc' }, 10)).toThrow('Unknown field');
  });

  test('converts all date predicates to integer literals', () => {
    expect(dateToInt('2026-02-03')).toBe(20260203);
    expect(buildSqlCondition({ ...condition(), field: 'date', operator: 'equals', value: '2026-02-03' }, 'contributions'))
      .toBe('date = 20260203');
    expect(buildSqlCondition({ ...condition(), field: 'date', operator: 'not_equals', value: '2026-02-03' }, 'contributions'))
      .toBe('date != 20260203');
    expect(buildSqlCondition({ ...condition(), field: 'date', operator: 'greater_than', value: '2026-02-03' }, 'contributions'))
      .toBe('date > 20260203');
    expect(buildSqlCondition({ ...condition(), field: 'date', operator: 'less_than', value: '2026-02-03' }, 'contributions'))
      .toBe('date < 20260203');
    expect(buildSqlCondition({ ...condition(), field: 'date', operator: 'between', value: '2026-01-01', value2: '2026-12-31' }, 'contributions'))
      .toBe('date BETWEEN 20260101 AND 20261231');
    expect(() => dateToInt('2026-02-30')).toThrow('Invalid date');
  });

  test('escapes and trims IN-list values', () => {
    expect(buildSqlCondition({ ...condition(), operator: 'in_list', value: "one, O'Brien, two" }, 'contributions'))
      .toBe("contributor_name IN ('one', 'O''Brien', 'two')");
  });

  test('validates regular expressions before SQL execution', () => {
    expect(() => buildSqlCondition({ ...condition(), operator: 'regex', value: '[' }, 'contributions'))
      .toThrow('Invalid regular expression');
  });

  test('clamps limits and emits a bounded query', () => {
    expect(clampLimit(-4)).toBe(1);
    expect(clampLimit(Number.NaN)).toBe(1);
    expect(clampLimit(12_000)).toBe(10_000);
    const built = buildQuerySql('contributions', {
      id: 'root', logicalOperator: 'AND', conditions: [],
    }, { enabled: false, groupBy: [], metrics: [], sortBy: 'sum', sortDir: 'desc' }, 12_000);
    expect(built.sql).toContain('LIMIT 10000');
  });

  test('supports nested boolean groups', () => {
    const root: ConditionGroup = {
      id: 'root',
      logicalOperator: 'AND',
      conditions: [
        condition({ value: 'Alice' }),
        { id: 'nested', logicalOperator: 'OR', conditions: [
          condition({ value: 'Bob' }),
          condition({ value: 'Carol' }),
        ] },
      ],
    };
    expect(buildWhereClause(root, 'contributions')).toBe("contributor_name = 'Alice' AND (contributor_name = 'Bob' OR contributor_name = 'Carol')");
  });
});
