-- Monthly AI allowance per household. Every household shares one Claude bill,
-- so each request sets aside its worst-case cost first and is refused when that
-- would pass the cap. The real cost replaces the hold afterwards; if a function
-- dies in between, the hold stays, so the total can read high but never low.

-- Changed only from the dashboard: the app's column grants on households do not
-- include it.
alter table households add column ai_monthly_cap_usd numeric(8,2) not null default 5 check (ai_monthly_cap_usd >= 0);

create table ai_usage (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  fn text not null,
  model text not null,
  -- The hold until the call finishes, then the actual cost.
  cost_usd numeric(10,6) not null check (cost_usd >= 0),
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default now()
);
create index ai_usage_household_month_idx on ai_usage(household_id, created_at);
alter table ai_usage enable row level security;
-- No policies: written by the Edge Functions, read through ai_budget().
revoke all on ai_usage from anon, authenticated;
grant all on ai_usage to service_role;

-- Months are calendar months in UTC.
create or replace function ai_spent_this_month(p_household uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(cost_usd), 0) from ai_usage
  where household_id = p_household and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;

-- Returns the usage row's id, or a null id when the hold does not fit.
create or replace function begin_ai_call(p_household uuid, p_user uuid, p_fn text, p_model text, p_hold_usd numeric)
returns table (usage_id uuid, spent_usd numeric, cap_usd numeric)
language plpgsql
security definer
set search_path = public
as $$
begin
  -- One household's calls are admitted one at a time so holds cannot overlap.
  select h.ai_monthly_cap_usd into cap_usd from households h where h.id = p_household for update;
  if not found then
    raise exception 'household not found' using errcode = 'P0002';
  end if;
  spent_usd := ai_spent_this_month(p_household);
  if spent_usd + p_hold_usd <= cap_usd then
    insert into ai_usage (household_id, user_id, fn, model, cost_usd)
    values (p_household, p_user, p_fn, p_model, p_hold_usd)
    returning id into usage_id;
  end if;
  return next;
end;
$$;

-- What the caller's household has used this month, for the settings screen.
create or replace function ai_budget()
returns table (spent_usd numeric, cap_usd numeric)
language sql
stable
security definer
set search_path = public
as $$
  select ai_spent_this_month(h.id), h.ai_monthly_cap_usd from households h where h.id = current_household_id();
$$;

revoke all on function ai_spent_this_month(uuid) from public, anon, authenticated;
revoke all on function begin_ai_call(uuid, uuid, text, text, numeric) from public, anon, authenticated;
revoke all on function ai_budget() from public, anon;
grant execute on function begin_ai_call(uuid, uuid, text, text, numeric) to service_role;
grant execute on function ai_budget() to authenticated;
