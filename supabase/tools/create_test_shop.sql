-- =====================================================================
-- Hardware-POS: add a separate test shop (for trying items, bills and staff)
--
-- 1. Supabase -> Authentication -> Users: the email below must be listed.
--    If it is not: Add user -> Create new user, and tick "Auto Confirm User".
-- 2. Fill in the three values marked CHANGE, paste this whole file into
--    SQL Editor and click Run.
--
-- All or nothing. Before it finishes it logs in as every owner and staff member (inside the
-- database only) and checks that the real shop's logins still open the real shop, and that
-- neither shop can see the other's data. If any check fails, nothing is changed.
-- =====================================================================
do $$
declare
  v_email text := lower(trim('CHANGE-owner-email'));
  v_shop_name text := 'CHANGE-shop-name TEST';
  v_owner text := 'CHANGE-owner-name';

  v_core text[] := array['product_master', 'inventory_batches', 'bills', 'bill_items', 'categories', 'subcategories',
                         'workers', 'expenses', 'audit_logs', 'returns', 'held_carts', 'pending_carts', 'pos_events',
                         'product_master_public', 'inventory_batches_public', 'bills_public', 'bill_items_public'];
  v_logins jsonb := '{}';
  v_user record;
  v_login record;
  v_new uuid;
  v_seen uuid;
  v_count bigint;
  v_bad text;
  t text;
begin
  if v_email like 'change-%' or v_shop_name like 'CHANGE-%' or v_owner like 'CHANGE-%' then
    raise exception 'Fill in the email, shop name and owner name first. Nothing was changed.';
  end if;
  if exists (select 1 from public.shop_settings where trim(lower(admin_email)) = v_email) then
    raise exception 'This email already has a shop: just log in with it. Nothing was changed.';
  end if;
  select id, email into v_user from auth.users where lower(email) = v_email;
  if v_user.id is null then
    raise exception 'There is no login for % yet. Add it under Authentication -> Users first. Nothing was changed.', v_email;
  end if;
  if exists (select 1 from public.workers where id = v_user.id) then
    raise exception 'This email is a staff login of a shop. Use another email. Nothing was changed.';
  end if;

  -- Each shop must be able to use the same item codes and category names
  select string_agg(i.indexrelid::regclass::text, ', ') into v_bad
    from pg_index i
   where i.indisunique
     and i.indrelid in (select c.oid from pg_class c where c.relnamespace = 'public'::regnamespace
                         and c.relname in ('product_master', 'categories'))
     and i.indnkeyatts = 1
     and exists (select 1 from pg_attribute a where a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                  and a.attname in ('barcode', 'name'));
  if v_bad is not null then
    raise exception 'Two shops cannot share this database yet (%). Nothing was changed.', v_bad;
  end if;

  -- Every table with shop data must have its rules on, and no rule that lets everyone in
  select string_agg(c.relname, ', ') into v_bad from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname = any (v_core) and not c.relrowsecurity;
  if v_bad is not null then
    raise exception 'These tables are not protected: %. Nothing was changed.', v_bad;
  end if;
  select string_agg(tablename || ' (' || policyname || ')', ', ') into v_bad from pg_policies
   where schemaname = 'public' and tablename = any (v_core || array['shop_settings', 'return_items'])
     and permissive = 'PERMISSIVE' and (qual = 'true' or with_check = 'true');
  if v_bad is not null then
    raise exception 'These rules let every login in: %. Nothing was changed.', v_bad;
  end if;

  -- Which shop each existing login opens now
  for v_login in
    select u.id, u.email, u.raw_app_meta_data as app, u.raw_user_meta_data as usr from auth.users u
     where exists (select 1 from public.shop_settings s where trim(lower(s.admin_email)) = lower(u.email))
        or exists (select 1 from public.workers w where w.id = u.id)
  loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_login.id, 'email', v_login.email, 'role', 'authenticated',
      'app_metadata', v_login.app, 'user_metadata', v_login.usr)::text, true);
    v_logins := v_logins || jsonb_build_object(v_login.id::text, public.get_current_shop_id());
  end loop;
  perform set_config('request.jwt.claims', '', true);

  insert into public.shop_settings (shop_name, owner_name, admin_email)
  values (v_shop_name, v_owner, v_email) returning id into v_new;
  update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = v_user.id;
  v_logins := v_logins || jsonb_build_object(v_user.id::text, v_new);

  -- Every login still opens its own shop, and sees no row of any other shop
  for v_login in
    select u.id, u.email, u.raw_app_meta_data as app, u.raw_user_meta_data as usr from auth.users u
     where v_logins ? u.id::text
  loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_login.id, 'email', v_login.email, 'role', 'authenticated',
      'app_metadata', v_login.app, 'user_metadata', v_login.usr)::text, true);
    perform set_config('role', 'authenticated', true);
    v_seen := public.get_current_shop_id();
    if v_seen is distinct from (v_logins ->> v_login.id::text)::uuid then
      raise exception 'The login % would open the wrong shop. Nothing was changed.', v_login.email;
    end if;
    foreach t in array v_core loop
      continue when to_regclass('public.' || t) is null;
      begin
        execute format('select count(*) from public.%I where shop_id is distinct from $1', t) into v_count using v_seen;
      exception when insufficient_privilege then
        v_count := 0; -- this login may not read the table at all
      end;
      if v_count > 0 then
        raise exception 'The login % can see % rows of another shop in %. Nothing was changed.', v_login.email, v_count, t;
      end if;
    end loop;
    select count(*) into v_count from public.shop_settings where id is distinct from v_seen;
    if v_count > 0 then
      raise exception 'The login % can see another shop''s settings. Nothing was changed.', v_login.email;
    end if;
    perform set_config('role', 'none', true);
  end loop;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Result: the shops in this database
select shop_name, owner_name, admin_email from public.shop_settings order by shop_name;
