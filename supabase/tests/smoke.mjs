// Smoke test for households, invite flow, and RLS isolation.
// Run against a local stack: `supabase start` then `npm run test:db`.
// Creates throwaway users; never point it at production.
import { createClient } from '@supabase/supabase-js';
const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
// Defaults are the public demo keys every local Supabase stack ships with.
const ANON = process.env.SUPABASE_ANON_KEY ?? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';
const stamp = Date.now();
const EMAIL_DOMAIN = process.env.SMOKE_EMAIL_DOMAIN ?? 'example.com';
// Sign-ups are closed in config.toml, so test users are created with the admin API.
const admin = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
let failures = 0;
function check(name, ok, detail = '') { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`); if (!ok) failures++; }

async function user(tag) {
  const email = `${tag}-${stamp}@${EMAIL_DOMAIN}`;
  const { error: createErr } = await admin.auth.admin.createUser({ email, password: 'password123', email_confirm: true });
  if (createErr) throw createErr;
  const c = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: 'password123' });
  if (error) throw error;
  if (!data.session) throw new Error('no session after sign-in');
  return c;
}

// Public sign-up must be refused: the app is invitation only.
{
  const c = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signUp({ email: `walkin-${stamp}@${EMAIL_DOMAIN}`, password: 'password123' });
  check('public sign-up is disabled', error?.code === 'signup_disabled', error?.message ?? 'sign-up succeeded');
}

const ryan = await user('ryan');
const partner = await user('partner');
const stranger = await user('stranger');

// No household yet
{
  const { data, error } = await ryan.from('household_members').select('household_id').maybeSingle();
  check('fresh user has no membership', !error && data === null, error?.message);
}

// Create
const { data: hh, error: cErr } = await ryan.rpc('create_household', { p_name: 'Test House', p_display_name: 'Ryan' });
check('create_household returns household', !cErr && hh?.invite_code?.length === 8, cErr?.message ?? JSON.stringify(hh));

// Cannot create a second one
{
  const { error } = await ryan.rpc('create_household', { p_name: 'Again', p_display_name: 'Ryan' });
  check('second create_household rejected', error?.code === '23505', error?.message);
}

// Join with bad code
{
  const { error } = await partner.rpc('join_household', { p_invite_code: 'NOPE0000', p_display_name: 'P' });
  check('join with unknown code rejected', error?.code === 'P0002', error?.message);
}

// Join with real code, lowercase and padded to test normalization
{
  const { data, error } = await partner.rpc('join_household', { p_invite_code: `  ${hh.invite_code.toLowerCase()} `, p_display_name: 'Partner' });
  check('join_household with valid code', !error && data?.id === hh.id, error?.message);
}

// Both see two members
{
  const { data, error } = await partner.from('household_members').select('display_name').order('display_name');
  check('partner sees both members', !error && data?.length === 2, error?.message ?? JSON.stringify(data));
}

// Stranger sees nothing
{
  const { data: h } = await stranger.from('households').select('id');
  const { data: m } = await stranger.from('household_members').select('user_id');
  check('stranger sees no households or members', h?.length === 0 && m?.length === 0);
}

// Ryan inserts a recipe; partner sees it; stranger does not; stranger cannot insert into it
const { data: recipe, error: rErr } = await ryan.from('recipes').insert({ household_id: hh.id, title: 'Tacos', servings: 4 }).select().single();
check('member inserts recipe', !rErr && recipe?.title === 'Tacos', rErr?.message);
{
  const { data } = await partner.from('recipes').select('title');
  check('partner reads recipe', data?.length === 1 && data[0].title === 'Tacos');
}
{
  const { data } = await stranger.from('recipes').select('title');
  check('stranger reads no recipes', data?.length === 0);
}
{
  const { error } = await stranger.from('recipes').insert({ household_id: hh.id, title: 'Sneaky' });
  check('stranger cannot insert into other household', !!error, error?.message);
}
{
  const { data, error } = await stranger.from('recipes').update({ title: 'Hacked' }).eq('id', recipe.id).select();
  check('stranger update affects zero rows', !error && data?.length === 0, error?.message);
}

// updated_at trigger
{
  const before = recipe.updated_at;
  await new Promise((r) => setTimeout(r, 20));
  const { data } = await ryan.from('recipes').update({ title: 'Street tacos' }).eq('id', recipe.id).select().single();
  check('updated_at advances on update', new Date(data.updated_at) > new Date(before));
}

// Rotate invite code
{
  const { data: code, error } = await partner.rpc('rotate_invite_code');
  const { data: fresh } = await ryan.from('households').select('invite_code').single();
  check('rotate_invite_code changes code for whole household', !error && code !== hh.invite_code && fresh.invite_code === code, error?.message);
}
{
  const { error } = await stranger.rpc('rotate_invite_code');
  check('stranger cannot rotate', error?.code === '42501', error?.message);
}

// Storage: member can upload into own household folder, stranger cannot
{
  const blob = new Blob(['x'], { type: 'image/png' });
  const { error } = await ryan.storage.from('recipe-photos').upload(`${hh.id}/test.png`, blob, { contentType: 'image/png' });
  check('member uploads to household folder', !error, error?.message);
  const { error: sErr } = await stranger.storage.from('recipe-photos').upload(`${hh.id}/evil.png`, blob, { contentType: 'image/png' });
  check('stranger cannot upload to household folder', !!sErr, sErr?.message);
  const { data: list } = await stranger.storage.from('recipe-photos').list(hh.id);
  check('stranger lists nothing in household folder', (list ?? []).length === 0);
}

// save_recipe: atomic insert/replace of a recipe with children
let savedId = null;
{
  const { data, error } = await ryan.rpc('save_recipe', {
    p_recipe: { title: '  Chili  ', servings: 6, prep_minutes: 15, tags: ['Quick', ' weeknight ', ''], source_type: 'paste' },
    p_ingredients: [
      { quantity: 2, unit: 'lb', name: 'ground beef', canonical_name: 'ground beef', store_section: 'meat_seafood' },
      { quantity: 1, unit: null, name: 'Onion', preparation: 'diced' },
      { name: '   ' },
    ],
    p_steps: [{ text: 'Brown the beef.' }, { text: '' }, { text: 'Simmer.' }],
  });
  savedId = data;
  check('save_recipe inserts and returns id', !error && typeof data === 'string', error?.message);
  const { data: r } = await ryan.from('recipes').select('title, tags, source_type, recipe_ingredients(position, name, canonical_name, store_section), recipe_steps(position, text)').eq('id', savedId).single();
  check('save_recipe trims title and normalizes tags', r?.title === 'Chili' && JSON.stringify(r?.tags) === '["quick","weeknight"]', JSON.stringify(r));
  const ings = (r?.recipe_ingredients ?? []).sort((a, b) => a.position - b.position);
  check('blank ingredient dropped, defaults applied', ings.length === 2 && ings[1].canonical_name === 'onion' && ings[1].store_section === 'other' && ings[0].store_section === 'meat_seafood', JSON.stringify(ings));
  check('blank step dropped, order kept', (r?.recipe_steps ?? []).length === 2 && r.recipe_steps.find((s) => s.position === 1)?.text === 'Simmer.', JSON.stringify(r?.recipe_steps));
}
{
  const { data, error } = await partner.rpc('save_recipe', {
    p_recipe: { id: savedId, title: 'Chili (edited)', servings: 8 },
    p_ingredients: [{ quantity: 3, unit: 'lb', name: 'ground beef' }],
    p_steps: [{ text: 'One step.' }],
  });
  const { data: r } = await ryan.from('recipes').select('title, recipe_ingredients(id), recipe_steps(id)').eq('id', savedId).single();
  check('partner updates recipe, children replaced', !error && data === savedId && r?.title === 'Chili (edited)' && r.recipe_ingredients.length === 1 && r.recipe_steps.length === 1, error?.message ?? JSON.stringify(r));
}
{
  const { error } = await stranger.rpc('save_recipe', { p_recipe: { id: savedId, title: 'Hijacked' }, p_ingredients: [], p_steps: [] });
  const { data: r } = await ryan.from('recipes').select('title').eq('id', savedId).single();
  check('stranger cannot overwrite another household recipe', !!error && r?.title === 'Chili (edited)', error?.message);
}
{
  const { error } = await ryan.rpc('save_recipe', { p_recipe: { title: '   ' }, p_ingredients: [], p_steps: [] });
  check('save_recipe rejects blank title', error?.code === '22023', error?.message);
}
{
  const { error } = await partner.from('recipe_ratings').upsert({ household_id: hh.id, recipe_id: savedId, user_id: (await partner.auth.getUser()).data.user.id, rating: 4, notes: 'More cumin' }, { onConflict: 'recipe_id,user_id' });
  const { data: r } = await ryan.from('recipes').select('recipe_ratings(user_id, rating, notes)').eq('id', savedId).single();
  check('rating upsert visible to partner via embed', !error && r?.recipe_ratings?.length === 1 && r.recipe_ratings[0].rating === 4, error?.message ?? JSON.stringify(r));
}

// Planner RPCs
{
  const { data: a, error: e1 } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-07', p_kind: 'recipe', p_recipe_id: savedId, p_servings: 4 });
  const { data: b, error: e2 } = await partner.rpc('add_plan_entry', { p_date: '2026-09-07', p_kind: 'eating_out' });
  const { data: c, error: e3 } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-07', p_kind: 'skip' });
  check('add_plan_entry assigns positions in order', !e1 && !e2 && !e3 && a.position === 0 && b.position === 1 && c.position === 2, [e1, e2, e3].map((e) => e?.message).join(' '));
  const { error: e4 } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-07', p_kind: 'recipe' });
  check('recipe entry without recipe rejected', e4?.code === '22023', e4?.message);
  const { error: e5 } = await stranger.rpc('add_plan_entry', { p_date: '2026-09-07', p_kind: 'recipe', p_recipe_id: savedId });
  check('stranger cannot plan another household recipe', !!e5, e5?.message);

  const { error: e6 } = await partner.rpc('reorder_plan_day', { p_date: '2026-09-07', p_ids: [c.id, a.id, b.id] });
  const { data: day } = await ryan.from('plan_entries').select('id, position').eq('date', '2026-09-07').order('position');
  check('reorder_plan_day applies new order', !e6 && day.map((d) => d.id).join() === [c.id, a.id, b.id].join(), e6?.message ?? JSON.stringify(day));

  const { data: moved, error: e7 } = await ryan.rpc('move_plan_entry', { p_id: b.id, p_date: '2026-09-08' });
  check('move_plan_entry changes date and starts at 0', !e7 && moved.date === '2026-09-08' && moved.position === 0, e7?.message);
  const { error: e8 } = await stranger.rpc('move_plan_entry', { p_id: a.id, p_date: '2026-09-09' });
  check('stranger cannot move an entry', e8?.code === 'P0002', e8?.message);

  const { data: cooked, error: e9 } = await partner.rpc('set_plan_entry_cooked', { p_id: a.id, p_cooked: true });
  const { data: rec } = await ryan.from('recipes').select('last_cooked_at').eq('id', savedId).single();
  check('set_plan_entry_cooked stamps entry and recipe', !e9 && cooked.cooked_at && rec.last_cooked_at === cooked.cooked_at, e9?.message ?? JSON.stringify({ cooked, rec }));
  const { error: e10 } = await ryan.rpc('set_plan_entry_cooked', { p_id: a.id, p_cooked: false });
  const { data: rec2 } = await ryan.from('recipes').select('last_cooked_at').eq('id', savedId).single();
  check('un-cooking clears recipe last_cooked_at when no other cooked entries', !e10 && rec2.last_cooked_at === null, e10?.message ?? JSON.stringify(rec2));

  const { data: withRecipe } = await partner.from('plan_entries').select('id, kind, recipe:recipes(title)').eq('id', a.id).single();
  check('plan entry embeds recipe', withRecipe?.recipe?.title === 'Chili (edited)', JSON.stringify(withRecipe));
}

// Grocery generation
{
  const mk = async (title, servings, ings) => {
    const { data, error } = await ryan.rpc('save_recipe', { p_recipe: { title, servings }, p_ingredients: ings, p_steps: [{ text: 'Cook.' }] });
    if (error) throw error;
    return data;
  };
  const chiliId = await mk('Test chili', 4, [
    { quantity: 2, unit: 'lb', name: 'ground beef', canonical_name: 'ground beef', store_section: 'meat_seafood' },
    { quantity: 1, unit: null, name: 'yellow onion', canonical_name: 'onion', store_section: 'produce' },
    { quantity: 2, unit: 'tbsp', name: 'olive oil', canonical_name: 'olive oil', store_section: 'pantry' },
    { quantity: null, unit: null, name: 'salt', canonical_name: 'salt', store_section: 'spices' },
  ]);
  const soupId = await mk('Test soup', 2, [
    { quantity: 1, unit: null, name: 'onion', canonical_name: 'onion', store_section: 'produce' },
    { quantity: 1, unit: 'tablespoon', name: 'olive oil', canonical_name: 'olive oil', store_section: 'pantry' },
  ]);
  const { data: e1 } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-10', p_kind: 'recipe', p_recipe_id: chiliId, p_servings: 8 });
  const { data: e2 } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-11', p_kind: 'recipe', p_recipe_id: soupId, p_servings: 2 });
  await ryan.rpc('add_plan_entry', { p_date: '2026-09-20', p_kind: 'recipe', p_recipe_id: soupId, p_servings: 2 }); // outside range

  const byName = (rows) => Object.fromEntries(rows.filter((r) => !r.is_manual).map((r) => [r.canonical_name + '|' + (r.unit ?? ''), r]));
  const { data: g1, error: gErr } = await partner.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  const m1 = byName(g1 ?? []);
  check('generate merges, scales, and normalizes units', !gErr && Number(m1['ground beef|lb']?.quantity) === 4 && Number(m1['onion|']?.quantity) === 3 && Number(m1['olive oil|tbsp']?.quantity) === 5 && m1['salt|']?.quantity === null, gErr?.message ?? JSON.stringify(Object.keys(m1)));
  check('generate records range on household', (await ryan.from('households').select('grocery_start, grocery_end').single()).data?.grocery_start === '2026-09-09');

  await ryan.from('grocery_items').update({ checked: true }).eq('id', m1['onion|'].id);
  await ryan.from('grocery_items').insert({ household_id: hh.id, name: 'Paper towels', canonical_name: 'paper towels', is_manual: true, store_section: 'household' });
  await ryan.from('plan_entries').delete().eq('id', e2.id);
  const { data: g2 } = await ryan.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  const m2 = byName(g2 ?? []);
  check('regenerate keeps checked item, updates quantities, keeps manual item', m2['onion|']?.checked === true && Number(m2['onion|'].quantity) === 2 && Number(m2['olive oil|tbsp']?.quantity) === 4 && g2.some((r) => r.is_manual && r.name === 'Paper towels'), JSON.stringify(g2?.map((r) => [r.name, r.quantity, r.checked])));

  await ryan.rpc('set_plan_entry_cooked', { p_id: e1.id, p_cooked: true });
  const { data: g3 } = await ryan.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  const m3 = byName(g3 ?? []);
  check('cooked entry drops unchecked items, checked item survives', !m3['ground beef|lb'] && !m3['olive oil|tbsp'] && m3['onion|']?.checked === true, JSON.stringify(Object.keys(m3)));

  await ryan.rpc('set_plan_entry_cooked', { p_id: e1.id, p_cooked: false });
  await ryan.from('pantry_items').insert([
    { household_id: hh.id, canonical_name: 'ground beef', display_name: 'Ground beef', status: 'plenty' },
    { household_id: hh.id, canonical_name: 'olive oil', display_name: 'Olive oil', status: 'low', quantity: 2.5, unit: 'tbsp' },
  ]);
  const { data: g4 } = await ryan.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  const m4 = byName(g4 ?? []);
  check('pantry plenty skips item, pantry low notes the amount on hand', !m4['ground beef|lb'] && m4['olive oil|tbsp']?.note === 'You have 2.5 tbsp', JSON.stringify(g4?.map((r) => [r.name, r.note])));
  await ryan.from('pantry_items').update({ quantity: null, unit: null }).eq('household_id', hh.id).eq('canonical_name', 'olive oil');
  const { data: g4b } = await ryan.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  check('pantry low without an amount says "some"', byName(g4b ?? [])['olive oil|tbsp']?.note === 'You have some', JSON.stringify(g4b?.map((r) => [r.name, r.note])));

  const { data: cleared, error: cErr } = await partner.rpc('clear_checked_groceries');
  const { data: g5 } = await ryan.from('grocery_items').select('canonical_name, checked');
  check('clear_checked_groceries removes checked only', !cErr && cleared === 1 && !g5.some((r) => r.checked) && g5.length >= 2, cErr?.message ?? JSON.stringify(g5));
  const { data: gs } = await stranger.rpc('generate_grocery_list', { p_start: '2026-09-09', p_end: '2026-09-13' });
  check('stranger generate is rejected or empty', !gs || gs.length === 0);
}

// Pantry upsert
{
  const { data: up, error } = await ryan.rpc('upsert_pantry_items', { p_items: [
    { canonical_name: 'Garlic', display_name: 'Garlic', status: 'low', quantity: 1, unit: 'head', store_section: 'produce' },
    { canonical_name: 'olive oil', status: 'plenty' },   // exists from earlier (low) -> plenty, keeps display name
    { canonical_name: '  ' },
  ] });
  const { data: rows } = await partner.from('pantry_items').select('canonical_name, display_name, status, store_section, quantity').in('canonical_name', ['garlic', 'olive oil']).order('canonical_name');
  check('upsert_pantry_items inserts, updates, skips blanks', !error && up.length === 2 && rows.find((r) => r.canonical_name === 'garlic')?.store_section === 'produce' && rows.find((r) => r.canonical_name === 'olive oil')?.status === 'plenty' && rows.find((r) => r.canonical_name === 'olive oil')?.display_name === 'Olive oil', error?.message ?? JSON.stringify(rows));
  const { data: up2 } = await ryan.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'garlic', status: 'out' }] });
  check('upsert keeps section and quantity when omitted', up2?.[0]?.store_section === 'produce' && Number(up2?.[0]?.quantity) === 1 && up2?.[0]?.status === 'out', JSON.stringify(up2));
  const { data: up3 } = await ryan.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'garlic', quantity: 3, unit: 'lb' }] });
  check('upsert changes the amount and keeps the rest', Number(up3?.[0]?.quantity) === 3 && up3?.[0]?.unit === 'lb' && up3?.[0]?.status === 'out' && up3?.[0]?.store_section === 'produce', JSON.stringify(up3));
  const { data: up4 } = await ryan.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'garlic', quantity: null, unit: '' }] });
  check('upsert clears the amount when null or blank is sent', up4?.[0]?.quantity === null && up4?.[0]?.unit === null && up4?.[0]?.status === 'out', JSON.stringify(up4));
  const { error: sErr } = await stranger.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'x' }] });
  check('stranger cannot upsert pantry', sErr?.code === '42501', sErr?.message);
}

// Cooking subtracts tracked amounts; un-cooking restores them; nothing is removed
{
  const { data: rid } = await ryan.rpc('save_recipe', { p_recipe: { title: 'Deduct test', servings: 2 }, p_ingredients: [
    { quantity: 1, unit: 'lb', name: 'chicken', canonical_name: 'chicken', store_section: 'meat_seafood' },
    { quantity: 3, unit: 'tablespoons', name: 'butter', canonical_name: 'butter', store_section: 'dairy_eggs' },
    { quantity: 1, unit: null, name: 'lemon', canonical_name: 'lemon', store_section: 'produce' },
    { quantity: 1, unit: 'tsp', name: 'pepper', canonical_name: 'pepper', store_section: 'spices' },
  ], p_steps: [{ text: 'Cook.' }] });
  await ryan.rpc('upsert_pantry_items', { p_items: [
    { canonical_name: 'chicken', quantity: 5, unit: 'lbs', status: 'plenty' },
    { canonical_name: 'butter', quantity: 4, unit: 'tbsp', status: 'plenty' },
    { canonical_name: 'lemon', quantity: 3, status: 'plenty' },
    { canonical_name: 'pepper', quantity: 2, unit: 'oz', status: 'plenty' },   // unit mismatch: untouched
  ] });
  const { data: ce } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-12', p_kind: 'recipe', p_recipe_id: rid, p_servings: 4 }); // factor 2
  const read = async () => Object.fromEntries((await ryan.from('pantry_items').select('canonical_name, quantity, unit, status').in('canonical_name', ['chicken', 'butter', 'lemon', 'pepper'])).data.map((r) => [r.canonical_name, r]));
  const { error: cookErr } = await ryan.rpc('set_plan_entry_cooked', { p_id: ce.id, p_cooked: true });
  const c1 = await read();
  check('cooking subtracts scaled amounts in matching units', !cookErr && Number(c1.chicken.quantity) === 3 && Number(c1.lemon.quantity) === 1 && Number(c1.pepper.quantity) === 2, cookErr?.message ?? JSON.stringify(c1));
  check('an amount that hits zero stays as Out', Number(c1.butter.quantity) === 0 && c1.butter.status === 'out' && c1.chicken.status === 'plenty', JSON.stringify(c1));
  await ryan.rpc('set_plan_entry_cooked', { p_id: ce.id, p_cooked: true });
  const c2 = await read();
  check('marking cooked twice does not subtract twice', Number(c2.chicken.quantity) === 3, JSON.stringify(c2));
  await ryan.rpc('set_plan_entry_cooked', { p_id: ce.id, p_cooked: false });
  const c3 = await read();
  check('un-cooking restores exactly what was taken', Number(c3.chicken.quantity) === 5 && Number(c3.butter.quantity) === 4 && c3.butter.status === 'low' && Number(c3.lemon.quantity) === 3, JSON.stringify(c3));
  const { data: leftover } = await ryan.from('cook_deductions').select('*').eq('plan_entry_id', ce.id);
  check('deduction records are cleared on un-cook', leftover?.length === 0, JSON.stringify(leftover));
}

// Container sizes and unit conversion when cooking
{
  const { data: rid, error: sErr } = await ryan.rpc('save_recipe', { p_recipe: { title: 'Convert test', servings: 1 }, p_ingredients: [
    { quantity: 8, unit: 'oz', name: 'pasta', canonical_name: 'pasta', store_section: 'pantry' },
    { quantity: 1, unit: 'lb', name: 'flour', canonical_name: 'flour', store_section: 'pantry' },
    { quantity: 2, unit: 'cups', name: 'milk', canonical_name: 'milk', store_section: 'dairy_eggs' },
    { quantity: 1, unit: 'can', name: 'beans', canonical_name: 'beans', store_section: 'canned_jarred' },
    { quantity: 1, unit: 'cup', name: 'rice', canonical_name: 'rice', store_section: 'pantry' },
  ], p_steps: [{ text: 'Cook.' }] });
  const { data: up, error: uErr } = await ryan.rpc('upsert_pantry_items', { p_items: [
    { canonical_name: 'pasta', quantity: 2, unit: 'box', package_quantity: 16, package_unit: 'oz' },
    { canonical_name: 'flour', quantity: 32, unit: 'oz' },
    { canonical_name: 'milk', quantity: 1, unit: 'gallon' },
    { canonical_name: 'beans', quantity: 3, unit: 'can', package_quantity: 15, package_unit: 'oz' },
    { canonical_name: 'rice', quantity: 2, unit: 'bag', package_quantity: 2, package_unit: 'lb' },   // cup vs lb: untouched
  ] });
  check('upsert stores package size', !sErr && !uErr && Number(up?.find((r) => r.canonical_name === 'pasta')?.package_quantity) === 16 && up?.find((r) => r.canonical_name === 'pasta')?.package_unit === 'oz', sErr?.message ?? uErr?.message ?? JSON.stringify(up));
  const { data: ce } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-13', p_kind: 'recipe', p_recipe_id: rid, p_servings: 1 });
  const read = async () => Object.fromEntries((await ryan.from('pantry_items').select('canonical_name, quantity, package_quantity').in('canonical_name', ['pasta', 'flour', 'milk', 'beans', 'rice'])).data.map((r) => [r.canonical_name, Number(r.quantity)]));
  const { error: cErr } = await ryan.rpc('set_plan_entry_cooked', { p_id: ce.id, p_cooked: true });
  const c1 = await read();
  check('cooking takes part of a container through its size', !cErr && c1.pasta === 1.5 && c1.beans === 2, cErr?.message ?? JSON.stringify(c1));
  check('cooking converts lb to oz and cups to gallons', c1.flour === 16 && c1.milk === 0.875, JSON.stringify(c1));
  check('weight-sized container is untouched by a volume ingredient', c1.rice === 2, JSON.stringify(c1));
  await ryan.rpc('set_plan_entry_cooked', { p_id: ce.id, p_cooked: false });
  const c2 = await read();
  check('un-cooking restores converted deductions', c2.pasta === 2 && c2.flour === 32 && c2.milk === 1 && c2.beans === 3, JSON.stringify(c2));
  const { data: cl } = await ryan.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'pasta', package_quantity: null, package_unit: '' }] });
  check('upsert clears package size when null is sent', cl?.[0]?.package_quantity === null && cl?.[0]?.package_unit === null && Number(cl?.[0]?.quantity) === 2, JSON.stringify(cl));
  const { error: zErr } = await ryan.rpc('upsert_pantry_items', { p_items: [{ canonical_name: 'pasta', package_quantity: 0 }] });
  check('package size must be positive', !!zErr, 'zero accepted');
}

// Named meals on the plan
{
  const { data: m, error: mErr } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-14', p_kind: 'meal', p_label: '  Tacos ' });
  check('a named meal is added without a recipe', !mErr && m?.kind === 'meal' && m?.label === 'Tacos' && m?.recipe_id === null, mErr?.message ?? JSON.stringify(m));
  const { error: blankErr } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-14', p_kind: 'meal', p_label: '   ' });
  check('a named meal needs a name', blankErr?.message?.includes('name the meal'), blankErr?.message);
  const { error: longErr } = await ryan.rpc('add_plan_entry', { p_date: '2026-09-14', p_kind: 'meal', p_label: 'x'.repeat(81) });
  check('a meal name over 80 characters is rejected', !!longErr, 'accepted');
  const { data: seen } = await partner.from('plan_entries').select('label').eq('id', m.id).single();
  check('partner sees the named meal', seen?.label === 'Tacos', JSON.stringify(seen));
}

// Household notes for the meal assistant
{
  const { error: nErr } = await ryan.from('household_notes').insert({ household_id: hh.id, text: 'Does not like spicy food.', source: 'chat' });
  const { data: pn } = await partner.from('household_notes').select('text, source');
  check('partner reads household notes', !nErr && pn?.some((n) => n.text === 'Does not like spicy food.' && n.source === 'chat'), nErr?.message ?? JSON.stringify(pn));
  const { data: sn } = await stranger.from('household_notes').select('id');
  check('stranger sees no household notes', (sn ?? []).length === 0, JSON.stringify(sn));
  const { error: siErr } = await stranger.from('household_notes').insert({ household_id: hh.id, text: 'Injected' });
  check('stranger cannot add notes to another household', !!siErr, 'insert accepted');
  const { error: blank } = await ryan.from('household_notes').insert({ household_id: hh.id, text: '   ' });
  check('blank notes are rejected', !!blank, 'blank accepted');
}

// Friends' cookbooks: separate households, shared recipes, nothing else
{
  const friend = await user('friend');
  const { data: fh } = await friend.rpc('create_household', { p_name: 'Friend House', p_display_name: 'Friend' });
  const outsider = await user('outsider');
  await outsider.rpc('create_household', { p_name: 'Outsider House', p_display_name: 'Outsider' });

  // Tenant escape: moving your own membership row to another household
  const { error: moveErr } = await friend.from('household_members').update({ household_id: hh.id }).eq('user_id', (await friend.auth.getUser()).data.user.id);
  check('member cannot move themselves into another household', moveErr?.code === '42501', moveErr?.message ?? 'update accepted');
  const { error: flagErr } = await friend.from('households').update({ can_invite_households: true }).eq('id', fh.id);
  check('household cannot grant itself new-account invites', flagErr?.code === '42501', flagErr?.message ?? 'update accepted');
  const { data: nm, error: nmErr } = await friend.from('households').update({ name: 'Friend Home' }).eq('id', fh.id).select('name');
  check('household settings still save', !nmErr && nm?.[0]?.name === 'Friend Home', nmErr?.message);
  const { error: prefErr } = await friend.from('household_members').update({ remind_dinner: false }).eq('user_id', (await friend.auth.getUser()).data.user.id);
  check('member preferences still save', !prefErr, prefErr?.message);

  const save = async (c, title) => (await c.rpc('save_recipe', { p_recipe: { title, servings: 4, tags: ['shared'] }, p_ingredients: [
    { quantity: 2, unit: 'cup', name: 'flour', canonical_name: 'flour', store_section: 'pantry' },
    { quantity: 1, unit: null, name: 'egg', canonical_name: 'egg', store_section: 'dairy_eggs' },
  ], p_steps: [{ text: 'Mix.' }, { text: 'Bake.' }] })).data;
  const openId = await save(friend, 'Friend bread');
  const hiddenId = await save(friend, 'Secret pie');
  await friend.from('recipes').update({ is_private: true }).eq('id', hiddenId);
  const photo = `${fh.id}/${openId}-1.jpg`, hiddenPhoto = `${fh.id}/${hiddenId}-1.jpg`, importFile = `${fh.id}/imports/receipt.jpg`;
  const jpg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
  for (const path of [photo, hiddenPhoto, importFile]) {
    const { error } = await friend.storage.from('recipe-photos').upload(path, jpg, { contentType: 'image/jpeg' });
    if (error) throw error;
  }
  await friend.from('recipes').update({ photo_path: photo }).eq('id', openId);
  await friend.from('recipes').update({ photo_path: hiddenPhoto }).eq('id', hiddenId);
  const canSign = async (c, path) => !!(await c.storage.from('recipe-photos').createSignedUrl(path, 60)).data?.signedUrl;

  // Before connecting
  check('unconnected household sees no shared recipes', (await ryan.rpc('friend_recipes')).data?.length === 0 && (await ryan.rpc('friend_recipe', { p_id: openId })).data === null);
  check('unconnected household cannot open a photo', !(await canSign(ryan, photo)));
  const { error: preCopy } = await ryan.rpc('copy_friend_recipe', { p_id: openId });
  check('unconnected household cannot copy', /no longer shared/.test(preCopy?.message), preCopy?.message);

  // Codes
  const { data: fc, error: fcErr } = await ryan.rpc('create_friend_code');
  check('friend code is distinct from invite codes', !fcErr && /^FR[0-9A-F]{8}$/.test(fc?.code ?? ''), fcErr?.message ?? fc?.code);
  check('other households cannot read a friend code', (await outsider.from('friend_codes').select('id')).data?.length === 0);
  check('own code is refused', (await ryan.rpc('accept_friend_code', { p_code: fc.code })).error?.message?.includes('your own code'));
  const { data: joinedName, error: acErr } = await friend.rpc('accept_friend_code', { p_code: ` ${fc.code.toLowerCase()} ` });
  check('accept_friend_code connects the households', !acErr && joinedName === 'Test House', acErr?.message ?? joinedName);
  check('a friend code works once', (await outsider.rpc('accept_friend_code', { p_code: fc.code })).error?.message?.includes('already used'));
  const { data: old } = await ryan.rpc('create_friend_code');
  await admin.from('friend_codes').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('id', old.id);
  check('an expired friend code is refused', (await outsider.rpc('accept_friend_code', { p_code: old.code })).error?.message?.includes('expired'));
  const { error: directLink } = await outsider.from('cookbook_links').insert({ household_a: [hh.id, fh.id].sort()[0], household_b: [hh.id, fh.id].sort()[1] });
  check('links cannot be inserted directly', directLink?.code === '42501', directLink?.message ?? 'insert accepted');
  const { error: rpcErr } = await outsider.rpc('start_household_from_friend_code', { p_user_id: hh.id, p_code: 'x', p_household_name: 'x', p_display_name: 'x' });
  check('household-from-code is closed to the app', rpcErr?.code === '42501', rpcErr?.message ?? 'call accepted');

  // Browsing: visible recipe only, both members, one direction does not leak the other way
  const { data: list } = await partner.rpc('friend_recipes');
  check('both members see visible recipes and not hidden ones', list?.length === 1 && list[0].title === 'Friend bread' && list[0].household_name === 'Friend Home', JSON.stringify(list));
  check('hidden recipe cannot be opened or copied', (await ryan.rpc('friend_recipe', { p_id: hiddenId })).data === null && (await ryan.rpc('copy_friend_recipe', { p_id: hiddenId })).error?.message?.includes('no longer shared'));
  await outsider.from('recipe_ingredients').insert({ household_id: (await outsider.from('households').select('id').single()).data.id, recipe_id: openId, position: 9, name: 'planted', canonical_name: 'planted' });
  const { data: detail } = await ryan.rpc('friend_recipe', { p_id: openId });
  check('detail has ingredients and steps, without planted rows', detail?.ingredients?.length === 2 && detail?.steps?.length === 2 && detail?.copied_id === null, JSON.stringify(detail));
  check('friend recipes stay out of the household book', (await ryan.from('recipes').select('id').in('id', [openId, hiddenId])).data?.length === 0);
  check('friend cannot see plan, groceries, pantry, notes, or members',
    (await Promise.all(['plan_entries', 'grocery_items', 'pantry_items', 'household_notes', 'household_members'].map(async (t) => (await friend.from(t).select('household_id').eq('household_id', hh.id)).data?.length))).every((n) => n === 0));
  await ryan.from('recipes').update({ title: 'Hijacked' }).eq('id', openId);
  check('a friend cannot edit the original', (await friend.from('recipes').select('title').eq('id', openId).single()).data?.title === 'Friend bread');

  // Photos
  check('friend opens the visible photo only', (await canSign(ryan, photo)) && !(await canSign(ryan, hiddenPhoto)) && !(await canSign(ryan, importFile)) && !(await canSign(outsider, photo)));
  // Pointing your own visible recipe at another household's file must not expose it to your friends
  const bait = await save(ryan, 'Bait');
  await ryan.from('recipes').update({ photo_path: hiddenPhoto }).eq('id', bait);
  await outsider.rpc('accept_friend_code', { p_code: (await ryan.rpc('create_friend_code')).data.code });
  check('a recipe cannot expose another household\'s file', !(await canSign(outsider, hiddenPhoto)));
  await ryan.from('recipes').delete().eq('id', bait);

  // Copying
  const { data: copyId, error: cpErr } = await ryan.rpc('copy_friend_recipe', { p_id: openId });
  const { data: again } = await partner.rpc('copy_friend_recipe', { p_id: openId });
  const { data: copy } = await ryan.from('recipes').select('title, household_id, recipe_ingredients(name, canonical_name), recipe_steps(text)').eq('id', copyId).single();
  check('copy is an independent recipe in the book, saved once', !cpErr && again === copyId && copy?.household_id === hh.id && copy.recipe_ingredients.length === 2 && copy.recipe_steps.length === 2, cpErr?.message ?? JSON.stringify(copy));
  const { error: phErr } = await ryan.storage.from('recipe-photos').copy(photo, `${hh.id}/${copyId}-1.jpg`);
  check('photo copies into the saver\'s folder', !phErr, phErr?.message);

  // Disconnecting
  check('either side can disconnect', (await friend.rpc('remove_friend', { p_household: hh.id })).data === true);
  check('disconnecting hides the cookbook and photo but keeps the copy',
    (await ryan.rpc('friend_recipe', { p_id: openId })).data === null && !(await canSign(ryan, photo)) && !!(await ryan.from('recipes').select('id').eq('id', copyId).single()).data);
}

// Monthly AI allowance
{
  const begin = async (household, hold) => (await admin.rpc('begin_ai_call', { p_household: household, p_user: null, p_fn: 'smoke', p_model: 'test', p_hold_usd: hold }).single()).data;
  const budget = async (c) => (await c.rpc('ai_budget').single()).data;
  const { data: other } = await admin.from('households').insert({ name: 'Other budget' }).select('id').single();
  check('households start with a $5 cap', Number((await budget(ryan)).cap_usd) === 5 && Number((await budget(ryan)).spent_usd) === 0);
  const first = await begin(hh.id, 4.9);
  check('a call within the cap is admitted and counted for both members', !!first.usage_id && Number((await budget(partner)).spent_usd) === 4.9, JSON.stringify(first));
  const over = await begin(hh.id, 0.11);
  check('a call that would pass the cap is refused and not counted', over.usage_id === null && Number((await budget(ryan)).spent_usd) === 4.9, JSON.stringify(over));
  check('another household has its own allowance', !!(await begin(other.id, 1)).usage_id);
  await admin.from('ai_usage').update({ cost_usd: 0.02 }).eq('id', first.usage_id);
  const burst = await Promise.all(Array.from({ length: 10 }, () => begin(hh.id, 1)));
  check('simultaneous calls cannot pass the cap together', burst.filter((b) => b.usage_id).length === 4 && Number((await budget(ryan)).spent_usd) === 4.02, JSON.stringify(burst.map((b) => !!b.usage_id)));
  await admin.from('ai_usage').update({ created_at: new Date(Date.now() - 32 * 86400000).toISOString() }).eq('household_id', hh.id);
  check('last month does not count', Number((await budget(ryan)).spent_usd) === 0);
  const capErr = (await ryan.from('households').update({ ai_monthly_cap_usd: 500 }).eq('id', hh.id)).error;
  const readErr = (await ryan.from('ai_usage').select('id')).error, wipeErr = (await ryan.from('ai_usage').delete().eq('household_id', hh.id)).error;
  const rpcErr = (await ryan.rpc('begin_ai_call', { p_household: hh.id, p_user: null, p_fn: 'x', p_model: 'x', p_hold_usd: 0 })).error;
  check('members cannot raise the cap or touch usage', [capErr, readErr, wipeErr, rpcErr].every((e) => e?.code === '42501'), JSON.stringify([capErr, readErr, wipeErr, rpcErr].map((e) => e?.code)));
}

// Reminders: actor stamping, member preferences, settings table locked down
{
  const { data: e } = await ryan.rpc('add_plan_entry', { p_date: '2026-10-01', p_kind: 'skip' });
  const me = (await ryan.auth.getUser()).data.user.id;
  check('plan entry stamps updated_by with the actor', e?.updated_by === me, JSON.stringify(e));
  const { data: moved } = await partner.rpc('move_plan_entry', { p_id: e.id, p_date: '2026-10-02' });
  const partnerId = (await partner.auth.getUser()).data.user.id;
  check('update restamps updated_by', moved?.updated_by === partnerId, JSON.stringify(moved));
  const { error: prefErr } = await ryan.from('household_members').update({ remind_dinner: false, push_platform: 'android', expo_push_token: 'ExponentPushToken[test]' }).eq('user_id', me);
  const { data: pref } = await partner.from('household_members').select('remind_dinner, push_platform').eq('user_id', me).single();
  check('member updates own reminder prefs and token', !prefErr && pref?.remind_dinner === false && pref?.push_platform === 'android', prefErr?.message ?? JSON.stringify(pref));
  const { error: otherErr, data: otherRows } = await ryan.from('household_members').update({ remind_dinner: false }).eq('user_id', partnerId).select();
  check('member cannot edit partner prefs', (otherRows ?? []).length === 0, otherErr?.message ?? 'updated ' + (otherRows ?? []).length);
  const { data: cfg } = await ryan.from('app_settings').select('*');
  check('app_settings hidden from members', (cfg ?? []).length === 0);
  const { data: log } = await ryan.from('notification_log').select('id');
  check('notification_log readable (empty locally)', Array.isArray(log));
}

console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
