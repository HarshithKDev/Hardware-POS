-- =====================================================================
-- Hardware-POS: returns, expenses, staff logins and shop registration
-- Paste this whole file into Supabase -> SQL Editor and click Run.
-- One transaction (all or nothing); safe to run again. No existing data is changed.
-- The app works before and after this is run.
--
--  1. Returns
--     - an item sold with "round up" puts back the stock that really left (cut 2.3 ft,
--       billed 2.5 ft: 2.3 ft goes back, not 2.5);
--     - if the batch it was sold from has been deleted, the stock goes to the item's newest
--       batch, or to a new batch made from the bill's prices (it used to vanish);
--     - each return remembers what it took off the bill, so the dashboard can count a refund
--       on the day it was given instead of changing the day of the sale.
--  2. Expenses: staff can add and see them; only the owner can change or delete them.
--  3. Registration: once this database has a shop, the login page cannot create another one.
--  4. Staff names: a logged-out visitor can only ask for the names of one known shop.
--  5. The owner can set a new password for a staff login.
-- =====================================================================
begin;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'pos_is_shop_owner' and pronamespace = 'public'::regnamespace)
     or not exists (select 1 from pg_proc where proname = 'pos_return_items' and pronamespace = 'public'::regnamespace) then
    raise exception 'Run the earlier migration files first. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Returns
-- ---------------------------------------------------------------------
alter table public.returns add column if not exists adjust jsonb;
comment on column public.returns.adjust is
  'What this return took off the bill (dashboard figures) and when the bill was made. Null for showroom bills and returns made before this column existed.';

-- A bill's figures exactly as the dashboard counts them (src/services/salesAnalytics.js)
create or replace function public.pos_bill_figures(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with b as (
    select * from public.bills where id = p_bill_id
  ), l as (
    select
      (i.barcode = 'SCREWS' or i.name = 'Screws') as is_screw,
      round(coalesce(i.price_at_sale, 0) * q.qty, 2) as rev,
      round(coalesce(i.profit, coalesce(i.price_at_sale, 0) * q.qty
            - coalesce(i.cost_allocated, coalesce(i.cost_at_sale, 0) * coalesce(i.quantity, 0))), 2) as profit,
      round(coalesce(nullif(i.system_price, 0), i.price_at_sale, 0) * q.qty, 2) as listed
    from public.bill_items i
    cross join lateral (select coalesce(nullif(i.billable_quantity, 0), i.quantity, 0) as qty) q
    where i.bill_id = p_bill_id
  ), t as (
    select count(*) as n,
           coalesce(sum(rev) filter (where is_screw), 0) as screws,
           coalesce(sum(rev) filter (where not coalesce(is_screw, false)), 0) as rev,
           coalesce(sum(profit) filter (where not coalesce(is_screw, false)), 0) as profit,
           coalesce(sum(listed) filter (where not coalesce(is_screw, false)), 0) as listed
    from l
  ), r as (
    select b.*, t.n, t.screws, t.profit as line_profit, t.rev as line_rev, t.listed,
           case when t.n > 0 then greatest(0, round(coalesce(b.total_amount, 0), 2) - t.screws)
                else round(coalesce(b.total_amount, 0), 2) end as net
    from b cross join t
  )
  select case when r.status = 'voided' then
      jsonb_build_object('rev', 0, 'profit', 0, 'screws', 0, 'listed', 0, 'cash', 0, 'upi', 0)
    else jsonb_build_object(
      'rev', r.net,
      'profit', case when r.n > 0 then r.line_profit + r.net - r.line_rev else round(coalesce(r.total_profit, 0), 2) end,
      'screws', r.screws,
      'listed', case when r.n > 0 then r.listed else r.net end,
      'cash', case r.payment_method
                when 'CASH' then coalesce(r.cash_amount, r.total_amount, 0)
                when 'UPI' then 0
                when 'SPLIT' then coalesce(r.cash_amount, greatest(0, coalesce(r.total_amount, 0) - coalesce(r.upi_amount, 0)))
                else coalesce(r.cash_amount, 0) end,
      'upi', case r.payment_method
                when 'CASH' then 0
                when 'UPI' then coalesce(r.upi_amount, r.total_amount, 0)
                else coalesce(r.upi_amount, 0) end)
    end
  from r;
$$;
-- Only used inside pos_return_items (it shows profit)
revoke execute on function public.pos_bill_figures(uuid) from public, anon, authenticated;

create or replace function public.pos_return_items(
  p_bill_id uuid,
  p_items jsonb,
  p_void_all boolean default false,
  p_performed_by text default 'Staff'
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := get_current_shop_id();
  v_bill public.bills%rowtype;
  v_it jsonb;
  v_bi public.bill_items%rowtype;
  v_qty numeric;
  v_line_qty numeric;
  v_batch uuid;
  v_refund numeric := 0;
  v_new_total numeric;
  v_cash numeric;
  v_upi numeric;
  v_cash_refund numeric;
  v_return_id uuid;
  v_old_actual numeric;
  v_stock_qty numeric;
  v_new_actual numeric;
  v_new_cost numeric;
  v_new_profit numeric;
  v_profit_removed numeric := 0;
  v_note text;
  v_before jsonb;
  v_after jsonb;
  v_short text := split_part(p_bill_id::text, '-', 1);
begin
  if v_shop is null then
    raise exception 'Unable to determine shop_id. Are you logged in?';
  end if;

  select * into v_bill from public.bills where id = p_bill_id and shop_id = v_shop for update;
  if not found then raise exception 'Bill not found.'; end if;
  if v_bill.status = 'voided' then raise exception 'This bill has already been fully returned.'; end if;

  v_before := public.pos_bill_figures(p_bill_id);

  insert into public.returns (shop_id, original_bill_id, cashier_name, authorized_by, reason, refund_method, refund_amount)
  values (v_shop, p_bill_id, coalesce(p_performed_by, 'Staff'), coalesce(p_performed_by, 'Staff'),
          case when p_void_all then 'Full bill void' else 'Item return' end,
          case when v_bill.payment_method = 'UPI' then 'UPI' else 'CASH' end, 0)
  returning id into v_return_id;

  for v_it in select * from jsonb_array_elements(p_items) loop
    select * into v_bi from public.bill_items
     where id = (v_it->>'bill_item_id')::uuid and bill_id = p_bill_id
     for update;
    if not found then raise exception 'A bill line was not found (it may already be returned).'; end if;

    v_qty := coalesce((v_it->>'quantity')::numeric, 0);
    v_line_qty := coalesce(nullif(v_bi.billable_quantity, 0), v_bi.quantity);
    if v_qty <= 0 or v_qty > v_line_qty + 0.0001 then
      raise exception 'Invalid return quantity for %.', v_bi.name;
    end if;

    -- What really left the shelf for the returned part ("round up" bills more than was cut)
    v_old_actual := coalesce(nullif(v_bi.actual_quantity, 0), v_bi.quantity);
    v_stock_qty := case
      when v_old_actual = v_line_qty then v_qty
      when v_qty >= v_line_qty - 0.0001 then v_old_actual
      else round(v_qty * v_old_actual / v_line_qty, 4) end;

    -- Stock back to the store: the batch it was sold from, else the item's newest batch,
    -- else a new batch made from this bill line
    v_note := '';
    v_batch := v_bi.batch_id;
    if v_batch is null then
      select batch_id into v_batch from public.inventory_batches
       where shop_id = v_shop and barcode = v_bi.barcode
       order by created_at limit 1;
    end if;
    if v_batch is not null then
      update public.inventory_batches
         set stock_store = coalesce(stock_store, 0) + v_stock_qty, is_active = true
       where shop_id = v_shop and batch_id = v_batch;
      if not found then v_batch := null; end if;
    end if;
    if v_batch is null and exists (select 1 from public.product_master p where p.shop_id = v_shop and p.barcode = v_bi.barcode) then
      select batch_id into v_batch from public.inventory_batches
       where shop_id = v_shop and barcode = v_bi.barcode
       order by coalesce(is_active, true) desc, batch_number desc nulls last limit 1;
      if v_batch is not null then
        update public.inventory_batches
           set stock_store = coalesce(stock_store, 0) + v_stock_qty, is_active = true
         where shop_id = v_shop and batch_id = v_batch;
        v_note := ' · its batch was deleted, stock added to the newest batch';
      else
        v_batch := gen_random_uuid();
        insert into public.inventory_batches
          (batch_id, shop_id, barcode, batch_number, purchase_cost, msp, selling_price, stock_warehouse, stock_store, is_active)
        select v_batch, v_shop, v_bi.barcode, 1,
               case when v_bi.cost_allocated is not null and v_old_actual > 0
                    then round(v_bi.cost_allocated / v_old_actual, 2) else coalesce(p.cost_price, 0) end,
               coalesce(p.msp, 0), coalesce(p.price, v_bi.price_at_sale, 0), 0, v_stock_qty, true
          from public.product_master p
         where p.shop_id = v_shop and p.barcode = v_bi.barcode
         limit 1;
        v_note := ' · its batch was deleted, stock added to a new batch';
      end if;
    elsif v_batch is null and v_bi.barcode is distinct from 'SCREWS' then
      v_note := ' · the item no longer exists, stock was not changed';
    end if;

    v_refund := v_refund + coalesce(v_bi.price_at_sale, 0) * v_qty;

    insert into public.return_items (return_id, barcode, batch_id, name, quantity, price_at_sale, unit)
    values (v_return_id, v_bi.barcode, v_batch, v_bi.name, v_qty, coalesce(v_bi.price_at_sale, 0), coalesce(v_bi.unit, 'PCS'));

    if not p_void_all then
      if v_qty >= v_line_qty - 0.0001 then
        v_profit_removed := v_profit_removed + coalesce(v_bi.profit, 0);
        delete from public.bill_items where id = v_bi.id;
      else
        -- The line's cost and profit shrink with its quantity
        v_new_actual := greatest(v_old_actual - v_stock_qty, 0);
        v_new_cost := case
          when v_bi.cost_allocated is null then null
          when v_old_actual > 0 then v_bi.cost_allocated * v_new_actual / v_old_actual
          else v_bi.cost_allocated end;
        v_new_profit := case
          when v_bi.profit is null then null
          else coalesce(v_bi.price_at_sale, 0) * (v_line_qty - v_qty) - coalesce(v_new_cost, 0) end;
        v_profit_removed := v_profit_removed + coalesce(v_bi.profit, 0) - coalesce(v_new_profit, 0);
        update public.bill_items set
          quantity = v_line_qty - v_qty,
          billable_quantity = v_line_qty - v_qty,
          actual_quantity = v_new_actual,
          cost_allocated = v_new_cost,
          profit = v_new_profit
        where id = v_bi.id;
      end if;
    end if;

    insert into public.audit_logs (shop_id, action_type, barcode, item_name, changes, performed_by)
    values (v_shop, case when p_void_all then 'VOID' else 'RETURN' end, v_bi.barcode, v_bi.name,
            (case when p_void_all
                 then format('Restored %s %s (Bill #%s)', v_qty, coalesce(v_bi.unit, ''), v_short)
                 else format('Returned %s %s of %s from Bill #%s', v_qty, coalesce(v_bi.unit, ''), v_bi.name, v_short) end) || v_note,
            coalesce(p_performed_by, 'Staff'));
  end loop;

  update public.returns set refund_amount = v_refund where id = v_return_id;

  if p_void_all then
    update public.bills set status = 'voided' where id = p_bill_id;
  else
    v_new_total := greatest(0, coalesce(v_bill.total_amount, 0) - v_refund);
    v_cash := coalesce(v_bill.cash_amount, 0);
    v_upi := coalesce(v_bill.upi_amount, 0);
    if v_bill.payment_method = 'CASH' then
      v_cash := v_new_total;
    elsif v_bill.payment_method = 'UPI' then
      v_upi := v_new_total;
    elsif v_bill.payment_method = 'SPLIT' then
      v_cash_refund := least(v_cash, v_refund);
      v_cash := v_cash - v_cash_refund;
      v_upi := greatest(0, v_upi - (v_refund - v_cash_refund));
    end if;
    update public.bills set
      total_amount = v_new_total,
      cash_amount = round(v_cash, 2),
      upi_amount = round(v_upi, 2),
      total_profit = coalesce(total_profit, 0) - v_profit_removed,
      status = case when v_new_total <= 0.001 then 'voided' else status end
    where id = p_bill_id;
  end if;

  -- What the dashboard's figures lost by this return (sales from the store only)
  if v_bill.location = 'Store'
     and coalesce(v_bill.status, '') not in ('showroom_pending', 'showroom')
     and coalesce(v_bill.payment_method, '') not in ('', 'SHOWROOM') then
    v_after := public.pos_bill_figures(p_bill_id);
    update public.returns set adjust = (
      select jsonb_object_agg(k.key, (v_before->>k.key)::numeric - (v_after->>k.key)::numeric)
        from jsonb_object_keys(v_before) as k(key)
    ) || jsonb_build_object('sold_at', v_bill.created_at)
    where id = v_return_id;
  end if;

  return json_build_object('success', true, 'refund_amount', v_refund, 'new_total', v_new_total);
end;
$$;
revoke execute on function public.pos_return_items(uuid, jsonb, boolean, text) from public, anon;
grant execute on function public.pos_return_items(uuid, jsonb, boolean, text) to authenticated;

-- "adjust" holds profit: staff logins cannot read that column. Every other column stays readable.
create or replace function public.pos_return_adjustments(p_since timestamptz)
returns table (id uuid, created_at timestamptz, adjust jsonb)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not coalesce(public.pos_is_shop_owner(), false) then
    raise exception 'Only the shop owner can see this.';
  end if;
  return query
    select r.id, r.created_at::timestamptz, r.adjust
      from public.returns r
     where r.shop_id = public.get_current_shop_id() and r.adjust is not null and r.created_at >= p_since
     order by r.created_at, r.id;
end;
$$;
revoke execute on function public.pos_return_adjustments(timestamptz) from public, anon;
grant execute on function public.pos_return_adjustments(timestamptz) to authenticated;

do $$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ', ') into cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'returns' and column_name <> 'adjust';
  revoke select on public.returns from authenticated;
  execute format('grant select (%s) on public.returns to authenticated', cols);
end $$;

-- ---------------------------------------------------------------------
-- 2. Expenses: everyone in the shop adds and reads, only the owner changes or deletes
-- ---------------------------------------------------------------------
drop policy if exists "expenses_own_shop" on public.expenses;
drop policy if exists "expenses_read_own_shop" on public.expenses;
drop policy if exists "expenses_add_own_shop" on public.expenses;
drop policy if exists "expenses_owner_update" on public.expenses;
drop policy if exists "expenses_owner_delete" on public.expenses;
create policy "expenses_read_own_shop" on public.expenses
  for select to authenticated using (shop_id = public.get_current_shop_id());
create policy "expenses_add_own_shop" on public.expenses
  for insert to authenticated with check (shop_id = public.get_current_shop_id());
create policy "expenses_owner_update" on public.expenses
  for update to authenticated
  using (shop_id = public.get_current_shop_id() and public.pos_is_shop_owner())
  with check (shop_id = public.get_current_shop_id() and public.pos_is_shop_owner());
create policy "expenses_owner_delete" on public.expenses
  for delete to authenticated
  using (shop_id = public.get_current_shop_id() and public.pos_is_shop_owner());

-- ---------------------------------------------------------------------
-- 3. No new shops from the login page once there is one
--    (to add a second shop on purpose, insert it here in the SQL Editor)
-- ---------------------------------------------------------------------
create or replace function public.pos_block_new_shops()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') in ('anon', 'authenticated')
     and exists (select 1 from public.shop_settings) then
    raise exception 'Registration is closed: this system already has a shop. Please log in instead.';
  end if;
  return new;
end;
$$;
revoke execute on function public.pos_block_new_shops() from public, anon, authenticated;
drop trigger if exists pos_block_new_shops on public.shop_settings;
create trigger pos_block_new_shops before insert on public.shop_settings
  for each row execute function public.pos_block_new_shops();

-- The login page hides "Register" when this is false
create or replace function public.pos_registration_open()
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select not exists (select 1 from public.shop_settings); $$;
revoke execute on function public.pos_registration_open() from public;
grant execute on function public.pos_registration_open() to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Staff names for the login page: only for a shop whose id the device already knows
-- ---------------------------------------------------------------------
create or replace function public.pos_staff_login_names(p_shop_id uuid)
returns table (name text)
language sql
stable
security definer
set search_path = public
as $$ select w.name::text from public.workers w where w.shop_id = p_shop_id order by w.name; $$;
revoke execute on function public.pos_staff_login_names(uuid) from public;
grant execute on function public.pos_staff_login_names(uuid) to anon, authenticated;
drop policy if exists "workers_login_names" on public.workers;
revoke all on public.workers from anon;
revoke select (name, shop_id) on public.workers from anon;

-- ---------------------------------------------------------------------
-- 5. The owner sets a new password for one of their staff
-- ---------------------------------------------------------------------
create or replace function public.pos_set_worker_password(p_worker_id uuid, p_password text)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_shop uuid := public.get_current_shop_id();
  v_name text;
begin
  if v_shop is null or not coalesce(public.pos_is_shop_owner(), false) then
    raise exception 'Only the shop owner can change staff passwords.';
  end if;
  if length(coalesce(p_password, '')) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;
  if octet_length(p_password) > 72 then
    raise exception 'Password is too long.';
  end if;
  select w.name into v_name from public.workers w where w.id = p_worker_id and w.shop_id = v_shop;
  if not found then
    raise exception 'This staff member was not found in your shop.';
  end if;
  -- never the owner's own login
  if exists (select 1 from auth.users u join public.shop_settings s on trim(lower(s.admin_email)) = lower(u.email)
              where u.id = p_worker_id) then
    raise exception 'This is not a staff login.';
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf', 10)),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = p_worker_id;
  if not found then
    raise exception 'This staff member has no login. Remove them and add them again.';
  end if;
  -- whoever knew the old password is signed out
  delete from auth.sessions where user_id = p_worker_id;
  return json_build_object('success', true, 'name', v_name);
end;
$$;
revoke execute on function public.pos_set_worker_password(uuid, text) from public, anon;
grant execute on function public.pos_set_worker_password(uuid, text) to authenticated;

commit;

-- Result (read-only): the new expense rules and functions
select 'rule' as kind, policyname as item, cmd as detail from pg_policies
 where schemaname = 'public' and tablename = 'expenses'
union all
select 'function', proname, 'ready' from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('pos_return_items', 'pos_return_adjustments', 'pos_registration_open', 'pos_staff_login_names', 'pos_set_worker_password')
order by kind desc, item;
