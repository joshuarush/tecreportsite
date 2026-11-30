import { describe, expect, test } from 'bun:test';
import { blockBounds, parseByteRange } from './range-cache';

describe('range block math', () => {
  test('maps a range spanning blocks to aligned block numbers', () => {
    expect(parseByteRange('bytes=1048570-1048580', 3 * 1024 * 1024)).toEqual({ start: 1048570, end: 1048580, firstBlock: 0, lastBlock: 1 });
  });
  test('clamps an open-ended range to the file', () => {
    expect(parseByteRange('bytes=2097152-', 2200000)).toEqual({ start: 2097152, end: 2199999, firstBlock: 2, lastBlock: 2 });
    expect(blockBounds(2, 2200000)).toEqual([2097152, 2199999]);
  });
  test('rejects malformed and unsatisfiable ranges', () => {
    expect(parseByteRange(null, 100)).toBeNull();
    expect(parseByteRange('bytes=100-99', 1000)).toBeNull();
    expect(parseByteRange('bytes=1000-', 1000)).toBeNull();
  });
});
