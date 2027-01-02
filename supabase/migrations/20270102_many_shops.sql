-- =====================================================================
-- Hardware-POS: many shops in one database, kept fully apart
-- One transaction (all or nothing); safe to run again. No shop data is changed.
--
--  1. Anyone can register a shop from the login page again (one shop per owner email).
--  2. The cost-free staff copies (views) are read-only. They accepted writes, and a write
--     through a view skips the "own shop only" rules of the table behind it.
--  3. A staff cart can only be opened by its own shop.
--  4. One owner email = one shop, whatever the capitals or spaces.
--  5. A bill line always belongs to the same shop as its bill.
-- =====================================================================
begin;
set local lock_timeout = '5s'; -- never hold up a counter: give up instead, nothing is changed

-- 1. Registration open
drop trigger if exists pos_block_new_shops on public.shop_settings;
drop function if exists public.pos_block_new_shops();
create or replace function public.pos_registration_open()
returns boolean
language sql
stable
set search_path = public
as $$ select true; $$;

-- Staff logins (...@hardwarepos.com) belong to a shop already and cannot own one
drop policy if exists "Allow Owner Setup" on public.shop_settings;
create policy "Allow Owner Setup" on public.shop_settings
  for insert to authenticated
  with check (
    trim(lower(admin_email)) = trim(lower(auth.jwt() ->> 'email'))
    and trim(lower(admin_email)) not like '%@hardwarepos.com'
  );

-- 2. Staff copies: read only
revoke insert, update, delete, truncate, references, trigger
  on public.product_master_public, public.inventory_batches_public, public.bills_public, public.bill_items_public
  from public, anon, authenticated;
revoke truncate, references, trigger on public.held_carts from authenticated;

-- 3. Staff carts: own shop only
create or replace function public.lock_pending_cart(p_cart_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.get_current_shop_id();
  v_locked_by uuid;
begin
  select locked_by into v_locked_by
    from public.pending_carts
   where id = p_cart_id and shop_id = v_shop
     for update;
  if not found then
    return false;
  end if;
  -- already opened by someone else
  if v_locked_by is not null and v_locked_by <> auth.uid() then
    return false;
  end if;
  update public.pending_carts set locked_by = auth.uid() where id = p_cart_id and shop_id = v_shop;
  return true;
end;
$$;

-- 4. One shop per owner email
create unique index if not exists shop_settings_owner_email_uidx
  on public.shop_settings (trim(lower(admin_email)));

-- 5. Bill lines stay with the shop of their bill
create unique index if not exists bills_shop_id_id_uidx on public.bills (shop_id, id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bill_items_same_shop_fkey') then
    alter table public.bill_items add constraint bill_items_same_shop_fkey
      foreign key (shop_id, bill_id) references public.bills (shop_id, id) on delete cascade;
  end if;
end $$;

commit;
