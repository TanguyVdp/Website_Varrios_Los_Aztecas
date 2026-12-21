-- ============================================================
-- Varrios portaal v2 — update: Discord-bot reageert meteen (22/12/2026)
-- Wijzigt er iets (mededeling, afwezigheid, amfi-ticket, agenda, antwoord, lid), dan roept de database via pg_net meteen
-- de Edge Function "discord-bot" op. Die voert enkel het geraakte onderdeel uit. GitHub blijft elke 2 min alles nakijken
-- (reserve + herinneringen, sollicitaties, loods-missies, verhuur).
-- VOLGORDE: deploy eerst de functies discord-bot (Verify JWT UIT) en discord-agenda, en voer daarna pas dit uit.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- Weer uitzetten: update bot_direct set aan = false;
-- ============================================================
create extension if not exists pg_net;

-- adres + sleutel (automatisch gemaakt) + kanaal-ID's (vult de bot op GitHub zelf in)
create table if not exists bot_direct (
  id boolean primary key default true check (id),
  aan boolean not null default true,
  url text not null default 'https://tblkwyrmtccfggtelnsj.supabase.co/functions/v1/discord-bot',
  sleutel text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  kanalen jsonb not null default '{}'::jsonb
);
insert into bot_direct (id) values (true) on conflict do nothing;

-- slot per onderdeel, zodat GitHub en de Edge Function nooit tegelijk hetzelfde posten
create table if not exists bot_slot (
  taak text primary key,
  bezet_id uuid, bezet_tot timestamptz,
  wacht_id uuid, wacht_tot timestamptz
);
alter table bot_direct enable row level security;   -- geen policies = enkel de service role
alter table bot_slot enable row level security;
revoke all on bot_direct, bot_slot from anon, authenticated;
grant select, insert, update, delete on bot_direct, bot_slot to service_role;

-- 'ok' = jij mag · 'wacht' = bezet, jij bent de volgende · 'weg' = bezet en er wacht al iemand (of je wil niet wachten)
create or replace function fn_bot_slot(p_taak text, p_id uuid, p_wachten boolean) returns text
language plpgsql security definer set search_path = public as $$
declare v bot_slot; v_nu timestamptz := clock_timestamp();
begin
  insert into bot_slot (taak) values (p_taak) on conflict do nothing;
  select * into v from bot_slot where taak = p_taak for update;
  if v.bezet_id is null or v.bezet_tot < v_nu then
    update bot_slot set bezet_id = p_id, bezet_tot = v_nu + interval '3 minutes',
      wacht_id = case when wacht_id = p_id then null else wacht_id end where taak = p_taak;
    return 'ok';
  end if;
  if p_wachten and (v.wacht_id is null or v.wacht_id = p_id or v.wacht_tot < v_nu) then
    update bot_slot set wacht_id = p_id, wacht_tot = v_nu + interval '10 seconds' where taak = p_taak;   -- elke halve seconde vernieuwd
    return 'wacht';
  end if;
  return 'weg';
end; $$;
create or replace function fn_bot_slot_vrij(p_taak text, p_id uuid) returns void
language sql security definer set search_path = public as $$
  update bot_slot set bezet_id = null, bezet_tot = null where taak = p_taak and bezet_id = p_id;
$$;

-- trigger: roept de Edge Function op met de onderdelen uit het trigger-argument (bv. 'agenda,afwezig'); pg_net verstuurt pas na de commit
create or replace function _bot_direct() returns trigger
language plpgsql security definer set search_path = public as $$
declare v bot_direct;
begin
  begin
    select * into v from bot_direct where id;
    if v.aan then
      perform net.http_post(url := v.url, body := jsonb_build_object('taken', to_jsonb(string_to_array(tg_argv[0], ','))),
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-bot-sleutel', v.sleutel));
    end if;
  exception when others then
    null;   -- Discord mag een actie op de site nooit tegenhouden; GitHub neemt het over
  end;
  return null;
end; $$;

drop trigger if exists bot_direct_notices on notices;
create trigger bot_direct_notices after insert or update or delete on notices for each statement execute function _bot_direct('mededelingen');
drop trigger if exists bot_direct_events on events;
create trigger bot_direct_events after insert or update or delete on events for each statement execute function _bot_direct('agenda');
drop trigger if exists bot_direct_rsvps on event_rsvps;
create trigger bot_direct_rsvps after insert or update or delete on event_rsvps for each statement execute function _bot_direct('agenda');
-- afwezigheid staat ook in de agenda (automatisch afwezig) en in de leden-lijst
drop trigger if exists bot_direct_absences on absences;
create trigger bot_direct_absences after insert or update or delete on absences for each statement execute function _bot_direct('afwezig,leden,agenda');

-- amfi-tickets en leden wijzigen ook voor andere dingen (chatbericht, zakjes): enkel bij wat Discord toont
drop trigger if exists bot_direct_amfi on amfi_tickets;
create trigger bot_direct_amfi after insert or delete on amfi_tickets for each statement execute function _bot_direct('amfi');
drop trigger if exists bot_direct_amfi_upd on amfi_tickets;
create trigger bot_direct_amfi_upd after update on amfi_tickets for each row
  when ((old.status, old.medewerker_naam, old.user_name) is distinct from (new.status, new.medewerker_naam, new.user_name))
  execute function _bot_direct('amfi');
drop trigger if exists bot_direct_users on users;
create trigger bot_direct_users after insert or delete on users for each statement execute function _bot_direct('leden,afwezig,agenda');
drop trigger if exists bot_direct_users_upd on users;
create trigger bot_direct_users_upd after update on users for each row
  when ((to_jsonb(old) ->> 'name', to_jsonb(old) ->> 'rank', to_jsonb(old) ->> 'discord_id', to_jsonb(old) ->> 'huurder')
        is distinct from (to_jsonb(new) ->> 'name', to_jsonb(new) ->> 'rank', to_jsonb(new) ->> 'discord_id', to_jsonb(new) ->> 'huurder'))
  execute function _bot_direct('leden,afwezig,agenda');

revoke execute on function fn_bot_slot(text, uuid, boolean), fn_bot_slot_vrij(text, uuid), _bot_direct() from public, anon, authenticated;
grant execute on function fn_bot_slot(text, uuid, boolean), fn_bot_slot_vrij(text, uuid) to service_role;
notify pgrst, 'reload schema';

-- controle: 8 triggers; "kanalen_klaar" wordt true zodra de bot op GitHub 1x gelopen heeft (max. ~3 min)
select (select count(*) from pg_trigger where tgname like 'bot_direct_%') as triggers, aan, kanalen ? 'DISCORD_AGENDA_CHANNEL_ID' as kanalen_klaar from bot_direct;
