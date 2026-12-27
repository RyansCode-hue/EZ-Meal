# EZ Meal — Security notes

_Last reviewed: 2026-12-27, friends' cookbooks._

## Who can get in

- **Public sign-up is closed** on the hosted Supabase project (`[auth] enable_signup = false`, applied with `supabase config push`). Anyone who finds the site sees a login page and nothing else.
- **A code is the only door.** The `redeem-invite` Edge Function creates an account in one step, but only with a valid code. A household invite code joins that household. A friend code (`FR` prefix, single use, 14 days) starts a separate household connected to the sender's cookbook, and works for new accounts only if the sending household has `can_invite_households`; households started from a friend code do not. It runs under the service role, validates every field, refuses more than 10 failed attempts per hour from one address (`invite_attempts` table), and deletes the account again if joining fails so no orphan logins exist. Passwords pass through it to Supabase Auth over TLS and are never logged. Codes are 8 hex characters and can be rotated from settings.
- Accounts can also still be created from the dashboard when needed.
- Email/password only. Email confirmation is on. Site URL and redirect list point at the website and the app scheme.
- Each account belongs to exactly one household (unique index on `household_members.user_id`). Joining needs the household's invite code, which can be rotated from settings.

## What each person can see

- **Row Level Security on every table.** Policies compare `household_id` to `current_household_id()`, a `security definer` helper that reads the caller's membership. Members read and write only their household's rows; `household_members` rows can be edited only by their own user.
- **Privileges are explicit.** `authenticated` has table grants; `anon` has none on tables or functions (`20260904000000_grants.sql`); `service_role` is granted explicitly for the two functions that run under it (`20260909100000_service_role_grants.sql`). An unauthenticated request cannot read a table even if a policy were wrong.
- **Friends' cookbooks.** The recipes policies are still household-only. Connected households (`cookbook_links`) read each other's recipes only through `friend_*` security definer functions, which skip recipes marked `is_private` and return no ratings, notes, or cooking history. Links and codes can be written only by functions. Either side can disconnect; copies already saved remain.
- **Members cannot change tenancy.** Update privileges on `household_members` and `households` are limited to preference and settings columns, so `household_id` and `can_invite_households` are out of reach of the app.
- **Storage** bucket `recipe-photos` is private. Objects live under `<household_id>/…` and policies allow access only to that folder, plus read access to a photo while a connected household's visible recipe uses it. The app reads through short-lived signed URLs.
- `app_settings` (the trigger's callback URL) has RLS with no policies: only the database owner reads it.
- `notification_log` is readable by household members, never writable from the app.

## Server-side functions

- All Edge Functions verify the caller through the Auth server (`_shared/auth.ts`) and require household membership, then act as the caller so RLS still applies. Gateway JWT verification is off because it cannot verify every key type; the in-function check is the control.
- **Claude key** lives only in Supabase function secrets (`ANTHROPIC_API_KEY`). `CLAUDE_MODEL` picks the model. `ANTHROPIC_WORKSPACE_ID` is needed only when the key is organization-level rather than workspace-scoped. Nothing AI-related ships in the app bundle.
- **Monthly AI cap.** Every household shares one Claude bill, so each has an allowance (`households.ai_monthly_cap_usd`, $5 by default, calendar month in UTC). `askClaude()` in `_shared/claude.ts` is the only path to Claude: it counts the input, sets aside the worst-case cost with `begin_ai_call()` under a row lock, refuses if that would pass the cap, then records the real cost. Members can read their total (`ai_budget()`) but cannot change the cap or the usage log. Prices live in `_shared/pricing.ts`; an unlisted model is charged at the highest rate.
- Input limits: text ≤ 20k chars, ≤ 4 recipe photos, ≤ 3 pantry photos, ≤ 8 chat turns of ≤ 2k chars, image types restricted to JPEG/PNG/WebP.
- **URL import** refuses non-http(s) schemes, loopback, link-local and private ranges, and IPv6 literals; follows redirects with a 15 s timeout; caps HTML at 3 MB; only copies an image if it is image/jpeg|png|webp and ≤ 8 MB.
- **notify-partner** is called by a database trigger, not the app. It has no caller auth by design; it re-reads the entry under the service role, refuses unknown entries, only pushes to other members who opted in, throttles to one message per household per 2 minutes, and never includes anything but the actor's display name, the meal title, and the day.
- All function failures return a specific message to the user and log `{fn, requestId, householdId, error}`.

## Client

- Supabase publishable key is public by design; RLS is the boundary.
- Sessions persist in AsyncStorage (localStorage on the web). Sign-out clears the persisted query cache so the next account never sees stale data.
- Persisted query cache holds household data for up to 24 h on the device; that is the offline feature and is acceptable for a two-person household app.
- No secrets, keys, or environment-specific values in the repo: `.env` is gitignored; EAS holds the two public values for builds.

## Known gaps and follow-ups

- Push tokens are stored in plaintext on `household_members` (visible to the other member). Acceptable for a household; would need a private table for a larger user base.
- The `notify-partner` webhook is unauthenticated. Worst case: a spurious "your partner changed the plan" message about a real entry. A shared secret via Vault would close this if it ever matters.
- Password reset is not built; the dashboard can send a reset email. Signed-in members can change their password in settings.
