-- ============================================================
-- Varrios portaal v2 — update: geld voor de loods-missies (Discord)
-- Wie een missie doet, verdient: handelaar € 30.000, skylift € 20.000, terrorbite € 25.000.
-- Het bericht toont onder "Momenteel in loods" wie nog geld krijgt (enkel wie iets open heeft).
-- Knop "Uitbetalen" (met dezelfde code als Reset base, gecontroleerd in de Edge Function):
-- aankruisen wie betaald is, of "Iedereen" = alles op 0.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

alter table loods_missies add column if not exists geld         integer not null default 0;
alter table loods_missies add column if not exists betaald_at   timestamptz;
alter table loods_missies add column if not exists betaald_door text;

-- 1. missie afvinken (gewone knop): base + geld
create or replace function fn_loods_missie(p_datum date, p_type text, p_discord_id text, p_door text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_bij integer; v_geld integer; v_base integer;
begin
  if p_datum <> (now() at time zone 'Europe/Brussels')::date then raise exception 'ANDERE_DAG'; end if;
  v_bij  := case p_type when 'handelaar' then 600   when 'skylift' then 400   when 'terrorbite' then 0     end;
  v_geld := case p_type when 'handelaar' then 30000 when 'skylift' then 20000 when 'terrorbite' then 25000 end;
  if v_bij is null then raise exception 'ONBEKENDE_MISSIE'; end if;
  insert into loods_missies (datum, type, discord_id, door, base_erbij, geld)
    values (p_datum, p_type, p_discord_id, left(p_door, 80), v_bij, v_geld)
    on conflict do nothing;
  if not found then raise exception 'AL_GEDAAN'; end if;
  update loods_voorraad set base = base + v_bij, updated_at = now(), updated_by = left(p_door, 80)
    where id returning base into v_base;
  return v_base;
end $$;

-- 2. "Gedaan aanpassen" (aan/af met code): afvinken haalt ook het geld weg
create or replace function fn_loods_zet(p_datum date, p_type text, p_aan boolean, p_discord_id text, p_door text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_bij integer; v_geld integer; v_oud integer; v_base integer;
begin
  if p_datum <> (now() at time zone 'Europe/Brussels')::date then raise exception 'ANDERE_DAG'; end if;
  v_bij  := case p_type when 'handelaar' then 600   when 'skylift' then 400   when 'terrorbite' then 0     end;
  v_geld := case p_type when 'handelaar' then 30000 when 'skylift' then 20000 when 'terrorbite' then 25000 end;
  if v_bij is null then raise exception 'ONBEKENDE_MISSIE'; end if;
  if p_aan then
    insert into loods_missies (datum, type, discord_id, door, base_erbij, geld)
      values (p_datum, p_type, p_discord_id, left(p_door, 80), v_bij, v_geld)
      on conflict do nothing;
    if found then
      update loods_voorraad set base = base + v_bij, updated_at = now(), updated_by = left(p_door, 80) where id;
    end if;
  else
    delete from loods_missies where datum = p_datum and type = p_type returning base_erbij into v_oud;
    if found then
      update loods_voorraad set base = greatest(0, base - coalesce(v_oud, 0)), updated_at = now(), updated_by = left(p_door, 80) where id;
    end if;
  end if;
  select base into v_base from loods_voorraad where id;
  return v_base;
end $$;

-- 3. uitbetalen: p_keys = discord-id's (of naam als er geen id is) van wie betaald is; null = iedereen (alles op 0)
create or replace function fn_loods_betaald(p_keys text[], p_door text)
returns integer language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  update loods_missies set betaald_at = now(), betaald_door = left(p_door, 80)
   where betaald_at is null and geld > 0
     and (p_keys is null or coalesce(discord_id, door, '?') = any(p_keys));
  get diagnostics v = row_count;
  return v;
end $$;

revoke execute on function fn_loods_missie(date, text, text, text) from public, anon, authenticated;
revoke execute on function fn_loods_zet(date, text, boolean, text, text) from public, anon, authenticated;
revoke execute on function fn_loods_betaald(text[], text) from public, anon, authenticated;
grant execute on function fn_loods_missie(date, text, text, text) to service_role;
grant execute on function fn_loods_zet(date, text, boolean, text, text) to service_role;
grant execute on function fn_loods_betaald(text[], text) to service_role;

-- 4. de missies van VANDAAG die al gedaan zijn, krijgen ook hun geld (oudere dagen niet)
update loods_missies
   set geld = case type when 'handelaar' then 30000 when 'skylift' then 20000 when 'terrorbite' then 25000 else 0 end
 where datum = (now() at time zone 'Europe/Brussels')::date and geld = 0 and betaald_at is null;

-- controle: wie nog geld krijgt
select coalesce(discord_id, door) as wie, max(door) as naam, count(*) as missies, sum(geld) as te_betalen
  from loods_missies where betaald_at is null and geld > 0
 group by 1 order by te_betalen desc;
