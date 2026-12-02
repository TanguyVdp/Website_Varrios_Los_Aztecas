-- ============================================================
-- Varrios portaal v2 — update: het gangpot-profiel telt niet mee in de limiet van 25 leden
-- (anders kon de Boss geen 25ste lid aanmaken). Verder ongewijzigd t.o.v. update-v2-portaal.sql.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================
create or replace function fn_boss_create_profile(p_name text, p_rank text, p_access_wiet boolean, p_access_opslag boolean,
  p_access_amfi boolean, p_amfi_staff boolean, p_boss_pin_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_next int;
begin
  perform _require_boss(p_boss_pin_hash);
  if (select count(*) from users where lower(trim(name)) <> 'gangpot') >= 25 then raise exception 'LOODS_VOL'; end if;
  if p_name is null or length(trim(p_name)) = 0 then raise exception 'ONGELDIGE_NAAM'; end if;
  if exists (select 1 from users where lower(name) = lower(trim(p_name))) then raise exception 'NAAM_BESTAAT_AL'; end if;
  select coalesce(max(sort_order), 0) + 1 into v_next from users where lower(name) <> 'gangpot';
  insert into users(name, sort_order, rank, access_wiet, access_opslag, access_amfi, amfi_staff)
    values (trim(p_name), v_next, nullif(p_rank, ''), coalesce(p_access_wiet, false), coalesce(p_access_opslag, false),
            coalesce(p_access_amfi, false) or coalesce(p_amfi_staff, false), coalesce(p_amfi_staff, false))
    returning id into v_id;
  return v_id;
end; $$;

revoke execute on function fn_boss_create_profile(text, text, boolean, boolean, boolean, boolean, text) from public, anon;
grant execute on function fn_boss_create_profile(text, text, boolean, boolean, boolean, boolean, text) to authenticated, service_role;

-- controle: aantal leden zonder gangpot (max 25)
select count(*) filter (where lower(trim(name)) <> 'gangpot') as leden, count(*) as profielen_met_gangpot from users;
