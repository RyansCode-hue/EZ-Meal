import { costUsd, isPriced, nextReset } from '../../supabase/functions/_shared/pricing';

describe('costUsd', () => {
  it('prices input and output separately', () => {
    expect(costUsd('claude-sonnet-5', 1_000_000, 0)).toBe(2);
    expect(costUsd('claude-sonnet-5', 1500, 800)).toBeCloseTo(0.011, 9);
  });
  it('charges an unlisted model at least as much as any listed one', () => {
    expect(isPriced('claude-future')).toBe(false);
    for (const m of ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-4-5']) expect(costUsd('claude-future', 1000, 1000)).toBeGreaterThanOrEqual(costUsd(m, 1000, 1000));
  });
});

describe('nextReset', () => {
  it('is the first of the next month, across a year end', () => {
    expect(nextReset(new Date('2026-12-27T12:00:00Z'))).toBe('January 1');
    expect(nextReset(new Date('2027-01-31T23:59:00Z'))).toBe('February 1');
  });
});
