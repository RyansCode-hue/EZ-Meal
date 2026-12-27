-- Friends' cookbooks: separate households can connect and browse each other's
-- recipes. The household policies on recipes are deliberately unchanged, so
-- every existing query (recipe list, groceries, ideas, chat) still sees only
-- its own household. Friends' recipes are reachable only through the functions
-- below, which return no ratings, notes, or cooking history.

-- ---------------------------------------------------------------------------
-- Tenant isolation: members may change their own preferences and household
-- settings, never which household a row belongs to or what it is allowed to do.
-- ---------------------------------------------------------------------------

revoke update on household_members from authenticated;
grant update (display_name, remind_planning, remind_dinner, notify_partner, expo_push_token, push_platform)
  on household_members to authenticated;

-- Existing households may invite new households; ones that start from a friend
-- code may not, so accounts do not spread beyond the people first invited.
alter table households add column can_invite_households boolean not null default false;
update households set can_invite_households = true;

revoke update on households from authenticated;
grant update (name, units, week_start_day, planning_day, planning_time, dinner_reminder_time, grocery_start, grocery_end, grocery_generated_at)
  on households to authenticated;

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

alter table recipes
  add column is_private boolean not null default false,
  add column copied_from uuid references recipes(id) on delete set null;
create index recipes_copied_from_idx on recipes(household_id, copied_from) where copied_from is not null;
create index recipes_photo_path_idx on recipes(photo_path) where photo_path is not null;

-- One row per connected pair, smaller id first.
create table cookbook_links (
  household_a uuid not null references households(id) on delete cascade,
  household_b uuid not null references households(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (household_a, household_b),
  check (household_a < household_b)
);
create index cookbook_links_b_idx on cookbook_links(household_b);
alter table cookbook_links enable row level security;
create policy "households read their links" on cookbook_links
  for select to authenticated using (current_household_id() in (household_a, household_b));
create policy "either side removes a link" on cookbook_links
  for delete to authenticated using (current_household_id() in (household_a, household_b));

-- Single-use codes, prefixed FR. Household invite codes are hexadecimal, so the
-- prefix can never collide with one and the app can tell them apart.
create table friend_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default 'FR' || generate_invite_code(),
  household_id uuid not null references households(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  used_at timestamptz,
  used_by_household uuid references households(id) on delete set null
);
create index friend_codes_household_idx on friend_codes(household_id, created_at desc);
alter table friend_codes enable row level security;
create policy "households read their friend codes" on friend_codes
  for select to authenticated using (household_id = current_household_id());
create policy "households cancel their friend codes" on friend_codes
  for delete to authenticated using (household_id = current_household_id());

-- Links and codes are written only by the functions below.
revoke insert, update on cookbook_links, friend_codes from authenticated;
grant select, delete on cookbook_links, friend_codes to authenticated;
grant all on cookbook_links, friend_codes to service_role;
revoke all on cookbook_links, friend_codes from anon;

-- ---------------------------------------------------------------------------
-- Connecting
-- ---------------------------------------------------------------------------

create or replace function are_friends(p_other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from cookbook_links
    where household_a = least(current_household_id(), p_other)
      and household_b = greatest(current_household_id(), p_other)
  );
$$;

create or replace function create_friend_code()
returns friend_codes
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household uuid := current_household_id();
  v_row friend_codes;
begin
  if v_household is null then
    raise exception 'not a member of a household' using errcode = '42501';
  end if;
  if (select count(*) from friend_codes where household_id = v_household and used_at is null and expires_at > now()) >= 10 then
    raise exception 'You have 10 unused friend codes. Cancel one first.' using errcode = '54000';
  end if;
  insert into friend_codes (household_id, created_by) values (v_household, auth.uid()) returning * into v_row;
  return v_row;
end;
$$;

create or replace function accept_friend_code(p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household uuid := current_household_id();
  v_code friend_codes;
begin
  if v_household is null then
    raise exception 'not a member of a household' using errcode = '42501';
  end if;
  select * into v_code from friend_codes
  where code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
    and used_at is null and expires_at > now()
  for update;
  if not found then
    raise exception 'That friend code was not found, was already used, or has expired.' using errcode = '22023';
  end if;
  if v_code.household_id = v_household then
    raise exception 'That is your own code. Send it to a friend instead.' using errcode = '22023';
  end if;
  if are_friends(v_code.household_id) then
    raise exception 'You are already connected to that cookbook.' using errcode = '22023';
  end if;
  insert into cookbook_links (household_a, household_b)
  values (least(v_household, v_code.household_id), greatest(v_household, v_code.household_id));
  update friend_codes set used_at = now(), used_by_household = v_household where id = v_code.id;
  return (select name from households where id = v_code.household_id);
end;
$$;

create or replace function remove_friend(p_household uuid)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  delete from cookbook_links
  where household_a = least(current_household_id(), p_household)
    and household_b = greatest(current_household_id(), p_household);
  return found;
end;
$$;

-- Sign-up with a friend code. Called only by the redeem-invite function, after
-- it creates the account: new household, membership, link, and code use all
-- succeed together or not at all.
create or replace function start_household_from_friend_code(p_user_id uuid, p_code text, p_household_name text, p_display_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code friend_codes;
  v_new uuid;
begin
  select c.* into v_code from friend_codes c
  join households h on h.id = c.household_id
  where c.code = p_code and c.used_at is null and c.expires_at > now() and h.can_invite_households
  for update of c;
  if not found then
    raise exception 'friend code not usable' using errcode = 'P0002';
  end if;
  insert into households (name) values (trim(p_household_name)) returning id into v_new;
  insert into household_members (household_id, user_id, display_name) values (v_new, p_user_id, trim(p_display_name));
  insert into cookbook_links (household_a, household_b)
  values (least(v_new, v_code.household_id), greatest(v_new, v_code.household_id));
  update friend_codes set used_at = now(), used_by_household = v_new where id = v_code.id;
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Browsing and copying
-- ---------------------------------------------------------------------------

create or replace function friend_cookbooks()
returns table (household_id uuid, name text, recipe_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select h.id, h.name, (select count(*) from recipes r where r.household_id = h.id and not r.is_private)
  from households h
  where are_friends(h.id)
  order by h.name;
$$;

create or replace function friend_recipes()
returns table (
  id uuid, household_id uuid, household_name text, title text, photo_path text,
  prep_minutes integer, cook_minutes integer, servings numeric, cuisine text, tags text[], copied_id uuid
)
language sql
stable
security definer
set search_path = public
as $$
  select r.id, h.id, h.name, r.title, r.photo_path, r.prep_minutes, r.cook_minutes, r.servings, r.cuisine, r.tags,
    (select c.id from recipes c where c.household_id = current_household_id() and c.copied_from = r.id limit 1)
  from households h
  join recipes r on r.household_id = h.id and not r.is_private
  where are_friends(h.id)
  order by r.title;
$$;

-- Ingredients and steps are matched on household as well as recipe: a row that
-- points at someone else's recipe from another household is never shown.
create or replace function friend_recipe(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', r.id, 'household_name', h.name, 'title', r.title, 'description', r.description, 'photo_path', r.photo_path,
    'prep_minutes', r.prep_minutes, 'cook_minutes', r.cook_minutes, 'servings', r.servings, 'cuisine', r.cuisine,
    'tags', r.tags, 'source_url', r.source_url,
    'copied_id', (select c.id from recipes c where c.household_id = current_household_id() and c.copied_from = r.id limit 1),
    'ingredients', coalesce((
      select jsonb_agg(jsonb_build_object('quantity', i.quantity, 'unit', i.unit, 'name', i.name, 'preparation', i.preparation) order by i.position)
      from recipe_ingredients i where i.recipe_id = r.id and i.household_id = r.household_id), '[]'::jsonb),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_object('text', s.text) order by s.position)
      from recipe_steps s where s.recipe_id = r.id and s.household_id = r.household_id), '[]'::jsonb)
  )
  from recipes r
  join households h on h.id = r.household_id
  where r.id = p_id and not r.is_private and are_friends(r.household_id);
$$;

-- Saves a friend's recipe as the caller's own, independent copy. Saving again
-- returns the existing copy. The photo is copied separately by the app.
create or replace function copy_friend_recipe(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household uuid := current_household_id();
  v_source recipes;
  v_id uuid;
begin
  if v_household is null then
    raise exception 'not a member of a household' using errcode = '42501';
  end if;
  select * into v_source from recipes where id = p_id and not is_private and are_friends(household_id);
  if not found then
    raise exception 'That recipe is no longer shared with you.' using errcode = '22023';
  end if;
  -- Serializes two taps, or two phones, saving the same recipe at once.
  perform pg_advisory_xact_lock(hashtextextended(v_household::text || p_id::text, 0));
  select id into v_id from recipes where household_id = v_household and copied_from = p_id limit 1;
  if found then
    return v_id;
  end if;
  insert into recipes (household_id, title, description, prep_minutes, cook_minutes, servings, cuisine, tags, source_type, source_url, nutrition, created_by, copied_from)
  values (v_household, v_source.title, v_source.description, v_source.prep_minutes, v_source.cook_minutes, v_source.servings, v_source.cuisine,
          v_source.tags, v_source.source_type, v_source.source_url, v_source.nutrition, auth.uid(), v_source.id)
  returning id into v_id;
  insert into recipe_ingredients (household_id, recipe_id, position, quantity, unit, name, preparation, canonical_name, store_section)
  select v_household, v_id, position, quantity, unit, name, preparation, canonical_name, store_section
  from recipe_ingredients where recipe_id = p_id and household_id = v_source.household_id;
  insert into recipe_steps (household_id, recipe_id, position, text)
  select v_household, v_id, position, text
  from recipe_steps where recipe_id = p_id and household_id = v_source.household_id;
  return v_id;
end;
$$;

-- A friend may read a photo only while a visible recipe uses it, and only from
-- the folder of the household that owns that recipe. Import files never match.
create or replace function can_view_friend_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from recipes r
    where r.photo_path = p_name
      and split_part(p_name, '/', 1) = r.household_id::text
      and not r.is_private
      and are_friends(r.household_id)
  );
$$;

create policy "friends view shared recipe photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'recipe-photos' and public.can_view_friend_photo(name));

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------

revoke all on function are_friends(uuid) from public, anon, authenticated;
revoke all on function start_household_from_friend_code(uuid, text, text, text) from public, anon, authenticated;
revoke all on function create_friend_code() from public, anon;
revoke all on function accept_friend_code(text) from public, anon;
revoke all on function remove_friend(uuid) from public, anon;
revoke all on function friend_cookbooks() from public, anon;
revoke all on function friend_recipes() from public, anon;
revoke all on function friend_recipe(uuid) from public, anon;
revoke all on function copy_friend_recipe(uuid) from public, anon;
revoke all on function can_view_friend_photo(text) from public, anon;

grant execute on function start_household_from_friend_code(uuid, text, text, text) to service_role;
grant execute on function create_friend_code() to authenticated;
grant execute on function accept_friend_code(text) to authenticated;
grant execute on function remove_friend(uuid) to authenticated;
grant execute on function friend_cookbooks() to authenticated;
grant execute on function friend_recipes() to authenticated;
grant execute on function friend_recipe(uuid) to authenticated;
grant execute on function copy_friend_recipe(uuid) to authenticated;
grant execute on function can_view_friend_photo(text) to authenticated;
