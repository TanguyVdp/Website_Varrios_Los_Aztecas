/* ============================================================
 * Amfi loods — pure rekenlogica (geen DOM, geen opslag).
 * Vaste ruil per ticket (sinds 02/12/2026): de klant kiest
 *   - een recept (App.AMFI.RECEPTEN): recept 1 (voordeliger bij kloppen) of recept 2 (voordeliger bij NPC's);
 *     bij recept 1 ook of hij de coke bladeren zelf meebrengt of laat inkopen (€ 200 per blad, zit in het wit geld)
 *     → samen de "variant" (App.AMFI.VARIANTEN: r1_zelf, r1_inkoop, r2);
 *   - een aantal amfetamine (App.AMFI.MATEN): 30 vanaf Broeder, 50 vanaf Veteraan, 75 vanaf Generaal (je rang of lager).
 * Wat de klant meebrengt staat per variant × aantal in settings.recepten (aanpasbaar in Boss menu → Amfi loods).
 * De klant krijgt aantal − mythisch_loods mythische terug; de loods houdt mythisch_loods + het geld. Daarna een cooldown.
 * De database (_amfi_recept in supabase/update-v2-amfi-recepten.sql) gebruikt dezelfde standaardwaarden — gelijk houden.
 * De winkels met prijzen dienen voor de inkoopregistratie: enkel winkels met `inkoop: true` zijn toegelaten.
 * ============================================================ */
(function (App) {
  const A = {};
  const r2 = n => Math.round(n * 100) / 100;

  A.BOT = 'Varrios bot';
  // wat de klant meebrengt naast de amfetamine (alles wat ontbreekt = 0)
  A.VELDEN = ['coke_bladeren', 'coke_ingekocht', 'lidocaine', 'ammoniak', 'wit_geld', 'zwart_geld'];
  A.MATEN = [
    { aantal: 30, minRank: 'broeder',  label: 'Vanaf Broeder' },
    { aantal: 50, minRank: 'veteraan', label: 'Vanaf Veteraan' },
    { aantal: 75, minRank: 'generaal', label: 'Vanaf Generaal' }
  ];
  A.RECEPTEN = {
    r1: { label: 'Recept 1', product: 'XN-10', kort: 'Voordeliger bij kloppen', info: 'Verkoopt voor € 18.000 bij kloppen en ongeveer € 22.000 bij NPC.' },
    r2: { label: 'Recept 2', product: '2-XDA', kort: "Voordeliger bij NPC's",   info: 'Verkoopt voor € 28.000 bij kloppen en € 40.000 bij NPC.' }
  };
  A.receptNaam = key => { const r = A.RECEPTEN[key]; return r ? `${r.label} (${r.product})` : ''; };
  A.VARIANTEN = {
    r1_zelf:   { recept: 'r1', label: 'Coke bladeren zelf aanleveren',      kort: 'coke bladeren zelf' },
    r1_inkoop: { recept: 'r1', label: 'Coke bladeren laten inkopen door ons', kort: 'coke bladeren ingekocht', info: 'Hiervoor wordt € 200 per blad gevraagd (zit al in het wit geld).' },
    r2:        { recept: 'r2', label: 'Recept 2',                            kort: '' }
  };
  A.variantLabel = key => { const v = A.VARIANTEN[key]; return v ? A.receptNaam(v.recept) + (v.kort ? ` · ${v.kort}` : '') : 'Ruil'; };
  // label van een ticket-offerte (de database zet er zelf een zonder productnaam in → hier opnieuw opbouwen)
  A.labelVan = q => q && A.VARIANTEN[q.levering] ? A.variantLabel(q.levering) : (q && q.label) || '';
  A.DEFAULT = {
    ruil: {
      mythisch_loods: 3,       // houdt de loods (de klant krijgt aantal − dit)
      cooldown_uur: 48         // na het afronden van je ticket
    },
    recepten: {
      r1_zelf: {
        30: { coke_bladeren: 90,  lidocaine: 60,  wit_geld: 32000 },
        50: { coke_bladeren: 150, lidocaine: 100, wit_geld: 50000 },
        75: { coke_bladeren: 225, lidocaine: 150, wit_geld: 75000 }
      },
      r1_inkoop: {               // coke_ingekocht = wat de loods aankoopt (enkel ter info; de prijs zit in het wit geld)
        30: { coke_ingekocht: 90,  lidocaine: 60,  wit_geld: 50000 },
        50: { coke_ingekocht: 150, lidocaine: 100, wit_geld: 80000 },
        75: { coke_ingekocht: 225, lidocaine: 150, wit_geld: 120000 }
      },
      r2: {
        30: { lidocaine: 30, ammoniak: 60,  wit_geld: 40000, zwart_geld: 510000 },
        50: { lidocaine: 50, ammoniak: 100, wit_geld: 62000, zwart_geld: 850000 },
        75: { lidocaine: 75, ammoniak: 150, wit_geld: 90000, zwart_geld: 1275000 }
      }
    },
    winkels: [
      { naam: 'Groothandel', info: null, inkoop: true, producten: [
        { naam: 'Energy drink', prijs: 5,  zwart: false },
        { naam: 'Zout',         prijs: 5,  zwart: false },
        { naam: 'Bloem',        prijs: 5,  zwart: false },
        { naam: 'IJsblokjes',   prijs: 5,  zwart: false }] },
      { naam: 'Apotheek', info: null, inkoop: true, producten: [
        { naam: 'Lactose',      prijs: 30, zwart: false },
        { naam: 'Baking soda',  prijs: 25, zwart: false },
        { naam: 'Mannitol',     prijs: 80, zwart: false }] },
      { naam: 'Standaard winkel', info: null, inkoop: true, producten: [
        { naam: 'Wasbenzine',   prijs: 45, zwart: false },
        { naam: 'Koffiefilters', prijs: 10, zwart: false }] },
      { naam: 'Lidocaïne-locatie', info: 'Postcode 9141 — de NPC aan de achterkant verkoopt het', inkoop: false, producten: [
        { naam: 'Lidocaïne',    prijs: 2500, zwart: true }] },
      { naam: 'Cayo eiland', info: null, inkoop: false, producten: [
        { naam: 'Coke bladeren', prijs: null, zwart: false }] }
    ]
  };
  // rang (App.RANKS staat van hoog naar laag): is rank minstens min?
  const rankOk = (rank, min) => {
    const i = App.RANKS.findIndex(r => r.id === rank);
    return i >= 0 && i <= App.RANKS.findIndex(r => r.id === min);
  };
  // welke aantallen iemand mag kiezen: dat van zijn rang en lager (eigenaar en gangpot: alles) — de database controleert dit ook
  A.matenVoor = u => A.MATEN.filter(m => !!u && (u.owner || App.L.isGangpot(u) || rankOk(u.rank, m.minRank)));
  A.magTicket = u => A.matenVoor(u).length > 0;

  // winkels die standaard toegelaten zijn voor de inkoop (voor instellingen van vóór het vinkje)
  const INKOOP_STD = ['groothandel', 'apotheek', 'standaard winkel'];
  const leeg = () => Object.fromEntries(A.VELDEN.map(k => [k, 0]));

  // instellingen aanvullen met de standaardwaarden (oudere instellingen hebben nog geen recepten / inkoop-vinkje)
  A.settings = s => {
    s = s || {};
    const r = s.ruil || {}, rec = s.recepten || {};
    return {
      ...s,
      ruil: { mythisch_loods: r.mythisch_loods ?? A.DEFAULT.ruil.mythisch_loods, cooldown_uur: r.cooldown_uur ?? A.DEFAULT.ruil.cooldown_uur },
      recepten: Object.fromEntries(Object.keys(A.VARIANTEN).map(v => [v, Object.fromEntries(A.MATEN.map(m =>
        [m.aantal, { ...leeg(), ...A.DEFAULT.recepten[v][m.aantal], ...((rec[v] || {})[m.aantal] || {}) }]))])),
      winkels: (s.winkels || A.DEFAULT.winkels).map(w => ({ ...w,
        inkoop: w.inkoop === undefined ? INKOOP_STD.includes(String(w.naam || '').trim().toLowerCase()) : !!w.inkoop }))
    };
  };

  // instellingen uit het Boss menu controleren en opkuisen (gooit 'ONGELDIGE_RUIL' / 'ONGELDIGE_PRIJZEN')
  // recepten = { r1_zelf: { 30: { coke_bladeren, … }, … }, … } (ontbrekende velden = 0)
  A.cleanSettings = ({ ruil, recepten, winkels }) => {
    const int = v => { v = Number(v); if (!Number.isInteger(v) || v < 0) throw new Error('ONGELDIGE_RUIL'); return v; };
    const r = { mythisch_loods: int(ruil && ruil.mythisch_loods), cooldown_uur: int(ruil && ruil.cooldown_uur) };
    const rec = Object.fromEntries(Object.keys(A.VARIANTEN).map(v => [v, Object.fromEntries(A.MATEN.map(m => {
      const src = ((recepten || {})[v] || {})[m.aantal] || {};
      return [m.aantal, Object.fromEntries(A.VELDEN.map(k => [k, int(src[k] ?? 0)]))];
    }))]));
    const ws = (winkels || []).map(w => ({ naam: String(w.naam || '').trim().slice(0, 40), info: String(w.info || '').trim().slice(0, 120) || null, inkoop: !!w.inkoop,
      producten: (w.producten || []).map(p => ({ naam: String(p.naam || '').trim().slice(0, 40), prijs: p.prijs === '' || p.prijs == null ? null : Number(p.prijs), zwart: !!p.zwart })) }));
    if (ws.some(w => !w.naam || w.producten.some(p => !p.naam || (p.prijs != null && (!Number.isFinite(p.prijs) || p.prijs < 0))))) throw new Error('ONGELDIGE_PRIJZEN');
    return { ruil: r, recepten: rec, winkels: ws };
  };

  // producten die als inkoop geregistreerd mogen worden: uit toegelaten winkels en met een prijs
  A.inkoopProducten = s => A.settings(s).winkels.filter(w => w.inkoop)
    .flatMap(w => (w.producten || []).filter(p => p.naam && p.prijs != null && p.prijs !== '')
      .map(p => ({ winkel: w.naam, naam: p.naam, prijs: Number(p.prijs), zwart: !!p.zwart })));
  A.findInkoopProduct = (s, naam) => A.inkoopProducten(s)
    .find(p => p.naam.trim().toLowerCase() === String(naam || '').trim().toLowerCase()) || null;

  A.LEVERING = {
    ruil: { label: 'Ruil',            short: 'ruil',      icon: 'swap', tone: 'sky' },
    // oud model (tickets van vóór de ruil blijven leesbaar)
    zelf: { label: 'Zelf aanleveren', short: 'zelf',      icon: 'box',  tone: 'sky' },
    wij:  { label: 'Wij kopen aan',   short: 'wij kopen', icon: 'euro', tone: 'gold' }
  };
  A.STATUS = {
    wachtrij:    { label: 'In wachtrij',  tone: 'sky',   icon: 'clock' },
    bezig:       { label: 'In behandeling', tone: 'warn', icon: 'message' },
    klaar:       { label: 'Afgerond',     tone: 'lime',  icon: 'check' },
    geannuleerd: { label: 'Geannuleerd',  tone: 'muted', icon: 'x' }
  };
  A.OPEN = s => s === 'wachtrij' || s === 'bezig';

  // offerte voor een ticket — bij het aanmaken bevroren in het ticket (in supabase-modus maakt de database ze)
  // variant = r1_zelf | r1_inkoop | r2, aantal = 30 | 50 | 75 (zelfde opbouw als _fn_amfi_create_ticket)
  A.quote = (s, variant = 'r1_zelf', aantal = 30) => {
    const st = A.settings(s), v = A.VARIANTEN[variant] || A.VARIANTEN.r1_zelf;
    const r = (st.recepten[variant] || st.recepten.r1_zelf)[aantal] || leeg();
    const loods = st.ruil.mythisch_loods;
    return { type: 'ruil', keer: aantal, levering: variant, recept: v.recept, label: A.variantLabel(variant), amfetamine: aantal, ...r,
      mythisch_klant: Math.max(0, aantal - loods), mythisch_loods: loods, cooldown_uur: st.ruil.cooldown_uur };
  };
  A.isRuil = t => !!(t && t.quote && t.quote.type === 'ruil');
  // korte samenvatting: wat er binnenkomt en wat de klant terugkrijgt (oude tickets: X amfetamine → X poeders)
  A.summary = t => A.isRuil(t)
    ? { in: t.quote.amfetamine, out: t.quote.mythisch_klant, label: 'mythische' }
    : { in: t.quote.input, out: t.quote.output, label: A.plural(t.quote.output, t.quote.output_label || 'mythische poeder') };

  // cooldown na het afronden van je laatste ticket: het moment waarop je weer een ticket mag maken, of null
  A.cooldownUntil = (tickets, userId, s, now = Date.now()) => {
    const last = tickets.filter(t => t.user_id === userId && t.status === 'klaar' && t.afgerond_at)
      .reduce((m, t) => Math.max(m, new Date(t.afgerond_at).getTime()), 0);
    if (!last) return null;
    const until = last + A.settings(s).ruil.cooldown_uur * 3600000;
    return until > now ? new Date(until) : null;
  };

  // plaats in de wachtrij (1 = eerstvolgende), 0 als het ticket niet (meer) in de wachtrij staat
  A.position = (tickets, t) => {
    const q = tickets.filter(x => x.status === 'wachtrij').sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    return q.findIndex(x => x.id === t.id) + 1;
  };

  // nieuwe berichten voor iemand: alles van anderen (ook de bot) na het laatste moment dat hij het ticket bekeek
  A.unread = (t, userId) => {
    const since = new Date((t.read && t.read[userId]) || t.created_at);
    return t.messages.filter(m => m.user_id !== userId && new Date(m.ts) > since).length;
  };
  // relevante tickets: je eigen + de tickets die jij als medewerker behandelt (enkel open tickets)
  A.mine = (tickets, userId) => tickets.filter(t => A.OPEN(t.status) && (t.user_id === userId || t.medewerker_id === userId));
  A.unreadFor = (tickets, userId) => A.mine(tickets, userId).reduce((n, t) => n + A.unread(t, userId), 0);

  // ---------- boss-overzicht ----------
  // inkoop: open = nog niet uitbetaald (telt mee in kosten en voorraad); na "uitbetaald" begint alles opnieuw vanaf 0
  A.open = inkoop => (inkoop || []).filter(i => !i.uitbetaald_at);
  A.paid = inkoop => (inkoop || []).filter(i => i.uitbetaald_at);
  // per medewerker: geholpen (afgeronde tickets), wat de ruil opbracht en wat hij/zij voor de loods kocht
  A.overzicht = (tickets, inkoop) => {
    const per = new Map();
    const row = (id, naam) => {
      const k = id || 'naam:' + naam;
      if (!per.has(k)) per.set(k, { user_id: id || null, naam, geholpen: 0, wit_geld: 0, zwart_geld: 0, mythisch_loods: 0, amfetamine: 0, kost: 0, kost_zwart: 0 });
      return per.get(k);
    };
    const tot = { geholpen: 0, wit_geld: 0, zwart_geld: 0, mythisch_loods: 0, mythisch_klant: 0, amfetamine: 0, kost: 0, kost_zwart: 0 };
    tickets.filter(t => t.status === 'klaar').forEach(t => {
      const r = row(t.afgerond_door_id || t.medewerker_id, t.afgerond_door_naam || t.medewerker_naam || 'onbekend');
      r.geholpen++; tot.geholpen++;
      ['wit_geld', 'zwart_geld', 'mythisch_loods', 'amfetamine'].forEach(k => { const v = Number(t[k] || 0); r[k] += v; tot[k] += v; });
      tot.mythisch_klant += Number(t.mythisch_klant || 0);
    });
    A.open(inkoop).forEach(i => {
      const r = row(i.user_id, i.user_name), v = Number(i.totaal || 0);
      if (i.zwart) { r.kost_zwart = r2(r.kost_zwart + v); tot.kost_zwart = r2(tot.kost_zwart + v); }
      else { r.kost = r2(r.kost + v); tot.kost = r2(tot.kost + v); }
    });
    return { rows: [...per.values()].sort((a, b) => b.geholpen - a.geholpen || (b.kost + b.kost_zwart) - (a.kost + a.kost_zwart)), tot };
  };
  // voorraad die in de loods gelegd is: totaal per product
  A.voorraad = inkoop => {
    const m = new Map();
    A.open(inkoop).forEach(i => {
      const k = i.product.toLowerCase();
      const r = m.get(k) || { product: i.product, winkel: i.winkel, aantal: 0, totaal: 0 };
      r.aantal += Number(i.aantal || 0); r.totaal = r2(r.totaal + Number(i.totaal || 0));
      m.set(k, r);
    });
    return [...m.values()].sort((a, b) => a.winkel.localeCompare(b.winkel) || a.product.localeCompare(b.product));
  };

  const num = n => Number(n || 0).toLocaleString('nl-BE');
  const eur = n => '€ ' + Number(n || 0).toLocaleString('nl-BE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  A.eur = eur;
  A.plural = (n, label) => n === 1 ? label : label.replace(/poeder$/, 'poeders');

  // eerste bericht van de bot in een nieuw ticket
  A.intro = (t, pos) => {
    const q = t.quote;
    return [
      `Hey ${t.user_name}! Ticket #${String(t.nr).padStart(3, '0')} staat in de wachtrij — je bent nummer ${pos}.`,
      ...(q.label ? ['', `Gekozen: ${q.label}`] : []),
      '', 'Breng dit mee naar de loods:',
      `• ${num(q.amfetamine)} amfetamine`,
      ...(q.coke_bladeren ? [`• ${num(q.coke_bladeren)} coke bladeren`] : []),   // oude tickets hebben dit niet
      ...(q.lidocaine ? [`• ${num(q.lidocaine)} lidocaïne`] : []),
      ...(q.ammoniak ? [`• ${num(q.ammoniak)} ammoniak`] : []),
      `• ${eur(q.wit_geld)} wit geld${q.coke_ingekocht ? ` (incl. ${num(q.coke_ingekocht)} coke bladeren die wij inkopen)` : ''}`,
      ...(q.zwart_geld ? [`• ${eur(q.zwart_geld)} zwart geld`] : []),
      '', `Je krijgt ${num(q.mythisch_klant)} mythische terug.`,
      '', 'Een medewerker neemt zo snel mogelijk contact met je op in dit ticket.'
    ].join('\n');
  };

  App.AMFI = A;
})(window.App);
