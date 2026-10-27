/* ============================================================
 * Wapen refund — pure logica (geen DOM, geen opslag).
 * Een lid vult het formulier in (clip, items, reden, ID tegenpartij, wanneer) → ticket.
 * Enkel het lid zelf en de refund-medewerkers (vinkje in de Ledenlijst) + de Boss zien een ticket.
 * Werkt zoals de amfi-tickets: wachtrij → een medewerker neemt op → chatten → goedgekeurd / afgekeurd.
 * ============================================================ */
(function (App) {
  const A = {};

  A.BOT = 'Varrios bot';
  A.MAX = { clip: 300, items: 300, reden: 1000, tegenpartij: 40 };
  A.STATUS = {
    wachtrij:    { label: 'In wachtrij',     tone: 'sky',    icon: 'clock' },
    bezig:       { label: 'In behandeling',  tone: 'warn',   icon: 'message' },
    goedgekeurd: { label: 'Refund gegeven',  tone: 'lime',   icon: 'check' },
    afgekeurd:   { label: 'Afgekeurd',       tone: 'danger', icon: 'x' },
    geannuleerd: { label: 'Geannuleerd',     tone: 'muted',  icon: 'x' }
  };
  A.OPEN = s => s === 'wachtrij' || s === 'bezig';
  A.nr = t => '#' + String(t.nr).padStart(3, '0');

  // wie mag alle tickets zien en behandelen: refund-medewerkers en wie het Boss menu heeft
  A.isStaff = u => !!u && (App.hasAccess(u, 'refund') || App.hasAccess(u, 'boss'));
  // wie mag dit ene ticket zien: de aanvrager zelf of een medewerker
  A.canSee = (t, u) => !!u && (t.user_id === u.id || A.isStaff(u));

  A.position = (tickets, t) => {
    const q = tickets.filter(x => x.status === 'wachtrij').sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    return q.findIndex(x => x.id === t.id) + 1;
  };

  // nieuwe berichten (zelfde regel als bij de amfi-tickets)
  A.unread = (t, userId) => {
    const since = new Date((t.read && t.read[userId]) || t.created_at);
    return t.messages.filter(m => m.user_id !== userId && new Date(m.ts) > since).length;
  };
  A.mine = (tickets, userId) => tickets.filter(t => A.OPEN(t.status) && (t.user_id === userId || t.medewerker_id === userId));
  A.unreadFor = (tickets, userId) => A.mine(tickets, userId).reduce((n, t) => n + A.unread(t, userId), 0);

  A.isUrl = s => /^https?:\/\/\S+$/i.test(String(s || '').trim());
  // 'YYYY-MM-DDTHH:mm' (lokale tijd) → "27/10 · 21:30"
  A.wanneer = s => { const d = new Date(s); return isNaN(d) ? String(s || '') : `${d.toLocaleDateString('nl-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })} · ${d.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' })}`; };

  // eerste bericht van de bot in een nieuw ticket
  A.intro = (t, pos) => [
    `Hey ${t.user_name}! Refund-ticket ${A.nr(t)} staat in de wachtrij — je bent nummer ${pos}.`,
    '',
    `Wat: ${t.items}`,
    ...(t.tegenpartij ? [`Tegenpartij: ID ${t.tegenpartij}`] : []),
    `Wanneer: ${A.wanneer(t.wanneer)}`,
    '',
    'Een refund-medewerker bekijkt je clip en neemt zo snel mogelijk contact met je op in dit ticket.',
    'Enkel jij en de medewerkers kunnen dit ticket zien.'
  ].join('\n');

  App.REFUND = A;
})(window.App);
