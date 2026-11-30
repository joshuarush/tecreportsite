import { describe, expect, test } from 'bun:test';
import { middleInitialGroup, normalizeDisplayName, samePersonName } from './name-normalization';
import fixture from '../../scripts/refresh/name_normalization_fixture.json';

describe('name normalization', () => {
  test('normalizes punctuation and whitespace', () => {
    expect(normalizeDisplayName('  Jane  Q.  Public ')).toBe('JANE Q PUBLIC');
  });

  test('accepts a published common nickname pair', () => {
    expect(samePersonName('William M. Public', 'Bill M Public')).toBe(true);
  });

  test('keeps different middle initials in separate groups', () => {
    expect(middleInitialGroup('Jane A Public')).toBe('A');
    expect(middleInitialGroup('Jane B Public')).toBe('B');
    expect(samePersonName('Jane A Public', 'Jane B Public')).toBe(false);
  });

  test('matches the pipeline normalization fixture', () => {
    for (const row of fixture) expect(normalizeDisplayName(row.input)).toBe(row.key);
  });

  test('matches the SQL key rules for entity prefixes and numeric punctuation', () => {
    expect(normalizeDisplayName('Acme, LLC #2')).toBe('ACME LLC 2');
    expect(normalizeDisplayName('  North-Star  PAC ')).toBe('NORTH STAR PAC');
    expect(normalizeDisplayName('García & Sons')).toBe('GARCIA SONS');
  });
});
