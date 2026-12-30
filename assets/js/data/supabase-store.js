/* ============================================================
 * Supabase-store — de echte gedeelde database.
 * Zelfde methodes als de demo-store (views merken geen verschil). Elke actie = één RPC
 * (zie supabase/update-v2-portaal.sql en de oude update-*.sql), daarna wordt de betrokken
 * data opnieuw opgehaald. Wijzigingen van anderen komen binnen via Supabase Realtime.
 * Enkel actief als App.CONFIG.mode === 'supabase'.
 * ============================================================ */
(function (App) {
  if (App.CONFIG.mode !== 'supabase') return;
  const R = App.RULES, L = App.L, AM = App.AMFI;
  // inloggen met Discord (Supabase Auth). PKCE: Discord stuurt terug met ?code=… (de # blijft vrij voor de router)
  const sb = window.supabase.createClient(App.CONFIG.supabase.url, App.CONFIG.supabase.anonKey, {
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'varrios-v2-auth' }
  });
  const subs = new Set();
  const E = code => new Error(code);
  const AFTER_LOGIN = 'varrios-v2-after-login';   // pagina waar je was voor je naar Discord ging
  const ss = {
    get: k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* privémodus */ } },
    del: k => { try { sessionStorage.removeItem(k); } catch (e) { /* privémodus */ } }
  };
  // status: 'anon' (niet ingelogd) | 'unlinked' (Discord niet gekoppeld aan een profiel) | 'member'
  const auth = { status: 'anon', userId: null, discordId: null, discordName: null, error: null };
  // de rechten (Boss, opslag) controleert de database zelf aan de hand van wie ingelogd is;
  // de oude code-parameters van de functies blijven bestaan maar zijn leeg
  const needBoss = () => null, bossHash = () => null, opslagHash = () => null;

  // fout van Postgres ("ONJUISTE_BOSSCODE" uit raise exception) → zelfde codes als de demo-store
  function errCode(error) {
    const m = String((error && error.message) || '');
    const k = m.match(/[A-Z][A-Z_]{3,}/);
    if (k && App.ERR[k[0]]) return k[0];
    console.error(error);
    if (/schema cache|does not exist/i.test(m)) return 'De database is nog niet bijgewerkt voor deze versie (supabase/update-v2-portaal.sql).';
    return /fetch|network/i.test(m) ? 'Geen verbinding met de database — probeer opnieuw.' : m || 'Er ging iets mis. Probeer opnieuw.';
  }
  async function rpc(fn, args) {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw E(errCode(error));
    return data;
  }

  // ---------- lezen ----------
  // PostgREST geeft max 1000 rijen per keer → per blok ophalen
  async function all(table, order, asc = true) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select('*').order(order, { ascending: asc }).range(from, from + 999);
      if (error) throw E(errCode(error));
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  // pin = "kan inloggen" = Discord gekoppeld
  const mapUser = u => ({
    id: u.id, name: u.name, pin: u.discord_id ? true : null,
    total_ingelegd: u.total_ingelegd || 0, opgehaald: u.opgehaald || 0, legacy_zakjes: u.legacy_zakjes || 0,
    sort_order: u.sort_order == null ? 999 : u.sort_order, avatar_url: u.avatar_url, discord_id: u.discord_id, created_at: u.created_at,
    rank: u.rank || null, amfi_staff: !!u.amfi_staff, owner: !!u.is_owner,
    huurder: !!u.huurder, huur_tot: u.huur_tot || null,   // huurt enkel de Wiet loods (update-v2-wiet-huur.sql)
    access: { wiet: u.access_wiet !== false, opslag: !!u.access_opslag, amfi: !!u.access_amfi, refund: !!u.access_refund, boss: !!u.perm_boss }
  });

  // ruwe tabellen; state wordt daaruit opgebouwd
  const raw = {};
  const LOADERS = {
    users:     async () => (await all('users_public', 'sort_order')).map(mapUser),
    log:       () => all('loods_log', 'ts'),
    customers: () => all('customers', 'name'),
    customerLog: () => all('customer_log', 'ts'),
    baseline:  async () => { const { data, error } = await sb.from('loods_baseline').select('*').eq('id', true).maybeSingle(); if (error) throw E(errCode(error)); return data; },
    // niet ingelogd: enkel "staat de site in onderhoud" (fn_public_status)
    settings:  async () => {
      if (auth.status !== 'member') return rpc('fn_public_status');
      const { data, error } = await sb.from('portal_settings').select('*').eq('id', true).maybeSingle(); if (error) throw E(errCode(error)); return data;
    },
    absences:  () => all('absences', 'created_at'),
    notices:   () => all('notices', 'created_at', false),
    events:    () => all('events', 'datum'),
    rsvps:     () => all('event_rsvps', 'ts'),
    missions:  () => all('missions', 'ts'),
    tickets:   () => all('amfi_tickets', 'created_at'),
    messages:  () => all('amfi_messages', 'ts'),
    // bestaat pas na supabase/update-v2-amfi-ruil.sql — tot dan leeg i.p.v. een fout
    inkoop:    () => all('amfi_inkoop', 'ts').catch(e => { console.warn(e); return []; }),
    // wapen refund (supabase/update-v2-wapen-refund.sql) — je krijgt enkel je eigen tickets terug, medewerkers alles (RLS)
    refunds:   () => all('refund_tickets', 'created_at').catch(e => { console.warn(e); return []; }),
    refundMsgs: () => all('refund_messages', 'ts').catch(e => { console.warn(e); return []; })
  };
  // Realtime-tabel → loader
  const TABLES = {
    loods_log: ['log', 'users'], customers: ['customers'], customer_log: ['customerLog', 'customers'], loods_baseline: ['baseline'],
    portal_settings: ['settings'], absences: ['absences'], notices: ['notices'], events: ['events', 'rsvps'], event_rsvps: ['rsvps'],
    missions: ['missions'],
    amfi_tickets: ['tickets'], amfi_messages: ['messages'], amfi_inkoop: ['inkoop'],
    refund_tickets: ['refunds'], refund_messages: ['refundMsgs']
  };

  let state = null;
  function build() {
    const ps = raw.settings || {};
    const lastAct = new Map();
    (raw.customerLog || []).forEach(l => { if (l.customer_id) lastAct.set(l.customer_id, l.ts); });
    const msgs = new Map();
    (raw.messages || []).forEach(m => {
      if (!msgs.has(m.ticket_id)) msgs.set(m.ticket_id, []);
      msgs.get(m.ticket_id).push({ id: m.id, from: m.sender, user_id: m.user_id, user_name: m.user_name, text: m.text, ts: m.ts });
    });
    const rmsgs = new Map();
    (raw.refundMsgs || []).forEach(m => {
      if (!rmsgs.has(m.ticket_id)) rmsgs.set(m.ticket_id, []);
      rmsgs.get(m.ticket_id).push({ id: m.id, from: m.sender, user_id: m.user_id, user_name: m.user_name, text: m.text, ts: m.ts });
    });
    state = {
      users: raw.users || [],
      log: raw.log || [],
      customers: (raw.customers || []).map(c => ({ ...c, total_omzet: Number(c.total_omzet || 0), last_activity: lastAct.get(c.id) || null })),
      customerLog: (raw.customerLog || []).map(l => ({ ...l, price_per_unit: l.price_per_unit == null ? null : Number(l.price_per_unit), total_price: l.total_price == null ? null : Number(l.total_price) })),
      baseline: { ...R.BASELINE_DEFAULT, ...(raw.baseline || {}) },
      absences: raw.absences || [],
      notices: raw.notices || [],
      events: raw.events || [],
      rsvps: raw.rsvps || [],
      missions: raw.missions || [],
      tickets: (raw.tickets || []).map(t => ({ ...t, read: t.read || {}, messages: msgs.get(t.id) || [] })),
      amfiInkoop: (raw.inkoop || []).map(i => ({ ...i, prijs: Number(i.prijs), totaal: Number(i.totaal) })),
      refunds: (raw.refunds || []).map(t => ({ ...t, read: t.read || {}, messages: rmsgs.get(t.id) || [] })),
      settings: {
        // geen echte codes: enkel een versie, zodat een gewijzigde code iedereen terug op slot zet
        opslag_code: 'v' + (ps.opslag_v || 1),
        // ontbrekende winkels/ruil → standaardwaarden (de ruil uit de database blijft behouden)
        amfi: AM.settings(ps.amfi || {}),
        site_onderhoud: ps.site_onderhoud !== false
      }
    };
  }

  // niet hertekenen terwijl iemand iets aan het typen is of een venster openstaat — dan wachten we even
  let pendingNotify = null;
  function busyTyping() {
    const a = document.activeElement;
    const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.value;
    return typing || (App.C && App.C.modal.isOpen());
  }
  function notify(force) {
    if (!force && busyTyping()) {
      if (!pendingNotify) pendingNotify = setInterval(() => { if (!busyTyping()) { clearInterval(pendingNotify); pendingNotify = null; notify(true); } }, 700);
      return;
    }
    subs.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
  }

  async function refresh(keys, force) {
    const changed = (await Promise.all(keys.map(async k => {
      const data = await LOADERS[k]();
      const same = JSON.stringify(data) === JSON.stringify(raw[k]);
      raw[k] = data;
      return !same;
    }))).some(Boolean);
    if (changed || force) { build(); notify(force); }
  }
  // na een eigen actie: meteen ophalen en hertekenen (ook als er een venster open is)
  const after = keys => refresh(keys, true).catch(e => console.error(e));

  // Realtime: kleine wachttijd zodat een reeks wijzigingen één keer herladen wordt
  const queued = new Set();
  let qTimer = null;
  function queue(keys) {
    keys.forEach(k => queued.add(k));
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { const ks = [...queued]; queued.clear(); refresh(ks).catch(e => console.error(e)); }, 300);
  }

  // terug van Discord: ?code=… (of ?error=…) uit de adresbalk halen en terug naar de pagina van voor het inloggen
  function cleanUrl() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return;
    if (q.has('error')) auth.error = q.get('error_description') || q.get('error');
    ['code', 'error', 'error_code', 'error_description', 'state'].forEach(k => q.delete(k));
    const back = ss.get(AFTER_LOGIN) || location.hash || '#/lobby';
    ss.del(AFTER_LOGIN);
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + back);
  }

  const ready = (async () => {
    const { data: { session } } = await sb.auth.getSession();   // wacht ook tot een ?code= van Discord verwerkt is
    cleanUrl();
    if (session) {
      const md = session.user.user_metadata || {};
      auth.discordName = md.full_name || md.name || md.custom_claims?.global_name || null;
      const who = await rpc('fn_whoami');
      auth.discordId = who && who.discord_id;
      auth.userId = who && who.user_id;
      auth.huurVerlopen = !!(who && who.huur_verlopen);   // huurder wiens huur van de Wiet loods voorbij is
      auth.status = auth.userId ? 'member' : 'unlinked';
    }
    // uitgelogd (ook in een ander tabblad) of een ander account → alles opnieuw opbouwen
    sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') location.reload(); });
    if (auth.status !== 'member') { raw.settings = await LOADERS.settings(); build(); return; }

    await Promise.all(Object.keys(LOADERS).map(async k => { raw[k] = await LOADERS[k](); }));
    build();
    const ch = sb.channel('varrios-v2');
    Object.entries(TABLES).forEach(([table, keys]) => ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => queue(keys)));
    ch.subscribe();
    // de users-tabel zelf is niet leesbaar → geen Realtime; daarom geregeld de profielen opnieuw ophalen
    setInterval(() => { if (!document.hidden) queue(['users']); }, 20000);
    // vangnet als Realtime even wegviel (slaapstand, wifi)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) queue(Object.keys(LOADERS)); });
  })();

  const userById = id => { const u = state.users.find(x => x.id === id); if (!u) throw E('GEBRUIKER_NIET_GEVONDEN'); return u; };
  const posInt = n => { n = Number(n); if (!Number.isInteger(n) || n <= 0) throw E('ONGELDIG_AANTAL'); return n; };
  const DAY = /^\d{4}-\d{2}-\d{2}$/;

  App.store = {
    mode: 'supabase',
    ready,
    get state() { return state; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },

    // ---- inloggen (Discord) ----
    get auth() { return auth; },
    async signIn() {
      ss.set(AFTER_LOGIN, location.hash || '#/lobby');
      const { error } = await sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: location.origin + location.pathname + location.search } });
      if (error) throw E(errCode(error));
    },
    // daarna herlaadt de pagina vanzelf (onAuthStateChange → SIGNED_OUT)
    async signOut() {
      const { error } = await sb.auth.signOut();
      if (error) { console.error(error); location.reload(); }
    },

    // ---- profielen ----
    // profielfoto: upload naar Storage-bucket 'avatars' (zoals de oude app), daarna de publieke URL opslaan
    async setAvatar(userId, dataUrl) {
      let url = null;
      if (dataUrl) {
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw E('ONGELDIGE_FOTO');
        const blob = await (await fetch(dataUrl)).blob();
        const path = `${userId}.jpg`;
        const { error } = await sb.storage.from('avatars').upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
        if (error) throw E(errCode(error));
        url = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl + '?v=' + Date.now();
      }
      await rpc('fn_set_avatar', { p_user_id: userId, p_avatar_url: url });
      await after(['users']);
    },
    // naam wijzigen: jezelf, of als Boss iemand anders (fn_set_name, supabase/update-v2-naam-wijzigen.sql)
    async setName(userId, name) {
      await rpc('fn_set_name', { p_user_id: userId, p_name: String(name || '') });
      await after(['users', 'rsvps', 'absences', 'tickets']);
    },

    // ---- loods ----
    async registerInleg(userId, amount) {
      amount = posInt(amount);
      const u = userById(userId);
      const p = L.snapshot(state).perUser.get(u.id);
      if (!p.gangpot && p.momInleg + amount > L.maxInleg(state.baseline)) throw E('MAX_ONVERWERKT_BEREIKT');
      const split = L.splitInleg(u, amount, state.users.some(L.isGangpot));
      await rpc('fn_register_inleg', { p_user_id: userId, p_amount: amount, p_huidig_momenteel_inleg: p.momInleg });
      await after(['users', 'log']);
      return split;
    },
    async registerOphalen(userId, amount) {
      amount = posInt(amount);
      const p = L.snapshot(state).perUser.get(userById(userId).id);
      if (amount > p.tegoed) throw E('ONVOLDOENDE_TEGOED');
      if (amount > p.momTegoed) throw E('NOG_NIET_VERWERKT');
      await rpc('fn_register_ophalen', { p_user_id: userId, p_amount: amount, p_max_tegoed: p.momTegoed });
      await after(['users', 'log']);
    },

    // ---- klanten ----
    async createKlant({ name, phone, groep }, byUser) {
      const k = await rpc('fn_create_klant', { p_name: String(name || '').trim(), p_phone: phone || null, p_groep: groep || null, p_created_by: byUser.name });
      await after(['customers']);
      return state.customers.find(c => c.id === k.id) || k;
    },
    async registerSwap(customerId, amount, byUser) {
      await rpc('fn_register_levering', { p_customer_id: customerId, p_amount: posInt(amount), p_by_user_id: byUser.id, p_by_user_name: byUser.name });
      await after(['customers', 'customerLog']);
    },
    async registerVerkoop(customerId, amount, price, byUser) {
      price = Number(price);
      if (!(price > 0)) throw E('ONGELDIGE_PRIJS');
      await rpc('fn_register_levering_verkoop', { p_customer_id: customerId, p_amount: posInt(amount), p_price_per_unit: price, p_by_user_id: byUser.id, p_by_user_name: byUser.name });
      await after(['customers', 'customerLog']);
    },

    // ---- boss ----
    async setBaseline(patch, byName) {
      const b = state.baseline;
      if (patch.paused !== undefined) await rpc('fn_set_maintenance', { p_paused: !!patch.paused, p_boss_pin_hash: needBoss() });
      // max planten onverwerkt per persoon (supabase/update-v2-max-onverwerkt.sql)
      if (patch.max_onverwerkt !== undefined) await rpc('fn_set_max_onverwerkt', { p_max: Math.round(Number(patch.max_onverwerkt)) });
      if (['batch_size', 'batch_minutes', 'offset_minutes', 'zakjes_correctie'].some(k => patch[k] !== undefined)) {
        const bs = Number(patch.batch_size ?? b.batch_size), bm = Number(patch.batch_minutes ?? b.batch_minutes);
        if (!(bs > 0) || !(bm > 0)) throw E('ONGELDIGE_BATCH');
        await rpc('fn_set_loods_baseline', {
          p_offset_minutes: Math.round(Number(patch.offset_minutes ?? b.offset_minutes) || 0), p_batch_size: bs, p_batch_minutes: bm,
          p_zakjes_correctie: Math.round(Number(patch.zakjes_correctie ?? b.zakjes_correctie) || 0), p_boss_pin_hash: needBoss(), p_set_by: byName
        });
      }
      await after(['baseline']);
    },
    async setSiteOnderhoud(on) {
      await rpc('fn_set_site_onderhoud', { p_on: !!on, p_boss_pin_hash: needBoss() });
      await after(['settings']);
    },

    // ---- afwezigheid ----
    async addAfwezigheid(userId, { van, tot, reden, toelichting }) {
      if (!DAY.test(van || '') || !DAY.test(tot || '')) throw E('ONGELDIGE_DATUM');
      const id = await rpc('fn_add_absence', { p_user_id: userId, p_van: van, p_tot: tot, p_reden: reden || null, p_toelichting: toelichting || null });
      await after(['absences']);
      return state.absences.find(a => a.id === id);
    },
    async deleteAfwezigheid(id, userId) {
      await rpc('fn_delete_absence', { p_id: id, p_user_id: userId });
      await after(['absences']);
    },
    async bossDeleteAfwezigheid(id) {
      await rpc('fn_boss_delete_absence', { p_id: id, p_boss_pin_hash: needBoss() });
      await after(['absences']);
    },
    async reviewAfwezigheid(id, { status, reactie }, door) {
      await rpc('fn_review_absence', { p_id: id, p_status: status || null, p_reactie: reactie || null, p_door: door, p_boss_pin_hash: needBoss() });
      await after(['absences']);
    },
    async addMededeling({ titel, tekst, soort, tag }, door) {
      await rpc('fn_add_notice', { p_titel: titel || '', p_tekst: tekst || '', p_soort: soort || null, p_door: door, p_boss_pin_hash: needBoss(), p_tag: !!tag });
      await after(['notices']);
    },
    async deleteMededeling(id) {
      await rpc('fn_delete_notice', { p_id: id, p_boss_pin_hash: needBoss() });
      await after(['notices']);
    },
    async addEvent({ titel, type, datum, tijd, plaats, info }, door) {
      if (!DAY.test(datum || '')) throw E('GEEN_DATUM');
      const id = await rpc('fn_add_event', { p_titel: titel || '', p_type: type || null, p_datum: datum, p_tijd: tijd || null,
        p_plaats: plaats || null, p_info: info || null, p_door: door, p_boss_pin_hash: needBoss() });
      await after(['events']);
      return state.events.find(e => e.id === id);
    },
    async deleteEvent(id) {
      await rpc('fn_delete_event', { p_id: id, p_boss_pin_hash: needBoss() });
      await after(['events', 'rsvps']);
    },

    // ---- opslag loods (vinkje opslag of Boss) ----
    async completeMission(type, userId) {
      await rpc('fn_complete_mission', { p_type: type, p_user_id: userId, p_code_hash: opslagHash() });
      await after(['missions']);
    },

    // ---- amfi loods ----
    // actor = { userId, name, boss } — boss = Boss menu ontgrendeld
    // altijd exact de ruil; de database controleert het aantal, de open tickets en de cooldown en maakt de offerte zelf
    // variant = AM.ACTIEF ('r1_alles' → p_levering), aantal = 22 | 32 | 42 (→ p_keer); de database maakt de offerte zelf
    async createAmfiTicket(userId, { opmerking, variant, aantal }) {
      const u = userById(userId);
      if (!App.hasAccess(u, 'amfi')) throw E('GEEN_TOEGANG');
      if (variant !== AM.ACTIEF) throw E('ONGELDIGE_LEVERING');
      if (!AM.matenVoor(u).some(m => m.aantal === aantal)) throw E('AMFI_RANG_TE_LAAG');
      if (!L.isGangpot(u) && !AM.isOpen()) throw E('AMFI_GESLOTEN');
      if (!L.isGangpot(u) && AM.cooldownUntil(state.tickets, u.id, state.settings.amfi)) throw E('AMFI_COOLDOWN');
      const quote = AM.quote(state.settings.amfi, variant, aantal);
      // de database vult ticketnummer en plaats in de wachtrij in
      const intro = AM.intro({ nr: '{nr}', user_name: u.name, quote }, '{pos}');
      const id = await rpc('fn_amfi_create_ticket', { p_user_id: userId, p_keer: aantal, p_levering: variant, p_opmerking: opmerking || null, p_quote: quote, p_intro: intro });
      await after(['tickets', 'messages', 'settings']);
      return state.tickets.find(t => t.id === id);
    },
    async ticketMessage(ticketId, actor, text) {
      await rpc('fn_amfi_message', { p_ticket_id: ticketId, p_user_id: actor.userId || null, p_name: actor.name, p_text: text || '', p_boss_pin_hash: actor.boss ? bossHash() : null });
      await after(['tickets', 'messages']);
    },
    async claimTicket(ticketId, actor) {
      await rpc('fn_amfi_claim', { p_ticket_id: ticketId, p_user_id: actor.userId || null, p_name: actor.name, p_boss_pin_hash: actor.boss ? bossHash() : null });
      await after(['tickets', 'messages']);
    },
    async setTicketStatus(ticketId, status, actor) {
      await rpc('fn_amfi_set_status', { p_ticket_id: ticketId, p_status: status, p_user_id: actor.userId || null, p_name: actor.name, p_boss_pin_hash: actor.boss ? bossHash() : null });
      await after(['tickets', 'messages']);
    },
    // in welke kist(en) de medewerker de producten legde (bij "Ruil gedaan", vlak vóór het afronden)
    async setTicketKisten(ticketId, actor, kisten) {
      const k = AM.kistenNet(kisten);
      if (!k) throw E('KISTEN_ONGELDIG');
      // update-v2-amfi-kisten.sql nog niet uitgevoerd? Dan gewoon afronden zonder kist (nooit een ruil tegenhouden)
      try { await rpc('fn_amfi_set_kisten', { p_ticket_id: ticketId, p_user_id: actor.userId || null, p_kisten: k }); }
      catch (e) { if (/nog niet bijgewerkt/.test(String(e && e.message))) console.warn('Kisten niet bewaard: voer supabase/update-v2-amfi-kisten.sql uit.'); else throw e; }
    },
    // meteen lokaal als gelezen markeren (anders vraagt elke hertekening het opnieuw)
    async markTicketRead(ticketId, userId) {
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) return;
      t.read = { ...(t.read || {}), [userId]: new Date().toISOString() };
      notify();
      try { await rpc('fn_amfi_mark_read', { p_ticket_id: ticketId, p_user_id: userId }); } catch (e) { console.error(e); }
    },
    // ---- wapen refund (de database controleert wie wat mag en schrijft de bot-berichten zelf) ----
    async createRefundTicket(userId, { clip, items, reden, wanneer }) {
      const RF = App.REFUND;
      const f = { clip: String(clip || '').trim(), items: String(items || '').trim(), reden: String(reden || '').trim(), wanneer: String(wanneer || '').trim() };
      if (Object.values(f).some(v => !v)) throw E('REFUND_VELD_LEEG');
      if (!RF.isUrl(f.clip)) throw E('REFUND_CLIP');
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(f.wanneer) || new Date(f.wanneer).getTime() > Date.now() + 60000) throw E('REFUND_WANNEER');
      const id = await rpc('fn_refund_create', { p_user_id: userId, p_clip: f.clip, p_items: f.items, p_reden: f.reden, p_wanneer: f.wanneer });
      await after(['refunds', 'refundMsgs']);
      return state.refunds.find(t => t.id === id) || { id, nr: 0 };
    },
    async refundMessage(ticketId, actor, text) {
      await rpc('fn_refund_message', { p_ticket_id: ticketId, p_user_id: actor.userId, p_text: String(text || '') });
      await after(['refunds', 'refundMsgs']);
    },
    async claimRefund(ticketId, actor) {
      await rpc('fn_refund_claim', { p_ticket_id: ticketId, p_user_id: actor.userId });
      await after(['refunds', 'refundMsgs']);
    },
    // goedgekeurd / afgekeurd: tekst = wat hij terugkrijgt / de reden → de bot stuurt het als DM (supabase/update-v2-refund-dm.sql)
    async setRefundStatus(ticketId, status, actor, tekst) {
      const args = { p_ticket_id: ticketId, p_status: status, p_user_id: actor.userId };
      if (tekst) {
        try { await rpc('fn_refund_set_status', { ...args, p_tekst: String(tekst).slice(0, 500) }); }
        catch (e) {
          if (!/nog niet bijgewerkt/.test(String(e && e.message))) throw e;
          console.warn('Geen DM verstuurd: voer supabase/update-v2-refund-dm.sql uit.');
          await rpc('fn_refund_set_status', args);
        }
      } else await rpc('fn_refund_set_status', args);
      await after(['refunds', 'refundMsgs']);
    },
    // Boss / eigenaar: ticket (met chat) definitief weg — de bot haalt het ook uit Discord
    async deleteRefund(ticketId) {
      await rpc('fn_refund_delete', { p_ticket_id: ticketId });
      await after(['refunds', 'refundMsgs']);
    },
    async markRefundRead(ticketId, userId) {
      const t = state.refunds.find(x => x.id === ticketId);
      if (!t) return;
      t.read = { ...(t.read || {}), [userId]: new Date().toISOString() };
      notify();
      try { await rpc('fn_refund_mark_read', { p_ticket_id: ticketId, p_user_id: userId }); } catch (e) { console.error(e); }
    },
    async bossSetAmfiStaff(userId, on) {
      await rpc('fn_boss_set_access', { p_user_id: userId, p_key: 'amfi_staff', p_on: !!on, p_boss_pin_hash: needBoss() });
      await after(['users']);
    },
    async bossSetAmfiSettings({ ruil, recepten, winkels }) {
      const { ruil_groot, ...rest } = state.settings.amfi || {};   // oude instelling (twee niveaus) valt weg
      const settings = { ...rest, ...AM.cleanSettings({ ruil, recepten, winkels }) };
      await rpc('fn_boss_set_amfi_settings', { p_settings: settings, p_boss_pin_hash: needBoss() });
      await after(['settings']);
    },
    // inkoop (boss): de database kijkt na of het product toegelaten is en neemt de prijs uit de instellingen
    async addAmfiInkoop(userId, { product, aantal, note }, door) {
      if (!AM.findInkoopProduct(state.settings.amfi, product)) throw E('PRODUCT_NIET_TOEGELATEN');
      await rpc('fn_amfi_add_inkoop', { p_user_id: userId, p_product: product, p_aantal: posInt(aantal), p_note: note || null, p_door: door });
      await after(['inkoop']);
    },
    async deleteAmfiInkoop(id) {
      await rpc('fn_amfi_delete_inkoop', { p_id: id });
      await after(['inkoop']);
    },
    async editAmfiInkoop(id, { user_id, aantal, prijs, note }) {
      aantal = Number(aantal); prijs = Number(prijs);
      if (!Number.isInteger(aantal) || aantal < 0) throw E('ONGELDIG_AANTAL');
      if (!Number.isFinite(prijs) || prijs < 0) throw E('ONGELDIGE_PRIJS');
      await rpc('fn_amfi_edit_inkoop', { p_id: id, p_user_id: user_id, p_aantal: aantal, p_prijs: prijs, p_note: note || null });
      await after(['inkoop']);
    },
    async amfiInkoopUitbetaald(userId, door) {
      const n = await rpc('fn_amfi_inkoop_uitbetaald', { p_user_id: userId || null, p_door: door });
      await after(['inkoop']);
      return n;
    },
    async amfiInkoopTerug(id) {
      await rpc('fn_amfi_inkoop_terug', { p_id: id });
      await after(['inkoop']);
    },

    // ---- agenda ----
    async setRsvp(eventId, userId, status, reden) {
      if (status === 'afwezig' && !String(reden || '').trim()) throw E('REDEN_NODIG');
      await rpc('fn_set_rsvp', { p_event_id: eventId, p_user_id: userId, p_status: status, p_reden: reden || null });
      await after(['rsvps']);
    },

    // ---- boss: leden & klanten ----
    async bossSetUserData(userId, { total_ingelegd, opgehaald, legacy_zakjes }, door) {
      const vals = [total_ingelegd, opgehaald, legacy_zakjes].map(Number);
      if (vals.some(v => !Number.isInteger(v) || v < 0)) throw E('ONGELDIGE_WAARDE');
      await rpc('fn_boss_set_user_data', { p_user_id: userId, p_total_ingelegd: vals[0], p_opgehaald: vals[1], p_legacy_zakjes: vals[2], p_boss_pin_hash: needBoss(), p_set_by: door });
      await after(['users', 'log']);
    },
    async bossDeleteProfile(userId) {
      if (L.isGangpot(userById(userId))) throw E('GANGPOT_PROFIEL');
      await rpc('fn_delete_profile', { p_user_id: userId, p_boss_pin_hash: needBoss() });
      await after(['users', 'absences', 'rsvps', 'tickets']);
    },
    async bossSetDiscord(userId, discordId) {
      await rpc('fn_boss_set_discord_id', { p_user_id: userId, p_discord_id: String(discordId || '').trim() || null, p_boss_pin_hash: needBoss() });
      await after(['users']);
    },
    async bossCreateProfile({ name, rank, access, amfi_staff }) {
      const a = access || {};
      const id = await rpc('fn_boss_create_profile', { p_name: String(name || '').trim(), p_rank: rank || null, p_access_wiet: !!a.wiet,
        p_access_opslag: !!a.opslag, p_access_amfi: !!a.amfi, p_amfi_staff: !!amfi_staff, p_boss_pin_hash: needBoss() });
      if (a.refund) await rpc('fn_boss_set_access', { p_user_id: id, p_key: 'refund', p_on: true, p_boss_pin_hash: needBoss() });
      await after(['users']);
      return userById(id);
    },
    async bossSetAccess(userId, key, on) {
      await rpc('fn_boss_set_access', { p_user_id: userId, p_key: key, p_on: !!on, p_boss_pin_hash: needBoss() });
      await after(['users']);
    },
    async bossSetRank(userId, rank) {
      if (rank && !App.RANKS.some(r => r.id === rank)) throw E('ONGELDIGE_RANG');
      await rpc('fn_boss_set_rank', { p_user_id: userId, p_rank: rank || null, p_boss_pin_hash: needBoss() });
      await after(['users']);
    },
    async bossSetOrder(ids) {
      if (!Array.isArray(ids) || ids.length !== state.users.length || !state.users.every(u => ids.includes(u.id))) throw E('ONGELDIGE_VOLGORDE');
      await rpc('fn_boss_set_order', { p_order: ids, p_boss_pin_hash: needBoss() });
      await after(['users']);
    },
    async bossMoveUser(userId, dir) {
      const list = state.users.filter(u => !L.isGangpot(u)).sort((a, b) => a.sort_order - b.sort_order);
      const i = list.findIndex(u => u.id === userId), j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      await this.bossSetOrder([...list, ...state.users.filter(L.isGangpot)].map(u => u.id));
    },
    async bossSetKlant(customerId, { name, groep, phone, total_geleverd, total_verkocht, total_omzet }, door) {
      const g = Number(total_geleverd), v = Number(total_verkocht), o = Number(total_omzet);
      if (![g, v].every(x => Number.isInteger(x) && x >= 0) || !(o >= 0)) throw E('ONGELDIGE_WAARDE');
      await rpc('fn_boss_set_klant_data', { p_customer_id: customerId, p_name: String(name || '').trim(), p_groep: groep || null, p_phone: phone || null,
        p_total_geleverd: g, p_total_verkocht: v, p_total_omzet: Math.round(o * 100) / 100, p_boss_pin_hash: needBoss(), p_set_by: door });
      await after(['customers', 'customerLog']);
    },
    async bossDeleteKlant(customerId) {
      await rpc('fn_boss_delete_klant', { p_customer_id: customerId, p_boss_pin_hash: needBoss() });
      await after(['customers', 'customerLog']);
    }
  };
})(window.App);
