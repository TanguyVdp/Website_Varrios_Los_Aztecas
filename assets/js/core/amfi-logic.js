/* ============================================================
 * Amfi loods — pure rekenlogica (geen DOM, geen opslag).
 * Vaste ruil per ticket (sinds 15/12/2026): enkel recept 1 (XN-10) en de klant koopt ALLES zelf in.
 *   - variant App.AMFI.ACTIEF ('r1_alles'); r1_zelf, r1_inkoop en r2 bestaan enkel nog voor oude tickets;
 *   - een aantal amfetamine (App.AMFI.MATEN, sinds 21/12/2026): 22 vanaf Veteraan, 32 vanaf Coördinator, 42 vanaf Strateeg (je rang of lager);
 *   - tickets maken kan enkel binnen de openingsuren (App.AMFI.UREN: maandag en donderdag 12u-21u, Belgische tijd);
 *   - de klant brengt amfetamine + coke bladeren (kan je niet meer kopen) mee, plus alles van zijn boodschappenlijst:
 *     elk product met `per` > 0 in de winkels × het aantal amfetamine (A.boodschappen). Optioneel ook wit/zwart geld.
 * Coke bladeren en geld per aantal staan in settings.recepten.r1_alles (aanpasbaar in Boss menu → Amfi loods),
 * de producten (prijs, aantal per amfetamine, gewicht) in settings.winkels.
 * De klant krijgt aantal − mythisch_loods mythische terug; de loods houdt mythisch_loods (+ eventueel geld). Daarna een cooldown.
 * De database (supabase/update-v2-amfi-zelf-inkopen.sql + update-v2-amfi-rangen-uren.sql) gebruikt dezelfde standaardwaarden en rekening — gelijk houden.
 * Inkoopregistratie (Boss): enkel producten uit winkels met `inkoop: true`.
 * ============================================================ */
(function (App) {
  const A = {};
  const r2 = n => Math.round(n * 100) / 100;

  A.BOT = 'Varrios bot';
  // wat de klant meebrengt naast de amfetamine (alles wat ontbreekt = 0)
  A.VELDEN = ['coke_bladeren', 'coke_ingekocht', 'lidocaine', 'ammoniak', 'wit_geld', 'zwart_geld'];
  A.GEWICHT = { amfetamine: 0.1, coke_bladeren: 0.5 };   // kg per stuk (voor het totale gewicht in de boodschappenlijst)
  A.MATEN = [
    { aantal: 22, minRank: 'veteraan',    label: 'Vanaf Veteraan' },
    { aantal: 32, minRank: 'coordinator', label: 'Vanaf Coördinator' },
    { aantal: 42, minRank: 'strateeg',    label: 'Vanaf Strateeg' }
  ];
  // openingsuren voor nieuwe tickets, voor iedereen behalve de gangpot (0 = zondag … 6 = zaterdag; tot = niet meer inbegrepen)
  // zelfde regel als _amfi_open() in de database — gelijk houden
  A.UREN = { dagen: [1, 4], van: 12, tot: 21, label: 'maandag en donderdag van 12u tot 21u' };
  // opslagkisten in de loods: bij "Ruil gedaan" duidt de medewerker aan waar hij de producten legde (= fn_amfi_set_kisten in de SQL)
  A.KISTEN = Array.from({ length: 12 }, (_, i) => i + 1);
  A.kistenNet = l => { const k = [...new Set((l || []).map(Number))].filter(n => Number.isInteger(n) && n >= 1 && n <= 12).sort((a, b) => a - b); return k.length && k.length === new Set(l).size ? k : null; };
  const DAG = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const brussel = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
  A.isOpen = (d = Date.now()) => {
    const p = Object.fromEntries(brussel.formatToParts(new Date(d)).map(x => [x.type, x.value]));
    return A.UREN.dagen.includes(DAG[p.weekday]) && Number(p.hour) >= A.UREN.van && Number(p.hour) < A.UREN.tot;
  };
  // eerste moment vanaf `d` waarop de loods open is (d zelf als ze dan open is)
  A.volgendOpen = (d = Date.now()) => {
    let t = new Date(d).getTime();
    if (A.isOpen(t)) return new Date(t);
    t = Math.ceil(t / 3600000) * 3600000;
    while (!A.isOpen(t)) t += 3600000;
    return new Date(t);
  };
  A.RECEPTEN = {
    r1: { label: 'Recept 1', product: 'XN-10', kort: 'Voordeliger bij kloppen', info: 'Verkoopt voor € 18.000 bij kloppen en ongeveer € 22.000 bij NPC.' },
    r2: { label: 'Recept 2', product: '2-XDA', kort: "Voordeliger bij NPC's",   info: 'Verkoopt voor € 28.000 bij kloppen en € 40.000 bij NPC.' }   // enkel nog voor oude tickets
  };
  A.receptNaam = key => { const r = A.RECEPTEN[key]; return r ? `${r.label} (${r.product})` : ''; };
  A.ACTIEF = 'r1_alles';   // de enige variant waarvoor je nog een ticket kan maken
  A.VARIANTEN = {
    r1_alles:  { recept: 'r1', label: 'Alles zelf inkopen',                  kort: 'alles zelf ingekocht' },
    // oude varianten (bestaande tickets blijven leesbaar)
    r1_zelf:   { recept: 'r1', label: 'Coke bladeren zelf aanleveren',      kort: 'coke bladeren zelf' },
    r1_inkoop: { recept: 'r1', label: 'Coke bladeren laten inkopen door ons', kort: 'coke bladeren ingekocht', info: 'Hiervoor wordt € 200 per blad gevraagd (zit al in het wit geld).' },
    r2:        { recept: 'r2', label: 'Recept 2',                            kort: '' }
  };
  A.variantLabel = key => { const v = A.VARIANTEN[key]; return v ? A.receptNaam(v.recept) + (v.kort ? ` · ${v.kort}` : '') : 'Ruil'; };
  // label van een ticket-offerte (de database zet er zelf een zonder productnaam in → hier opnieuw opbouwen)
  A.labelVan = q => q && A.VARIANTEN[q.levering] ? A.variantLabel(q.levering) : (q && q.label) || '';
  A.DEFAULT = {
    ruil: {
      mythisch_loods: 2,       // voor de gangpot (de klant krijgt aantal − dit)
      cooldown_uur: 48         // na het afronden van je ticket
    },
    recepten: {
      r1_alles: {                // coke bladeren brengt de klant zelf mee; wit/zwart geld = wat de loods eventueel vraagt (standaard 0)
        22: { coke_bladeren: 66 },
        32: { coke_bladeren: 96 },
        42: { coke_bladeren: 126 }
      }
    },
    // per = hoeveel de klant er per amfetamine moet kopen (0 = niet op de boodschappenlijst), gewicht = kg per stuk
    winkels: [
      { naam: 'Groothandel', info: null, inkoop: true, producten: [
        { naam: 'Energy drink', prijs: 5,  zwart: false, per: 3, gewicht: 0.15 },
        { naam: 'Zout',         prijs: 5,  zwart: false, per: 5, gewicht: 0.15 },
        { naam: 'Bloem',        prijs: 5,  zwart: false, per: 5, gewicht: 0.15 },
        { naam: 'IJsblokjes',   prijs: 5,  zwart: false, per: 5, gewicht: 0.15 }] },
      { naam: 'Apotheek', info: null, inkoop: true, producten: [
        { naam: 'Lactose',      prijs: 30, zwart: false, per: 5, gewicht: 0.25 },
        { naam: 'Baking soda',  prijs: 25, zwart: false, per: 5, gewicht: 0.25 },
        { naam: 'Mannitol',     prijs: 80, zwart: false, per: 3, gewicht: 0.15 }] },
      { naam: 'Standaard winkel', info: null, inkoop: true, producten: [
        { naam: 'Wasbenzine',   prijs: 45, zwart: false, per: 6, gewicht: 0.5 },
        { naam: 'Koffiefilters', prijs: 10, zwart: false, per: 5, gewicht: 0.025 }] },
      { naam: 'Lidocaïne-locatie', info: 'Postcode 9141 — de NPC aan de achterkant verkoopt het', inkoop: false, producten: [
        { naam: 'Lidocaïne',    prijs: 2500, zwart: true, per: 2, gewicht: 0.1 }] },
      { naam: 'Cayo eiland', info: 'Coke bladeren kan je niet kopen — zelf aanleveren', inkoop: false, producten: [
        { naam: 'Coke bladeren', prijs: null, zwart: false, per: 0, gewicht: 0.5 }] }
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
  // aantal per amfetamine en gewicht van de standaardproducten (voor instellingen van vóór de boodschappenlijst)
  // namen vergelijken zonder hoofdletters en accenten ("Lidocaïne" = "lidocaine")
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const PROD_STD = Object.fromEntries(A.DEFAULT.winkels.flatMap(w => w.producten).map(p => [norm(p.naam), p]));
  const leeg = () => Object.fromEntries(A.VELDEN.map(k => [k, 0]));
  const r1 = n => Math.round(n * 10) / 10;
  const nr0 = v => { v = Number(v); return Number.isFinite(v) ? v : 0; };

  // instellingen aanvullen met de standaardwaarden (oudere instellingen hebben nog geen recepten / inkoop-vinkje)
  A.settings = s => {
    s = s || {};
    const r = s.ruil || {}, rec = s.recepten || {};
    return {
      ...s,
      ruil: { mythisch_loods: r.mythisch_loods ?? A.DEFAULT.ruil.mythisch_loods, cooldown_uur: r.cooldown_uur ?? A.DEFAULT.ruil.cooldown_uur },
      recepten: Object.fromEntries([A.ACTIEF].map(v => [v, Object.fromEntries(A.MATEN.map(m =>
        [m.aantal, { ...leeg(), ...A.DEFAULT.recepten[v][m.aantal], ...((rec[v] || {})[m.aantal] || {}) }]))])),
      winkels: (s.winkels || A.DEFAULT.winkels).map(w => ({ ...w,
        inkoop: w.inkoop === undefined ? INKOOP_STD.includes(String(w.naam || '').trim().toLowerCase()) : !!w.inkoop,
        producten: (w.producten || []).map(p => { const d = PROD_STD[norm(p.naam)] || {};
          return { ...p, per: nr0(p.per ?? d.per), gewicht: nr0(p.gewicht ?? d.gewicht) }; }) }))
    };
  };

  // instellingen uit het Boss menu controleren en opkuisen (gooit 'ONGELDIGE_RUIL' / 'ONGELDIGE_PRIJZEN')
  // recepten = { r1_alles: { 22: { coke_bladeren, … }, … } } (ontbrekende velden = 0)
  A.cleanSettings = ({ ruil, recepten, winkels }) => {
    const int = v => { v = Number(v); if (!Number.isInteger(v) || v < 0) throw new Error('ONGELDIGE_RUIL'); return v; };
    const r = { mythisch_loods: int(ruil && ruil.mythisch_loods), cooldown_uur: int(ruil && ruil.cooldown_uur) };
    const rec = Object.fromEntries([A.ACTIEF].map(v => [v, Object.fromEntries(A.MATEN.map(m => {
      const src = ((recepten || {})[v] || {})[m.aantal] || {};
      return [m.aantal, Object.fromEntries(A.VELDEN.map(k => [k, int(src[k] ?? 0)]))];
    }))]));
    const ws = (winkels || []).map(w => ({ naam: String(w.naam || '').trim().slice(0, 40), info: String(w.info || '').trim().slice(0, 120) || null, inkoop: !!w.inkoop,
      producten: (w.producten || []).map(p => ({ naam: String(p.naam || '').trim().slice(0, 40), prijs: p.prijs === '' || p.prijs == null ? null : Number(p.prijs), zwart: !!p.zwart,
        per: p.per === '' || p.per == null ? 0 : Number(p.per), gewicht: p.gewicht === '' || p.gewicht == null ? 0 : Number(p.gewicht) })) }));
    const bad = p => !p.naam || (p.prijs != null && (!Number.isFinite(p.prijs) || p.prijs < 0))
      || !Number.isInteger(p.per) || p.per < 0 || !Number.isFinite(p.gewicht) || p.gewicht < 0;
    if (ws.some(w => !w.naam || w.producten.some(bad))) throw new Error('ONGELDIGE_PRIJZEN');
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

  // boodschappenlijst voor een aantal amfetamine: per winkel elk product met `per` > 0 (zelfde rekening als _amfi_boodschappen)
  A.boodschappen = (s, aantal) => {
    const winkels = A.settings(s).winkels.map(w => ({ naam: w.naam, info: w.info || null,
      items: w.producten.filter(p => p.naam && p.per > 0).map(p => {
        const n = Math.round(p.per * aantal), prijs = p.prijs == null || p.prijs === '' ? null : Number(p.prijs);
        return { naam: p.naam, aantal: n, prijs, zwart: !!p.zwart, totaal: prijs == null ? null : r2(prijs * n), gewicht: r2(p.gewicht * n) };
      }) })).filter(w => w.items.length);
    const items = winkels.flatMap(w => w.items), som = f => r2(items.filter(f).reduce((t, p) => t + (p.totaal || 0), 0));
    return { winkels, kost_wit: som(p => !p.zwart), kost_zwart: som(p => p.zwart), gewicht: r2(items.reduce((t, p) => t + p.gewicht, 0)) };
  };

  // offerte voor een ticket — bij het aanmaken bevroren in het ticket (in supabase-modus maakt de database ze)
  // aantal = 22 | 32 | 42 (zelfde opbouw als _fn_amfi_create_ticket)
  A.quote = (s, variant = A.ACTIEF, aantal = A.MATEN[0].aantal) => {
    const st = A.settings(s);
    if (!st.recepten[variant]) variant = A.ACTIEF;
    const v = A.VARIANTEN[variant], r = st.recepten[variant][aantal] || leeg();
    const loods = st.ruil.mythisch_loods, b = A.boodschappen(st, aantal);
    return { type: 'ruil', keer: aantal, levering: variant, recept: v.recept, label: A.variantLabel(variant), amfetamine: aantal, ...r,
      winkels: b.winkels, kost_wit: b.kost_wit, kost_zwart: b.kost_zwart,
      gewicht: r1(aantal * A.GEWICHT.amfetamine + r.coke_bladeren * A.GEWICHT.coke_bladeren + b.gewicht),
      mythisch_klant: Math.max(0, aantal - loods), mythisch_loods: loods, cooldown_uur: st.ruil.cooldown_uur };
  };
  // heeft het ticket een boodschappenlijst (alles zelf inkopen)?
  A.heeftLijst = q => !!(q && q.type === 'ruil' && Array.isArray(q.winkels) && q.winkels.length);
  A.kg = n => Number(n || 0).toLocaleString('nl-BE', { maximumFractionDigits: 1 }) + ' kg';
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
    const q = t.quote, lijst = A.heeftLijst(q);
    return [
      `Hey ${t.user_name}! Ticket #${String(t.nr).padStart(3, '0')} staat in de wachtrij — je bent nummer ${pos}.`,
      ...(q.label ? ['', `Gekozen: ${q.label}`] : []),
      '', 'Breng dit mee naar de loods:',
      `• ${num(q.amfetamine)} amfetamine`,
      ...(q.coke_bladeren ? [`• ${num(q.coke_bladeren)} coke bladeren${lijst ? ' (zelf aanleveren — kan je niet kopen)' : ''}`] : []),   // oude tickets hebben dit niet
      ...(q.lidocaine ? [`• ${num(q.lidocaine)} lidocaïne`] : []),
      ...(q.ammoniak ? [`• ${num(q.ammoniak)} ammoniak`] : []),
      ...(q.wit_geld || !lijst ? [`• ${eur(q.wit_geld)} wit geld${q.coke_ingekocht ? ` (incl. ${num(q.coke_ingekocht)} coke bladeren die wij inkopen)` : ''}`] : []),
      ...(q.zwart_geld ? [`• ${eur(q.zwart_geld)} zwart geld`] : []),
      ...(lijst ? ['', 'Koop dit zelf in en breng het ook mee:',
        ...q.winkels.map(w => `• ${w.naam}${w.info ? ` (${w.info})` : ''}: ${w.items.map(p => `${num(p.aantal)} ${p.naam.toLowerCase()}`).join(', ')}`),
        `Kost: ${eur(q.kost_wit)} wit${q.kost_zwart ? ` + ${eur(q.kost_zwart)} zwart` : ''} · ongeveer ${num(Math.round(q.gewicht))} kg in totaal`] : []),
      '', `Je krijgt ${num(q.mythisch_klant)} mythische terug.`,
      '', 'Een medewerker neemt zo snel mogelijk contact met je op in dit ticket.'
    ].join('\n');
  };

  App.AMFI = A;
})(window.App);
