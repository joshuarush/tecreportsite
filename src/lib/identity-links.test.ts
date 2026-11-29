import { describe, expect, test } from 'bun:test';
import { entityFilerLinkAllowed } from './identity-links';

describe('identity-link rules', () => {
  test('requires exact normalized names and compatible locality', () => {
    expect(entityFilerLinkAllowed('Synthetic PAC, Inc.', 'Synthetic PAC Inc.', 'Austin', 'TX', 'Austin', 'TX')).toBe(true);
    expect(entityFilerLinkAllowed('Synthetic PAC, Inc.', 'Synthetic PAC Inc.', 'Austin', 'TX', 'Dallas', 'TX')).toBe(false);
  });

  test('allows unknown locality but never a populated mismatch', () => {
    expect(entityFilerLinkAllowed('Synthetic PAC', 'Synthetic PAC', '', '', 'Austin', 'TX')).toBe(true);
    expect(entityFilerLinkAllowed('Synthetic PAC', 'Other PAC', 'Austin', 'TX', 'Austin', 'TX')).toBe(false);
  });
});
