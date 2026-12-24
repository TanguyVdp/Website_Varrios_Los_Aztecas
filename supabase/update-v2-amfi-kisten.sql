-- ============================================================
-- Varrios portaal v2 — update: amfi-ruil afronden met kist (24/12/2026)
-- Bij "Ruil gedaan" duidt de medewerker aan in welke kist(en) (1 tot 12) hij de producten gelegd heeft.
-- Staat op het ticket (site) en in het Discord-bericht ("📦 Gelegd in kist 3").
-- De site roept eerst fn_amfi_set_kisten en daarna fn_amfi_set_status ('klaar').
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================
alter table amfi_tickets add column if not exists kisten int[];

create or replace function fn_amfi_set_kisten(p_ticket_id uuid, p_user_id uuid, p_kisten int[])
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t amfi_tickets; v_user users; v_k int[];
begin
  perform _require_self(p_user_id, true);   -- zelf (of de Boss)
  select * into v_t from amfi_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  select * into v_user from users where id = p_user_id;
  if not (_is_boss(null) or coalesce(v_user.amfi_staff, false)) then raise exception 'GEEN_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij','bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  select array_agg(distinct k order by k) into v_k from unnest(p_kisten) k;
  if v_k is null or cardinality(v_k) <> cardinality(p_kisten) or exists (select 1 from unnest(v_k) k where k is null or k < 1 or k > 12) then
    raise exception 'KISTEN_ONGELDIG';
  end if;
  update amfi_tickets set kisten = v_k where id = v_t.id;
  return true;
end; $$;
revoke execute on function fn_amfi_set_kisten(uuid, uuid, int[]) from public, anon;
grant execute on function fn_amfi_set_kisten(uuid, uuid, int[]) to authenticated;
notify pgrst, 'reload schema';

-- controle: moet 1 tonen
select count(*) as functie_ok from pg_proc where proname = 'fn_amfi_set_kisten';
