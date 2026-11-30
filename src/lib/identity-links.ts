export function normalizedIdentityName(value: string | null | undefined): string {
  return (value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

/** Empty locality is unknown; a populated mismatch blocks an identity link. */
export function compatibleLocation(
  sourceCity: string | null | undefined,
  sourceState: string | null | undefined,
  targetCity: string | null | undefined,
  targetState: string | null | undefined,
): boolean {
  const compatible = (left: string | null | undefined, right: string | null | undefined) => {
    const a = (left || '').trim().toUpperCase();
    const b = (right || '').trim().toUpperCase();
    return !a || !b || a === b;
  };
  return compatible(sourceCity, targetCity) && compatible(sourceState, targetState);
}

export function entityFilerLinkAllowed(
  sourceName: string,
  targetName: string,
  sourceCity?: string,
  sourceState?: string,
  targetCity?: string,
  targetState?: string,
): boolean {
  return normalizedIdentityName(sourceName) !== ''
    && normalizedIdentityName(sourceName) === normalizedIdentityName(targetName)
    && compatibleLocation(sourceCity, sourceState, targetCity, targetState);
}
