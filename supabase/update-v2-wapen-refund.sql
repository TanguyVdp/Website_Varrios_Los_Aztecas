-- ============================================================
-- Varrios portaal v2 — update: Wapen refund (tickets)
--
-- Een lid opent een ticket (clip, wat refunden, reden, wanneer) → wachtrij → een refund-medewerker neemt op ("Ik help"),
-- chat in het ticket → goedgekeurd / afgekeurd (of terug in de wachtrij; het lid kan annuleren zolang het in de wachtrij staat).
-- PRIVÉ: een ticket (en de berichten) kan enkel gelezen worden door het lid zelf en door de refund-medewerkers
--        (vinkje "Wapen refund" in de Ledenlijst, kolom users.access_refund) + wie het Boss menu heeft + de eigenaar.
--
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- ---------- 1. kolom + tabellen ----------
alter table users add column if not exists access_refund boolean not null default false;

create table if not exists refund_tickets (
  id uuid primary key default gen_random_uuid(),
  nr integer not null,
  user_id uuid references users(id) on delete set null,
  user_name text not null,
  clip text not null,
  items text not null,
  reden text not null,
  wanneer text not null,                         -- 'YYYY-MM-DDTHH:MI' in Belgische tijd (zoals het formulier het geeft)
  status text not null default 'wachtrij' check (status in ('wachtrij','bezig','goedgekeurd','afgekeurd','geannuleerd')),
  medewerker_id uuid references users(id) on delete set null,
  medewerker_naam text,
  read jsonb not null default '{}'::jsonb,       -- per gebruiker: wanneer laatst gelezen (voor de +N)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists refund_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references refund_tickets(id) on delete cascade,
  sender text not null check (sender in ('bot','user','staff')),
  user_id uuid references users(id) on delete set null,
  user_name text not null,
  text text not null,
  ts timestamptz not null default now()
);
create index if not exists refund_messages_ticket_idx on refund_messages (ticket_id, ts);
create index if not exists refund_tickets_user_idx on refund_tickets (user_id);

-- ---------- 2. wie is refund-medewerker ----------
create or replace function _refund_staff(p_user_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from users where id = p_user_id and not huurder and (is_owner or perm_boss or access_refund));
$$;
-- de ingelogde gebruiker (of de bot / service role)
create or replace function _refund_ik_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select _is_service() or _refund_staff(_me());
$$;

-- ---------- 3. lezen: enkel eigen tickets, medewerkers alles ----------
alter table refund_tickets enable row level security;
alter table refund_messages enable row level security;
do $$
declare t text; pol record;
begin
  foreach t in array array['refund_tickets', 'refund_messages'] loop
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on %I', pol.policyname, t);
    end loop;
  end loop;
end $$;
create policy "eigen of medewerker" on refund_tickets for select to authenticated
  using ((select _is_member()) and (user_id = (select _me()) or (select _refund_ik_staff())));
create policy "eigen of medewerker" on refund_messages for select to authenticated
  using ((select _is_member()) and exists (select 1 from refund_tickets t where t.id = ticket_id
                                             and (t.user_id = (select _me()) or (select _refund_ik_staff()))));
revoke all on refund_tickets, refund_messages from anon, authenticated;
grant select on refund_tickets, refund_messages to authenticated;
grant all on refund_tickets, refund_messages to service_role;

-- live bijwerken (Realtime houdt rekening met de leesregels hierboven)
do $$
declare t text;
begin
  foreach t in array array['refund_tickets', 'refund_messages'] loop
    begin
      execute format('alter publication supabase_realtime add table %I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- 4. profielen: kolom access_refund zichtbaar (zelfde view als update-v2-wiet-huur.sql + access_refund achteraan) ----------
create or replace view users_public as
  select id, name, total_ingelegd, opgehaald, created_at, (pin_hash is not null) as claimed, avatar_url, sort_order,
         case when _is_member() or _is_service() or id = _me() then discord_id end as discord_id, legacy_zakjes,
         rank, access_wiet, access_opslag, access_amfi, amfi_staff, is_owner, perm_boss, perm_gangpot,
         huurder, huur_tot, access_refund
  from users
  where _mag_wiet() or _is_service();
revoke all on users_public from anon;
grant select on users_public to authenticated, service_role;

-- Boss: vinkjes in de Ledenlijst (+ 'refund')
create or replace function fn_boss_set_access(p_user_id uuid, p_key text, p_on boolean, p_boss_pin_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform _require_boss(null);
  if exists (select 1 from users where id = p_user_id and is_owner) then raise exception 'EIGENAAR'; end if;
  if p_key = 'wiet' then update users set access_wiet = p_on where id = p_user_id;
  elsif p_key = 'opslag' then update users set access_opslag = p_on where id = p_user_id;
  elsif p_key = 'amfi' then update users set access_amfi = p_on, amfi_staff = case when p_on then amfi_staff else false end where id = p_user_id;
  elsif p_key = 'amfi_staff' then update users set amfi_staff = p_on, access_amfi = case when p_on then true else access_amfi end where id = p_user_id;
  elsif p_key = 'refund' then update users set access_refund = p_on where id = p_user_id;
  elsif p_key = 'gangpot' then update users set perm_gangpot = p_on where id = p_user_id;
  elsif p_key = 'boss' then update users set perm_boss = p_on where id = p_user_id;
  else raise exception 'GEEN_TOEGANG';
  end if;
  if not found then raise exception 'GEBRUIKER_NIET_GEVONDEN'; end if;
  return true;
end; $$;

-- ---------- 5. acties ----------
-- p_user_id = wie het doet (jezelf; de Boss mag namens iemand, bv. als gangpot)
create or replace function fn_refund_create(p_user_id uuid, p_clip text, p_items text, p_reden text, p_wanneer text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user users; v_id uuid; v_nr int; v_pos int; v_w timestamp;
  v_clip text := left(trim(coalesce(p_clip, '')), 300);
  v_items text := left(trim(coalesce(p_items, '')), 300);
  v_reden text := left(trim(coalesce(p_reden, '')), 1000);
  v_wanneer text := trim(coalesce(p_wanneer, ''));
begin
  perform _require_self(p_user_id, true);
  select * into v_user from users where id = p_user_id;
  if v_user.id is null then raise exception 'GEBRUIKER_NIET_GEVONDEN'; end if;
  if v_clip = '' or v_items = '' or v_reden = '' or v_wanneer = '' then raise exception 'REFUND_VELD_LEEG'; end if;
  if v_clip !~* '^https?://\S+$' then raise exception 'REFUND_CLIP'; end if;
  if v_wanneer !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' then raise exception 'REFUND_WANNEER'; end if;
  begin v_w := v_wanneer::timestamp; exception when others then raise exception 'REFUND_WANNEER'; end;
  if v_w > (now() at time zone 'Europe/Brussels') + interval '2 minutes' then raise exception 'REFUND_WANNEER'; end if;

  lock table refund_tickets in share row exclusive mode;   -- ticketnummers zonder dubbels
  select coalesce(max(nr), 0) + 1 into v_nr from refund_tickets;
  insert into refund_tickets(nr, user_id, user_name, clip, items, reden, wanneer)
    values (v_nr, v_user.id, v_user.name, v_clip, v_items, v_reden, v_wanneer)
    returning id into v_id;
  select count(*) into v_pos from refund_tickets where status = 'wachtrij'
    and (created_at, id) <= (select created_at, id from refund_tickets where id = v_id);
  insert into refund_messages(ticket_id, sender, user_name, text) values (v_id, 'bot', 'Varrios bot',
    format(E'Hey %s! Refund-ticket #%s staat in de wachtrij — je bent nummer %s.\n\nWat: %s\nWanneer: %s\n\nEen refund-medewerker bekijkt je clip en neemt zo snel mogelijk contact met je op in dit ticket.\nEnkel jij en de medewerkers kunnen dit ticket zien.',
      v_user.name, lpad(v_nr::text, 3, '0'), v_pos, v_items, to_char(v_w, 'DD/MM/YYYY · HH24:MI')));
  return v_id;
end; $$;

create or replace function fn_refund_message(p_ticket_id uuid, p_user_id uuid, p_text text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_user users; v_owner boolean; v_text text := left(trim(coalesce(p_text, '')), 500);
begin
  perform _require_self(p_user_id, true);
  select * into v_t from refund_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  select * into v_user from users where id = p_user_id;
  v_owner := v_t.user_id = p_user_id;
  if not v_owner and not (_refund_staff(p_user_id) or _refund_ik_staff()) then raise exception 'GEEN_REFUND_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij', 'bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  if v_text = '' then raise exception 'LEEG_BERICHT'; end if;
  insert into refund_messages(ticket_id, sender, user_id, user_name, text)
    values (v_t.id, case when v_owner then 'user' else 'staff' end, v_user.id, v_user.name, v_text);
  update refund_tickets set updated_at = now() where id = v_t.id;
  return true;
end; $$;

create or replace function fn_refund_claim(p_ticket_id uuid, p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_user users;
begin
  perform _require_self(p_user_id, true);
  if not (_refund_staff(p_user_id) or _refund_ik_staff()) then raise exception 'GEEN_REFUND_MEDEWERKER'; end if;
  select * into v_t from refund_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  if v_t.status not in ('wachtrij', 'bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  select * into v_user from users where id = p_user_id;
  update refund_tickets set status = 'bezig', medewerker_id = v_user.id, medewerker_naam = v_user.name, updated_at = now() where id = v_t.id;
  insert into refund_messages(ticket_id, sender, user_name, text) values (v_t.id, 'bot', 'Varrios bot', v_user.name || ' helpt je nu verder.');
  return true;
end; $$;

-- status: 'goedgekeurd' | 'afgekeurd' | 'wachtrij' door een medewerker — 'geannuleerd' ook door het lid zelf zolang het in de wachtrij staat
create or replace function fn_refund_set_status(p_ticket_id uuid, p_status text, p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_t refund_tickets; v_user users; v_staff boolean; v_txt text;
begin
  perform _require_self(p_user_id, true);
  if p_status not in ('goedgekeurd', 'afgekeurd', 'wachtrij', 'geannuleerd') then raise exception 'ONGELDIGE_STATUS'; end if;
  select * into v_t from refund_tickets where id = p_ticket_id for update;
  if v_t.id is null then raise exception 'TICKET_NIET_GEVONDEN'; end if;
  select * into v_user from users where id = p_user_id;
  v_staff := _refund_staff(p_user_id) or _refund_ik_staff();
  if not (v_staff or (v_t.user_id = p_user_id and p_status = 'geannuleerd' and v_t.status = 'wachtrij')) then raise exception 'GEEN_REFUND_MEDEWERKER'; end if;
  if v_t.status not in ('wachtrij', 'bezig') then raise exception 'TICKET_GESLOTEN'; end if;
  update refund_tickets set status = p_status, updated_at = now(),
    medewerker_id = case when p_status = 'wachtrij' then null else medewerker_id end,
    medewerker_naam = case when p_status = 'wachtrij' then null else medewerker_naam end
  where id = v_t.id;
  v_txt := case p_status
    when 'goedgekeurd' then 'Refund goedgekeurd door ' || v_user.name || '.'
    when 'afgekeurd' then 'Refund afgekeurd door ' || v_user.name || '.'
    when 'geannuleerd' then 'Ticket geannuleerd door ' || v_user.name || '.'
    else 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.' end;
  insert into refund_messages(ticket_id, sender, user_name, text) values (v_t.id, 'bot', 'Varrios bot', v_txt);
  return true;
end; $$;

create or replace function fn_refund_mark_read(p_ticket_id uuid, p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform _require_self(p_user_id, true);
  update refund_tickets set read = read || jsonb_build_object(p_user_id::text, now())
  where id = p_ticket_id and (user_id = p_user_id or _refund_staff(p_user_id));
  return true;
end; $$;

-- ---------- 6. rechten ----------
revoke execute on function _refund_staff(uuid), _refund_ik_staff() from public, anon, authenticated;
-- de leesregels (RLS) roepen _refund_ik_staff() op als wie leest → die moet hem mogen uitvoeren (zegt enkel iets over jezelf)
grant execute on function _refund_ik_staff() to authenticated;
revoke execute on function fn_refund_create(uuid, text, text, text, text), fn_refund_message(uuid, uuid, text), fn_refund_claim(uuid, uuid),
  fn_refund_set_status(uuid, text, uuid), fn_refund_mark_read(uuid, uuid) from public, anon;
grant execute on function fn_refund_create(uuid, text, text, text, text), fn_refund_message(uuid, uuid, text), fn_refund_claim(uuid, uuid),
  fn_refund_set_status(uuid, text, uuid), fn_refund_mark_read(uuid, uuid), fn_boss_set_access(uuid, text, boolean, text) to authenticated;
grant execute on all functions in schema public to service_role;

-- controle
select (select count(*) from refund_tickets) as refund_tickets,
       (select count(*) from users where access_refund) as refund_medewerkers;
