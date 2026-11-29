export interface NormalizedPersonName {
  normalized: string;
  first: string;
  middleInitial: string;
  last: string;
}

/** Normalize a display name the same way the search indexes do. */
export function normalizeDisplayName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Parse the simple person-name shape used by TEC's contributor fields. The
 * last token is the surname; a single token between first and last is treated
 * as a middle initial. Extra tokens remain part of the middle field so two
 * genuinely different middle names are not silently merged.
 */
export function parsePersonName(value: string): NormalizedPersonName {
  const normalized = normalizeDisplayName(value);
  const parts = normalized ? normalized.split(' ') : [];
  const first = parts[0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const middle = parts.length > 2 ? parts.slice(1, -1).join(' ') : '';
  return {
    normalized,
    first,
    middleInitial: middle.length === 1 ? middle : middle.replace(/[^A-Z0-9]/g, ''),
    last,
  };
}

// The full published Carlton Northern list is used while building the
// Parquet index. These common pairs keep client-side validation predictable
// and make the rule directly testable without shipping a 78 KB CSV to every
// page.
export const COMMON_NICKNAMES: Record<string, string[]> = {
  ALEXANDER: ['ALEX', 'ALEXANDER'],
  ELIZABETH: ['BETH', 'BETTY', 'ELIZA', 'LIZ', 'LIZZY'],
  JAMES: ['JAMIE', 'JIM', 'JIMMY'],
  JOHN: ['JACK', 'JOHNNY'],
  MARGARET: ['MAGGIE', 'MEG', 'PEGGY'],
  ROBERT: ['BOB', 'BOBBY', 'ROB'],
  WILLIAM: ['BILL', 'BILLY', 'WILL', 'WILLIE'],
};

export function nicknameEquivalent(left: string, right: string): boolean {
  const a = normalizeDisplayName(left);
  const b = normalizeDisplayName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return Object.entries(COMMON_NICKNAMES).some(([formal, nicknames]) => {
    const names = new Set([formal, ...nicknames]);
    return names.has(a) && names.has(b);
  });
}

/** Names match only when non-empty middle initials agree. */
export function samePersonName(left: string, right: string): boolean {
  const a = parsePersonName(left);
  const b = parsePersonName(right);
  if (!a.first || !a.last || !b.first || !b.last) return false;
  if (!nicknameEquivalent(a.first, b.first) || a.last !== b.last) return false;
  return !a.middleInitial || !b.middleInitial || a.middleInitial === b.middleInitial;
}

export function middleInitialGroup(value: string): string {
  return parsePersonName(value).middleInitial;
}
