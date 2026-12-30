/* ============================================================
 * Demo-store — nepdata in de browser (localStorage).
 * Heeft BEWUST dezelfde vorm als de toekomstige supabase-store:
 * elke actie hier = één RPC-functie in de database (zie CLAUDE.md).
 * Views praten enkel met App.store, nooit rechtstreeks met data.
 * ============================================================ */
(function (App) {
  if (App.CONFIG.mode !== 'demo') return;
  const R = App.RULES, L = App.L, U = App.U;
  const KEY = App.CONFIG.demoData ? 'varrios-v2-demo-state' : 'varrios-v2-leeg-state';
  const AUTH_KEY = KEY + '-auth';   // wie er in de demo "ingelogd" is
  const subs = new Set();
  let state = null;

  const E = code => new Error(code);
  const iso = ms => new Date(ms).toISOString();
  const gangpotOf = st => st.users.find(L.isGangpot);

  function rng(seed) { return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }; }

  // ---------- mutaties (spiegelen fn_register_inleg / fn_register_ophalen / ...) ----------
  function applyInleg(st, user, amount, ts) {
    const gp = gangpotOf(st);
    const split = L.splitInleg(user, amount, !!gp);
    const add = (u, amt, t, note) => {
      if (amt <= 0) return;
      const before = L.zakjesVoor(u);
      u.total_ingelegd += amt;
      const after = L.zakjesVoor(u);
      st.log.push({ id: U.uid(), type: 'inleg', user_id: u.id, user_name: u.name, amount: amt,
        cumulative_after: u.total_ingelegd, zakjes_after: after, zakjes_delta: after - before, note: note || null, ts: t });
    };
    add(user, split.self, ts);
    if (gp && split.gangpot > 0) add(gp, split.gangpot, iso(new Date(ts).getTime() + 1), `afroming van ${user.name}`);
    return split;
  }
  function applyOphalen(st, user, amount, ts) {
    user.opgehaald += amount;
    st.log.push({ id: U.uid(), type: 'ophalen', user_id: user.id, user_name: user.name, amount,
      tegoed_after: L.zakjesVoor(user) - user.opgehaald, ts });
  }
  function applySwap(st, k, amount, by, ts) {
    const before = L.zakjesVoorKlant(k.total_geleverd);
    k.total_geleverd += amount;
    const after = L.zakjesVoorKlant(k.total_geleverd);
    st.customerLog.push({ id: U.uid(), customer_id: k.id, kind: 'swap', by_user_id: by.id, by_user_name: by.name, amount,
      cumulative_after: k.total_geleverd, zakjes_after: after, zakjes_delta: after - before, ts });
    k.last_activity = ts;
  }
  function applyVerkoop(st, k, amount, price, by, ts) {
    k.total_verkocht = (k.total_verkocht || 0) + amount;
    const total = Math.round(amount * price * 100) / 100;
    k.total_omzet = Math.round(((k.total_omzet || 0) + total) * 100) / 100;
    st.customerLog.push({ id: U.uid(), customer_id: k.id, kind: 'levering', by_user_id: by.id, by_user_name: by.name, amount,
      price_per_unit: price, total_price: total, cumulative_after: k.total_verkocht, ts });
    k.last_activity = ts;
  }

  // ---------- afwezigheden (demo) ----------
  function seedAbsences(users) {
    const by = n => users.find(u => u.name === n);
    const day = n => U.dkey(U.addDays(new Date(), n));
    return [
      ['siebe', -9, -7, 'andere', 'Pc kapot, nieuwe besteld'],
      ['ivar', -2, 3, 'vakantie', 'Op reis naar Spanje'],
      ['matis', 0, 0, 'ziek', null],
      ['kenzo', 2, 4, 'werk', 'Examens'],
      ['dario', 6, 12, 'vakantie', null],
      ['yusuf', 9, 10, 'familie', 'Trouwfeest van mijn neef'],
      ['bob', 15, 16, 'werk', 'Late shiften']
    ].filter(([n]) => by(n)).map(([n, a, b, reden, toelichting]) => ({
      id: U.uid(), user_id: by(n).id, user_name: n, van: day(a), tot: day(b), reden, toelichting,
      created_at: iso(U.addDays(new Date(), Math.min(a, 0) - 2).getTime()),
      status: REVIEW[n] ? 'goedgekeurd' : 'aangevraagd', reactie: REVIEW[n] || null,
      beoordeeld_door: REVIEW[n] ? 'Boss' : null, beoordeeld_at: REVIEW[n] ? iso(Date.now() - 86400000) : null
    }));
  }
  const REVIEW = { siebe: 'Oké, laat weten als hij er is.', ivar: 'Geniet ervan, hermano!', matis: 'Beterschap!', yusuf: 'Proficiat aan je neef.' };

  // ---------- boss-data (demo): mededelingen, agenda ----------
  function seedBoss(st) {
    const day = n => U.dkey(U.addDays(new Date(), n));
    const ago = h => iso(Date.now() - h * 3600000);
    st.notices = [
      { id: U.uid(), titel: 'Vergadering morgen is verplicht', tekst: 'Iedereen om 20u in het clubhuis. Kan je niet? Meld het via Afwezigheid.', soort: 'belangrijk', door: 'Boss', created_at: ago(3) },
      { id: U.uid(), titel: 'Welkom op het nieuwe portaal', tekst: 'Alles van de familia staat nu op één plek: loodsen, agenda en afwezigheden.', soort: 'info', door: 'Boss', created_at: ago(30) }
    ];
    st.events = [
      ['Familievergadering', 'vergadering', -3, '20:00', 'Clubhuis Grove Street', 'Terugblik op de week.'],
      ['Wekelijkse familievergadering', 'vergadering', 1, '20:00', 'Clubhuis Grove Street', 'Verplicht voor iedereen. Agenda: nieuwe afdelingen.'],
      ['Levering ophalen', 'actie', 3, '22:30', 'Haven — Elysian Island', 'Met 4 man, 2 wagens.'],
      ['Verjaardag Ivar', 'feest', 6, '21:00', 'Villa Vinewood Hills', null],
      ['Deal met de Vagos', 'deal', 12, '19:00', 'Parking El Burro Heights', 'Enkel Boss + 2 man.'],
      ['Training schieten', 'andere', 9, '18:00', 'Schietbaan Pillbox Hill', null]
    ].map(([titel, type, d, tijd, plaats, info]) => ({ id: U.uid(), titel, type, datum: day(d), tijd, plaats, info, door: 'Boss', created_at: ago(48) }));
  }

  // ---------- opslag loods: missies (demo) ----------
  function seedMissions(st) {
    const r = rng(11);
    const leden = st.users.filter(u => u.pin && !L.isGangpot(u));
    st.settings = st.settings || { opslag_code: App.CONFIG.demoOpslagCode };
    st.missions = [];
    for (let d = 20; d >= 0; d--) {
      App.MISSIONS.forEach((m, mi) => {
        if (d === 0 && mi === 1) return;          // vandaag: terrorbite nog open
        if (d > 0 && r() < 0.18) return;          // af en toe een dag gemist
        const u = leden[Math.floor(r() * leden.length)];
        const t = U.addDays(new Date(), -d); t.setHours(d === 0 ? Math.max(0, new Date().getHours() - 2) : 14 + Math.floor(r() * 8), Math.floor(r() * 60));
        st.missions.push({ id: U.uid(), datum: U.dkey(t), type: m.id, user_id: u.id, user_name: u.name, ts: iso(t.getTime()) });
      });
    }
  }
  function seedRsvps(st) {
    const r = rng(5);
    const leden = st.users.filter(u => u.pin && !L.isGangpot(u));
    const redenen = ['Moet werken', 'Ben op reis', 'Familiefeest', 'Examen de dag erna'];
    st.rsvps = [];
    (st.events || []).forEach(e => leden.forEach(u => {
      const x = r();
      if (x < 0.25) return;
      const status = x < 0.7 ? 'aanwezig' : x < 0.85 ? 'misschien' : 'afwezig';
      st.rsvps.push({ id: U.uid(), event_id: e.id, user_id: u.id, user_name: u.name, status,
        reden: status === 'afwezig' ? redenen[Math.floor(r() * redenen.length)] : null, ts: iso(Date.now() - Math.floor(r() * 40) * 3600000) });
    }));
  }
  // ---------- amfi loods: tickets (demo) ----------
  const AM = App.AMFI;
  const msg = (from, u, text, ts) => ({ id: U.uid(), from, user_id: u ? u.id : null, user_name: u ? u.name : AM.BOT, text, ts });
  function newTicket(st, u, opmerking, ts, variant = AM.ACTIEF, aantal = AM.MATEN[0].aantal) {
    const quote = AM.quote(st.settings.amfi, variant, aantal);
    const t = { id: U.uid(), nr: ++st.ticketSeq, user_id: u.id, user_name: u.name, keer: quote.keer, levering: quote.levering, opmerking: opmerking || null,
      quote, status: 'wachtrij', medewerker_id: null, medewerker_naam: null, created_at: ts, updated_at: ts, messages: [] };
    st.tickets.push(t);
    t.messages.push(msg('bot', null, AM.intro(t, AM.position(st.tickets, t)), ts));
    if (opmerking) t.messages.push(msg('user', u, opmerking, ts));
    return t;
  }
  // ticket afronden: de ruil vastleggen (zoals _fn_amfi_set_status in supabase/update-v2-amfi-ruil.sql)
  function finishTicket(t, u, name, ts) {
    const q = t.quote, ruil = AM.isRuil(t);
    Object.assign(t, { status: 'klaar', updated_at: ts, afgerond_at: ts, afgerond_door_id: u ? u.id : null, afgerond_door_naam: name,
      medewerker_id: t.medewerker_id || (u ? u.id : null), medewerker_naam: t.medewerker_naam || name,
      amfetamine: ruil ? q.amfetamine : null, wit_geld: ruil ? q.wit_geld : null, zwart_geld: ruil ? q.zwart_geld : null,
      mythisch_klant: ruil ? q.mythisch_klant : null, mythisch_loods: ruil ? q.mythisch_loods : null });
    const until = new Date(new Date(ts).getTime() + (q.cooldown_uur || 0) * 3600000);
    t.messages.push(msg('bot', null, ruil
      ? `Ruil afgerond door ${name}: ${U.num(q.amfetamine)} amfetamine + ${q.coke_bladeren ? `${U.num(q.coke_bladeren)} coke bladeren + ` : ''}${q.lidocaine ? `${U.num(q.lidocaine)} lidocaïne + ` : ''}${q.ammoniak ? `${U.num(q.ammoniak)} ammoniak + ` : ''}${AM.heeftLijst(q) ? 'alle ingrediënten' : ''}${q.wit_geld || !AM.heeftLijst(q) ? `${AM.heeftLijst(q) ? ' + ' : ''}${AM.eur(q.wit_geld)} wit` : ''}${q.zwart_geld ? ` + ${AM.eur(q.zwart_geld)} zwart` : ''} ontvangen → ${U.num(q.mythisch_klant)} mythische geleverd. Je kan een nieuw ticket maken vanaf ${U.ts(until)}. Bedankt!`
      : `Ticket afgerond door ${name}. Bedankt!`, ts));
  }
  function seedAmfi(st) {
    st.settings.amfi = JSON.parse(JSON.stringify(AM.DEFAULT));
    st.ticketSeq = 0; st.tickets = []; st.amfiInkoop = [];
    const by = n => st.users.find(u => u.name === n);
    ['kenzo', 'matis'].forEach(n => { const u = by(n); if (u) { u.amfi_staff = true; u.access = { ...(u.access || {}), amfi: true }; } });
    const ago = m => iso(Date.now() - m * 60000);
    const mk = (n, m, opm) => by(n) ? newTicket(st, by(n), opm, ago(m)) : null;
    const done = (n, staff, m, endM) => {
      const t = mk(n, m); if (!t) return;
      Object.assign(t, { status: 'bezig', medewerker_id: by(staff).id, medewerker_naam: staff });
      t.messages.push(msg('bot', null, `${staff} helpt je nu verder.`, ago(m - 5)), msg('staff', by(staff), 'Kom maar naar de loods, ik sta klaar.', ago(m - 7)));
      finishTicket(t, by(staff), staff, ago(endM));
    };
    done('siebe', 'kenzo', 60 * 24 * 6, 60 * 24 * 6 - 60);
    done('lars', 'matis', 60 * 24 * 4, 60 * 24 * 4 - 45);
    done('ivar', 'kenzo', 60 * 26, 60 * 20);
    const t2 = mk('dario', 50, 'Ik heb alles bij, kan vanavond langskomen.');
    if (t2) { Object.assign(t2, { status: 'bezig', medewerker_id: by('matis').id, medewerker_naam: 'matis', updated_at: ago(20) });
      t2.messages.push(msg('bot', null, 'matis helpt je nu verder.', ago(25)), msg('staff', by('matis'), 'Top. Laat iets weten als je alles hebt, dan spreken we af aan de loods.', ago(20))); }
    mk('yusuf', 7, 'Liefst vandaag nog als dat lukt 🙏');
    // inkoop
    const ink = (n, product, aantal, h) => {
      const p = AM.findInkoopProduct(st.settings.amfi, product), u = by(n);
      if (p && u) st.amfiInkoop.push({ id: U.uid(), user_id: u.id, user_name: u.name, winkel: p.winkel, product: p.naam, aantal, prijs: p.prijs,
        totaal: Math.round(aantal * p.prijs * 100) / 100, zwart: p.zwart, note: null, door: u.name, ts: ago(h * 60) });
    };
    ink('kenzo', 'Lactose', 250, 70); ink('kenzo', 'Mannitol', 150, 70); ink('matis', 'Wasbenzine', 300, 30);
    ink('matis', 'Koffiefilters', 250, 30); ink('kenzo', 'Zout', 250, 8); ink('siebe', 'Baking soda', 250, 3);
  }

  // ---------- wapen refund: tickets (demo) ----------
  const RF = App.REFUND;
  const rmsg = (from, u, text, ts) => ({ id: U.uid(), from, user_id: u ? u.id : null, user_name: u ? u.name : RF.BOT, text, ts });
  function newRefund(st, u, f, ts) {
    const t = { id: U.uid(), nr: ++st.refundSeq, user_id: u.id, user_name: u.name, clip: f.clip, items: f.items, reden: f.reden,
      wanneer: f.wanneer, status: 'wachtrij', medewerker_id: null, medewerker_naam: null,
      created_at: ts, updated_at: ts, read: {}, messages: [] };
    st.refunds.push(t);
    t.messages.push(rmsg('bot', null, RF.intro(t, RF.position(st.refunds, t)), ts));
    return t;
  }
  function seedRefunds(st) {
    st.refundSeq = 0; st.refunds = [];
    const by = n => st.users.find(u => u.name === n);
    if (!by('siebe')) return;
    by('siebe').access = { ...(by('siebe').access || {}), refund: true };
    const ago = m => iso(Date.now() - m * 60000);
    const when = m => { const d = new Date(Date.now() - m * 60000); return `${U.dkey(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const mk = (n, m, f) => by(n) ? newRefund(st, by(n), { ...f, wanneer: when(m + 30) }, ago(m)) : null;
    const t1 = mk('dario', 60 * 30, { clip: 'https://medal.tv/clips/voorbeeld-1', items: '1× Pistol MK2 + 2 dozen munitie', reden: 'Server crashte midden in een shootout, na het herverbinden was mijn wapen weg.' });
    if (t1) { Object.assign(t1, { status: 'goedgekeurd', medewerker_id: by('siebe').id, medewerker_naam: 'siebe', updated_at: ago(60 * 26) });
      t1.messages.push(rmsg('bot', null, 'siebe helpt je nu verder.', ago(60 * 29)), rmsg('staff', by('siebe'), 'Clip bekeken, de crash is duidelijk te zien. Ik zet het in orde.', ago(60 * 28)),
        rmsg('bot', null, 'Refund goedgekeurd door siebe.', ago(60 * 26))); }
    const t2 = mk('kenzo', 45, { clip: 'https://youtu.be/voorbeeld-2', items: '1× Micro SMG', reden: 'Werd gerobt door iemand die zich niet aan de regels hield (geen initiatie).' });
    if (t2) { Object.assign(t2, { status: 'bezig', medewerker_id: by('siebe').id, medewerker_naam: 'siebe', updated_at: ago(15) });
      t2.messages.push(rmsg('bot', null, 'siebe helpt je nu verder.', ago(30)), rmsg('staff', by('siebe'), 'Heb je ook een stuk van daarvoor? In je clip zie ik het begin niet.', ago(15))); }
    mk('yusuf', 10, { clip: 'https://streamable.com/voorbeeld-3', items: '1× Pump shotgun', reden: 'Wapen verdween uit mijn inventaris na een bug met de kofferbak.' });
  }

  // ---------- startdata ----------
  // lege testomgeving: enkel het gangpot-profiel (nog te claimen) en de standaardinstellingen
  function emptyState() {
    const now = iso(Date.now());
    return {
      users: [{ id: U.uid(), name: 'gangpot', pin: null, total_ingelegd: 0, opgehaald: 0, legacy_zakjes: 0, sort_order: 99,
        avatar_url: null, discord_id: null, rank: null, access: { wiet: true, opslag: true, amfi: true }, created_at: now }],
      log: [], customers: [], customerLog: [], baseline: { ...R.BASELINE_DEFAULT, set_at: now },
      absences: [], notices: [], events: [], rsvps: [], missions: [], tickets: [], ticketSeq: 0, refunds: [], refundSeq: 0, amfiInkoop: [],
      settings: { opslag_code: App.CONFIG.demoOpslagCode, amfi: JSON.parse(JSON.stringify(AM.DEFAULT)) }
    };
  }

  function seed() {
    if (!App.CONFIG.demoData) return emptyState();
    const r = rng(7);
    const now = Date.now();
    const names = ['siebe', 'ivar', 'bob', 'matis', 'dario', 'kenzo', 'yusuf', 'lars'];
    const users = names.map((name, i) => ({
      id: U.uid(), name, pin: true, owner: i === 0, total_ingelegd: 0, opgehaald: 0,
      legacy_zakjes: 0, sort_order: i, avatar_url: null, discord_id: null, created_at: iso(now - 86400000 * (20 - i))
    }));
    ['oprichter', 'kolonel', 'generaal', 'adviseur', 'kapitein', 'veteraan', 'broeder', null].forEach((r, i) => { users[i].rank = r; });
    users.forEach((u, i) => { u.access = { wiet: true, opslag: i < 6, amfi: i < 6, boss: i < 2 }; });
    users.push({ id: U.uid(), name: 'gangpot', pin: null, total_ingelegd: 0, opgehaald: 0, legacy_zakjes: 0,
      sort_order: 99, avatar_url: null, discord_id: null, created_at: iso(now - 86400000 * 30) });
    const st = { users, log: [], customers: [], customerLog: [], baseline: { ...R.BASELINE_DEFAULT, set_at: iso(now) } };

    // inleg verspreid over de laatste ~9 uur, zodat er een deel klaar is en een deel nog in de wachtrij zit
    const N = 18;
    for (let i = 0; i < N; i++) {
      const minsAgo = Math.max(4, Math.round(540 - i * (540 / N) - r() * 12));
      const u = users[Math.floor(r() * names.length)];
      const amt = Math.round((120 + r() * 480) / 10) * 10;
      applyInleg(st, u, amt, iso(now - minsAgo * 60000));
    }
    // een paar leden hebben al opgehaald
    const snap = L.snapshot(st);
    users.slice(0, 6).forEach((u, i) => {
      const amt = Math.floor(snap.perUser.get(u.id).momTegoed * (0.35 + r() * 0.4));
      if (amt > 0) applyOphalen(st, u, amt, iso(now - (12 + i * 21) * 60000));
    });

    const klanten = [
      { name: 'Marco "Slim" de Vries', groep: 'Ballas', phone: '555-0142' },
      { name: 'Tyrone Jackson', groep: 'Families', phone: '555-0198' },
      { name: 'Esteban Ruiz', groep: 'Vagos', phone: null },
      { name: 'Nina Kowalski', groep: null, phone: '555-0110' },
      { name: 'Big Mike', groep: 'Lost MC', phone: '555-0177' },
      { name: 'Jaylen Price', groep: 'Families', phone: null },
      { name: 'Ricky Moreno', groep: 'Vagos', phone: '555-0163' }
    ];
    klanten.forEach((k, i) => {
      const c = { id: U.uid(), name: k.name, phone: k.phone, groep: k.groep, total_geleverd: 0, total_verkocht: 0, total_omzet: 0,
        created_by: names[i % names.length], created_at: iso(now - 86400000 * (10 - i)), last_activity: null };
      st.customers.push(c);
      const n = 1 + Math.floor(r() * 4);
      for (let j = 0; j < n; j++) {
        const by = users[Math.floor(r() * names.length)];
        const ts = iso(now - Math.round((n - j) * (60 + r() * 600)) * 60000);
        if (r() < 0.6) applySwap(st, c, Math.round((20 + r() * 120) / 4) * 4, by, ts);
        else applyVerkoop(st, c, 5 + Math.floor(r() * 40), [80, 95, 110, 125][Math.floor(r() * 4)], by, ts);
      }
    });

    st.absences = seedAbsences(users);
    seedBoss(st);
    seedMissions(st);
    seedRsvps(st);
    seedAmfi(st);
    seedRefunds(st);
    st.log.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    st.customerLog.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    return st;
  }

  function persist() { U.storage.set(KEY, JSON.stringify(state)); }
  function commit() { persist(); subs.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }
  function load() {
    try {
      const raw = U.storage.get(KEY);
      if (raw) {
        state = JSON.parse(raw);
        // oudere demo-data had nog geen afwezigheden
        if (!state.absences) state.absences = seedAbsences(state.users);
        state.absences.forEach(a => { if (!a.status) Object.assign(a, { status: 'goedgekeurd', reactie: null, beoordeeld_door: null, beoordeeld_at: null }); });
        if (!state.notices || !state.events) seedBoss(state);
        if (!state.missions || !state.settings) seedMissions(state);
        if (!state.rsvps) seedRsvps(state);
        state.users.forEach(u => {
          if (u.rank === undefined) u.rank = null;
          if (u.rank && App.RANK_MIGRATE[u.rank]) u.rank = App.RANK_MIGRATE[u.rank];
          if (u.rank && !App.RANKS.some(r => r.id === u.rank)) u.rank = null;
          if (!u.access) u.access = { wiet: true, opslag: true };
          if (u.access.amfi === undefined) u.access.amfi = !!u.amfi_staff || L.isGangpot(u);   // amfi-toegang is nieuw: enkel medewerkers
        });
        // geen codes meer: wie kan inloggen = elk profiel behalve de gangpot; het eerste profiel is de eigenaar
        state.users.forEach(u => { if (!L.isGangpot(u)) u.pin = true; });
        if (!state.users.some(u => u.owner)) {
          const first = state.users.filter(u => !L.isGangpot(u)).sort((a, b) => a.sort_order - b.sort_order)[0];
          if (first) { first.owner = true; first.access = { ...first.access, boss: true }; }
        }
        // nieuw amfi-model (winkels + vaste prijs per poeder): oude demo-tickets opnieuw aanmaken
        if (!state.tickets || !state.settings.amfi || !state.settings.amfi.winkels) seedAmfi(state);
        // wapen refund is nieuw
        if (!state.refunds) { if (App.CONFIG.demoData) seedRefunds(state); else { state.refunds = []; state.refundSeq = 0; } }
        // amfi = vaste ruil (sinds 04/11/2026): oude demo-tickets (zelf/wij) opnieuw aanmaken
        if (!state.settings.amfi.ruil) seedAmfi(state);
        // recepten (sinds 02/12/2026): oude demo-instellingen opkuisen (A.settings vult de standaardwaarden aan)
        if (state.settings.amfi.ruil_groot) { delete state.settings.amfi.ruil_groot; state.settings.amfi.ruil = AM.settings(state.settings.amfi).ruil; }
        // andere aantallen per rang + 2 voor de gangpot (sinds 21/12/2026): oude instellingen vervangen
        if (!((state.settings.amfi.recepten || {}).r1_alles || {})[AM.MATEN[0].aantal]) {
          state.settings.amfi.recepten = JSON.parse(JSON.stringify(AM.DEFAULT.recepten));
          state.settings.amfi.ruil = { ...state.settings.amfi.ruil, mythisch_loods: AM.DEFAULT.ruil.mythisch_loods };
        }
        if (!state.amfiInkoop) state.amfiInkoop = [];
        persist();
        return;
      }
    } catch (e) { /* kapotte data -> opnieuw seeden */ }
    state = seed();
    persist();
  }
  const latency = () => U.wait(140 + Math.random() * 160);
  const userById = id => { const u = state.users.find(x => x.id === id); if (!u) throw E('GEBRUIKER_NIET_GEVONDEN'); return u; };
  const klantById = id => { const k = state.customers.find(x => x.id === id); if (!k) throw E('KLANT_NIET_GEVONDEN'); return k; };
  const posInt = n => { n = Number(n); if (!Number.isInteger(n) || n <= 0) throw E('ONGELDIG_AANTAL'); return n; };

  load();

  App.store = {
    mode: 'demo',
    get state() { return state; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },

    // ---- inloggen: in de demo kies je gewoon een profiel (de echte site gebruikt Discord) ----
    get auth() {
      const id = U.storage.get(AUTH_KEY);
      const ok = id && state.users.some(u => u.id === id && !L.isGangpot(u));
      return { status: ok ? 'member' : 'anon', userId: ok ? id : null, discordId: null, discordName: null, error: null };
    },
    async signIn(userId) { await latency(); userById(userId); U.storage.set(AUTH_KEY, userId); commit(); },
    async signOut() { U.storage.del(AUTH_KEY); commit(); },
    // demo: nieuw profiel maken en meteen inloggen; het eerste profiel wordt de eigenaar (zoals Bob)
    async createProfile(name) {
      await latency();
      name = String(name || '').trim();
      if (L.ledenAantal(state.users) >= R.MAX_USERS) throw E('LOODS_VOL');   // gangpot telt niet mee
      if (!name) throw E('ONGELDIGE_NAAM');
      if (state.users.some(u => u.name.toLowerCase() === name.toLowerCase())) throw E('NAAM_BESTAAT_AL');
      const first = !state.users.some(u => !L.isGangpot(u));
      const u = { id: U.uid(), name, pin: true, total_ingelegd: 0, opgehaald: 0, legacy_zakjes: 0, rank: null, owner: first,
        access: { ...App.ACCESS_DEFAULT, boss: first },
        sort_order: Math.max(0, ...state.users.filter(x => !L.isGangpot(x)).map(x => x.sort_order)) + 1,
        avatar_url: null, discord_id: null, created_at: iso(Date.now()) };
      state.users.push(u); U.storage.set(AUTH_KEY, u.id); commit(); return u;
    },
    // profielfoto (zoals fn_set_avatar; in de echte versie: upload naar Supabase Storage → publieke URL)
    async setAvatar(userId, dataUrl) {
      await latency();
      const u = userById(userId);
      if (dataUrl && (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.length > 250000)) throw E('ONGELDIGE_FOTO');
      u.avatar_url = dataUrl || null; commit();
    },
    // naam wijzigen (zoals fn_set_name): 2–24 tekens, uniek, niet voor/naar "gangpot";
    // ook in agenda-aanmeldingen, afwezigheden en open amfi-tickets — logboeken behouden de oude naam
    async setName(userId, name) {
      await latency();
      const u = userById(userId);
      name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
      if (L.isGangpot(u)) throw E('GANGPOT_NAAM');
      if (name.length < 2 || name.toLowerCase() === App.RULES.GANGPOT_NAME) throw E('ONGELDIGE_NAAM');
      if (state.users.some(x => x.id !== u.id && x.name.trim().toLowerCase() === name.toLowerCase())) throw E('NAAM_BESTAAT_AL');
      u.name = name;
      (state.rsvps || []).forEach(r => { if (r.user_id === u.id) r.user_name = name; });
      (state.absences || []).forEach(a => { if (a.user_id === u.id) a.user_name = name; });
      (state.tickets || []).forEach(t => { if (t.user_id === u.id && (t.status === 'wachtrij' || t.status === 'bezig')) t.user_name = name; });
      commit();
      return name;
    },

    // ---- loods ----
    async registerInleg(userId, amount) {
      await latency();
      amount = posInt(amount);
      const u = userById(userId);
      const p = L.snapshot(state).perUser.get(u.id);
      if (!p.gangpot && p.momInleg + amount > L.maxInleg(state.baseline)) throw E('MAX_ONVERWERKT_BEREIKT');
      const split = applyInleg(state, u, amount, iso(Date.now()));
      commit(); return split;
    },
    async registerOphalen(userId, amount) {
      await latency();
      amount = posInt(amount);
      const u = userById(userId);
      const p = L.snapshot(state).perUser.get(u.id);
      if (amount > p.tegoed) throw E('ONVOLDOENDE_TEGOED');
      if (amount > p.momTegoed) throw E('NOG_NIET_VERWERKT');
      applyOphalen(state, u, amount, iso(Date.now()));
      commit();
    },

    // ---- klanten ----
    async createKlant({ name, phone, groep }, byUser) {
      await latency();
      name = String(name || '').trim();
      if (!name) throw E('ONGELDIGE_NAAM');
      if (state.customers.some(c => c.name.toLowerCase() === name.toLowerCase())) throw E('KLANT_BESTAAT_AL');
      const k = { id: U.uid(), name, phone: (phone || '').trim() || null, groep: (groep || '').trim() || null,
        total_geleverd: 0, total_verkocht: 0, total_omzet: 0, created_by: byUser.name, created_at: iso(Date.now()), last_activity: null };
      state.customers.push(k); commit(); return k;
    },
    async registerSwap(customerId, amount, byUser) {
      await latency();
      applySwap(state, klantById(customerId), posInt(amount), byUser, iso(Date.now()));
      commit();
    },
    async registerVerkoop(customerId, amount, price, byUser) {
      await latency();
      price = Number(price);
      if (!(price > 0)) throw E('ONGELDIGE_PRIJS');
      applyVerkoop(state, klantById(customerId), posInt(amount), price, byUser, iso(Date.now()));
      commit();
    },

    // ---- boss ----
    async setSiteOnderhoud(on) {
      await latency();
      state.settings.site_onderhoud = !!on; commit();
    },
    async setBaseline(patch, byName) {
      await latency();
      const b = state.baseline;
      if (patch.batch_size !== undefined || patch.batch_minutes !== undefined) {
        const bs = Number(patch.batch_size ?? b.batch_size), bm = Number(patch.batch_minutes ?? b.batch_minutes);
        if (!(bs > 0) || !(bm > 0)) throw E('ONGELDIGE_BATCH');
      }
      if (patch.max_onverwerkt !== undefined) {
        const m = Number(patch.max_onverwerkt);
        if (!Number.isInteger(m) || m < R.MAX_INLEG_MIN || m > R.MAX_INLEG_MAX) throw E('ONGELDIGE_MAX_INLEG');
      }
      if (patch.paused === true && !b.paused) patch.paused_at = iso(Date.now());
      if (patch.paused === false && b.paused) {
        // pauzeduur bij de offset optellen, zodat de wachtrij verdergaat waar hij stond (zoals fix-pause-offset.sql)
        patch.offset_minutes = (b.offset_minutes || 0) + Math.round((Date.now() - new Date(b.paused_at).getTime()) / 60000);
        patch.paused_at = null;
      }
      Object.assign(b, patch, { set_by: byName, set_at: iso(Date.now()) });
      commit();
    },

    // ---- afwezigheid (later: tabel absences + fn_add_absence / fn_delete_absence) ----
    async addAfwezigheid(userId, { van, tot, reden, toelichting }) {
      await latency();
      const u = userById(userId);
      const re = /^\d{4}-\d{2}-\d{2}$/;
      if (!re.test(van || '') || !re.test(tot || '')) throw E('ONGELDIGE_DATUM');
      if (tot < van) throw E('EINDE_VOOR_START');
      if (tot < U.dkey(new Date())) throw E('DATUM_VERLEDEN');
      if (!App.ABSENCE.REASONS.some(r => r.id === reden)) throw E('GEEN_REDEN');
      toelichting = String(toelichting || '').trim().slice(0, App.ABSENCE.MAX_NOTE);
      if (reden === 'andere' && !toelichting) throw E('TOELICHTING_NODIG');
      if (state.absences.some(a => a.user_id === u.id && a.status !== 'afgekeurd' && a.van <= tot && a.tot >= van)) throw E('AFWEZIG_OVERLAP');
      const a = { id: U.uid(), user_id: u.id, user_name: u.name, van, tot, reden, toelichting: toelichting || null, created_at: iso(Date.now()),
        status: 'aangevraagd', reactie: null, beoordeeld_door: null, beoordeeld_at: null };
      state.absences.push(a);
      commit();
      return a;
    },
    async deleteAfwezigheid(id, userId) {
      await latency();
      const i = state.absences.findIndex(a => a.id === id);
      if (i < 0) throw E('AFWEZIGHEID_NIET_GEVONDEN');
      if (state.absences[i].user_id !== userId) throw E('GEEN_RECHT');
      state.absences.splice(i, 1);
      commit();
    },

    // boss: elke afwezigheid schrappen (ook die van anderen)
    async bossDeleteAfwezigheid(id) {
      await latency();
      const i = state.absences.findIndex(a => a.id === id);
      if (i < 0) throw E('AFWEZIGHEID_NIET_GEVONDEN');
      state.absences.splice(i, 1);
      commit();
    },

    // ---- boss (later: allemaal SECURITY DEFINER-functies die de bosscode controleren) ----
    // afwezigheid beoordelen: status 'goedgekeurd' | 'afgekeurd' | null (= enkel reageren)
    async reviewAfwezigheid(id, { status, reactie }, door) {
      await latency();
      const a = state.absences.find(x => x.id === id);
      if (!a) throw E('AFWEZIGHEID_NIET_GEVONDEN');
      if (status && !App.ABSENCE.STATUS[status]) throw E('ONGELDIGE_STATUS');
      reactie = String(reactie || '').trim().slice(0, 200);
      if (!status && !reactie) throw E('REACTIE_NODIG');
      if (status) a.status = status;
      if (reactie) a.reactie = reactie;
      Object.assign(a, { beoordeeld_door: door, beoordeeld_at: iso(Date.now()) });
      commit();
    },
    async addMededeling({ titel, tekst, soort, tag }, door) {
      await latency();
      titel = String(titel || '').trim().slice(0, 80); tekst = String(tekst || '').trim().slice(0, 1500);
      if (!titel) throw E('GEEN_TITEL');
      if (!tekst) throw E('GEEN_TEKST');
      if (!App.NOTICE.KINDS.some(k => k.id === soort)) throw E('ONGELDIG_TYPE');
      state.notices.unshift({ id: U.uid(), titel, tekst, soort, tag: !!tag, door, created_at: iso(Date.now()) });
      commit();
    },
    async deleteMededeling(id) {
      await latency();
      const i = state.notices.findIndex(n => n.id === id);
      if (i < 0) throw E('NIET_GEVONDEN');
      state.notices.splice(i, 1); commit();
    },
    async addEvent({ titel, type, datum, tijd, plaats, info }, door) {
      await latency();
      titel = String(titel || '').trim().slice(0, 80);
      if (!titel) throw E('GEEN_TITEL');
      if (!App.AGENDA.TYPES.some(t => t.id === type)) throw E('ONGELDIG_TYPE');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(datum || '')) throw E('GEEN_DATUM');
      if (tijd && !/^\d{2}:\d{2}$/.test(tijd)) throw E('ONGELDIGE_TIJD');
      const ev = { id: U.uid(), titel, type, datum, tijd: tijd || null, plaats: String(plaats || '').trim().slice(0, 80) || null,
        info: String(info || '').trim().slice(0, 300) || null, door, created_at: iso(Date.now()) };
      state.events.push(ev); commit(); return ev;
    },
    async deleteEvent(id) {
      await latency();
      const i = state.events.findIndex(e => e.id === id);
      if (i < 0) throw E('NIET_GEVONDEN');
      state.events.splice(i, 1); commit();
    },

    // ---- opslag loods ----
    async completeMission(type, userId) {
      await latency();
      const m = App.MISSIONS.find(x => x.id === type);
      if (!m) throw E('ONGELDIGE_MISSIE');
      const u = userById(userId);
      const datum = U.dkey(new Date());
      if (state.missions.some(x => x.datum === datum && x.type === type)) throw E('MISSIE_AL_GEDAAN');
      state.missions.push({ id: U.uid(), datum, type, user_id: u.id, user_name: u.name, ts: iso(Date.now()) });
      commit();
    },

    // ---- amfi loods: tickets (later: tabellen amfi_tickets + amfi_messages, RPC's per actie) ----
    // actor = { userId, name, boss } — boss = Boss menu ontgrendeld (mag alles wat een medewerker mag)
    // altijd exact de ruil uit de instellingen; max 1 open ticket; cooldown na je vorige afgeronde ticket
    async createAmfiTicket(userId, { opmerking, variant, aantal }) {
      await latency();
      const u = userById(userId);
      if (!App.hasAccess(u, 'amfi')) throw E('GEEN_TOEGANG');
      if (variant !== AM.ACTIEF) throw E('ONGELDIGE_LEVERING');
      if (!AM.matenVoor(u).some(m => m.aantal === aantal)) throw E('AMFI_RANG_TE_LAAG');
      if (!L.isGangpot(u) && !AM.isOpen()) throw E('AMFI_GESLOTEN');
      // de gangpot (Boss die als gangpot werkt): onbeperkt tickets, geen cooldown
      if (!L.isGangpot(u) && state.tickets.some(t => t.user_id === u.id && AM.OPEN(t.status))) throw E('AL_OPEN_TICKET');
      if (!L.isGangpot(u) && AM.cooldownUntil(state.tickets, u.id, state.settings.amfi)) throw E('AMFI_COOLDOWN');
      const t = newTicket(state, u, String(opmerking || '').trim().slice(0, 300), iso(Date.now()), variant, aantal);
      commit(); return t;
    },
    async ticketMessage(ticketId, actor, text) {
      await latency();
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      if (!AM.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      const u = actor.userId ? userById(actor.userId) : null;
      const owner = u && u.id === t.user_id, staff = actor.boss || (u && u.amfi_staff);
      if (!owner && !staff) throw E('GEEN_MEDEWERKER');
      text = String(text || '').trim().slice(0, 500);
      if (!text) throw E('LEEG_BERICHT');
      t.messages.push({ ...msg(owner ? 'user' : 'staff', u, text, iso(Date.now())), user_name: owner ? u.name : actor.name });
      t.updated_at = iso(Date.now());
      commit();
    },
    async claimTicket(ticketId, actor) {
      await latency();
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      const u = actor.userId ? userById(actor.userId) : null;
      if (!actor.boss && !(u && u.amfi_staff)) throw E('GEEN_MEDEWERKER');
      if (!AM.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      Object.assign(t, { status: 'bezig', medewerker_id: u ? u.id : null, medewerker_naam: actor.name, updated_at: iso(Date.now()) });
      t.messages.push(msg('bot', null, `${actor.name} helpt je nu verder.`, iso(Date.now())));
      commit();
    },
    // status: 'klaar' | 'wachtrij' (terugzetten) door medewerker/boss — 'geannuleerd' ook door de eigenaar zolang het in de wachtrij staat
    async setTicketStatus(ticketId, status, actor) {
      await latency();
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      if (!AM.STATUS[status]) throw E('ONGELDIGE_STATUS');
      const u = actor.userId ? userById(actor.userId) : null;
      const owner = u && u.id === t.user_id, staff = actor.boss || (u && u.amfi_staff);
      if (!(staff || (owner && status === 'geannuleerd' && t.status === 'wachtrij'))) throw E('GEEN_MEDEWERKER');
      if (!AM.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      const now = iso(Date.now());
      if (status === 'klaar') { finishTicket(t, u, actor.name, now); commit(); return; }
      if (status === 'wachtrij') Object.assign(t, { medewerker_id: null, medewerker_naam: null });
      t.status = status; t.updated_at = now;
      const txt = { klaar: `Ticket afgerond door ${actor.name}. Bedankt!`, geannuleerd: `Ticket geannuleerd door ${owner ? t.user_name : actor.name}.`,
        wachtrij: 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.', bezig: `${actor.name} helpt je nu verder.` }[status];
      t.messages.push(msg('bot', null, txt, now));
      commit();
    },
    async setTicketKisten(ticketId, actor, kisten) {
      await latency();
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      const u = actor.userId ? userById(actor.userId) : null;
      if (!(actor.boss || (u && u.amfi_staff))) throw E('GEEN_MEDEWERKER');
      if (!AM.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      const k = AM.kistenNet(kisten);
      if (!k) throw E('KISTEN_ONGELDIG');
      t.kisten = k;
      commit();
    },
    // "gelezen" per persoon per ticket (voor de +1 in de lobby en de sidebar)
    async markTicketRead(ticketId, userId) {
      const t = state.tickets.find(x => x.id === ticketId);
      if (!t) return;
      t.read = t.read || {};
      t.read[userId] = iso(Date.now());
      commit();
    },
    async bossSetAmfiStaff(userId, on) {
      await latency();
      const u = userById(userId);
      u.amfi_staff = !!on;
      if (on) u.access = { ...(u.access || {}), amfi: true };
      commit();
    },
    // ruil + winkels/prijzen (prijs leeg = geen prijs; inkoop = winkel toegelaten voor de inkoopregistratie)
    async bossSetAmfiSettings({ ruil, recepten, winkels }) {
      await latency();
      state.settings.amfi = { ...state.settings.amfi, ...AM.cleanSettings({ ruil, recepten, winkels }) };
      commit();
    },
    // inkoop voor de loods (boss): enkel producten uit toegelaten winkels, prijs uit de instellingen
    async addAmfiInkoop(userId, { product, aantal, note }, door) {
      await latency();
      const u = userById(userId);
      const p = AM.findInkoopProduct(state.settings.amfi, product);
      if (!p) throw E('PRODUCT_NIET_TOEGELATEN');
      aantal = posInt(aantal);
      state.amfiInkoop.push({ id: U.uid(), user_id: u.id, user_name: u.name, winkel: p.winkel, product: p.naam, aantal, prijs: p.prijs,
        totaal: Math.round(aantal * p.prijs * 100) / 100, zwart: p.zwart, note: String(note || '').trim().slice(0, 120) || null, door, ts: iso(Date.now()) });
      commit();
    },
    async deleteAmfiInkoop(id) {
      await latency();
      const i = state.amfiInkoop.findIndex(x => x.id === id);
      if (i < 0) throw E('NIET_GEVONDEN');
      state.amfiInkoop.splice(i, 1); commit();
    },
    // aanpassen (zoals fn_amfi_edit_inkoop): wie, aantal (0 mag), prijs per stuk, opmerking
    async editAmfiInkoop(id, { user_id, aantal, prijs, note }) {
      await latency();
      const i = state.amfiInkoop.find(x => x.id === id);
      if (!i) throw E('NIET_GEVONDEN');
      const u = userById(user_id);
      aantal = Number(aantal); prijs = Number(prijs);
      if (!Number.isInteger(aantal) || aantal < 0) throw E('ONGELDIG_AANTAL');
      if (!Number.isFinite(prijs) || prijs < 0) throw E('ONGELDIGE_PRIJS');
      Object.assign(i, { user_id: u.id, user_name: u.name, aantal, prijs, totaal: Math.round(aantal * prijs * 100) / 100,
        note: String(note || '').trim().slice(0, 120) || null });
      commit();
    },
    // uitbetaald: per medewerker (userId) of alles (null) — telt daarna niet meer mee, blijft in het archief
    async amfiInkoopUitbetaald(userId, door) {
      await latency();
      const now = iso(Date.now());
      let n = 0;
      state.amfiInkoop.forEach(i => { if (!i.uitbetaald_at && (!userId || i.user_id === userId)) { i.uitbetaald_at = now; i.uitbetaald_door = door; n++; } });
      commit(); return n;
    },
    async amfiInkoopTerug(id) {
      await latency();
      const i = state.amfiInkoop.find(x => x.id === id);
      if (!i) throw E('NIET_GEVONDEN');
      i.uitbetaald_at = null; i.uitbetaald_door = null; commit();
    },

    // ---- wapen refund: tickets (later: tabellen refund_tickets + refund_messages, RLS: enkel eigenaar of medewerker) ----
    // actor = { userId, name } — medewerker = vinkje "Wapen refund (medewerker)" of Boss menu
    async createRefundTicket(userId, { clip, items, reden, wanneer }) {
      await latency();
      const u = userById(userId);
      const f = { clip: String(clip || '').trim(), items: String(items || '').trim(), reden: String(reden || '').trim(),
        wanneer: String(wanneer || '').trim() };
      if (Object.values(f).some(v => !v)) throw E('REFUND_VELD_LEEG');
      Object.keys(RF.MAX).forEach(k => { f[k] = f[k].slice(0, RF.MAX[k]); });
      if (!RF.isUrl(f.clip)) throw E('REFUND_CLIP');
      const w = new Date(f.wanneer);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(f.wanneer) || isNaN(w) || w.getTime() > Date.now() + 60000) throw E('REFUND_WANNEER');
      const t = newRefund(state, u, f, iso(Date.now()));
      commit(); return t;
    },
    async refundMessage(ticketId, actor, text) {
      await latency();
      const t = state.refunds.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      if (!RF.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      const u = userById(actor.userId);
      const owner = u.id === t.user_id;
      if (!owner && !RF.isStaff(u)) throw E('GEEN_REFUND_MEDEWERKER');
      text = String(text || '').trim().slice(0, 500);
      if (!text) throw E('LEEG_BERICHT');
      t.messages.push({ ...rmsg(owner ? 'user' : 'staff', u, text, iso(Date.now())), user_name: actor.name });
      t.updated_at = iso(Date.now());
      commit();
    },
    async claimRefund(ticketId, actor) {
      await latency();
      const t = state.refunds.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      const u = userById(actor.userId);
      if (!RF.isStaff(u)) throw E('GEEN_REFUND_MEDEWERKER');
      if (!RF.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      Object.assign(t, { status: 'bezig', medewerker_id: u.id, medewerker_naam: actor.name, updated_at: iso(Date.now()) });
      t.messages.push(rmsg('bot', null, `${actor.name} helpt je nu verder.`, iso(Date.now())));
      commit();
    },
    // status: 'goedgekeurd' | 'afgekeurd' | 'wachtrij' door een medewerker — 'geannuleerd' ook door de eigenaar zolang het in de wachtrij staat
    // (het ticket blijft bewaard; verwijderen enkel met de hand via deleteRefund)
    async setRefundStatus(ticketId, status, actor, tekst) {
      await latency();
      const t = state.refunds.find(x => x.id === ticketId);
      if (!t) throw E('TICKET_NIET_GEVONDEN');
      if (!RF.STATUS[status] || status === 'bezig') throw E('ONGELDIGE_STATUS');
      const u = userById(actor.userId);
      const owner = u.id === t.user_id, staff = RF.isStaff(u);
      if (!(staff || (owner && status === 'geannuleerd' && t.status === 'wachtrij'))) throw E('GEEN_REFUND_MEDEWERKER');
      if (!RF.OPEN(t.status)) throw E('TICKET_GESLOTEN');
      // goedgekeurd / afgekeurd: tekst verplicht (wat hij terugkrijgt / de reden) → echte versie: refund_dm → DM van de bot
      if ((status === 'goedgekeurd' || status === 'afgekeurd') && !String(tekst || '').trim()) throw E('REFUND_TEKST_LEEG');
      const now = iso(Date.now()), tk = String(tekst || '').trim().slice(0, 500);
      if (status === 'wachtrij') Object.assign(t, { medewerker_id: null, medewerker_naam: null });
      if (status === 'goedgekeurd' || status === 'afgekeurd') t.afhandeling = tk;
      t.status = status; t.updated_at = now;
      const txt = { goedgekeurd: `Refund goedgekeurd door ${actor.name}. Je krijgt terug: ${tk}`, afgekeurd: `Refund afgekeurd door ${actor.name}. Reden: ${tk}`,
        geannuleerd: `Ticket geannuleerd door ${actor.name}.`, wachtrij: 'Je ticket staat terug in de wachtrij — een andere medewerker neemt het over.' }[status];
      t.messages.push(rmsg('bot', null, txt, now));
      commit();
    },
    // Boss / eigenaar: ticket (met chat) definitief weg (later: fn_refund_delete)
    async deleteRefund(ticketId) {
      await latency();
      if (!App.can('boss')) throw E('GEEN_BOSS');
      const i = state.refunds.findIndex(x => x.id === ticketId);
      if (i < 0) throw E('TICKET_NIET_GEVONDEN');
      state.refunds.splice(i, 1);
      commit();
    },
    async markRefundRead(ticketId, userId) {
      const t = state.refunds.find(x => x.id === ticketId);
      if (!t) return;
      t.read = t.read || {};
      t.read[userId] = iso(Date.now());
      commit();
    },

    // ---- agenda: aanmelden (later: tabel event_rsvps + fn_set_rsvp) ----
    async setRsvp(eventId, userId, status, reden) {
      await latency();
      const e = state.events.find(x => x.id === eventId);
      if (!e) throw E('NIET_GEVONDEN');
      if (e.datum < U.dkey(new Date())) throw E('EVENT_VOORBIJ');
      if (!App.AGENDA.RSVP.some(s => s.id === status)) throw E('ONGELDIGE_STATUS');
      reden = String(reden || '').trim().slice(0, 140);
      if (status === 'afwezig' && !reden) throw E('REDEN_NODIG');
      const u = userById(userId);
      const ex = state.rsvps.find(x => x.event_id === eventId && x.user_id === userId);
      const row = { event_id: eventId, user_id: u.id, user_name: u.name, status, reden: status === 'afwezig' ? reden : (reden || null), ts: iso(Date.now()) };
      if (ex) Object.assign(ex, row); else state.rsvps.push({ id: U.uid(), ...row });
      commit();
    },

    // ---- boss: leden & klanten (spiegelt fn_boss_set_user_data, fn_boss_reset_pin, fn_delete_profile, ...) ----
    async bossSetUserData(userId, { total_ingelegd, opgehaald, legacy_zakjes }, door) {
      await latency();
      const u = userById(userId);
      const vals = [total_ingelegd, opgehaald, legacy_zakjes].map(Number);
      if (vals.some(v => !Number.isInteger(v) || v < 0)) throw E('ONGELDIGE_WAARDE');
      const [ti, op, lg] = vals;
      const note = `ingelegd ${u.total_ingelegd}→${ti}, opgehaald ${u.opgehaald}→${op}, legacy ${u.legacy_zakjes || 0}→${lg}${door ? ` (door ${door})` : ''}`;
      Object.assign(u, { total_ingelegd: ti, opgehaald: op, legacy_zakjes: lg });
      state.log.push({ id: U.uid(), type: 'correctie', user_id: u.id, user_name: u.name, amount: 0, note, ts: iso(Date.now()) });
      commit();
    },
    async bossDeleteProfile(userId) {
      await latency();
      const u = userById(userId);
      if (L.isGangpot(u)) throw E('GANGPOT_PROFIEL');
      if (u.owner) throw E('EIGENAAR');
      state.users = state.users.filter(x => x.id !== userId);   // logboek blijft (met naam)
      commit();
    },
    async bossSetDiscord(userId, discordId) {
      await latency();
      const u = userById(userId);
      const id = String(discordId || '').trim() || null;
      if (id && !/^\d{15,22}$/.test(id)) throw E('ONGELDIG_DISCORD_ID');
      if (id && state.users.some(x => x.discord_id === id && x.id !== u.id)) throw E('DISCORD_AL_GEBRUIKT');
      u.discord_id = id; commit();
    },
    // profiel aanmaken zonder code → "nog vrij", het lid kiest zelf zijn code bij de eerste login
    async bossCreateProfile({ name, rank, access, amfi_staff }) {
      await latency();
      name = String(name || '').trim();
      if (L.ledenAantal(state.users) >= R.MAX_USERS) throw E('LOODS_VOL');   // gangpot telt niet mee
      if (!name) throw E('ONGELDIGE_NAAM');
      if (state.users.some(u => u.name.toLowerCase() === name.toLowerCase())) throw E('NAAM_BESTAAT_AL');
      if (rank && !App.RANKS.some(r => r.id === rank)) throw E('ONGELDIGE_RANG');
      const u = { id: U.uid(), name, pin: null, total_ingelegd: 0, opgehaald: 0, legacy_zakjes: 0, rank: rank || null,
        access: { wiet: !!(access && access.wiet), opslag: !!(access && access.opslag), amfi: !!((access && access.amfi) || amfi_staff), refund: !!(access && access.refund) }, amfi_staff: !!amfi_staff,
        sort_order: Math.max(0, ...state.users.filter(x => !L.isGangpot(x)).map(x => x.sort_order)) + 1,
        avatar_url: null, discord_id: null, created_at: iso(Date.now()) };
      state.users.push(u); commit(); return u;
    },
    // toegang aan/uit: 'wiet' | 'opslag' | 'amfi' | 'amfi_staff' (= amfi-medewerker, geeft ook amfi-toegang) | 'boss'
    async bossSetAccess(userId, key, on) {
      await latency();
      const u = userById(userId);
      if (!App.ACCESS.some(a => a.key === key)) throw E('GEEN_TOEGANG');
      if (u.owner) throw E('EIGENAAR');
      if (key === 'amfi_staff') { u.amfi_staff = !!on; if (on) u.access = { ...(u.access || {}), amfi: true }; }
      else {
        u.access = { ...(u.access || {}), [key]: !!on };
        if (key === 'amfi' && !on) u.amfi_staff = false;   // geen toegang = ook geen medewerker meer
      }
      commit();
    },
    async bossSetRank(userId, rank) {
      await latency();
      const u = userById(userId);
      if (rank && !App.RANKS.some(r => r.id === rank)) throw E('ONGELDIGE_RANG');
      u.rank = rank || null; commit();
    },
    // volledige volgorde van de profielen (zoals fn_boss_set_order): bepaalt ook de volgorde bij "Wie ben jij?"
    async bossSetOrder(ids) {
      await latency();
      if (!Array.isArray(ids) || ids.length !== state.users.length || !state.users.every(u => ids.includes(u.id))) throw E('ONGELDIGE_VOLGORDE');
      ids.forEach((id, i) => { userById(id).sort_order = i; });
      commit();
    },
    async bossMoveUser(userId, dir) {
      await latency();
      const list = state.users.filter(u => !L.isGangpot(u)).sort((a, b) => a.sort_order - b.sort_order);
      const i = list.findIndex(u => u.id === userId), j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((u, k) => { u.sort_order = k; });
      commit();
    },
    async bossSetKlant(customerId, { name, groep, phone, total_geleverd, total_verkocht, total_omzet }, door) {
      await latency();
      const k = klantById(customerId);
      name = String(name || '').trim();
      if (!name) throw E('ONGELDIGE_NAAM');
      if (state.customers.some(c => c.id !== k.id && c.name.toLowerCase() === name.toLowerCase())) throw E('KLANT_BESTAAT_AL');
      const g = Number(total_geleverd), v = Number(total_verkocht), o = Number(total_omzet);
      if (![g, v].every(x => Number.isInteger(x) && x >= 0) || !(o >= 0)) throw E('ONGELDIGE_WAARDE');
      Object.assign(k, { name, groep: String(groep || '').trim() || null, phone: String(phone || '').trim() || null,
        total_geleverd: g, total_verkocht: v, total_omzet: Math.round(o * 100) / 100 });
      state.customerLog.push({ id: U.uid(), customer_id: k.id, kind: 'correctie', by_user_id: null, by_user_name: door, amount: 0, note: 'gegevens aangepast door Boss', ts: iso(Date.now()) });
      commit();
    },
    async bossDeleteKlant(customerId) {
      await latency();
      klantById(customerId);
      state.customers = state.customers.filter(c => c.id !== customerId);   // geschiedenis blijft
      commit();
    },

    // ---- alleen demo ----
    async resetDemo() { state = seed(); U.storage.del(AUTH_KEY); commit(); }
  };
})(window.App);
