-- =====================================================================
-- Hardware-POS: held carts shared between devices
-- Paste this whole file into Supabase -> SQL Editor and click Run.
-- One transaction (all or nothing); safe to run again. No existing data is changed.
--
-- Until now a held cart was kept only in the browser that held it, so a cart held on the
-- phone never showed on the laptop. held_carts keeps them in the database (one row per held
-- cart, visible to every billing screen of the same shop) and sends live updates, so a cart
-- held on one device appears on the others within a second or two.
-- Apps not yet updated keep working: they simply keep held carts on the device.
-- =====================================================================
begin;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'get_current_shop_id' and pronamespace = 'public'::regnamespace) then
    raise exception 'get_current_shop_id() not found. Nothing was changed.';
  end if;
end $$;

create table if not exists public.held_carts (
  id text primary key,
  shop_id uuid not null default public.get_current_shop_id(),
  name text not null default 'Held cart',
  items jsonb not null default '[]'::jsonb,
  held_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists held_carts_shop_idx on public.held_carts (shop_id, created_at);

alter table public.held_carts enable row level security;

drop policy if exists held_carts_select_own_shop on public.held_carts;
create policy held_carts_select_own_shop on public.held_carts
  for select to authenticated using (shop_id = public.get_current_shop_id());
drop policy if exists held_carts_insert_own_shop on public.held_carts;
create policy held_carts_insert_own_shop on public.held_carts
  for insert to authenticated with check (shop_id = public.get_current_shop_id());
drop policy if exists held_carts_update_own_shop on public.held_carts;
create policy held_carts_update_own_shop on public.held_carts
  for update to authenticated
  using (shop_id = public.get_current_shop_id())
  with check (shop_id = public.get_current_shop_id());
drop policy if exists held_carts_delete_own_shop on public.held_carts;
create policy held_carts_delete_own_shop on public.held_carts
  for delete to authenticated using (shop_id = public.get_current_shop_id());

revoke all on public.held_carts from anon;
grant select, insert, update, delete on public.held_carts to authenticated;

-- Live updates (other devices see a held cart appear, change or go away)
alter table public.held_carts replica identity full;
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'held_carts'
    ) then
      execute 'alter publication supabase_realtime add table public.held_carts';
    end if;
  else
    raise notice 'supabase_realtime publication not found - held carts will refresh when the checkout screen opens';
  end if;
end $$;

commit;
