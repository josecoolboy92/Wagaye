-- =====================================================================
-- Wagaye · ዋጋዬ  –  database setup for Supabase
-- Paste this whole file into: Supabase dashboard > SQL Editor > New query > Run
-- Safe to run once on a NEW, empty project.
-- =====================================================================

-- ---------- 1. Profiles (one per user) --------------------------------
create table public.profiles (
  id           uuid primary key references auth.users on delete cascade,
  email        text,
  display_name text check (char_length(display_name) between 2 and 40),
  role         text not null default 'user'
               check (role in ('user','verified','platinum','banned')),
  created_at   timestamptz not null default now()
);
alter table public.profiles enable row level security;

-- Everyone may read name + role, never the email (except via functions below)
revoke all on public.profiles from anon, authenticated;
grant select (id, display_name, role, created_at) on public.profiles to anon, authenticated;
grant update (display_name) on public.profiles to authenticated;
create policy "read profiles"  on public.profiles for select using (true);
create policy "edit own name"  on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- New sign-up -> profile row
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, left(split_part(new.email, '@', 1), 40));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.profiles where id = auth.uid()), 'anon')
$$;
create or replace function public.is_platinum() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() = 'platinum'
$$;

-- ---------- 2. Community products (items not in the built-in list) ----
create table public.products (
  id          bigint generated always as identity primary key,
  name        text not null check (char_length(name) between 2 and 120),
  am          text check (char_length(am) <= 80),
  cat         text not null default 'other',
  store       text not null default 'other',
  unit        text check (char_length(unit) <= 30),
  description text check (char_length(description) <= 1000),
  photo_url   text,
  user_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  hidden      boolean not null default false
);

-- ---------- 3. Prices people found (a price is REQUIRED) ---------------
-- item_key = 'c:<id>' for built-in catalog items, 'p:<id>' for community products
create table public.prices (
  id           bigint generated always as identity primary key,
  item_key     text not null check (item_key ~ '^(c|p):[0-9]+$'),
  price        numeric(12,2) not null check (price > 0 and price < 100000000),
  unit         text check (char_length(unit) <= 30),
  source       text not null default 'Merkato'
               check (source in ('Merkato','Local retailer','Online','Other')),
  shop_name    text check (char_length(shop_name) <= 120),
  location     text check (char_length(location) <= 160),
  note         text check (char_length(note) <= 500),
  photo_url    text,
  user_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  comments_off boolean not null default false,
  hidden       boolean not null default false
);
create index on public.prices (item_key, created_at desc);

-- ---------- 4. Votes -----------------------------------------------------
-- value: 1 = up, -1 = down. voter_role is copied from the voter's profile,
-- so the app can show: normal 👍 / gold ★ / platinum ★, and yellow / black / red downvotes
create table public.votes (
  price_id   bigint not null references public.prices on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  value      smallint not null check (value in (-1, 1)),
  voter_role text,
  created_at timestamptz not null default now(),
  primary key (price_id, user_id)
);

-- ---------- 5. Comments --------------------------------------------------
create table public.comments (
  id         bigint generated always as identity primary key,
  price_id   bigint not null references public.prices on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  hidden     boolean not null default false
);
create index on public.comments (price_id, created_at);

-- ---------- 6. Reports (spam / fake price) --------------------------------
create table public.reports (
  id         bigint generated always as identity primary key,
  price_id   bigint references public.prices on delete cascade,
  comment_id bigint references public.comments on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  reason     text check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  unique (user_id, price_id, comment_id)
);

-- ---------- 7. Daily limit (prices + comments together) ------------------
-- normal users 5 / day, gold-star (verified) 10 / day, platinum unlimited, banned 0.
-- A new product counts once, through its first price.
create or replace function public.check_daily_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text; n int; lim int; day_start timestamptz;
begin
  r := public.my_role();
  if r = 'anon'   then raise exception 'Please sign in first'; end if;
  if r = 'banned' then raise exception 'Your account is blocked'; end if;
  new.user_id := auth.uid();
  if r = 'platinum' then return new; end if;
  lim := case when r = 'verified' then 10 else 5 end;
  day_start := (date_trunc('day', now() at time zone 'Africa/Addis_Ababa')) at time zone 'Africa/Addis_Ababa';
  select (select count(*) from public.prices   where user_id = auth.uid() and created_at >= day_start)
       + (select count(*) from public.comments where user_id = auth.uid() and created_at >= day_start)
    into n;
  if n >= lim then
    raise exception 'Daily limit reached (% posts and comments per day). Try again tomorrow.', lim;
  end if;
  return new;
end $$;
create trigger limit_products before insert on public.products for each row execute function public.check_daily_limit();
create trigger limit_prices   before insert on public.prices   for each row execute function public.check_daily_limit();
create trigger limit_comments before insert on public.comments for each row execute function public.check_daily_limit();

-- Comments can't be added when they are turned off
create or replace function public.check_comments_open() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select comments_off from public.prices where id = new.price_id) then
    raise exception 'Comments are turned off for this price';
  end if;
  return new;
end $$;
create trigger comments_open before insert on public.comments for each row execute function public.check_comments_open();

-- Who may change a price post: owner may delete; only verified/platinum owners may switch
-- comments off; platinum may hide or switch comments off on ANY post. Nobody edits the price itself.
create or replace function public.guard_price_update() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := public.my_role();
begin
  if r = 'platinum' then
    if new.price <> old.price or new.item_key <> old.item_key then raise exception 'Prices cannot be edited – post a new price'; end if;
    return new;
  end if;
  if new.hidden <> old.hidden then raise exception 'Only platinum users can hide posts'; end if;
  if new.comments_off <> old.comments_off and r <> 'verified' then
    raise exception 'Only gold-star and platinum users can turn comments off';
  end if;
  if (new.price, new.item_key, new.unit, new.source, coalesce(new.shop_name,''), coalesce(new.location,''), coalesce(new.note,''))
     is distinct from (old.price, old.item_key, old.unit, old.source, coalesce(old.shop_name,''), coalesce(old.location,''), coalesce(old.note,'')) then
    raise exception 'Prices cannot be edited – post a new price';
  end if;
  return new;
end $$;
create trigger guard_price before update on public.prices for each row execute function public.guard_price_update();

-- Votes: copy the voter's role, block self-votes and banned users
create or replace function public.prepare_vote() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := public.my_role();
begin
  if r in ('anon','banned') then raise exception 'You cannot vote'; end if;
  if (select user_id from public.prices where id = new.price_id) = auth.uid() then
    raise exception 'You cannot vote on your own price';
  end if;
  new.user_id := auth.uid();
  new.voter_role := r;
  return new;
end $$;
create trigger vote_role before insert or update on public.votes for each row execute function public.prepare_vote();

-- 5 different reports hide a price automatically until platinum reviews it
create or replace function public.auto_hide() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.price_id is not null and
     (select count(distinct user_id) from public.reports where price_id = new.price_id) >= 5 then
    update public.prices set hidden = true where id = new.price_id;
  end if;
  if new.comment_id is not null and
     (select count(distinct user_id) from public.reports where comment_id = new.comment_id) >= 5 then
    update public.comments set hidden = true where id = new.comment_id;
  end if;
  return new;
end $$;
create trigger reports_hide after insert on public.reports for each row execute function public.auto_hide();

-- ---------- 8. Row level security ----------------------------------------
alter table public.products enable row level security;
alter table public.prices   enable row level security;
alter table public.votes    enable row level security;
alter table public.comments enable row level security;
alter table public.reports  enable row level security;

create policy "read products" on public.products for select using (not hidden or user_id = auth.uid() or public.is_platinum());
create policy "add products"  on public.products for insert to authenticated with check (true);
create policy "edit products" on public.products for update to authenticated using (user_id = auth.uid() or public.is_platinum());
create policy "del products"  on public.products for delete to authenticated using (user_id = auth.uid() or public.is_platinum());

create policy "read prices"   on public.prices for select using (not hidden or user_id = auth.uid() or public.is_platinum());
create policy "add prices"    on public.prices for insert to authenticated with check (true);
create policy "edit prices"   on public.prices for update to authenticated using (user_id = auth.uid() or public.is_platinum());
create policy "del prices"    on public.prices for delete to authenticated using (user_id = auth.uid() or public.is_platinum());

create policy "read votes"    on public.votes for select using (true);
create policy "add vote"      on public.votes for insert to authenticated with check (true);
create policy "change vote"   on public.votes for update to authenticated using (user_id = auth.uid());
create policy "remove vote"   on public.votes for delete to authenticated using (user_id = auth.uid());

create policy "read comments" on public.comments for select using (not hidden or user_id = auth.uid() or public.is_platinum());
create policy "add comment"   on public.comments for insert to authenticated with check (true);
create policy "hide comment"  on public.comments for update to authenticated using (public.is_platinum());
create policy "del comment"   on public.comments for delete to authenticated using (user_id = auth.uid() or public.is_platinum());

create policy "add report"    on public.reports for insert to authenticated with check (user_id = auth.uid());
create policy "read reports"  on public.reports for select to authenticated using (public.is_platinum());

-- ---------- 9. Vote totals per price (one row per price) ------------------
create view public.price_scores with (security_invoker = on) as
select p.id as price_id,
  count(*) filter (where v.value =  1 and v.voter_role = 'user')     as up_user,
  count(*) filter (where v.value = -1 and v.voter_role = 'user')     as down_user,
  count(*) filter (where v.value =  1 and v.voter_role = 'verified') as up_verified,
  count(*) filter (where v.value = -1 and v.voter_role = 'verified') as down_verified,
  count(*) filter (where v.value =  1 and v.voter_role = 'platinum') as up_platinum,
  count(*) filter (where v.value = -1 and v.voter_role = 'platinum') as down_platinum,
  (select count(*) from public.comments c where c.price_id = p.id and not c.hidden) as comment_count
from public.prices p left join public.votes v on v.price_id = p.id
group by p.id;
grant select on public.price_scores to anon, authenticated;

-- ---------- 10. Admin tools for the platinum user --------------------------
-- Give someone the gold star, remove it, or block them (platinum is only set by SQL, see guide)
create or replace function public.set_role(target_email text, new_role text) returns text
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_platinum() then raise exception 'Only the platinum user can do this'; end if;
  if new_role not in ('user','verified','banned') then raise exception 'Role must be user, verified or banned'; end if;
  update public.profiles set role = new_role where lower(email) = lower(trim(target_email)) and role <> 'platinum';
  get diagnostics n = row_count;
  if n = 0 then return 'No user with that email (they must sign in once first)'; end if;
  return 'Done';
end $$;

-- How many posts the signed-in user has left today
create or replace function public.my_quota() returns json
language plpgsql stable security definer set search_path = public as $$
declare r text := public.my_role(); n int; day_start timestamptz;
begin
  day_start := (date_trunc('day', now() at time zone 'Africa/Addis_Ababa')) at time zone 'Africa/Addis_Ababa';
  select (select count(*) from public.prices   where user_id = auth.uid() and created_at >= day_start)
       + (select count(*) from public.comments where user_id = auth.uid() and created_at >= day_start) into n;
  return json_build_object('role', r, 'used', n,
    'limit', case r when 'platinum' then null when 'verified' then 10 when 'banned' then 0 else 5 end);
end $$;

-- Reports waiting for review (platinum only)
create or replace function public.open_reports() returns table(price_id bigint, comment_id bigint, reports bigint, reasons text)
language sql stable security definer set search_path = public as $$
  select price_id, comment_id, count(*), string_agg(coalesce(reason,''), ' | ')
  from public.reports where public.is_platinum()
  group by price_id, comment_id order by count(*) desc limit 100
$$;

-- ---------- 11. Photo storage ------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 1048576, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy "upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "delete own photos" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- =====================================================================
-- AFTER you sign in to the app once with your own email, make yourself platinum:
--   update public.profiles set role = 'platinum' where email = 'YOUR-EMAIL@example.com';
-- =====================================================================

-- ---------- 12. API access (new Supabase projects don't grant this automatically) ----------
grant usage on schema public to anon, authenticated;
grant select on public.products, public.prices, public.votes, public.comments, public.price_scores to anon, authenticated;
grant insert, update, delete on public.products, public.prices, public.votes, public.comments to authenticated;
grant insert, select on public.reports to authenticated;
grant usage, select on all sequences in schema public to authenticated;
-- Internal trigger functions are not callable through the API
revoke execute on function public.auto_hide(), public.check_comments_open(), public.check_daily_limit(),
  public.guard_price_update(), public.handle_new_user(), public.prepare_vote() from public, anon, authenticated;
revoke execute on function public.my_quota(), public.open_reports(), public.set_role(text, text) from public, anon;
grant execute on function public.my_quota(), public.open_reports(), public.set_role(text, text) to authenticated;
grant execute on function public.my_role(), public.is_platinum() to anon, authenticated;
