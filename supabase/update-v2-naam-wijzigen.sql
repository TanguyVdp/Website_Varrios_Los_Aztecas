-- ============================================================
-- Varrios portaal v2 — update: de Boss kan de naam van een profiel wijzigen (Ledenlijst → Beheren)
-- Uniek, max 24 tekens, niet voor het gangpot-profiel. Oude logboeken behouden de naam van toen.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================
create or replace function fn_boss_set_name(p_user_id uuid, p_name text, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_name text := left(trim(coalesce(p_name, '')), 24);
begin
  perform _require_boss(p_boss_pin_hash);
  if exists (select 1 from users where id = p_user_id and lower(trim(name)) = 'gangpot') then raise exception 'GANGPOT_PROFIEL'; end if;
  if length(v_name) = 0 or lower(v_name) = 'gangpot' then raise exception 'ONGELDIGE_NAAM'; end if;
  if exists (select 1 from users where lower(name) = lower(v_name) and id <> p_user_id) then raise exception 'NAAM_BESTAAT_AL'; end if;
  update users set name = v_name where id = p_user_id;
  if not found then raise exception 'GEBRUIKER_NIET_GEVONDEN'; end if;
  return true;
end; $$;
revoke execute on function fn_boss_set_name(uuid, text, text) from public, anon;
grant execute on function fn_boss_set_name(uuid, text, text) to authenticated, service_role;
