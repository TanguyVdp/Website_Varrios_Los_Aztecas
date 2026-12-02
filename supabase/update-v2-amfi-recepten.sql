-- ============================================================
-- Varrios portaal v2 — update: amfi-ruil met 2 recepten en 3 aantallen volgens rang (02/12/2026)
--   Recept 1 (voordeliger bij kloppen):
--     coke bladeren zelf aanleveren  (r1_zelf):   30 → 90 coke + 60 lido + € 32.000 wit · 50 → 150 + 100 + € 50.000 · 75 → 225 + 150 + € 75.000
--     coke bladeren laten inkopen    (r1_inkoop): 30 → 60 lido + € 50.000 wit · 50 → 100 + € 80.000 · 75 → 150 + € 120.000  (€ 200 per blad zit in het wit)
--   Recept 2 (voordeliger bij NPC's) (r2):        30 → 30 lido + 60 ammoniak + € 40.000 wit + € 510.000 zwart
--                                                 50 → 50 + 100 + € 62.000 + € 850.000 · 75 → 75 + 150 + € 90.000 + € 1.275.000
--   Aantal amfetamine: 30 vanaf Broeder, 50 vanaf Veteraan, 75 vanaf Generaal (je rang of lager; eigenaar en gangpot: alles).
--   De klant krijgt aantal − mythisch_loods (standaard 3) mythische terug; cooldown blijft (standaard 48u).
-- De site stuurt p_levering = r1_zelf | r1_inkoop | r2 en p_keer = 30 | 50 | 75; de offerte wordt HIER gemaakt.
-- Alle getallen aanpasbaar in Boss menu → Amfi loods (portal_settings.amfi.recepten). Standaardwaarden = App.AMFI.DEFAULT.
-- Bestaande tickets houden hun oude voorwaarden. Vervangt de functies uit update-v2-amfi-niveaus.sql.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- nieuwe leveringen toelaten (oude tickets: zelf / wij / ruil)
alter table amfi_tickets drop constraint if exists amfi_tickets_levering_check;
alter table amfi_tickets add constraint amfi_tickets_levering_check check (levering in ('zelf','wij','ruil','r1_zelf','r1_inkoop','r2'));

-- algemeen: mythische die de loods houdt + cooldown
create or replace function _amfi_basis() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('mythisch_loods', 3, 'cooldown_uur', 48)
         || coalesce((select jsonb_strip_nulls(jsonb_build_object('mythisch_loods', amfi -> 'ruil' -> 'mythisch_loods', 'cooldown_uur', amfi -> 'ruil' -> 'cooldown_uur'))
                        from portal_settings where id = true), '{}'::jsonb);
$$;

-- wat de klant meebrengt voor één variant × aantal (standaard, aangevuld met wat de Boss instelde); null = bestaat niet
create or replace function _amfi_recept(p_var text, p_aantal int) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when d.v -> p_var -> p_aantal::text is null then null else
    '{"coke_bladeren":0,"coke_ingekocht":0,"lidocaine":0,"ammoniak":0,"wit_geld":0,"zwart_geld":0}'::jsonb
      || (d.v -> p_var -> p_aantal::text)
      || coalesce((select amfi -> 'recepten' -> p_var -> p_aantal::text from portal_settings where id = true), '{}'::jsonb)
  end
  from (select '{
    "r1_zelf":   {"30": {"coke_bladeren": 90,  "lidocaine": 60,  "wit_geld": 32000},
                  "50": {"coke_bladeren": 150, "lidocaine": 100, "wit_geld": 50000},
                  "75": {"coke_bladeren": 225, "lidocaine": 150, "wit_geld": 75000}},
    "r1_inkoop": {"30": {"coke_ingekocht": 90,  "lidocaine": 60,  "wit_geld": 50000},
                  "50": {"coke_ingekocht": 150, "lidocaine": 100, "wit_geld": 80000},
                  "75": {"coke_ingekocht": 225, "lidocaine": 150, "wit_geld": 120000}},
    "r2":        {"30": {"lidocaine": 30, "ammoniak": 60,  "wit_geld": 40000, "zwart_geld": 510000},
                  "50": {"lidocaine": 50, "ammoniak": 100, "wit_geld": 62000, "zwart_geld": 850000},
                  "75": {"lidocaine": 75, "ammoniak": 150, "wit_geld": 90000, "zwart_geld": 1275000}}
  }'::jsonb as v) d;
$$;

-- rangen van hoog naar laag (zelfde volgorde als App.RANKS): is p_rank minstens p_min?
create or replace function _amfi_rank_ok(p_rank text, p_min text) returns boolean
language sql immutable as $$
  select coalesce(array_position(r, p_rank) <= array_position(r, p_min), false)
  from (select array['oprichter','kolonel','generaal','adviseur','kapitein','strateeg','coordinator','veteraan','broeder','lid','koerier'] as r) x;
$$;

create or replace function _fn_amfi_create_ticket(p_user_id uuid, p_keer integer, p_levering text, p_opmerking text,
  p_quote jsonb, p_intro text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_user users; v_nr int; v_t amfi_tickets; v_pos int; v_opm text; v_basis jsonb; v_rec jsonb; v_last timestamptz;
        v_quote jsonb; v_gp boolean; v_min text; v_label text; v_loods int;
begin
  select * into v_user from users where id = p_user_id;
  if v_user.id is null then raise exception 'GEBRUIKER_NIET_GEVONDEN'; end if;
  if not (v_user.access_amfi or v_user.amfi_staff or v_user.is_owner or lower(v_user.name) = 'gangpot') then raise exception 'GEEN_TOEGANG'; end if;
  v_gp := lower(trim(v_user.name)) = 'gangpot';   -- gangpot: geen limiet, geen cooldown
  perform pg_advisory_xact_lock(hashtext('amfi_ticket_' || p_user_id::text));   -- 2× tegelijk klikken = 1 ticket
  if p_levering is null or p_levering not in ('r1_zelf','r1_inkoop','r2') then raise exception 'ONGELDIGE_LEVERING'; end if;
  v_min := case p_keer when 30 then 'broeder' when 50 then 'veteraan' when 75 then 'generaal' end;
  if v_min is null then raise exception 'TE_VEEL_KEER'; end if;
  if not (v_gp or v_user.is_owner or _amfi_rank_ok(v_user.rank, v_min)) then raise exception 'AMFI_RANG_TE_LAAG'; end if;
  if not v_gp and exists (select 1 from amfi_tickets where user_id = p_user_id and status in ('wachtrij','bezig')) then raise exception 'AL_OPEN_TICKET'; end if;
  v_basis := _amfi_basis();
  select max(afgerond_at) into v_last from amfi_tickets where user_id = p_user_id and status = 'klaar';
  if not v_gp and v_last is not null and v_last + make_interval(hours => (v_basis ->> 'cooldown_uur')::int) > now() then raise exception 'AMFI_COOLDOWN'; end if;
  v_rec := _amfi_recept(p_levering, p_keer);
  if v_rec is null then raise exception 'ONGELDIGE_LEVERING'; end if;
  v_loods := (v_basis ->> 'mythisch_loods')::int;
  v_label := case p_levering when 'r1_zelf' then 'Recept 1 (XN-10) · coke bladeren zelf' when 'r1_inkoop' then 'Recept 1 (XN-10) · coke bladeren ingekocht' else 'Recept 2 (2-XDA)' end;
  -- de offerte komt van de server (niet uit de browser)
  v_quote := jsonb_build_object('type', 'ruil', 'keer', p_keer, 'levering', p_levering,
    'recept', case when p_levering = 'r2' then 'r2' else 'r1' end, 'label', v_label,
    'amfetamine', p_keer,
    'coke_bladeren', (v_rec ->> 'coke_bladeren')::int, 'coke_ingekocht', (v_rec ->> 'coke_ingekocht')::int,
    'lidocaine', (v_rec ->> 'lidocaine')::int, 'ammoniak', (v_rec ->> 'ammoniak')::int,
    'wit_geld', (v_rec ->> 'wit_geld')::numeric, 'zwart_geld', (v_rec ->> 'zwart_geld')::numeric,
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

create or replace function _fn_amfi_set_status(p_ticket_id uuid, p_status text, p_user_id uuid, p_name text, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t amfi_tickets; v_user users; v_owner boolean; v_staff boolean; v_txt text; v_name text; v_q jsonb; v_ruil boolean;
  eur constant text := 'FM999,999,999';
begin
  select * into v_t from amfi_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  if p_status not in ('wachtrij','bezig','klaar','geannuleerd') then raise exception 'ONGELDIGE_STATUS'; end if;
  select * into v_user from users where id = p_user_id;
  v_owner := v_user.id is not null and v_user.id = v_t.user_id;
  v_staff := _is_boss(p_boss_pin_hash) or coalesce(v_user.amfi_staff, false);
  if not (v_staff or (v_owner and p_status = 'geannuleerd' and v_t.status = 'wachtrij')) then raise exception 'GEEN_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij','bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  v_name := coalesce(nullif(p_name, ''), v_user.name);
  v_q := v_t.quote;
  v_ruil := coalesce(v_q ->> 'type', '') = 'ruil';
  v_txt := case p_status
    when 'klaar' then case when v_ruil then
        'Ruil afgerond door ' || v_name || ': ' || (v_q ->> 'amfetamine') || ' amfetamine + '
        || case when coalesce((v_q ->> 'coke_bladeren')::int, 0) > 0 then (v_q ->> 'coke_bladeren') || ' coke bladeren + ' else '' end
        || case when coalesce((v_q ->> 'lidocaine')::int, 0) > 0 then (v_q ->> 'lidocaine') || ' lidocaïne + ' else '' end
        || case when coalesce((v_q ->> 'ammoniak')::int, 0) > 0 then (v_q ->> 'ammoniak') || ' ammoniak + ' else '' end
        || '€ ' || replace(to_char((v_q ->> 'wit_geld')::numeric, eur), ',', '.') || ' wit'
        || case when coalesce((v_q ->> 'zwart_geld')::numeric, 0) > 0 then ' + € ' || replace(to_char((v_q ->> 'zwart_geld')::numeric, eur), ',', '.') || ' zwart' else '' end
        || ' ontvangen → ' || (v_q ->> 'mythisch_klant') || ' mythische geleverd. Je kan een nieuw ticket maken vanaf ' ||
        to_char((now() + make_interval(hours => coalesce((v_q ->> 'cooldown_uur')::int, 0))) at time zone 'Europe/Brussels', 'DD/MM "om" HH24:MI') || '. Bedankt!'
      else 'Ticket afgerond door ' || v_name || '. Bedankt!' end
    when 'geannuleerd' then 'Ticket geannuleerd door ' || case when v_owner then v_t.user_name else v_name end || '.'
    when 'wachtrij' then 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.'
    else v_name || ' helpt je nu verder.' end;
  update amfi_tickets set status = p_status, updated_at = now(),
    medewerker_id = case when p_status = 'wachtrij' then null when p_status = 'klaar' then coalesce(medewerker_id, v_user.id) else medewerker_id end,
    medewerker_naam = case when p_status = 'wachtrij' then null when p_status = 'klaar' then coalesce(medewerker_naam, v_name) else medewerker_naam end,
    afgerond_at = case when p_status = 'klaar' then now() end,
    afgerond_door_id = case when p_status = 'klaar' then v_user.id end,
    afgerond_door_naam = case when p_status = 'klaar' then v_name end,
    amfetamine = case when p_status = 'klaar' and v_ruil then (v_q ->> 'amfetamine')::int end,
    wit_geld = case when p_status = 'klaar' and v_ruil then (v_q ->> 'wit_geld')::numeric end,
    zwart_geld = case when p_status = 'klaar' and v_ruil then (v_q ->> 'zwart_geld')::numeric end,
    mythisch_klant = case when p_status = 'klaar' and v_ruil then (v_q ->> 'mythisch_klant')::int end,
    mythisch_loods = case when p_status = 'klaar' and v_ruil then (v_q ->> 'mythisch_loods')::int end
    where id = v_t.id;
  insert into amfi_messages(ticket_id, sender, user_name, text) values (v_t.id, 'bot', 'Varrios bot', v_txt);
  return true;
end; $$;

-- instellingen (Boss): { ruil: {mythisch_loods, cooldown_uur}, recepten: {r1_zelf|r1_inkoop|r2: {"30"|"50"|"75": {velden}}}, winkels: [...] }
create or replace function fn_boss_set_amfi_settings(p_settings jsonb, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare k text; v text; n text; x jsonb;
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
  foreach v in array array['r1_zelf','r1_inkoop','r2'] loop
    foreach n in array array['30','50','75'] loop
      foreach k in array array['coke_bladeren','coke_ingekocht','lidocaine','ammoniak','wit_geld','zwart_geld'] loop
        x := p_settings -> 'recepten' -> v -> n -> k;
        if coalesce(jsonb_typeof(x), '') <> 'number' or (x #>> '{}')::numeric < 0 or (x #>> '{}')::numeric <> trunc((x #>> '{}')::numeric) then
          raise exception 'ONGELDIGE_RUIL';
        end if;
      end loop;
    end loop;
  end loop;
  update portal_settings set amfi = p_settings - 'ruil_groot' where id = true;
  return true;
end; $$;

revoke execute on function _amfi_basis() from public, anon, authenticated;
revoke execute on function _amfi_recept(text, int) from public, anon, authenticated;
revoke execute on function _amfi_rank_ok(text, text) from public, anon, authenticated;
revoke execute on function _fn_amfi_create_ticket(uuid, integer, text, text, jsonb, text) from public, anon, authenticated;
revoke execute on function _fn_amfi_set_status(uuid, text, uuid, text, text) from public, anon, authenticated;

-- controle: welk aantal iedereen maximaal mag (lager dan Broeder of geen rang = geen ticket)
select name, coalesce(rank, '(geen rang)') as rang,
       case when is_owner then 75 when _amfi_rank_ok(rank, 'generaal') then 75 when _amfi_rank_ok(rank, 'veteraan') then 50
            when _amfi_rank_ok(rank, 'broeder') then 30 else 0 end as max_amfetamine
  from users where lower(trim(name)) <> 'gangpot' order by max_amfetamine desc, name;
