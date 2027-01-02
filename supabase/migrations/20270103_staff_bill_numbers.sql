-- =====================================================================
-- Staff get the bill number, and a few missing indexes.
-- Changes no saved data. Safe to run more than once. Run it in the SQL Editor.
--
--  * The cost-free copy of bills that staff read (bills_public) was made before bills had
--    numbers, so staff could not see, print or search by them. The number is added at the end;
--    cost and profit stay out, and staff still read only their own shop.
--  * Indexes for opening a bill's returns and the items of a return.
-- =====================================================================
begin;

create or replace view public.bills_public with (security_invoker = false) as
  select id, total_amount, location, created_at, cashier_name, shop_id, payment_method,
         cash_amount, upi_amount, status, customer_name, customer_phone, client_ref, bill_no
    from public.bills
   where shop_id = public.get_current_shop_id();
revoke all on public.bills_public from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.bills_public from authenticated;
grant select on public.bills_public to authenticated;

create index if not exists idx_returns_original_bill on public.returns (original_bill_id);
create index if not exists idx_returns_shop_created on public.returns (shop_id, created_at);
create index if not exists idx_return_items_return on public.return_items (return_id);
-- the same index twice: idx_bill_items_bill_id stays
do $$
begin
  if to_regclass('public.idx_bill_items_bill_id') is not null then
    drop index if exists public.bill_items_bill_id_idx;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
