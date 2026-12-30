-- ============================================================
-- Varrios portaal v2 — update: wapen refund-tickets verwijderen (behandeld = meteen weg)
--
-- 1. Een refund-ticket dat behandeld is (goedgekeurd, afgekeurd of geannuleerd) wordt meteen HELEMAAL verwijderd:
--    ticket + chat weg op het portaal, en de bot haalt het bericht meteen uit het Discord-kanaal (trigger bot_direct_refund).
--    Er blijft geen geschiedenis over. Wat nu al afgesloten is, wordt hieronder ook meteen gewist.
-- 2. Wie het Boss menu heeft (of de eigenaar) kan een ticket ook zelf verwijderen (knop "Ticket verwijderen" in het ticket).
-- ⚠️ Deze fn_refund_set_status vervangt die uit update-v2-wapen-refund.sql: voer dit bestand opnieuw uit als je dat ooit nog eens doet.
-- Vereist: supabase/update-v2-wapen-refund.sql (al uitgevoerd).
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

create or replace function fn_refund_delete(p_ticket_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform _require_boss(null);
  delete from refund_tickets where id = p_ticket_id;   -- refund_messages gaan automatisch mee (on delete cascade)
  if not found then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  return true;
end; $$;

-- status: 'wachtrij' (terug in de wachtrij) door een medewerker → ticket blijft;
-- 'goedgekeurd' | 'afgekeurd' door een medewerker, 'geannuleerd' ook door het lid zelf zolang het in de wachtrij staat → ticket meteen weg
create or replace function fn_refund_set_status(p_ticket_id uuid, p_status text, p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_staff boolean;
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
  else
    delete from refund_tickets where id = v_t.id;   -- behandeld → weg (chat gaat mee, de bot haalt het uit Discord)
  end if;
  return true;
end; $$;

-- ⚠️ VERVANGEN door supabase/update-v2-refund-bewaren.sql (30/12/2026: afgehandelde tickets blijven bewaard).
-- Voer dit bestand niet meer uit; doe je het toch, voer daarna update-v2-refund-dm.sql en update-v2-refund-bewaren.sql opnieuw uit.
-- (vroeger stond hier: delete from refund_tickets where status not in ('wachtrij', 'bezig');)

revoke execute on function fn_refund_delete(uuid) from public, anon;
grant execute on function fn_refund_delete(uuid) to authenticated, service_role;

-- ALLE refund-tickets in één keer weg (bv. testtickets)? Haal de -- weg voor de regel hieronder en voer enkel die uit.
-- Ticketnummers beginnen dan opnieuw bij #001. De bot haalt de berichten zelf uit Discord.
-- delete from refund_tickets;

-- controle: fn_refund_delete = 1, afgesloten = 0
select (select count(*) from pg_proc where proname = 'fn_refund_delete') as fn_refund_delete,
       (select count(*) from refund_tickets where status not in ('wachtrij', 'bezig')) as afgesloten;
