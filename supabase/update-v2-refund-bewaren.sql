-- ============================================================
-- Varrios portaal v2 — update: wapen refund-tickets BLIJVEN BEWAARD (30/12/2026)
--
-- Vervangt "behandeld = meteen weg" uit update-v2-refund-verwijderen.sql:
-- goedgekeurd / afgekeurd / geannuleerd → het ticket blijft staan (op de site onder "Afgehandeld"), met een bot-bericht
-- in de chat en wat de medewerker invulde (kolom afhandeling). De DM van de bot (refund_dm) blijft zoals in update-v2-refund-dm.sql.
-- Verwijderen gebeurt enkel nog met de hand: knop "Ticket verwijderen" (Boss menu / eigenaar, fn_refund_delete).
-- ⚠️ Een ticket dat al verwijderd werd, komt hiermee niet terug.
-- Vereist: supabase/update-v2-refund-dm.sql (al uitgevoerd).
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

alter table refund_tickets add column if not exists afhandeling text;   -- wat hij terugkrijgt / de reden van afkeuren

create or replace function fn_refund_set_status(p_ticket_id uuid, p_status text, p_user_id uuid, p_tekst text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_staff boolean; v_tekst text := left(trim(coalesce(p_tekst, '')), 500); v_door users; v_txt text;
begin
  perform _require_self(p_user_id, true);
  if p_status not in ('goedgekeurd', 'afgekeurd', 'wachtrij', 'geannuleerd') then raise exception 'ONGELDIGE_STATUS'; end if;
  select * into v_t from refund_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  v_staff := _refund_staff(p_user_id) or _refund_ik_staff();
  if not (v_staff or (v_t.user_id = p_user_id and p_status = 'geannuleerd' and v_t.status = 'wachtrij')) then raise exception 'GEEN_REFUND_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij', 'bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  select * into v_door from users where id = p_user_id;
  if p_status in ('goedgekeurd', 'afgekeurd') and v_tekst = '' then raise exception 'REFUND_TEKST_LEEG'; end if;

  update refund_tickets set status = p_status, updated_at = now(),
    medewerker_id = case when p_status = 'wachtrij' then null else medewerker_id end,
    medewerker_naam = case when p_status = 'wachtrij' then null else medewerker_naam end,
    afhandeling = case when p_status in ('goedgekeurd', 'afgekeurd') then v_tekst else afhandeling end
  where id = v_t.id;
  v_txt := case p_status
    when 'goedgekeurd' then 'Refund goedgekeurd door ' || coalesce(v_door.name, 'een medewerker') || '. Je krijgt terug: ' || v_tekst
    when 'afgekeurd' then 'Refund afgekeurd door ' || coalesce(v_door.name, 'een medewerker') || '. Reden: ' || v_tekst
    when 'geannuleerd' then 'Ticket geannuleerd door ' || coalesce(v_door.name, '?') || '.'
    else 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.' end;
  insert into refund_messages(ticket_id, sender, user_name, text) values (v_t.id, 'bot', 'Varrios bot', v_txt);

  -- privébericht van de bot in Discord (refund_dm → refundDms() in de bot)
  if p_status in ('goedgekeurd', 'afgekeurd') then
    insert into refund_dm(nr, user_id, user_name, discord_id, status, tekst, items, door, door_discord)
      select v_t.nr, v_t.user_id, v_t.user_name, nullif(u.discord_id, ''), p_status, v_tekst, v_t.items,
             coalesce(v_door.name, v_t.medewerker_naam), nullif(v_door.discord_id, '')
      from (select 1) x left join users u on u.id = v_t.user_id;
  end if;
  return true;
end; $$;

revoke execute on function fn_refund_set_status(uuid, text, uuid, text) from public, anon;
grant execute on function fn_refund_set_status(uuid, text, uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';

-- controle: kolom = 1, functie = 1
select (select count(*) from information_schema.columns where table_name = 'refund_tickets' and column_name = 'afhandeling') as kolom,
       (select count(*) from pg_proc where proname = 'fn_refund_set_status' and pronargs = 4) as functie;
