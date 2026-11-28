-- =====================================================================
-- Hardware-POS: new staff can always log in
-- Paste this whole file into Supabase -> SQL Editor and click Run.
-- One transaction (all or nothing); safe to run again. No existing data is changed.
--
-- Staff logins use made-up addresses (name.shop@hardwarepos.com) that can never receive
-- an email. When "Confirm email" is switched on in Supabase Auth, a new staff login stays
-- "unconfirmed" and the staff member is told their password is wrong.
--
-- pos_confirm_worker_login(email): the shop owner marks a staff login of their own shop as
-- confirmed straight after creating it. Only the owner can call it, and only for a staff
-- address of their own shop (never an owner's address or another shop's staff).
-- =====================================================================
begin;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'pos_is_shop_owner' and pronamespace = 'public'::regnamespace) then
    raise exception 'Run 20261111_security_hardening.sql first. Nothing was changed.';
  end if;
end $$;

create or replace function public.pos_confirm_worker_login(p_email text)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_shop uuid := public.get_current_shop_id();
  v_email text := lower(trim(coalesce(p_email, '')));
  v_suffix text;
  v_id uuid;
begin
  if v_shop is null or not coalesce(public.pos_is_shop_owner(), false) then
    raise exception 'Only the shop owner can set up staff logins.';
  end if;

  -- Same format the app uses: <name>.<first 8 characters of the shop id>@hardwarepos.com
  v_suffix := '.' || left(regexp_replace(lower(v_shop::text), '[^a-z0-9]', '', 'g'), 8) || '@hardwarepos.com';
  if length(v_email) <= length(v_suffix) or right(v_email, length(v_suffix)) <> v_suffix then
    raise exception 'This is not a staff login of your shop.';
  end if;
  if exists (select 1 from public.shop_settings s where trim(lower(s.admin_email)) = v_email) then
    raise exception 'This is not a staff login of your shop.';
  end if;

  select u.id into v_id from auth.users u where lower(u.email) = v_email limit 1;
  if v_id is null then
    raise exception 'Staff login not found.';
  end if;
  if exists (select 1 from public.workers w where w.id = v_id and w.shop_id is distinct from v_shop) then
    raise exception 'This is not a staff login of your shop.';
  end if;

  update auth.users
     set email_confirmed_at = coalesce(email_confirmed_at, now())
   where id = v_id;

  return json_build_object('success', true, 'id', v_id);
end;
$$;
revoke execute on function public.pos_confirm_worker_login(text) from public, anon;
grant execute on function public.pos_confirm_worker_login(text) to authenticated;

commit;
