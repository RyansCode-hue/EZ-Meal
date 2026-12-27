// Claude API prices in USD per million tokens, from
// https://platform.claude.com/docs/en/about-claude/pricing. When changing
// CLAUDE_MODEL to a model not listed here, add its price; until then it is
// charged at UNLISTED, the highest rate, so the monthly cap cannot be passed.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};
const UNLISTED = { input: 10, output: 50 };

export function isPriced(model: string): boolean {
  return model in PRICES;
}

/** Cost in USD. Prompt caching is not used, so all input is at the base rate. */
export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = PRICES[model] ?? UNLISTED;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

/** "January 1": when the allowance next resets (calendar month, UTC). */
export function nextReset(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}
