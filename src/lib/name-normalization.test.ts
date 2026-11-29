import { describe, expect, test } from 'bun:test';
import { middleInitialGroup, normalizeDisplayName, samePersonName } from './name-normalization';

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
});
