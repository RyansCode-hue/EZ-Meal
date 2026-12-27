import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@^4.0.0';
import { json, preflight } from '../_shared/http.ts';

// Creates an account in one step, gated on a valid code. Public sign-up stays
// closed at the Supabase level; this is the only door. Two kinds of code open it:
//   household invite code -> the account joins that household
//   friend code (FR...)   -> the account gets its own household, connected to
//                            the cookbook of the household that made the code

const FN = 'redeem-invite';
const MAX_ATTEMPTS_PER_HOUR = 10;

const Input = z.object({
  invite_code: z.string().trim().min(6).max(12),
  email: z.string().trim().email().max(200),
  password: z.string().max(200),
  display_name: z.string().trim().min(1).max(40),
  household_name: z.string().trim().max(80).optional(),
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const requestId = crypto.randomUUID();

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    console.error(JSON.stringify({ fn: FN, requestId, error: 'service credentials missing' }));
    return json({ error: 'Server is misconfigured.' }, 500);
  }
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const ip = (req.headers.get('x-forwarded-for') ?? req.headers.get('cf-connecting-ip') ?? 'unknown').split(',')[0].trim();

  // Throttle before doing anything else.
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await admin.from('invite_attempts').select('id', { count: 'exact', head: true }).eq('ip', ip).eq('succeeded', false).gte('created_at', since);
  if ((count ?? 0) >= MAX_ATTEMPTS_PER_HOUR) {
    console.warn(JSON.stringify({ fn: FN, requestId, warn: 'throttled', ip }));
    return json({ error: 'Too many attempts. Wait an hour and try again.' }, 429);
  }
  const recordAttempt = (succeeded: boolean) => admin.from('invite_attempts').insert({ ip, succeeded });

  let input: z.infer<typeof Input>;
  try {
    input = Input.parse(await req.json());
  } catch {
    await recordAttempt(false);
    return json({ error: 'Check the fields: a valid email, a password of at least 8 characters, your name, and the invite code.' }, 400);
  }

  // Strip anything that is not a code character: pasted text sometimes carries
  // spaces, dashes, or invisible characters.
  const code = input.invite_code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isFriendCode = code.startsWith('FR');
  const { data: household, error: hErr } = isFriendCode ? await friendCodeHousehold(admin, code) : await admin.from('households').select('id, name').eq('invite_code', code).maybeSingle();
  if (hErr) {
    console.error(JSON.stringify({ fn: FN, requestId, error: `household lookup: ${hErr.message}` }));
    return json({ error: `Could not check the invite code (${hErr.message}). Try again.` }, 500);
  }
  if (!household) {
    await recordAttempt(false);
    console.warn(JSON.stringify({ fn: FN, requestId, warn: 'code not found', length: code.length, head: code.slice(0, 2) }));
    return json({ error: isFriendCode ? 'That friend code was not found, was already used, or has expired. Ask for a new one.' : 'That invite code was not found. Check it with the person who sent it.' }, 404);
  }
  if (isFriendCode && !input.household_name) {
    return json({ error: 'Give your household a name.' }, 400);
  }
  // The code is checked first so the message points at the right field.
  if (input.password.length < 8) {
    await recordAttempt(false);
    return json({ error: 'Use a password of at least 8 characters.' }, 400);
  }

  const { data: created, error: cErr } = await admin.auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    user_metadata: { display_name: input.display_name },
  });
  if (cErr || !created.user) {
    await recordAttempt(false);
    const already = /already|exists|registered/i.test(cErr?.message ?? '');
    if (already) return json({ error: isFriendCode ? 'That email already has an account. Sign in, then enter the friend code under Recipes, Friends.' : 'That email already has an account. Sign in, then join with the invite code.' }, 409);
    console.error(JSON.stringify({ fn: FN, requestId, error: cErr?.message ?? 'no user returned' }));
    return json({ error: 'Could not create the account. Try again.' }, 500);
  }

  const { error: mErr } = isFriendCode
    ? await admin.rpc('start_household_from_friend_code', { p_user_id: created.user.id, p_code: code, p_household_name: input.household_name, p_display_name: input.display_name })
    : await admin.from('household_members').insert({ household_id: household.id, user_id: created.user.id, display_name: input.display_name });
  if (mErr) {
    // Do not leave an orphan account the person cannot use.
    await admin.auth.admin.deleteUser(created.user.id);
    await recordAttempt(false);
    console.error(JSON.stringify({ fn: FN, requestId, error: `membership: ${mErr.message}` }));
    return json({ error: `The account was not created because ${isFriendCode ? 'setting up' : 'joining'} the household failed. Try again.` }, 500);
  }

  await recordAttempt(true);
  console.log(JSON.stringify({ fn: FN, requestId, codeFrom: household.id, newHousehold: isFriendCode, userId: created.user.id }));
  return json({ ok: true, household: isFriendCode ? input.household_name : household.name });
});

// The household behind a usable friend code, if that household may bring in new
// accounts. start_household_from_friend_code() repeats the check under a lock.
async function friendCodeHousehold(admin: SupabaseClient, code: string) {
  const { data, error } = await admin
    .from('friend_codes')
    .select('household:households!friend_codes_household_id_fkey!inner(id, name, can_invite_households)')
    .eq('code', code)
    .is('used_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();
  const h = data?.household as unknown as { id: string; name: string; can_invite_households: boolean } | undefined;
  return { data: h?.can_invite_households ? { id: h.id, name: h.name } : null, error };
}
