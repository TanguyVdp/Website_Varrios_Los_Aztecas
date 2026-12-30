-- ============================================================
-- Varrios portaal v2 — eenmalig: verwijderde refund-tickets terugzetten onder "Afgehandeld" (30/12/2026)
--
-- Tussen update-v2-refund-dm.sql en update-v2-refund-bewaren.sql werd een goedgekeurd/afgekeurd ticket verwijderd.
-- Van die tickets staat nog een rij in refund_dm (de DM van de bot): nummer, wie, wat, goedgekeurd/afgekeurd, de tekst
-- en wie het behandelde. Daarmee zetten we ze terug. Clip, uitleg, wanneer en de chat zijn wel echt weg.
-- Tickets die vóór update-v2-refund-dm.sql verwijderd werden, staan nergens meer en komen niet terug.
--
-- Eerst STAP 1 uitvoeren (enkel kijken), daarna STAP 2. Opnieuw uitvoeren kan geen kwaad (geen dubbels).
-- ============================================================

-- STAP 1 — welke tickets zijn verwijderd maar staan nog in refund_dm?
select d.nr, d.user_name as van, d.status, d.tekst, d.door as behandeld_door, d.created_at,
       (select count(*) from refund_tickets t where t.nr = d.nr) as staat_er_nog
from refund_dm d order by d.id;

-- STAP 2 — terugzetten wat ontbreekt (haal de /* en */ weg en voer dit uit)
/*
insert into refund_tickets(nr, user_id, user_name, clip, items, reden, wanneer, status, medewerker_id, medewerker_naam,
                           afhandeling, created_at, updated_at)
select d.nr, d.user_id, d.user_name, '(niet meer beschikbaar)', coalesce(d.items, '(onbekend)'),
       '(ticket hersteld — de originele uitleg is niet meer beschikbaar)',
       to_char(d.created_at at time zone 'Europe/Brussels', 'YYYY-MM-DD"T"HH24:MI'),
       d.status, (select u.id from users u where u.name = d.door limit 1), d.door, d.tekst, d.created_at, d.created_at
from refund_dm d
where not exists (select 1 from refund_tickets t where t.nr = d.nr)
  and d.id = (select min(d2.id) from refund_dm d2 where d2.nr = d.nr);

insert into refund_messages(ticket_id, sender, user_name, text, ts)
select t.id, 'bot', 'Varrios bot',
       case t.status when 'goedgekeurd' then 'Refund goedgekeurd door ' || coalesce(t.medewerker_naam, 'een medewerker') || '. Je krijgt terug: ' || t.afhandeling
                     else 'Refund afgekeurd door ' || coalesce(t.medewerker_naam, 'een medewerker') || '. Reden: ' || t.afhandeling end
         || E'\n(ticket hersteld: clip, uitleg en chat zijn niet meer beschikbaar)', t.updated_at
from refund_tickets t
where t.reden = '(ticket hersteld — de originele uitleg is niet meer beschikbaar)'
  and not exists (select 1 from refund_messages m where m.ticket_id = t.id);

select nr, user_name, status, afhandeling from refund_tickets order by nr;
*/
