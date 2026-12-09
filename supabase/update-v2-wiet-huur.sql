-- ============================================================
-- Varrios portaal v2 — update: de Wiet loods verhuren (sleutel voor een week)
--
-- Lead geeft vanuit Discord (kanaal "wiet loods verhuur") iemand een sleutel voor X dagen (standaard 7):
--  - geen profiel op de site → er wordt een HUURDER-profiel gemaakt (users.huurder = true): die logt in met Discord
--    en ziet ENKEL de Wiet loods (geen klanten, agenda, afwezigheid, ledenlijst, …) en telt niet mee in de 25 leden;
--  - al een lid → enkel de toegang tot de Wiet loods wordt aangezet (en na de huur teruggezet zoals ze was).
-- Na de einddatum: sleutel vanzelf ingetrokken (een huurder kan meteen niet meer inloggen), de bot tagt de leiding.
-- Alles wordt bijgehouden in wiet_huur (ook verlengen / vroeger stoppen).
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- ---------- 1. kolommen + tabel ----------
alter table users add column if not exists huurder boolean not null default false;
alter table users add column if not exists huur_tot timestamptz;

create table if not exists wiet_huur (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete set null,
  discord_id text not null,
  naam text not null,
  van timestamptz not null default now(),
  tot timestamptz not null,
  was_lid boolean not null default false,       -- had al een profiel als lid (geen huurder-profiel)
  had_toegang boolean,                          -- toegang tot de Wiet loods vóór de huur (lid) → wordt teruggezet
  door text,
  opmerking text,
  created_at timestamptz not null default now(),
  beeindigd_at timestamptz,                     -- null = loopt nog
  beeindigd_door text,                          -- 'automatisch' = einddatum bereikt
  gemeld boolean not null default false         -- de bot heeft "huur afgelopen" in Discord gezet
);
create index if not exists wiet_huur_actief_idx on wiet_huur (tot) where beeindigd_at is null;

alter table wiet_huur enable row level security;
drop policy if exists "leden lezen" on wiet_huur;
create policy "leden lezen" on wiet_huur for select to authenticated using ((select _is_member()));
revoke all on wiet_huur from anon;
grant select on wiet_huur to authenticated;
grant all on wiet_huur to service_role;

-- ---------- 2. wie ben ik? huurders ----------
-- een huurder wiens huur voorbij is, bestaat niet meer voor de site (kan dus niet meer inloggen)
create or replace function _me() returns uuid
language sql stable security definer set search_path = public as $$
  select id from users
  where discord_id is not null and discord_id = _my_discord()
    and (not huurder or huur_tot > now())
  limit 1;
$$;
create or replace function _is_huurder() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from users where id = _me() and huurder);
$$;
-- lid = ingelogd en geen huurder (leest agenda, afwezigheid, klanten, amfi, …)
create or replace function _is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from users where id = _me() and not huurder);
$$;
-- mag de Wiet loods lezen: leden + huurders met een lopende huur
create or replace function _mag_wiet() returns boolean
language sql stable security definer set search_path = public as $$ select _me() is not null; $$;

-- ledenacties: huurders mogen enkel inleggen/ophalen (zie 3), al de rest niet
create or replace function _require_self(p_user_id uuid, p_boss_ok boolean) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_me uuid;
begin
  if _is_service() then return; end if;
  v_me := _me();
  if v_me is null then raise exception 'NIET_INGELOGD'; end if;
  if _is_huurder() then raise exception 'GEEN_TOEGANG'; end if;
  if p_user_id is not null and p_user_id = v_me then return; end if;
  if p_boss_ok and _is_boss(null) then return; end if;
  raise exception 'GEEN_TOEGANG';
end; $$;
create or replace function _require_member() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if _is_service() then return; end if;
  if _me() is null then raise exception 'NIET_INGELOGD'; end if;
  if _is_huurder() then raise exception 'GEEN_TOEGANG'; end if;
end; $$;
-- Wiet loods: jezelf (lid of huurder), of de Boss namens iemand
create or replace function _require_wiet(p_user_id uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_me uuid;
begin
  if _is_service() then return; end if;
  v_me := _me();
  if v_me is null then raise exception 'NIET_INGELOGD'; end if;
  if p_user_id is not null and p_user_id = v_me then return; end if;
  if _is_boss(null) then return; end if;
  raise exception 'GEEN_TOEGANG';
end; $$;

-- voor de site: + "je huur is afgelopen" (dan is user_id leeg)
create or replace function fn_whoami() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('user_id', _me(), 'discord_id', _my_discord(),
    'huur_verlopen', exists(select 1 from users where discord_id = _my_discord() and huurder and (huur_tot is null or huur_tot <= now())));
$$;

-- ---------- 3. inleggen / ophalen: ook voor huurders ----------
-- (zelfde omhulsels als in update-v2-discord-login.sql, maar met _require_wiet i.p.v. _require_self)
do $$
declare r text; f record; v_call text; v_body text;
begin
  foreach r in array array['fn_register_inleg', 'fn_register_ophalen'] loop
    for f in select p.oid, p.proargnames, p.pronargs, pg_get_function_arguments(p.oid) as args,
                    pg_get_function_result(p.oid) as res, p.proretset
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = '_' || r
    loop
      if not ('p_user_id' = any(f.proargnames[1:f.pronargs])) then continue; end if;
      select string_agg(format('%1$I => %1$I', a), ', ') into v_call from unnest(f.proargnames[1:f.pronargs]) a;
      v_call := format('%I(%s)', '_' || r, v_call);
      v_body := case
        when f.res = 'void' then format('perform %s;', v_call)
        when f.proretset then format('return query select * from %s;', v_call)
        else format('return %s;', v_call) end;
      execute format('create or replace function public.%I(%s) returns %s language plpgsql security definer set search_path = public as $w$ begin perform _require_wiet(p_user_id); %s end $w$',
                     r, f.args, f.res, v_body);
    end loop;
  end loop;
end $$;

-- ---------- 4. lezen ----------
-- de Wiet loods (logboek, instellingen, profielen) is ook leesbaar voor huurders; de rest blijft enkel voor leden.
-- Een huurder ziet de Discord-ID's van de leden niet.
create or replace view users_public as
  select id, name, total_ingelegd, opgehaald, created_at, (pin_hash is not null) as claimed, avatar_url, sort_order,
         case when _is_member() or _is_service() or id = _me() then discord_id end as discord_id, legacy_zakjes,
         rank, access_wiet, access_opslag, access_amfi, amfi_staff, is_owner, perm_boss, perm_gangpot,
         huurder, huur_tot
  from users
  where _mag_wiet() or _is_service();
revoke all on users_public from anon;
grant select on users_public to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['loods_log', 'loods_baseline', 'portal_settings'] loop
    execute format('drop policy if exists "leden lezen" on %I', t);
    execute format('create policy "leden lezen" on %I for select to authenticated using ((select _mag_wiet()))', t);
  end loop;
end $$;

-- ---------- 5. huur starten / verlengen / stoppen (Discord-bot = service role, of de Boss) ----------
create or replace function _huur_ok() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if _is_service() or _is_boss(null) then return; end if;
  raise exception 'GEEN_BOSS';
end; $$;

-- sleutel teruggeven: huurder → kan niet meer inloggen; lid → toegang Wiet loods zoals voor de huur
create or replace function _huur_afsluiten(p_id uuid, p_door text, p_gemeld boolean) returns wiet_huur
language plpgsql security definer set search_path = public as $$
declare v wiet_huur;
begin
  update wiet_huur set beeindigd_at = now(), beeindigd_door = p_door, gemeld = p_gemeld
    where id = p_id and beeindigd_at is null returning * into v;
  if v.id is null then raise exception 'HUUR_NIET_GEVONDEN'; end if;
  -- loopt er voor dezelfde persoon nog een andere huur (zou niet mogen), dan niets intrekken
  if not exists (select 1 from wiet_huur where discord_id = v.discord_id and beeindigd_at is null) then
    if v.was_lid then
      update users set access_wiet = coalesce(v.had_toegang, access_wiet) where id = v.user_id and not huurder;
    else
      update users set huur_tot = least(coalesce(huur_tot, now()), now()), access_wiet = false where id = v.user_id and huurder;
    end if;
  end if;
  return v;
end; $$;

create or replace function fn_huur_start(p_discord_id text, p_naam text, p_dagen int, p_door text, p_opmerking text)
returns wiet_huur language plpgsql security definer set search_path = public as $$
declare v_id text := trim(coalesce(p_discord_id, '')); v_naam text := trim(regexp_replace(coalesce(p_naam, ''), '\s+', ' ', 'g'));
        v_user users; v_tot timestamptz; v_next int; v_huur wiet_huur;
begin
  perform _huur_ok();
  if v_id !~ '^\d{15,22}$' then raise exception 'ONGELDIG_DISCORD_ID'; end if;
  if p_dagen is null or p_dagen < 1 or p_dagen > 90 then raise exception 'ONGELDIGE_DAGEN'; end if;
  if exists (select 1 from wiet_huur where discord_id = v_id and beeindigd_at is null) then raise exception 'AL_ACTIEF'; end if;
  v_tot := now() + make_interval(days => p_dagen);
  select * into v_user from users where discord_id = v_id limit 1;

  if v_user.id is not null and not v_user.huurder then
    -- al een lid: enkel de Wiet loods openzetten (eigenaar heeft altijd alles)
    insert into wiet_huur(user_id, discord_id, naam, tot, was_lid, had_toegang, door, opmerking)
      values (v_user.id, v_id, v_user.name, v_tot, true, v_user.access_wiet, nullif(trim(p_door), ''), nullif(left(trim(coalesce(p_opmerking, '')), 200), ''))
      returning * into v_huur;
    update users set access_wiet = true where id = v_user.id;
    return v_huur;
  end if;

  if length(v_naam) < 2 or length(v_naam) > 24 then raise exception 'ONGELDIGE_NAAM'; end if;
  if lower(v_naam) = 'gangpot' or exists (select 1 from users where lower(name) = lower(v_naam) and id is distinct from v_user.id) then
    raise exception 'NAAM_BESTAAT_AL';
  end if;
  if v_user.id is null then
    -- nieuw huurder-profiel (achteraan, telt niet mee in de 25 leden)
    select coalesce(max(sort_order), 0) + 1 into v_next from users;
    insert into users(name, discord_id, sort_order, huurder, huur_tot, access_wiet, access_opslag, access_amfi, amfi_staff)
      values (v_naam, v_id, greatest(v_next, 1000), true, v_tot, true, false, false, false)
      returning * into v_user;
  else
    -- huurde al eens: zelfde profiel (logboek en tegoed blijven)
    update users set name = v_naam, huur_tot = v_tot, access_wiet = true where id = v_user.id returning * into v_user;
  end if;
  insert into wiet_huur(user_id, discord_id, naam, tot, was_lid, door, opmerking)
    values (v_user.id, v_id, v_user.name, v_tot, false, nullif(trim(p_door), ''), nullif(left(trim(coalesce(p_opmerking, '')), 200), ''))
    returning * into v_huur;
  return v_huur;
end; $$;

-- verlengen: X dagen bij de einddatum (of vanaf nu, als die al voorbij is)
create or replace function fn_huur_verleng(p_id uuid, p_dagen int, p_door text)
returns wiet_huur language plpgsql security definer set search_path = public as $$
declare v wiet_huur;
begin
  perform _huur_ok();
  if p_dagen is null or p_dagen < 1 or p_dagen > 90 then raise exception 'ONGELDIGE_DAGEN'; end if;
  update wiet_huur set tot = greatest(tot, now()) + make_interval(days => p_dagen)
    where id = p_id and beeindigd_at is null returning * into v;
  if v.id is null then raise exception 'HUUR_NIET_GEVONDEN'; end if;
  update users set huur_tot = v.tot, access_wiet = true where id = v.user_id and huurder;
  return v;
end; $$;

-- vroeger stoppen (door Lead): sleutel meteen ingetrokken, geen tag (gemeld = true)
create or replace function fn_huur_stop(p_id uuid, p_door text)
returns wiet_huur language plpgsql security definer set search_path = public as $$
begin
  perform _huur_ok();
  return _huur_afsluiten(p_id, coalesce(nullif(trim(p_door), ''), '?'), true);
end; $$;

-- einddatum bereikt → sleutel intrekken (de bot roept dit elke run aan en tagt daarna de leiding)
create or replace function fn_huur_verlopen()
returns setof wiet_huur language plpgsql security definer set search_path = public as $$
declare r record;
begin
  perform _huur_ok();
  for r in select id from wiet_huur where beeindigd_at is null and tot <= now() order by tot loop
    return next _huur_afsluiten(r.id, 'automatisch', false);
  end loop;
end; $$;

-- ---------- 6. 25 leden: huurders tellen niet mee ----------
create or replace function fn_boss_create_profile(p_name text, p_rank text, p_access_wiet boolean, p_access_opslag boolean,
  p_access_amfi boolean, p_amfi_staff boolean, p_boss_pin_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_next int;
begin
  perform _require_boss(p_boss_pin_hash);
  if (select count(*) from users where lower(trim(name)) <> 'gangpot' and not huurder) >= 25 then raise exception 'LOODS_VOL'; end if;
  if p_name is null or length(trim(p_name)) = 0 then raise exception 'ONGELDIGE_NAAM'; end if;
  if exists (select 1 from users where lower(name) = lower(trim(p_name))) then raise exception 'NAAM_BESTAAT_AL'; end if;
  select coalesce(max(sort_order), 0) + 1 into v_next from users where lower(name) <> 'gangpot' and not huurder;
  insert into users(name, sort_order, rank, access_wiet, access_opslag, access_amfi, amfi_staff)
    values (trim(p_name), v_next, nullif(p_rank, ''), coalesce(p_access_wiet, false), coalesce(p_access_opslag, false),
            coalesce(p_access_amfi, false) or coalesce(p_amfi_staff, false), coalesce(p_amfi_staff, false))
    returning id into v_id;
  return v_id;
end; $$;

-- ---------- 7. rechten ----------
revoke execute on function _is_huurder(), _mag_wiet(), _require_wiet(uuid), _huur_ok(), _huur_afsluiten(uuid, text, boolean) from public, anon, authenticated;
grant execute on function _mag_wiet(), _is_member(), _is_service() to anon, authenticated, service_role;
revoke execute on function fn_huur_start(text, text, int, text, text), fn_huur_verleng(uuid, int, text), fn_huur_stop(uuid, text), fn_huur_verlopen() from public, anon;
grant execute on function fn_huur_start(text, text, int, text, text), fn_huur_verleng(uuid, int, text), fn_huur_stop(uuid, text), fn_huur_verlopen() to authenticated, service_role;
grant execute on function fn_boss_create_profile(text, text, boolean, boolean, boolean, boolean, text) to authenticated, service_role;
grant execute on all functions in schema public to service_role;

-- controle: leden (zonder gangpot en huurders) + lopende huur
select (select count(*) from users where lower(trim(name)) <> 'gangpot' and not huurder) as leden,
       (select count(*) from wiet_huur where beeindigd_at is null) as lopende_huur;
