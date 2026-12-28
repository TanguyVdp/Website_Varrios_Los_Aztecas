-- ============================================================
-- Varrios portaal v2 — update: wapen refund-tickets in Discord (lead-kanaal, was het amfi-kanaal)
--
-- De bot (Edge Function discord-bot / agenda-bot.mjs → refund()) zet elk nieuw refund-ticket in het lead-kanaal
-- (DISCORD_REFUND_CHANNEL_ID), tagt de refund-medewerkers en werkt het bericht bij als de status verandert.
-- Vereist: supabase/update-v2-wapen-refund.sql en supabase/update-v2-discord-direct.sql (al uitgevoerd).
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- welk Discord-bericht hoort bij welk ticket (enkel de bot / service role)
create table if not exists refund_discord (
  ticket_id uuid primary key,
  channel_id text not null,
  message_id text not null,
  sig text,                                   -- inhoud van het laatst geposte bericht ('weg' = al verwijderd)
  created_at timestamptz not null default now()
);
alter table refund_discord enable row level security;
revoke all on refund_discord from anon, authenticated;
grant all on refund_discord to service_role;

-- meteen de bot roepen bij een nieuw/verwijderd ticket of als wat Discord toont verandert (niet bij een chatbericht of "gelezen")
drop trigger if exists bot_direct_refund on refund_tickets;
create trigger bot_direct_refund after insert or delete on refund_tickets for each statement execute function _bot_direct('refund');
drop trigger if exists bot_direct_refund_upd on refund_tickets;
create trigger bot_direct_refund_upd after update on refund_tickets for each row
  when ((old.status, old.medewerker_naam, old.user_name) is distinct from (new.status, new.medewerker_naam, new.user_name))
  execute function _bot_direct('refund');

-- klok: elke minuut ook 'refund' (zelfde lijst als update-v2-discord-direct.sql + refund)
do $$ begin
  perform cron.schedule('varrios-bot-minuut', '* * * * *',
    $q$select public._bot_roep('agenda,mededelingen,amfi,refund,leden,afwezig,loods,huur,zakjes,sollicitaties', true)$q$);
exception when others then raise notice 'pg_cron: %', sqlerrm;
end $$;

-- controle: triggers = 2, klok bevat refund
select (select count(*) from pg_trigger where tgname like 'bot_direct_refund%') as triggers,
       (select command like '%refund%' from cron.job where jobname = 'varrios-bot-minuut') as klok_refund;
