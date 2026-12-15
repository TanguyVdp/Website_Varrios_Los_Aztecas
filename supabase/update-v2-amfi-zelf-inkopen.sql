-- ============================================================
-- Varrios portaal v2 — update: amfi-ruil = enkel recept 1 (XN-10), de klant koopt ALLES zelf in (15/12/2026)
--   * recept 2 (2-XDA) en "coke bladeren laten inkopen" verdwijnen: nieuwe tickets zijn altijd levering 'r1_alles'
--   * de klant brengt mee: amfetamine (30 / 50 / 75 volgens rang, zoals voorheen)
--                          + coke bladeren (kan je niet meer kopen): 90 / 150 / 225
--                          + alles van zijn boodschappenlijst (zelf ingekocht), per amfetamine:
--       Groothandel:        3 energy drink, 5 zout, 5 bloem, 5 ijsblokjes
--       Apotheek:           5 lactose, 5 baking soda, 3 mannitol
--       Standaard winkel:   6 wasbenzine, 5 koffiefilters
--       Lidocaïne-locatie:  2 lidocaïne (€ 2.500 zwart per stuk)
--     → 30 amfetamine: € 27.750 wit + € 150.000 zwart aan inkopen, ongeveer 317 kg (met amfetamine en coke bladeren)
--   * standaard geen wit/zwart geld meer voor de loods (aanpasbaar per aantal in Boss menu → Amfi loods)
--   * de klant krijgt nog altijd aantal − mythisch_loods (standaard 3) mythische terug; cooldown blijft
-- De boodschappenlijst komt uit portal_settings.amfi.winkels: elk product met "per" > 0 (aantal per amfetamine),
-- "gewicht" = kg per stuk. Zelfde rekening als App.AMFI.boodschappen in core/amfi-logic.js — gelijk houden.
-- Bestaande tickets houden hun oude voorwaarden. Vervangt de functies uit update-v2-amfi-recepten.sql.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- nieuwe levering toelaten (oude tickets houden zelf / wij / ruil / r1_zelf / r1_inkoop / r2)
alter table amfi_tickets drop constraint if exists amfi_tickets_levering_check;
alter table amfi_tickets add constraint amfi_tickets_levering_check check (levering in ('zelf','wij','ruil','r1_zelf','r1_inkoop','r2','r1_alles'));

-- winkels: "per" (aantal per amfetamine) en "gewicht" (kg per stuk) toevoegen aan de bekende producten.
-- Wat de Boss al ingesteld heeft (prijzen, extra producten) blijft; staan er nog geen winkels, dan de standaardlijst.
update portal_settings set amfi = jsonb_set(coalesce(amfi, '{}'::jsonb), '{winkels}', (
  select coalesce(jsonb_agg(
           case when jsonb_typeof(y.w -> 'producten') = 'array' then jsonb_set(y.w, '{producten}', (
             select coalesce(jsonb_agg(coalesce(d.v, '{}'::jsonb) || x.p order by x.o), '[]'::jsonb)
               from jsonb_array_elements(y.w -> 'producten') with ordinality as x(p, o)
               left join (values
                 ('energy drink',  '{"per": 3, "gewicht": 0.15}'::jsonb),
                 ('zout',          '{"per": 5, "gewicht": 0.15}'::jsonb),
                 ('bloem',         '{"per": 5, "gewicht": 0.15}'::jsonb),
                 ('ijsblokjes',    '{"per": 5, "gewicht": 0.15}'::jsonb),
                 ('lactose',       '{"per": 5, "gewicht": 0.25}'::jsonb),
                 ('baking soda',   '{"per": 5, "gewicht": 0.25}'::jsonb),
                 ('mannitol',      '{"per": 3, "gewicht": 0.15}'::jsonb),
                 ('wasbenzine',    '{"per": 6, "gewicht": 0.5}'::jsonb),
                 ('koffiefilters', '{"per": 5, "gewicht": 0.025}'::jsonb),
                 ('lidocaine',     '{"per": 2, "gewicht": 0.1}'::jsonb),
                 ('coke bladeren', '{"per": 0, "gewicht": 0.5}'::jsonb)
               ) as d(n, v)   -- naam zonder hoofdletters en accenten ("Lidocaïne" = "lidocaine")
                 on d.n = translate(lower(trim(x.p ->> 'naam')), 'ïíìîëéèêäáàâöóòôüúùû' || chr(776) || chr(769) || chr(768), 'iiiieeeeaaaaoooouuuu')))
           else y.w end order by y.wo), '[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(amfi -> 'winkels') = 'array' then amfi -> 'winkels' else '[
      {"naam": "Groothandel", "info": null, "inkoop": true, "producten": [
        {"naam": "Energy drink", "prijs": 5, "zwart": false}, {"naam": "Zout", "prijs": 5, "zwart": false},
        {"naam": "Bloem", "prijs": 5, "zwart": false}, {"naam": "IJsblokjes", "prijs": 5, "zwart": false}]},
      {"naam": "Apotheek", "info": null, "inkoop": true, "producten": [
        {"naam": "Lactose", "prijs": 30, "zwart": false}, {"naam": "Baking soda", "prijs": 25, "zwart": false},
        {"naam": "Mannitol", "prijs": 80, "zwart": false}]},
      {"naam": "Standaard winkel", "info": null, "inkoop": true, "producten": [
        {"naam": "Wasbenzine", "prijs": 45, "zwart": false}, {"naam": "Koffiefilters", "prijs": 10, "zwart": false}]},
      {"naam": "Lidocaïne-locatie", "info": "Postcode 9141 — de NPC aan de achterkant verkoopt het", "inkoop": false, "producten": [
        {"naam": "Lidocaïne", "prijs": 2500, "zwart": true}]},
      {"naam": "Cayo eiland", "info": "Coke bladeren kan je niet kopen — zelf aanleveren", "inkoop": false, "producten": [
        {"naam": "Coke bladeren", "prijs": null, "zwart": false}]}
    ]'::jsonb end) with ordinality as y(w, wo)))
  where id = true;

-- wat de klant meebrengt naast de boodschappenlijst (standaard, aangevuld met wat de Boss instelde); null = bestaat niet
create or replace function _amfi_recept(p_var text, p_aantal int) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when d.v -> p_var -> p_aantal::text is null then null else
    '{"coke_bladeren":0,"coke_ingekocht":0,"lidocaine":0,"ammoniak":0,"wit_geld":0,"zwart_geld":0}'::jsonb
      || (d.v -> p_var -> p_aantal::text)
      || coalesce((select amfi -> 'recepten' -> p_var -> p_aantal::text from portal_settings where id = true), '{}'::jsonb)
  end
  from (select '{
    "r1_alles": {"30": {"coke_bladeren": 90}, "50": {"coke_bladeren": 150}, "75": {"coke_bladeren": 225}}
  }'::jsonb as v) d;
$$;

-- boodschappenlijst voor p_keer amfetamine: per winkel elk product met per > 0 (aantal = per × p_keer)
-- → { winkels: [{naam, info, items: [{naam, aantal, prijs, zwart, totaal, gewicht}]}], kost_wit, kost_zwart, gewicht }
create or replace function _amfi_boodschappen(p_keer int) returns jsonb
language sql stable security definer set search_path = public as $$
  with ws as (
    select wi.w, wi.ord
      from jsonb_array_elements(coalesce((select case when jsonb_typeof(amfi -> 'winkels') = 'array' then amfi -> 'winkels' end
                                            from portal_settings where id = true), '[]'::jsonb)) with ordinality as wi(w, ord)
  ), ps as (
    select ws.ord, ws.w, pr.ord as pord, trim(coalesce(pr.p ->> 'naam', '')) as naam,
           round(case when jsonb_typeof(pr.p -> 'per') = 'number' then (pr.p ->> 'per')::numeric else 0 end * p_keer) as aantal,
           case when jsonb_typeof(pr.p -> 'prijs') = 'number' then (pr.p ->> 'prijs')::numeric end as prijs,
           case when jsonb_typeof(pr.p -> 'gewicht') = 'number' then (pr.p ->> 'gewicht')::numeric else 0 end as gew,
           coalesce(pr.p -> 'zwart' = 'true'::jsonb, false) as zwart
      from ws cross join lateral jsonb_array_elements(case when jsonb_typeof(ws.w -> 'producten') = 'array' then ws.w -> 'producten' else '[]'::jsonb end)
           with ordinality as pr(p, ord)
  ), it as (
    select ps.*, round(prijs * aantal, 2) as totaal, round(gew * aantal, 2) as gewicht from ps where aantal > 0 and naam <> ''
  ), per_winkel as (
    select it.ord, jsonb_build_object('naam', it.w ->> 'naam', 'info', nullif(it.w ->> 'info', ''),
             'items', jsonb_agg(jsonb_build_object('naam', it.naam, 'aantal', it.aantal, 'prijs', it.prijs, 'zwart', it.zwart,
                                                   'totaal', it.totaal, 'gewicht', it.gewicht) order by it.pord)) as j
      from it group by it.ord, it.w
  )
  select jsonb_build_object(
    'winkels',    coalesce((select jsonb_agg(j order by ord) from per_winkel), '[]'::jsonb),
    'kost_wit',   coalesce((select sum(totaal) from it where not zwart), 0),
    'kost_zwart', coalesce((select sum(totaal) from it where zwart), 0),
    'gewicht',    coalesce((select sum(gewicht) from it), 0));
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
  v_min := case p_keer when 30 then 'broeder' when 50 then 'veteraan' when 75 then 'generaal' end;
  if v_min is null then raise exception 'TE_VEEL_KEER'; end if;
  if not (v_gp or v_user.is_owner or _amfi_rank_ok(v_user.rank, v_min)) then raise exception 'AMFI_RANG_TE_LAAG'; end if;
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

create or replace function _fn_amfi_set_status(p_ticket_id uuid, p_status text, p_user_id uuid, p_name text, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t amfi_tickets; v_user users; v_owner boolean; v_staff boolean; v_txt text; v_name text; v_q jsonb; v_ruil boolean; v_lijst boolean;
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
  -- nieuwe tickets: boodschappenlijst (alles zelf ingekocht), geld enkel als de loods er iets voor vraagt
  v_lijst := v_ruil and case when jsonb_typeof(v_q -> 'winkels') = 'array' then jsonb_array_length(v_q -> 'winkels') > 0 else false end;
  v_txt := case p_status
    when 'klaar' then case when v_ruil then
        'Ruil afgerond door ' || v_name || ': ' || (v_q ->> 'amfetamine') || ' amfetamine + '
        || case when coalesce((v_q ->> 'coke_bladeren')::int, 0) > 0 then (v_q ->> 'coke_bladeren') || ' coke bladeren + ' else '' end
        || case when coalesce((v_q ->> 'lidocaine')::int, 0) > 0 then (v_q ->> 'lidocaine') || ' lidocaïne + ' else '' end
        || case when coalesce((v_q ->> 'ammoniak')::int, 0) > 0 then (v_q ->> 'ammoniak') || ' ammoniak + ' else '' end
        || case when v_lijst then 'alle ingrediënten' else '' end
        || case when not v_lijst or coalesce((v_q ->> 'wit_geld')::numeric, 0) > 0
             then case when v_lijst then ' + ' else '' end || '€ ' || replace(to_char(coalesce((v_q ->> 'wit_geld')::numeric, 0), eur), ',', '.') || ' wit'
             else '' end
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

-- instellingen (Boss): { ruil: {mythisch_loods, cooldown_uur}, recepten: {r1_alles: {"30"|"50"|"75": {velden}}},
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
  foreach n in array array['30','50','75'] loop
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

revoke execute on function _amfi_recept(text, int) from public, anon, authenticated;
revoke execute on function _amfi_boodschappen(int) from public, anon, authenticated;
revoke execute on function _fn_amfi_create_ticket(uuid, integer, text, text, jsonb, text) from public, anon, authenticated;
revoke execute on function _fn_amfi_set_status(uuid, text, uuid, text, text) from public, anon, authenticated;

-- controle: boodschappenlijst en kost voor 30 / 50 / 75 amfetamine
select n as amfetamine, _amfi_recept('r1_alles', n) ->> 'coke_bladeren' as coke_bladeren,
       b ->> 'kost_wit' as kost_wit, b ->> 'kost_zwart' as kost_zwart,
       round(n * 0.1 + (_amfi_recept('r1_alles', n) ->> 'coke_bladeren')::numeric * 0.5 + (b ->> 'gewicht')::numeric) as kg_totaal
  from (select n, _amfi_boodschappen(n) as b from unnest(array[30, 50, 75]) n) x;
