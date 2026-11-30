export const RANGE_BLOCK_SIZE = 1024 * 1024;

export interface ByteRange {
  start: number;
  end: number;
  firstBlock: number;
  lastBlock: number;
}

export function parseByteRange(header: string | null, size: number, blockSize = RANGE_BLOCK_SIZE): ByteRange | null {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(header || '');
  if (!match || !Number.isSafeInteger(size) || size <= 0) return null;
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || start >= size || requestedEnd < start) return null;
  const end = Math.min(size - 1, requestedEnd);
  return { start, end, firstBlock: Math.floor(start / blockSize), lastBlock: Math.floor(end / blockSize) };
}

export function blockBounds(block: number, size: number, blockSize = RANGE_BLOCK_SIZE): [number, number] {
  const start = block * blockSize;
  return [start, Math.min(size - 1, start + blockSize - 1)];
}
