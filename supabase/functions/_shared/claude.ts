import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'npm:@supabase/supabase-js@2';
import type { Caller } from './auth.ts';
import { costUsd, isPriced, nextReset } from './pricing.ts';

// Which Claude model the recipe features use. Override without a redeploy:
//   supabase secrets set CLAUDE_MODEL=claude-sonnet-5
// Per parsed recipe (about 1.5K tokens in, 800 out): Opus 5 ~3 cents,
// Sonnet 5 ~1 cent, Haiku 4.5 ~0.5 cents.
export const MODEL = Deno.env.get('CLAUDE_MODEL') ?? 'claude-sonnet-5';

function anthropicClient(): Anthropic {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY is not set for this function. Run: supabase secrets set ANTHROPIC_API_KEY=sk-ant-...');
  }
  // Organization-level keys carry no workspace, so the API needs one named per
  // request. Workspace-scoped keys work without it.
  const workspaceId = Deno.env.get('ANTHROPIC_WORKSPACE_ID')?.trim();
  return new Anthropic({ apiKey, defaultHeaders: workspaceId ? { 'anthropic-workspace-id': workspaceId } : undefined });
}

/** The household's monthly allowance cannot cover this request. The message is shown to the user. */
export class AiLimitError extends Error {}

type Request = Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>;

// The only way the functions call Claude. Sets aside the request's worst-case
// cost against the household's monthly cap, makes the call, then records what
// it really cost. Throws AiLimitError when the cap would be passed.
export async function askClaude(caller: Caller, fn: string, params: Request): Promise<Anthropic.Message> {
  const client = anthropicClient();
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) throw new Error('service credentials missing');
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  if (!isPriced(MODEL)) console.warn(JSON.stringify({ fn, warn: 'no price listed for model; charging the highest rate', model: MODEL }));

  const { input_tokens } = await client.messages.countTokens({ model: MODEL, system: params.system, messages: params.messages, output_config: params.output_config });
  const { data, error } = await admin
    .rpc('begin_ai_call', { p_household: caller.householdId, p_user: caller.userId, p_fn: fn, p_model: MODEL, p_hold_usd: costUsd(MODEL, input_tokens, params.max_tokens) })
    .single<{ usage_id: string | null; spent_usd: number; cap_usd: number }>();
  if (error) throw new Error(`could not check the AI allowance: ${error.message}`);
  if (!data.usage_id) {
    const cap = `$${Number(data.cap_usd).toFixed(2)}`;
    throw new AiLimitError(`This would go over your household's ${cap} AI limit for the month ($${Number(data.spent_usd).toFixed(2)} used). It resets on ${nextReset(new Date())}. Everything that does not use AI still works.`);
  }

  let message: Anthropic.Message;
  try {
    message = await client.messages.create({ ...params, model: MODEL });
  } catch (e) {
    // An error reply from the API is not billed. After a dropped connection the
    // request may have run, so its hold stays.
    if (e instanceof Anthropic.APIError && !(e instanceof Anthropic.APIConnectionError)) {
      const { error: dErr } = await admin.from('ai_usage').delete().eq('id', data.usage_id);
      if (dErr) console.error(JSON.stringify({ fn, householdId: caller.householdId, usageId: data.usage_id, error: `hold not released: ${dErr.message}` }));
    }
    throw e;
  }
  const { usage } = message;
  const { error: uErr } = await admin
    .from('ai_usage')
    .update({ cost_usd: costUsd(MODEL, usage.input_tokens, usage.output_tokens), input_tokens: usage.input_tokens, output_tokens: usage.output_tokens })
    .eq('id', data.usage_id);
  // The hold is at least the real cost, so the total stays on the safe side.
  if (uErr) console.error(JSON.stringify({ fn, householdId: caller.householdId, usageId: data.usage_id, error: `cost not recorded, hold kept: ${uErr.message}` }));
  return message;
}

// Maps SDK errors to something the app can show. Returns [status, message].
export function describeAnthropicError(e: unknown): [number, string] {
  if (e instanceof AiLimitError) return [429, e.message];
  if (e instanceof Anthropic.AuthenticationError) return [500, 'The recipe assistant is not configured correctly (API key rejected).'];
  if (e instanceof Anthropic.RateLimitError) return [429, 'The recipe assistant is busy. Try again in a minute.'];
  if (e instanceof Anthropic.APIConnectionError) return [502, 'Could not reach the recipe assistant. Check your connection and try again.'];
  // The API's own message names the bad field; it is safe to show and saves a trip to the logs.
  if (e instanceof Anthropic.APIError) return [502, `The recipe assistant returned an error (${e.status}): ${e.message}`];
  if (e instanceof Error && e.message.startsWith('ANTHROPIC_API_KEY')) return [500, 'The recipe assistant is not set up yet (missing API key).'];
  return [500, 'The recipe assistant failed. Try again.'];
}
