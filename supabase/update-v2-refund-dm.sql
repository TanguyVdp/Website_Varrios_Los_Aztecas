-- ============================================================
-- Varrios portaal v2 — update: wapen refund → privébericht (DM) van de bot
--
-- Bij "Refund goedkeuren" vult de medewerker in wat het lid terugkrijgt, bij "Refund afkeuren" de reden.
-- fn_refund_set_status zet dat in de tabel refund_dm (de wachtrij van privéberichten) en verwijdert daarna het ticket
-- zoals voorheen. De bot (Edge Function discord-bot → refund()) stuurt het bericht naar het lid in Discord (DM)
-- en zet sent_at. Lukt het niet (bv. DM's van de server staan uit), dan probeert de bot het tot 5 keer en schrijft de fout in fout.
-- ⚠️ Deze fn_refund_set_status vervangt die uit update-v2-refund-verwijderen.sql (de oude 3-delige versie gaat weg).
-- Vereist: supabase/update-v2-wapen-refund.sql, update-v2-refund-verwijderen.sql en update-v2-discord-refund.sql (al uitgevoerd).
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

create table if not exists refund_dm (
  id bigint generated always as identity primary key,
  nr int not null,                          -- ticketnummer (het ticket zelf is dan al weg)
  user_id uuid,
  user_name text not null,
  discord_id text,                          -- naar wie (leeg = geen Discord gekoppeld, dan stuurt de bot niets)
  status text not null check (status in ('goedgekeurd', 'afgekeurd')),
  tekst text not null,                      -- goedgekeurd: wat hij terugkrijgt · afgekeurd: de reden
  items text,
  door text,                                -- naam van de medewerker
  door_discord text,                        -- Discord van de medewerker (om contact op te nemen)
  pogingen int not null default 0,
  fout text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
alter table refund_dm enable row level security;
revoke all on refund_dm from anon, authenticated;
grant all on refund_dm to service_role;

drop function if exists fn_refund_set_status(uuid, text, uuid);
-- status: 'wachtrij' (terug in de wachtrij) door een medewerker → ticket blijft;
-- 'goedgekeurd' | 'afgekeurd' door een medewerker (p_tekst verplicht: wat hij terugkrijgt / de reden) → DM + ticket meteen weg;
-- 'geannuleerd' ook door het lid zelf zolang het in de wachtrij staat → ticket meteen weg
create or replace function fn_refund_set_status(p_ticket_id uuid, p_status text, p_user_id uuid, p_tekst text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_staff boolean; v_tekst text := left(trim(coalesce(p_tekst, '')), 500); v_door users;
begin
  perform _require_self(p_user_id, true);
  if p_status not in ('goedgekeurd', 'afgekeurd', 'wachtrij', 'geannuleerd') then raise exception 'ONGELDIGE_STATUS'; end if;
  select * into v_t from refund_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  v_staff := _refund_staff(p_user_id) or _refund_ik_staff();
  if not (v_staff or (v_t.user_id = p_user_id and p_status = 'geannuleerd' and v_t.status = 'wachtrij')) then raise exception 'GEEN_REFUND_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij', 'bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  if p_status = 'wachtrij' then
    update refund_tickets set status = 'wachtrij', medewerker_id = null, medewerker_naam = null, updated_at = now() where id = v_t.id;
    insert into refund_messages(ticket_id, sender, user_name, text)
      values (v_t.id, 'bot', 'Varrios bot', 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.');
    return true;
  end if;
  if p_status in ('goedgekeurd', 'afgekeurd') then
    if v_tekst = '' then raise exception 'REFUND_TEKST_LEEG'; end if;
    select * into v_door from users where id = p_user_id;
    insert into refund_dm(nr, user_id, user_name, discord_id, status, tekst, items, door, door_discord)
      select v_t.nr, v_t.user_id, v_t.user_name, nullif(u.discord_id, ''), p_status, v_tekst, v_t.items,
             coalesce(v_door.name, v_t.medewerker_naam), nullif(v_door.discord_id, '')
      from (select 1) x left join users u on u.id = v_t.user_id;
  end if;
  delete from refund_tickets where id = v_t.id;   -- behandeld → weg (chat gaat mee, de bot haalt het uit Discord en stuurt de DM)
  return true;
end; $$;

revoke execute on function fn_refund_set_status(uuid, text, uuid, text) from public, anon;
grant execute on function fn_refund_set_status(uuid, text, uuid, text) to authenticated, service_role;

-- de bot meteen roepen bij een nieuw privébericht (ook al roept het verwijderen van het ticket hem al)
drop trigger if exists bot_direct_refund_dm on refund_dm;
create trigger bot_direct_refund_dm after insert on refund_dm for each statement execute function _bot_direct('refund');

notify pgrst, 'reload schema';

-- controle: functie = 1, tabel = 1, trigger = 1
select (select count(*) from pg_proc where proname = 'fn_refund_set_status' and pronargs = 4) as functie,
       (select count(*) from pg_tables where tablename = 'refund_dm') as tabel,
       (select count(*) from pg_trigger where tgname = 'bot_direct_refund_dm') as trigger;
