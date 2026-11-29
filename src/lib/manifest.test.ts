import { describe, expect, test } from 'bun:test';
import { parseDataManifest } from './duckdb';

describe('schema v2 manifest parsing', () => {
  test('accepts lazy file metadata', () => {
    const manifest = parseDataManifest({
      schema: 2,
      version: 'synthetic',
      built_at: '2026-01-01T00:00:00Z',
      data_through: 20260101,
      files: [{ name: 'pre2020_contributions.parquet', size: 12, sha256: 'x', rows: 1, lazy: true }],
      stats: { filers: 1, reports: 1, contributions: 1, expenditures: 1 },
    });
    expect(manifest.files[0].lazy).toBe(true);
  });

  test('rejects schema 1 or malformed entries', () => {
    expect(() => parseDataManifest({ schema: 1, files: [] })).toThrow();
    expect(() => parseDataManifest({ schema: 2, files: [{ name: 'x' }] })).toThrow();
  });
});
