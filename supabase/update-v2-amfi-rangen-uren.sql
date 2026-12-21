-- ============================================================
-- Varrios portaal v2 — update: amfi-tickets, nieuwe aantallen per rang + openingsuren + tag in Discord (21/12/2026)
--   * Veteraan 22 → 20 · Coördinator 32 → 30 · Strateeg en hoger 42 → 40 mythische; 2 zijn voor de gangpot (was 3).
--     Je mag je eigen aantal of een lager kiezen. Lager dan Veteraan (ook Broeder) = geen ticket meer.
--   * Coke bladeren blijven 3 per amfetamine: 66 / 96 / 126. De boodschappenlijst rekent vanzelf mee.
--   * Een ticket maken kan enkel op maandag en donderdag van 12u tot 21u (Belgische tijd). Enkel de gangpot mag altijd.
--   * amfi_tags: wie in Discord getagd wil worden bij een nieuw ticket (knoppen "Tag mij" / "Geen tag" van de bot).
-- Bestaande tickets houden hun oude voorwaarden. Vereist update-v2-amfi-zelf-inkopen.sql.
-- Aantallen, standaardwaarden en uren gelijk houden met assets/js/core/amfi-logic.js.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- instellingen: 2 voor de gangpot en de nieuwe aantallen (enkel als die er nog niet staan)
update portal_settings set amfi = coalesce(amfi, '{}'::jsonb) || jsonb_build_object(
    'ruil', coalesce(amfi -> 'ruil', '{}'::jsonb) || '{"mythisch_loods": 2}'::jsonb,
    'recepten', '{"r1_alles": {
      "22": {"coke_bladeren": 66,  "coke_ingekocht": 0, "lidocaine": 0, "ammoniak": 0, "wit_geld": 0, "zwart_geld": 0},
      "32": {"coke_bladeren": 96,  "coke_ingekocht": 0, "lidocaine": 0, "ammoniak": 0, "wit_geld": 0, "zwart_geld": 0},
      "42": {"coke_bladeren": 126, "coke_ingekocht": 0, "lidocaine": 0, "ammoniak": 0, "wit_geld": 0, "zwart_geld": 0}}}'::jsonb)
  where id = true and (amfi -> 'recepten' -> 'r1_alles' -> '22') is null;

-- algemeen: mythische voor de gangpot + cooldown
create or replace function _amfi_basis() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('mythisch_loods', 2, 'cooldown_uur', 48)
         || coalesce((select jsonb_strip_nulls(jsonb_build_object('mythisch_loods', amfi -> 'ruil' -> 'mythisch_loods', 'cooldown_uur', amfi -> 'ruil' -> 'cooldown_uur'))
                        from portal_settings where id = true), '{}'::jsonb);
$$;

-- openingsuren (= App.AMFI.UREN): maandag (1) en donderdag (4), 12:00 tot 21:00 (21:00 zelf is dicht)
create or replace function _amfi_open(p_ts timestamptz default now()) returns boolean
language sql stable as $$
  select extract(isodow from t) in (1, 4) and extract(hour from t) >= 12 and extract(hour from t) < 21
    from (select p_ts at time zone 'Europe/Brussels' as t) x;
$$;

-- wat de klant meebrengt naast de boodschappenlijst (standaard, aangevuld met wat de Boss instelde); null = bestaat niet
create or replace function _amfi_recept(p_var text, p_aantal int) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when d.v -> p_var -> p_aantal::text is null then null else
    '{"coke_bladeren":0,"coke_ingekocht":0,"lidocaine":0,"ammoniak":0,"wit_geld":0,"zwart_geld":0}'::jsonb
      || (d.v -> p_var -> p_aantal::text)
      || coalesce((select amfi -> 'recepten' -> p_var -> p_aantal::text from portal_settings where id = true), '{}'::jsonb)
  end
  from (select '{
    "r1_alles": {"22": {"coke_bladeren": 66}, "32": {"coke_bladeren": 96}, "42": {"coke_bladeren": 126}}
  }'::jsonb as v) d;
$$;

create or replace function _fn_amfi_create_ticket(p_user_id uuid, p_keer integer, p_levering text, p_opmerking text,
  p_quote jsonb, p_intro text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_user users; v_nr int; v_t amfi_tickets; v_pos int; v_opm text; v_basis jsonb; v_rec jsonb; v_last timestamptz;
        v_quote jsonb; v_gp boolean; v_min text; v_loods int; v_b jsonb;
begin
  select * into v_user from users where id = p_user_id;
  if v_user.id is null then raise exception 'GEBRUIKER_NIET_GEVONDEN'; end if;
  if not (v_user.access_amfi or v_user.amfi_staff or v_user.is_owner or lower(v_user.name) = 'gangpot') then raise exception 'GEEN_TOEGANG'; end if;
  v_gp := lower(trim(v_user.name)) = 'gangpot';   -- gangpot: geen limiet, geen cooldown
  perform pg_advisory_xact_lock(hashtext('amfi_ticket_' || p_user_id::text));   -- 2× tegelijk klikken = 1 ticket
  if p_levering is distinct from 'r1_alles' then raise exception 'ONGELDIGE_LEVERING'; end if;
  v_min := case p_keer when 22 then 'veteraan' when 32 then 'coordinator' when 42 then 'strateeg' end;
  if v_min is null then raise exception 'TE_VEEL_KEER'; end if;
  if not (v_gp or v_user.is_owner or _amfi_rank_ok(v_user.rank, v_min)) then raise exception 'AMFI_RANG_TE_LAAG'; end if;
  if not v_gp and not _amfi_open() then raise exception 'AMFI_GESLOTEN'; end if;   -- openingsuren: enkel de gangpot mag altijd
  if not v_gp and exists (select 1 from amfi_tickets where user_id = p_user_id and status in ('wachtrij','bezig')) then raise exception 'AL_OPEN_TICKET'; end if;
  v_basis := _amfi_basis();
  select max(afgerond_at) into v_last from amfi_tickets where user_id = p_user_id and status = 'klaar';
  if not v_gp and v_last is not null and v_last + make_interval(hours => (v_basis ->> 'cooldown_uur')::int) > now() then raise exception 'AMFI_COOLDOWN'; end if;
  v_rec := _amfi_recept(p_levering, p_keer);
  if v_rec is null then raise exception 'ONGELDIGE_LEVERING'; end if;
  v_b := _amfi_boodschappen(p_keer);
  v_loods := (v_basis ->> 'mythisch_loods')::int;
  -- de offerte komt van de server (niet uit de browser)
  v_quote := jsonb_build_object('type', 'ruil', 'keer', p_keer, 'levering', p_levering,
    'recept', 'r1', 'label', 'Recept 1 (XN-10) · alles zelf ingekocht',
    'amfetamine', p_keer,
    'coke_bladeren', (v_rec ->> 'coke_bladeren')::int, 'coke_ingekocht', 0, 'lidocaine', 0, 'ammoniak', 0,
    'wit_geld', (v_rec ->> 'wit_geld')::numeric, 'zwart_geld', (v_rec ->> 'zwart_geld')::numeric,
    'winkels', v_b -> 'winkels', 'kost_wit', (v_b ->> 'kost_wit')::numeric, 'kost_zwart', (v_b ->> 'kost_zwart')::numeric,
    'gewicht', round(p_keer * 0.1 + (v_rec ->> 'coke_bladeren')::numeric * 0.5 + (v_b ->> 'gewicht')::numeric, 1),
    'mythisch_klant', greatest(0, p_keer - v_loods), 'mythisch_loods', v_loods,
    'cooldown_uur', (v_basis ->> 'cooldown_uur')::int);
  update portal_settings set ticket_seq = ticket_seq + 1 where id = true returning ticket_seq into v_nr;
  v_opm := nullif(left(trim(coalesce(p_opmerking, '')), 300), '');
  insert into amfi_tickets(nr, user_id, user_name, keer, levering, opmerking, quote)
    values (v_nr, v_user.id, v_user.name, p_keer, p_levering, v_opm, v_quote) returning * into v_t;
  select count(*) into v_pos from amfi_tickets where status = 'wachtrij' and created_at <= v_t.created_at;
  insert into amfi_messages(ticket_id, sender, user_id, user_name, text, ts)
    values (v_t.id, 'bot', null, 'Varrios bot', replace(replace(p_intro, '{nr}', lpad(v_nr::text, 3, '0')), '{pos}', v_pos::text), v_t.created_at);
  if v_opm is not null then
    insert into amfi_messages(ticket_id, sender, user_id, user_name, text, ts)
      values (v_t.id, 'user', v_user.id, v_user.name, v_opm, v_t.created_at + interval '1 millisecond');
  end if;
  return v_t.id;
end; $$;

-- instellingen (Boss): { ruil: {mythisch_loods, cooldown_uur}, recepten: {r1_alles: {"22"|"32"|"42": {velden}}},
--                        winkels: [{naam, info, inkoop, producten: [{naam, prijs, zwart, per, gewicht}]}] }
create or replace function fn_boss_set_amfi_settings(p_settings jsonb, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare k text; n text; x jsonb;
begin
  perform _require_boss(p_boss_pin_hash);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or coalesce(jsonb_typeof(p_settings -> 'winkels'), '') <> 'array' then raise exception 'ONGELDIGE_PRIJZEN'; end if;
  if coalesce(jsonb_typeof(p_settings -> 'ruil'), '') <> 'object' or coalesce(jsonb_typeof(p_settings -> 'recepten'), '') <> 'object' then
    raise exception 'ONGELDIGE_RUIL';
  end if;
  foreach k in array array['mythisch_loods','cooldown_uur'] loop
    x := p_settings -> 'ruil' -> k;
    if coalesce(jsonb_typeof(x), '') <> 'number' or (x #>> '{}')::numeric < 0 or (x #>> '{}')::numeric <> trunc((x #>> '{}')::numeric) then
      raise exception 'ONGELDIGE_RUIL';
    end if;
  end loop;
  foreach n in array array['22','32','42'] loop
    foreach k in array array['coke_bladeren','coke_ingekocht','lidocaine','ammoniak','wit_geld','zwart_geld'] loop
      x := p_settings -> 'recepten' -> 'r1_alles' -> n -> k;
      if coalesce(jsonb_typeof(x), '') <> 'number' or (x #>> '{}')::numeric < 0 or (x #>> '{}')::numeric <> trunc((x #>> '{}')::numeric) then
        raise exception 'ONGELDIGE_RUIL';
      end if;
    end loop;
  end loop;
  -- per = geheel getal ≥ 0, gewicht = getal ≥ 0 (mogen ontbreken)
  for x in select pr from jsonb_array_elements(p_settings -> 'winkels') w,
             jsonb_array_elements(case when jsonb_typeof(w -> 'producten') = 'array' then w -> 'producten' else '[]'::jsonb end) pr loop
    if (x ? 'per' and case when jsonb_typeof(x -> 'per') = 'number'
                           then (x ->> 'per')::numeric < 0 or (x ->> 'per')::numeric <> trunc((x ->> 'per')::numeric) else true end)
       or (x ? 'gewicht' and case when jsonb_typeof(x -> 'gewicht') = 'number' then (x ->> 'gewicht')::numeric < 0 else true end) then
      raise exception 'ONGELDIGE_PRIJZEN';
    end if;
  end loop;
  update portal_settings set amfi = p_settings - 'ruil_groot' where id = true;
  return true;
end; $$;

-- wie getagd wil worden bij een nieuw ticket (enkel voor de bot en de Edge Function)
create table if not exists amfi_tags (
  user_id uuid primary key references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
-- het bericht met de knoppen (1 rij), zodat de bot het onderaan het kanaal kan houden
create table if not exists amfi_tags_panel (
  id boolean primary key default true check (id),
  channel_id text not null,
  message_id text not null,
  sig text
);
alter table amfi_tags enable row level security;         -- geen policies = enkel de service role
alter table amfi_tags_panel enable row level security;
revoke all on amfi_tags, amfi_tags_panel from anon, authenticated;
grant select, insert, update, delete on amfi_tags, amfi_tags_panel to service_role;

revoke execute on function _amfi_basis() from public, anon, authenticated;
revoke execute on function _amfi_open(timestamptz) from public, anon, authenticated;
revoke execute on function _amfi_recept(text, int) from public, anon, authenticated;
revoke execute on function _fn_amfi_create_ticket(uuid, integer, text, text, jsonb, text) from public, anon, authenticated;
notify pgrst, 'reload schema';

-- controle: welk aantal iedereen maximaal mag (0 = geen ticket) en of je nu een ticket kan maken
select name, coalesce(rank, '(geen rang)') as rang,
       case when is_owner or _amfi_rank_ok(rank, 'strateeg') then 42 when _amfi_rank_ok(rank, 'coordinator') then 32
            when _amfi_rank_ok(rank, 'veteraan') then 22 else 0 end as max_amfetamine,
       _amfi_basis() ->> 'mythisch_loods' as voor_gangpot, _amfi_open() as nu_open
  from users where lower(trim(name)) <> 'gangpot' order by max_amfetamine desc, name;
