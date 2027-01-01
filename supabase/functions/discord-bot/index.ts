// ============================================================
// Varrios portaal — Discord-bot voor de agenda (periodiek)
//
// Draait mee in .github/workflows/discord-notify.yml (elke ~2 min via cron-job.org).
//  1. Nieuwe activiteit in de agenda → bericht in het agenda-kanaal met knoppen
//     (✅ Aanwezig / 🤔 Misschien / ❌ Afwezig + link naar de site).
//  2. Houdt dat bericht bij: wie wat geantwoord heeft (ook antwoorden via de site).
//  3. Herinneringen als tag in het agenda-kanaal (geen DM's meer):
//     - 24u en 5u voor de start: wie nog niet geantwoord heeft (wie die dag als afwezig gemeld staat, wordt overgeslagen);
//       de 5u-tag vervangt de 24u-tag
//     - 2u voor de start: wie "aanwezig" antwoordde ("@bob @mike — Wapenveiling begint over 2 uur")
//     Bijgehouden in agenda_pings: wie intussen antwoordt (of niet meer aanwezig is) gaat eruit zonder opnieuw
//     getagd te worden; activiteit verwijderd → bericht weg. Vereist supabase/update-v2-agenda-tags.sql.
//  4. Activiteit begonnen → knoppen uit; 12u na de start → bericht weg uit het kanaal. Activiteit verwijderd → bericht meteen weg.
//     Berichten staan in volgorde van de datum, de eerstvolgende ONDERAAN; staat er iets verkeerd, dan wordt opnieuw gepost.
//     Onder een tag (24u/5u) staan zelf ook de knoppen Aanwezig/Afwezig, zodat getagde leden daar meteen antwoorden.
//  5. Mededelingen van de Boss → bericht in het mededelingen-kanaal (enkel met het vinkje "Tag in Discord"
//     wordt de rol @Varrios Los Aztecas getagd, via DISCORD_MEDEDELINGEN_ROLE_ID);
//     mededeling gewijzigd → bericht bijgewerkt; verwijderd op de site (uit de lobby) → het bericht BLIJFT in Discord.
//  6. Amfi-tickets → één bericht per ticket in het lead-kanaal (DISCORD_AMFI_CHANNEL_ID), bijgewerkt als de status verandert.
//     Bij een nieuw ticket krijgt een tag wie daarvoor koos (amfi_tags) met de knoppen "Tag mij" / "Geen tag" onderaan dat kanaal.
//     ⏸️ Amfi loods on hold (28/12/2026): geen DISCORD_AMFI_CHANNEL_ID meer → de bot haalt zijn amfi-berichten uit het kanaal.
//  6b. Wapen refund-tickets → zelfde lead-kanaal (DISCORD_REFUND_CHANNEL_ID): één bericht per ticket, bijgewerkt bij een
//     statuswijziging, tag van de refund-medewerkers (vinkje in de Ledenlijst) bij een nieuw ticket; 24u na het afsluiten weg.
//  7. Leden-lijst → één bericht in #leden-lijst met alle leden per rang (uit de Ledenlijst op de site), bijgewerkt bij wijzigingen.
//  8. Afwezigheid → #afwezigheid: knop "Afwezigheid melden", meldingen (ook van de site) met Goedkeuren/Afkeuren voor de Boss,
//     en de rol "Afwezig" zolang iemand afwezig is (zie afwezigheid() onderaan).
//  9. Sollicitaties → elk nieuw ticket in de categorie "Sollicitatie ticket" (Ticket Tool) krijgt de vragenlijst
//     uit .github/assets/sollicitatie.md (zie sollicitaties() onderaan).
// 10. Loods-missies → elke dag om 00u een bericht in het loods-kanaal (handelaar/skylift/terrorbite + base), zie loodsMissies().
// De knoppen zelf worden verwerkt door de Supabase Edge Function supabase/functions/discord-agenda.
//
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, DISCORD_BOT_TOKEN, DISCORD_AGENDA_CHANNEL_ID (+ optioneel SITE_URL,
// DISCORD_MEDEDELINGEN_CHANNEL_ID — zonder dat kanaal worden mededelingen gewoon overgeslagen).
// Ontbreekt er één van de verplichte, dan doet dit script niets (zodat de zakjes-melding gewoon blijft werken).
// buildMessage() is een kopie van die in de Edge Function — hou ze gelijk.
//
// DIRECT: dit bestand draait op twee plaatsen met exact dezelfde code (na een wijziging: kopieer het naar
// supabase/functions/discord-bot/index.ts en deploy die functie opnieuw):
//  - GitHub Actions, elke ~2 min: alles (reserve + wat op tijd loopt: herinneringen, sollicitaties, loods, verhuur);
//  - Supabase Edge Function "discord-bot": de database roept ze meteen op als er iets wijzigt (triggers in
//    supabase/update-v2-discord-direct.sql) en ze voert enkel de onderdelen uit die geraakt zijn.
// Een slot per onderdeel (fn_bot_slot) zorgt dat ze nooit tegelijk hetzelfde posten.
// ============================================================

const DIRECT = typeof Deno !== 'undefined';   // true = Supabase Edge Function, false = GitHub Actions
const ENV = DIRECT ? { ...Deno.env.toObject(), SUPABASE_SERVICE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') } : process.env;
// kanaal- en rol-ID's: GitHub kent ze en zet ze in bot_direct.kanalen; de Edge Function leest ze daar (geen extra secrets nodig)
const KANAAL_KEYS = ['DISCORD_AGENDA_CHANNEL_ID', 'DISCORD_MEDEDELINGEN_CHANNEL_ID', 'DISCORD_MEDEDELINGEN_ROLE_ID', 'DISCORD_AMFI_CHANNEL_ID', 'DISCORD_REFUND_CHANNEL_ID',
  'DISCORD_LEDENLIJST_CHANNEL_ID', 'DISCORD_AFWEZIG_CHANNEL_ID', 'DISCORD_AANWEZIG_ROLE_ID', 'DISCORD_AFWEZIG_ROLE_ID',
  'DISCORD_LOODS_CHANNEL_ID', 'DISCORD_HUUR_CHANNEL_ID', 'DISCORD_HUUR_TAG_ID', 'DISCORD_SOLLI_CATEGORY_ID', 'DISCORD_WEBHOOK_URL', 'SITE_URL'];
let SLEUTEL = null;   // enkel wie deze sleutel meestuurt (= de database) mag de Edge Function oproepen
if (DIRECT) {
  const res = await fetch(`${ENV.SUPABASE_URL}/rest/v1/bot_direct?select=sleutel,kanalen`, { headers: { apikey: ENV.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${ENV.SUPABASE_SERVICE_KEY}` } });
  const [rij] = res.ok ? await res.json() : [];
  if (!rij || !rij.sleutel || !(rij.kanalen || {}).DISCORD_AGENDA_CHANNEL_ID || !ENV.DISCORD_BOT_TOKEN) {
    throw new Error('Nog niet klaar: voer supabase/update-v2-discord-direct.sql uit en wacht tot de bot op GitHub 1x gelopen heeft (die vult de kanalen in).');
  }
  SLEUTEL = rij.sleutel;
  for (const k of KANAAL_KEYS) if (rij.kanalen[k]) ENV[k] = rij.kanalen[k];
}
const { SUPABASE_URL, SUPABASE_SERVICE_KEY, DISCORD_BOT_TOKEN, DISCORD_AGENDA_CHANNEL_ID, DISCORD_MEDEDELINGEN_CHANNEL_ID, DISCORD_AMFI_CHANNEL_ID, DISCORD_REFUND_CHANNEL_ID } = ENV;
const SITE_URL = (ENV.SITE_URL || 'https://tanguyvdp.github.io/Website_Varrios_Los_Aztecas/').replace(/\/?$/, '/');
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !DISCORD_BOT_TOKEN || !DISCORD_AGENDA_CHANNEL_ID) {
  console.log('Agenda-bot nog niet ingesteld (secrets ontbreken) — overgeslagen.');
  process.exit(0);
}
const API = 'https://discord.com/api/v10';
const HOUR = 3600000;

// ---------- Supabase (service role: mag ook agenda_discord en users lezen/schrijven) ----------
const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' };
async function sb(path, opts = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: { ...sbHeaders, Range: '0-9999', ...(opts.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${opts.method || 'GET'} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;   // "return=minimal" geeft een lege body
}
const sbInsert = (table, row) => sb(table, { method: 'POST', body: JSON.stringify(row), headers: { Prefer: 'return=minimal' } });
const sbUpdate = (table, filter, patch) => sb(`${table}?${filter}`, { method: 'PATCH', body: JSON.stringify(patch), headers: { Prefer: 'return=minimal' } });
const sbDelete = (table, filter) => sb(`${table}?${filter}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });

// ---------- Discord ----------
async function discord(path, method = 'GET', body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method, headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 429) { const j = await res.json().catch(() => ({})); await new Promise(r => setTimeout(r, ((j.retry_after || 1) * 1000) + 100)); continue; }
    const text = await res.text();
    if (!res.ok) { const err = new Error(`Discord ${method} ${path}: ${res.status} ${text}`); err.status = res.status; throw err; }
    return text ? JSON.parse(text) : null;
  }
  throw new Error(`Discord ${method} ${path}: te veel verzoeken`);
}

// ---------- agenda-bericht (kopie in supabase/functions/discord-agenda/index.ts) ----------
const RSVP = [
  { id: 'aanwezig', label: 'Aanwezig', emoji: '✅', style: 3 },
  { id: 'misschien', label: 'Misschien', emoji: '🤔', style: 2, old: true },   // geen knop meer; oude antwoorden blijven zichtbaar
  { id: 'afwezig', label: 'Afwezig', emoji: '❌', style: 4 }
];
const TYPES = {
  vergadering: { label: 'Vergadering', emoji: '👥', color: 0x8b7cf6 },
  actie: { label: 'Actie', emoji: '🔥', color: 0xef4444 },
  deal: { label: 'Deal', emoji: '🤝', color: 0x9be15d },
  feest: { label: 'Feest', emoji: '👑', color: 0xf4b41a },
  andere: { label: 'Andere', emoji: '📌', color: 0x22d3ee }
};
const dayLabel = datum => {
  const s = new Date(datum + 'T12:00:00Z').toLocaleDateString('nl-BE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
// één naam per regel, met een bolletje; leeg = streepje
const names = list => (list.length ? list.map(n => `• ${n}`).join('\n') : '—').slice(0, 1024);
// "nog niet geantwoord" verdeeld over 3 kolommen (de 2e en 3e kolom hebben een onzichtbare titel)
const columns = (title, list) => {
  const per = Math.max(1, Math.ceil(list.length / 3));
  return [0, 1, 2].map(i => ({ name: i === 0 ? title : '​', value: names(list.slice(i * per, (i + 1) * per)).replace(/^—$/, i === 0 ? '—' : '​'), inline: true }));
};

// één veld per antwoord ("misschien" enkel als iemand dat vroeger koos), aangevuld tot een volle rij van 3
const rsvpFields = mine => {
  const f = RSVP.map(s => {
    const l = mine.filter(r => r.status === s.id).map(r => r.user_name + (r.reden ? ` *(${r.reden})*` : ''));
    return s.old && !l.length ? null : { name: `${s.emoji} ${s.label} (${l.length})`, value: names(l), inline: true };
  }).filter(Boolean);
  while (f.length % 3) f.push({ name: '​', value: '​', inline: true });
  return f;
};

function buildMessage(ev, rsvps, members, closed = false) {
  const t = TYPES[ev.type] || TYPES.andere;
  const mine = rsvps.filter(r => r.event_id === ev.id);
  const answered = new Set(mine.map(r => r.user_id));
  const open = members.filter(u => !answered.has(u.id)).map(u => u.name);
  const lines = [`🗓️ **${dayLabel(ev.datum)}**${ev.tijd ? ` om **${ev.tijd}**` : ''}`];
  if (ev.plaats) lines.push(`📍 ${ev.plaats}`);
  if (ev.info) lines.push('', ev.info);
  lines.push('', closed ? '🔒 Aanmelden is gesloten.' : 'Ben jij erbij? Klik hieronder — je kan je antwoord altijd nog wijzigen.');
  return {
    embeds: [{
      title: `${t.emoji} ${ev.titel}`,
      url: `${SITE_URL}#/agenda/${ev.id}`,
      description: lines.join('\n'),
      color: t.color,
      fields: [
        ...rsvpFields(mine),
        ...(open.length ? columns(`⏳ Geen antwoord (${open.length})`, open) : [{ name: '⏳ Geen antwoord (0)', value: 'Iedereen heeft geantwoord 🎉' }])
      ],
      footer: { text: `${t.label} · geplaatst door ${ev.door || 'Boss'}` }
    }],
    components: [{
      type: 1,
      components: [
        ...RSVP.filter(s => !s.old).map(s => ({ type: 2, style: s.style, label: s.label, emoji: { name: s.emoji }, custom_id: `rsvp:${ev.id}:${s.id}`, disabled: closed })),
        { type: 2, style: 5, label: 'Open op de site', url: `${SITE_URL}#/agenda/${ev.id}` }
      ]
    }]
  };
}

// wie die dag afwezig gemeld is (niet afgekeurd) en zelf nog niets antwoordde → automatisch "afwezig" (niet opgeslagen;
// een eigen antwoord gaat altijd voor). Kopie in de Edge Function, zelfde regel als App.agendaRsvps op de site — hou ze gelijk.
function metAfwezig(events, rsvps, members, absences) {
  const extra = [];
  for (const ev of events) {
    const answered = new Set(rsvps.filter(r => r.event_id === ev.id).map(r => r.user_id));
    for (const u of members) {
      if (answered.has(u.id)) continue;
      const a = absences.find(x => x.user_id === u.id && x.status !== 'afgekeurd' && x.van <= ev.datum && x.tot >= ev.datum);
      if (!a) continue;
      const r = AFW_REDENEN[a.reden] || AFW_REDENEN.andere;
      const reden = a.reden === 'andere' ? (a.toelichting || 'Andere') : r.label + (a.toelichting ? ` — ${a.toelichting}` : '');
      extra.push({ event_id: ev.id, user_id: u.id, user_name: u.name, status: 'afwezig', reden: `${reden} · afwezigheid gemeld`, auto: true });
    }
  }
  return [...rsvps, ...extra];
}

// wat er in een agenda-bericht kan wijzigen (antwoorden + "geplaatst door") — anders → bericht bijwerken
const msgSig = msg => JSON.stringify([msg.embeds[0].fields, msg.embeds[0].footer]);

// ---------- bestanden uit de repo (sollicitatie-tekst, rang-logo's): op GitHub van schijf, in Supabase van GitHub zelf ----------
const REPO_RAW = 'https://raw.githubusercontent.com/TanguyVdp/Website_Varrios_Los_Aztecas/main/';
async function repoBestand(pad, tekst = true) {   // pad vanaf de root van de repo, bv. '.github/assets/sollicitatie.md'
  if (DIRECT) {
    const res = await fetch(REPO_RAW + pad + `?v=${Date.now()}`, { cache: 'no-store' });   // ?v= → nooit de (5 min) cache van GitHub
    if (!res.ok) throw new Error(`${pad}: ${res.status}`);
    return tekst ? res.text() : new Uint8Array(await res.arrayBuffer());
  }
  const { readFile } = await import('node:fs/promises');
  return readFile(new URL(`../../${pad}`, import.meta.url), tekst ? 'utf8' : undefined);
}
const base64 = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

// ---------- wat de bot al gedaan heeft (tabel bot_gemeld; vroeger bestanden in .github/state/) ----------
// soort = 'zakjes' (loods_log-id's) of 'solli' (ticketkanalen). Geeft { lijst: Map(sleutel → ms) of null als nog leeg, zet(sleutels) }.
// Op GitHub, zolang de tabel nog niet bestaat: het oude bestand; is de tabel er maar nog leeg, dan wordt ze gevuld uit het bestand.
async function staat(soort, bestand, uitBestand, naarBestand) {
  const zetDb = keys => keys.length ? sb('bot_gemeld?on_conflict=soort,sleutel', { method: 'POST', body: JSON.stringify(keys.map(sleutel => ({ soort, sleutel }))),
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' } }) : null;
  const leesBestand = async () => { try { return uitBestand(JSON.parse(await repoBestand(bestand))); } catch { return null; } };
  let rijen;
  try { rijen = await sb(`bot_gemeld?select=sleutel,at&soort=eq.${soort}`); }
  catch (e) {
    if (DIRECT) throw e;
    let lijst = await leesBestand();   // SQL nog niet uitgevoerd: zoals vroeger
    const { writeFile } = await import('node:fs/promises');
    return { lijst, zet: async keys => { lijst = lijst || new Map(); keys.forEach(k => lijst.set(k, Date.now())); await writeFile(new URL(`../../${bestand}`, import.meta.url), naarBestand(lijst)); } };
  }
  let lijst = new Map(rijen.map(r => [r.sleutel, Date.parse(r.at)]));
  if (!lijst.size && !DIRECT) {
    const uit = await leesBestand();
    if (uit && uit.size) { await zetDb([...uit.keys()]); lijst = uit; console.log(`${soort}: ${uit.size} gemelde overgezet naar de database.`); }
  }
  return { lijst: lijst.size ? lijst : null, zet: zetDb };
}

// ---------- tijd: altijd Belgische tijd, waar de code ook draait (Supabase staat op UTC) ----------
const dkey = d => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Brussels' });
const tzVerschil = ms => Date.parse(new Date(ms).toLocaleString('sv-SE', { timeZone: 'Europe/Brussels' }).replace(' ', 'T') + 'Z') - Math.floor(ms / 1000) * 1000;
const belgisch = tekst => { const utc = Date.parse(tekst + 'Z'); return new Date(utc - tzVerschil(utc - tzVerschil(utc))); };
// zonder uur rekenen we met 12u00
const startOf = ev => belgisch(`${ev.datum}T${ev.tijd || '12:00'}:00`);

// herinneringen: [kolom in agenda_discord, uren voor de start, wie getagd wordt]
const REMINDERS = [['reminded_24', 24, 'open'], ['reminded_5', 5, 'open'], ['reminded_2', 2, 'aanwezig']];

// wie getagd wordt bij een herinnering: 'open' = nog niet geantwoord (en die dag niet afwezig gemeld),
// 'aanwezig' = antwoordde "aanwezig"
function remindTargets(ev, kind, rsvps, members, absences) {
  const mine = rsvps.filter(r => r.event_id === ev.id);
  if (kind === 'aanwezig') {
    const yes = new Set(mine.filter(r => r.status === 'aanwezig').map(r => r.user_id));
    return members.filter(u => yes.has(u.id));
  }
  const answered = new Set(mine.map(r => r.user_id));
  const absent = new Set(absences.filter(a => a.van <= ev.datum && a.tot >= ev.datum).map(a => a.user_id));
  return members.filter(u => !answered.has(u.id) && !absent.has(u.id));
}

// tag in het agenda-kanaal; wie (nog) geen Discord-ID heeft, staat er met naam
const tags = list => list.map(u => u.discord_id ? `<@${u.discord_id}>` : `**${u.name || '?'}**`).join(' ');
const overText = hours => hours === 24 ? 'morgen' : `over ${hours} uur`;
const pingText = (ev, kind, hours, list) => kind === 'aanwezig'
  ? `🔔 ${tags(list)} — **${ev.titel}** begint ${overText(hours)}${ev.tijd ? ` (om ${ev.tijd})` : ''}. Tot straks!`
  : `⏰ ${tags(list)} — **${ev.titel}** begint ${overText(hours)}${ev.tijd ? ` (om ${ev.tijd})` : ''} en ${list.length === 1 ? 'je hebt' : 'jullie hebben'} nog niet geantwoord. Antwoord hieronder 👇`;
// knoppen onder de tag: wie getagd wordt, antwoordt meteen daar (zelfde custom_id als het agenda-bericht → Edge Function)
const pingButtons = (ev, kind) => [{
  type: 1,
  components: [
    ...(kind === 'open' ? RSVP.filter(s => !s.old).map(s => ({ type: 2, style: s.style, label: s.label, emoji: { name: s.emoji }, custom_id: `rsvp:${ev.id}:${s.id}` })) : []),
    { type: 2, style: 5, label: 'Open op de site', url: `${SITE_URL}#/agenda/${ev.id}` }
  ]
}];

async function remind(ev, kind, hours, rsvps, members, absences) {
  const list = remindTargets(ev, kind, rsvps, members, absences);
  if (!list.length) { console.log(`  niemand te taggen (${kind})`); return; }
  const sent = await discord(`/channels/${DISCORD_AGENDA_CHANNEL_ID}/messages`, 'POST', {
    content: pingText(ev, kind, hours, list),
    components: pingButtons(ev, kind),
    allowed_mentions: { users: list.map(u => u.discord_id).filter(Boolean) }
  });
  console.log(`  getagd (${kind}, ${hours}u): ${list.map(u => u.name).join(', ')}`);
  // onthouden, zodat de bot het bericht kan inkorten/weghalen (tabel agenda_pings)
  try {
    await sbInsert('agenda_pings', { message_id: sent.id, channel_id: DISCORD_AGENDA_CHANNEL_ID, event_id: ev.id, hours, kind,
      users: list.map(u => ({ id: u.id, name: u.name, discord_id: u.discord_id || null })) });
  } catch (e) { console.log(`  agenda_pings bijhouden lukte niet: ${e.message}`); }
}

// bestaan de kolommen van supabase/update-v2-agenda-tags.sql al? Zo niet: geen herinneringen (ook geen DM's)
async function remindersReady() {
  try {
    await sb('agenda_discord?select=reminded_5&limit=1');
    await sb('agenda_pings?select=kind&limit=1');
    return true;
  } catch (e) {
    console.log('Herinneringen overgeslagen: voer eerst supabase/update-v2-agenda-tags.sql uit in Supabase.');
    return false;
  }
}

// tags opruimen (zonder opnieuw te taggen):
//  - 'open': wie intussen antwoordde gaat eruit; iedereen geantwoord, activiteit begonnen of een nieuwere tag (5u na 24u) → bericht weg
//  - 'aanwezig': wie niet meer "aanwezig" staat gaat eruit; niemand meer over of 12u na de start → bericht weg
//  - activiteit verwijderd → altijd weg
async function cleanPings(rsvps, now) {
  let pings;
  try { pings = await sb('agenda_pings?select=*'); } catch (e) { return; }   // tabel bestaat nog niet
  if (!pings.length) return;
  const evs = await sb(`events?select=id,titel,datum,tijd&id=in.(${[...new Set(pings.map(p => p.event_id))].join(',')})`);
  const evById = new Map(evs.map(e => [e.id, e]));
  for (const p of pings) {
    const ev = evById.get(p.event_id);
    const kind = p.kind || 'open';
    const mine = rsvps.filter(r => r.event_id === p.event_id);
    const left = (p.users || []).filter(u => kind === 'aanwezig'
      ? mine.some(r => r.user_id === u.id && r.status === 'aanwezig')
      : !mine.some(r => r.user_id === u.id));
    const over = ev && (kind === 'aanwezig' ? now - startOf(ev) >= 12 * HOUR : now >= startOf(ev));
    const replaced = kind === 'open' && pings.some(q => q.event_id === p.event_id && (q.kind || 'open') === 'open' && BigInt(q.message_id) > BigInt(p.message_id));
    try {
      if (!ev || over || replaced || !left.length) {
        try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); }
        catch (e) { if (e.status !== 404) throw e; }
        await sbDelete('agenda_pings', `message_id=eq.${p.message_id}`);
        console.log(`Vermelding weggehaald: ${ev ? ev.titel : p.event_id}`);
      } else if (left.length < (p.users || []).length) {
        await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'PATCH', {
          content: pingText(ev, kind, p.hours, left), components: pingButtons(ev, kind), allowed_mentions: { parse: [] }
        });
        await sbUpdate('agenda_pings', `message_id=eq.${p.message_id}`, { users: left });
        console.log(`Vermelding ingekort (${left.length} over): ${ev.titel}`);
      }
    } catch (e) { console.log(`Vermelding ${p.message_id}: ${e.message}`); }
  }
}

async function main() {
  const now = new Date();
  const yesterday = dkey(new Date(now.getTime() - 24 * HOUR));
  const [events, antwoorden, users, absences, posts] = await Promise.all([
    sb(`events?select=*&datum=gte.${yesterday}&order=datum.asc`),
    sb('event_rsvps?select=*'),
    // alle profielen (behalve gangpot), ook wie nog nooit ingelogd heeft — zelfde lijst als in de Edge Function
    sb('users?select=*&order=sort_order.asc'),
    sb('absences?select=user_id,van,tot,reden,toelichting,status&status=neq.afgekeurd'),
    sb('agenda_discord?select=*')
  ]);
  const members = users.filter(u => u.name.trim().toLowerCase() !== 'gangpot' && !u.huurder);   // huurders van de wiet loods zijn geen leden
  // + automatisch afwezig voor wie die dag afwezigheid meldde en nog niet antwoordde (telt ook als "geantwoord" voor de tags)
  const rsvps = metAfwezig(events, antwoorden, members, absences);
  const canRemind = await remindersReady();
  const byEvent = new Map(posts.map(p => [p.event_id, p]));
  const eventIds = new Set(events.map(e => e.id));

  // verwijderde activiteiten → bericht meteen weg uit het kanaal (de tags ruimt cleanPings op)
  for (const p of posts) {
    if (eventIds.has(p.event_id) || p.closed) continue;
    const still = await sb(`events?select=id&id=eq.${p.event_id}`);
    if (still.length) continue;   // bestaat nog, maar is ouder dan gisteren
    try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); }
    catch (e) { if (e.status !== 404) { console.log(`Bericht van verwijderde activiteit ${p.message_id}: ${e.message}`); continue; } }
    await sbDelete('agenda_discord', `event_id=eq.${p.event_id}`);
    console.log(`Verwijderde activiteit — bericht weg: ${p.event_id}`);
  }

  // afgelopen activiteit: 12u na de start het bericht uit het kanaal halen (op de site blijft ze in de kalender staan)
  const oldPosts = posts.filter(p => p.closed);
  if (oldPosts.length) {
    const evs = await sb(`events?select=id,datum,tijd&id=in.(${oldPosts.map(p => p.event_id).join(',')})`);
    const evById = new Map(evs.map(e => [e.id, e]));
    for (const p of oldPosts) {
      const ev = evById.get(p.event_id);
      if (ev && now - startOf(ev) < 12 * HOUR) continue;
      try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); }
      catch (e) { if (e.status !== 404) { console.log(`Afgelopen bericht verwijderen: ${e.message}`); continue; } }
      await sbDelete('agenda_discord', `event_id=eq.${p.event_id}`);
      console.log(`Afgelopen, uit het kanaal gehaald: ${p.event_id}`);
    }
  }

  for (const ev of events) {
    const start = startOf(ev);
    let post = byEvent.get(ev.id);
    const closed = now >= start;

    // nieuw → posten (enkel als het nog niet begonnen is)
    if (!post) {
      if (closed) continue;
      const msg = buildMessage(ev, rsvps, members);
      const sent = await discord(`/channels/${DISCORD_AGENDA_CHANNEL_ID}/messages`, 'POST', { content: '📅 **Nieuwe activiteit in de agenda!**', ...msg });
      const left = start - now;
      post = { event_id: ev.id, channel_id: DISCORD_AGENDA_CHANNEL_ID, message_id: sent.id, counts: msgSig(msg), closed: false };
      // net geplaatst: geen herinnering voor een moment dat al voorbij is
      if (canRemind) for (const [key, hours] of REMINDERS) post[key] = left < hours * HOUR;
      await sbInsert('agenda_discord', post);
      console.log(`Gepost: ${ev.titel} (${ev.datum})`);
      continue;
    }
    if (post.closed) continue;

    // begonnen → knoppen uit
    if (closed) {
      try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'PATCH', buildMessage(ev, rsvps, members, true)); }
      catch (e) { console.log(`Sluiten ${ev.titel}: ${e.message}`); }
      await sbUpdate('agenda_discord', `event_id=eq.${ev.id}`, { closed: true });
      console.log(`Gesloten: ${ev.titel}`);
      continue;
    }

    // tellingen bijwerken als er iets veranderd is (bv. antwoord via de site)
    const msg = buildMessage(ev, rsvps, members);
    const counts = msgSig(msg);
    if (counts !== post.counts) {
      try {
        await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'PATCH', msg);
        await sbUpdate('agenda_discord', `event_id=eq.${ev.id}`, { counts });
        console.log(`Bijgewerkt: ${ev.titel}`);
      } catch (e) {
        // bericht verwijderd in Discord → opnieuw posten bij de volgende run
        if (e.status === 404) await sbDelete('agenda_discord', `event_id=eq.${ev.id}`);
        console.log(`Bijwerken ${ev.titel}: ${e.message}`);
      }
    }

    // herinneringen (tags in het agenda-kanaal)
    for (const [key, hours, kind] of canRemind ? REMINDERS : []) {
      if (post[key] || now < start - hours * HOUR) continue;
      await sbUpdate('agenda_discord', `event_id=eq.${ev.id}`, { [key]: true });   // eerst markeren: nooit dubbel
      post[key] = true;
      // niet sturen als dit moment al voorbij was bij het plaatsen, of als de volgende herinnering van dezelfde soort ook al aan de beurt is
      const nextDue = REMINDERS.some(([, h, k]) => k === kind && h < hours && now >= start - h * HOUR);
      if (nextDue || new Date(post.posted_at).getTime() > start.getTime() - hours * HOUR) continue;
      // werkelijke tijd tot de start (de bot draait om de paar minuten, of stond even stil)
      const left = Math.max(1, Math.round((start - now) / HOUR));
      console.log(`Herinnering ${hours}u (${kind}): ${ev.titel}`);
      await remind(ev, kind, Math.min(hours, left), rsvps, members, absences);
    }
  }

  await reorder(events, rsvps, members, now);
  await cleanPings(rsvps, now);
}

// Volgorde in het kanaal: de EERSTVOLGENDE activiteit staat ONDERAAN (vlak boven het typvak, die zie je meteen),
// de verste bovenaan. Staat er een bericht verkeerd (bv. nieuwe activiteit die later valt dan de rest), dan worden
// de berichten die eronder horen opnieuw gepost (nieuw bericht, oud weg). Antwoorden staan in de database,
// dus er gaat niets verloren; de knoppen werken via event_id. Enkel open (nog niet begonnen) activiteiten.
async function reorder(events, rsvps, members, now) {
  const posts = await sb('agenda_discord?select=*&closed=eq.false');
  const byEvent = new Map(posts.filter(p => p.channel_id === DISCORD_AGENDA_CHANNEL_ID).map(p => [p.event_id, p]));
  const open = events.filter(ev => byEvent.has(ev.id) && now < startOf(ev))
    .sort((a, b) => startOf(b) - startOf(a) || String(b.created_at).localeCompare(String(a.created_at)));
  // langste begin van de lijst dat al in de juiste volgorde staat (bericht-ID's = tijdstip van posten)
  let keep = 0, last = 0n;
  for (const ev of open) { const id = BigInt(byEvent.get(ev.id).message_id); if (id < last) break; last = id; keep++; }
  for (const ev of open.slice(keep)) {
    const post = byEvent.get(ev.id);
    const msg = buildMessage(ev, rsvps, members);
    const sent = await discord(`/channels/${DISCORD_AGENDA_CHANNEL_ID}/messages`, 'POST', msg);
    await sbUpdate('agenda_discord', `event_id=eq.${ev.id}`, { message_id: sent.id, counts: msgSig(msg) });
    try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'DELETE'); }
    catch (e) { if (e.status !== 404) console.log(`Oud bericht ${ev.titel} verwijderen: ${e.message}`); }
    console.log(`Opnieuw geplaatst (volgorde): ${ev.titel} (${ev.datum})`);
  }
}

// ---------- mededelingen ----------
const SOORT = {
  info:       { label: 'Mededeling',           emoji: '📢', color: 0x22d3ee },
  belangrijk: { label: 'Belangrijke mededeling', emoji: '⚠️', color: 0xf0b24e },
  dringend:   { label: 'Dringende mededeling',  emoji: '🚨', color: 0xef4444 }
};
const ROLE_ID = String(ENV.DISCORD_MEDEDELINGEN_ROLE_ID || '').trim();
// Components V2: [tag] + kader (kleur van de soort) met banner per soort (assets/img/discord/), titel, tekst,
// lijn, wie/wanneer met de knop naar de lobby ernaast
function noticeComponents(n, s, ping) {
  const unix = Math.floor(new Date(n.created_at).getTime() / 1000);
  const soort = SOORT[n.soort] ? n.soort : 'info';
  const box = {
    type: 17, accent_color: s.color, components: [
      { type: 12, items: [{ media: { url: `${SITE_URL}assets/img/discord/mededeling-${soort}.png` }, description: s.label }] },
      { type: 10, content: `# ${n.titel}` },
      { type: 10, content: n.tekst },
      { type: 14, divider: true, spacing: 2 },
      { type: 9,
        components: [{ type: 10, content: `-# Geplaatst door\n**👤 ${n.door || 'Boss'}**\n-# <t:${unix}:f> · <t:${unix}:R>` }],
        accessory: { type: 2, style: 5, label: 'Open de lobby', emoji: { name: '🏠' }, url: `${SITE_URL}#/lobby` } }
    ]
  };
  return ping ? [{ type: 10, content: `🔔 <@&${ROLE_ID}>` }, box] : [box];
}
// wat er in het bericht staat: wijzigt dit (bv. de ondertekening), dan wordt het Discord-bericht bijgewerkt
const noticeSig = n => JSON.stringify([n.titel, n.tekst, n.soort, n.door, !!n.tag]);

async function notices() {
  if (!DISCORD_MEDEDELINGEN_CHANNEL_ID) { console.log('Geen mededelingen-kanaal ingesteld — overgeslagen.'); return; }
  const [list, posts] = await Promise.all([sb('notices?select=*&order=created_at.asc'), sb('notice_discord?select=*')]);
  const ids = new Set(list.map(n => n.id));
  const posted = new Set(posts.map(p => p.notice_id));
  const byId = new Map(list.map(n => [n.id, n]));
  // kolom notice_discord.sig bestaat pas na supabase/update-v2-mededeling-door.sql
  const hasSig = !posts.length || 'sig' in posts[0];

  // gewijzigd op de site (bv. de ondertekening) → bericht bijwerken. Een mededelingbericht wordt NOOIT verwijderd:
  // lukt bijwerken niet (bv. oude opmaak), dan blijft het oude bericht gewoon staan.
  for (const p of hasSig ? posts : []) {
    const n = byId.get(p.notice_id);
    if (!n || p.sig === noticeSig(n)) continue;
    const s = SOORT[n.soort] || SOORT.info;
    const ping = n.tag === true && /^\d+$/.test(ROLE_ID);
    try {
      await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'PATCH', { flags: 1 << 15, allowed_mentions: { parse: [] }, components: noticeComponents(n, s, ping) });
      console.log(`Mededeling bijgewerkt in Discord: ${n.titel}`);
    } catch (e) { console.log(`Mededeling ${n.titel} niet bij te werken (blijft staan zoals ze is): ${e.message}`); }
    await sbUpdate('notice_discord', `notice_id=eq.${p.notice_id}`, { sig: noticeSig(n) });
  }

  // verwijderd op de site (uit de lobby) → het bericht in Discord blijft staan; enkel de koppeling opruimen
  for (const p of posts) {
    if (ids.has(p.notice_id)) continue;
    await sbDelete('notice_discord', `notice_id=eq.${p.notice_id}`);
    console.log(`Mededeling uit de lobby gehaald, blijft in Discord: ${p.notice_id}`);
  }

  // nieuw → posten (enkel van de laatste 24u, zodat oude mededelingen er niet ineens allemaal in komen)
  const since = Date.now() - 24 * HOUR;
  for (const n of list) {
    if (posted.has(n.id) || new Date(n.created_at).getTime() < since) continue;
    const s = SOORT[n.soort] || SOORT.info;
    // enkel aangevinkt ("Tag in Discord") tagt de rol @Varrios Los Aztecas (DISCORD_MEDEDELINGEN_ROLE_ID); zonder rol-ID: niemand taggen
    const ping = n.tag === true && /^\d+$/.test(ROLE_ID);
    const sent = await discord(`/channels/${DISCORD_MEDEDELINGEN_CHANNEL_ID}/messages`, 'POST', {
      flags: 1 << 15,   // IS_COMPONENTS_V2: kader met kleur + logo i.p.v. een embed (geen content/embeds toegelaten)
      allowed_mentions: { parse: [], roles: ping ? [ROLE_ID] : [] },
      components: noticeComponents(n, s, ping)
    });
    await sbInsert('notice_discord', { notice_id: n.id, channel_id: DISCORD_MEDEDELINGEN_CHANNEL_ID, message_id: sent.id, ...(hasSig ? { sig: noticeSig(n) } : {}) });
    console.log(`Mededeling gepost: ${n.titel}${ping ? ' (rol getagd)' : ''}`);
  }
}

// ---------- amfi-tickets: melding in het lead-kanaal ----------
// Eén bericht per ticket, dat wordt bijgewerkt als de status verandert. Bijgehouden in amfi_discord.
const AMFI_STATUS = {
  wachtrij:    { label: 'In wachtrij',    emoji: '🕓', color: 0x38bdf8 },
  bezig:       { label: 'In behandeling', emoji: '🛠️', color: 0xf0b24e },
  klaar:       { label: 'Afgerond',       emoji: '✅', color: 0x9be15d },
  geannuleerd: { label: 'Geannuleerd',    emoji: '❌', color: 0x6b7280 }
};
// recept + product (= App.AMFI.variantLabel op de site — gelijk houden)
const AMFI_RECEPT = { r1_alles: 'Recept 1 (XN-10) · alles zelf ingekocht', r1_zelf: 'Recept 1 (XN-10) · coke bladeren zelf', r1_inkoop: 'Recept 1 (XN-10) · coke bladeren ingekocht', r2: 'Recept 2 (2-XDA)' };
function amfiMessage(t) {
  const s = AMFI_STATUS[t.status] || AMFI_STATUS.wachtrij;
  const aantal = (t.quote && t.quote.amfetamine) || t.keer;
  const recept = t.quote && (AMFI_RECEPT[t.quote.levering] || t.quote.label);
  const door = t.status === 'bezig' ? t.medewerker_naam : t.status === 'klaar' ? (t.afgerond_door_naam || t.medewerker_naam) : null;
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `Amfi ticket - ${t.user_name} #${t.nr}`,
      url: `${SITE_URL}#/amfi/${t.id}`,
      // afgerond: in welke kist(en) de medewerker de producten legde (amfi_tickets.kisten, update-v2-amfi-kisten.sql)
      description: `**${t.user_name}** heeft een ticket aangemaakt om **${aantal} amfetamine** om te zetten${recept ? ` — ${recept}` : ''}.\n\n**Status:** ${s.emoji} ${s.label}${door ? ` — ${door}` : ''}` +
        (t.status === 'klaar' && Array.isArray(t.kisten) && t.kisten.length ? `\n📦 **Gelegd in kist${t.kisten.length > 1 ? 'en' : ''} ${t.kisten.join(', ')}**` : ''),
      color: s.color
    }]
  };
}

// bericht met de knoppen "Tag mij" / "Geen tag"; ids = Discord-ID's van wie getagd wordt.
// Kopie van amfiPanel() in de Edge Function (die de knoppen amfi:aan / amfi:uit verwerkt) — hou ze gelijk.
function amfiPanel(ids) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: '🔔 Tag bij nieuwe amfi-tickets',
      description: `Wil je een tag krijgen als iemand een ticket maakt? Kies hieronder, je kan het altijd wijzigen.\n\n**Krijgt een tag:** ${ids.length ? ids.map(id => `<@${id}>`).join(' ') : 'nog niemand'}`,
      color: 0x38bdf8,
      footer: { text: 'Tickets kunnen op maandag en donderdag van 12u tot 21u' }
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: 'Tag mij', emoji: { name: '🔔' }, custom_id: 'amfi:aan' },
      { type: 2, style: 2, label: 'Geen tag', emoji: { name: '🔕' }, custom_id: 'amfi:uit' }
    ] }]
  };
}

// de knoppen staan BOVEN alle ticket-berichten en blijven daar: enkel bijgewerkt als de lijst verandert.
// Staat er toch een ticket boven (of is het bericht weg), dan knoppen opnieuw posten en die tickets eronder opnieuw (zonder tag).
// Het bericht-ID staat in amfi_tags_panel, dus de bot heeft geen "Berichtgeschiedenis lezen" nodig.
const vroeger = (a, b) => BigInt(a) < BigInt(b);   // Discord-ID's lopen op in de tijd
async function amfiPanelBijwerken(ids, ticketById) {
  const msg = amfiPanel(ids), sig = msg.embeds[0].description, ch = DISCORD_AMFI_CHANNEL_ID;
  const [oud] = await sb('amfi_tags_panel?select=*');
  const levend = (await sb('amfi_discord?select=*')).filter(p => p.channel_id === ch && p.sig !== AMFI_WEG && ticketById.has(p.ticket_id));
  let bestaat = true;   // nog in Discord? (zonder leesrecht weten we het niet → aannemen van wel)
  if (oud) { try { await discord(`/channels/${oud.channel_id}/messages/${oud.message_id}`); } catch (e) { if (e.status === 404) bestaat = false; } }
  if (oud && bestaat && oud.channel_id === ch && !levend.some(p => vroeger(p.message_id, oud.message_id))) {
    if (oud.sig === sig) return;
    try {
      await discord(`/channels/${ch}/messages/${oud.message_id}`, 'PATCH', msg);
      await sbUpdate('amfi_tags_panel', 'id=eq.true', { sig });
      return;
    } catch (e) { if (e.status !== 404) throw e; }   // verwijderd in Discord → opnieuw posten
  }
  const sent = await discord(`/channels/${ch}/messages`, 'POST', msg);
  const rij = { channel_id: ch, message_id: sent.id, sig };
  if (oud) await sbUpdate('amfi_tags_panel', 'id=eq.true', rij); else await sbInsert('amfi_tags_panel', rij);
  if (oud) { try { await discord(`/channels/${oud.channel_id}/messages/${oud.message_id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; } }
  console.log('Amfi: tag-knoppen bovenaan geplaatst.');
  for (const p of levend.sort((a, b) => (vroeger(a.message_id, b.message_id) ? -1 : 1))) {
    const t = ticketById.get(p.ticket_id), m = amfiMessage(t);
    const nieuw = await discord(`/channels/${ch}/messages`, 'POST', m);
    await sbUpdate('amfi_discord', `ticket_id=eq.${t.id}`, { message_id: nieuw.id, sig: `${m.embeds[0].title}\n${m.embeds[0].description}` });
    try { await discord(`/channels/${ch}/messages/${p.message_id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
    console.log(`Amfi ticket #${t.nr} onder de knoppen gezet.`);
  }
}

// opruimen: een afgerond/geannuleerd ticket gaat uit Discord om middernacht vóór de volgende ticketdag na het aanmaken
// (donderdag gemaakt → zondag 24u, maandag gemaakt → woensdag 24u). In de wachtrij of in behandeling blijft het staan
// tot het afgerond is. AMFI_DAGEN = App.AMFI.UREN.dagen op de site — gelijk houden. Op de site blijft alles bewaard.
const AMFI_DAGEN = [1, 4];
const AMFI_WEG = 'weg';   // sig in amfi_discord: bericht is al verwijderd (niet opnieuw posten)
function amfiOpruimTijd(t) {
  let d = dkey(new Date(t.created_at));
  for (let i = 0; i < 7; i++) {
    d = new Date(Date.parse(`${d}T12:00:00Z`) + 24 * HOUR).toISOString().slice(0, 10);
    if (AMFI_DAGEN.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) break;
  }
  return belgisch(`${d}T00:00:00`);
}
const amfiOpruimen = t => (t.status === 'klaar' || t.status === 'geannuleerd') && Date.now() >= amfiOpruimTijd(t).getTime();
async function amfiWeg(post, wat) {
  try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
  console.log(`Amfi: ${wat} uit Discord gehaald.`);
}

// geen amfi-kanaal meer (Amfi loods on hold): de amfi-berichten en de tag-knoppen die nog in Discord staan, weghalen (1×)
async function amfiAllesWeg() {
  let posts = [], panel = [];
  try { posts = await sb('amfi_discord?select=*'); panel = await sb('amfi_tags_panel?select=*'); } catch (e) { return; }
  for (const p of posts.filter(p => p.sig !== AMFI_WEG)) {
    await amfiWeg(p, 'ticket (amfi on hold)');
    await sbUpdate('amfi_discord', `ticket_id=eq.${p.ticket_id}`, { sig: AMFI_WEG });
  }
  for (const p of panel) {
    try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
    await sbDelete('amfi_tags_panel', 'id=eq.true');
    console.log('Amfi: tag-knoppen uit Discord gehaald (amfi on hold).');
  }
}

async function amfi() {
  if (!DISCORD_AMFI_CHANNEL_ID) { await amfiAllesWeg(); return; }
  let posts;
  try { posts = await sb('amfi_discord?select=*'); }
  catch (e) { console.log('Amfi-meldingen overgeslagen: voer eerst supabase/update-v2-amfi-discord.sql uit in Supabase.'); return; }
  // wie een tag wil bij een nieuw ticket (zonder update-v2-amfi-rangen-uren.sql: geen tags en geen knoppen)
  let tagUsers = null;
  try {
    const wil = new Set((await sb('amfi_tags?select=user_id')).map(r => r.user_id));
    tagUsers = (await sb('users?select=id,discord_id&order=sort_order.asc')).filter(u => wil.has(u.id) && u.discord_id);
  } catch (e) { console.log(`Amfi-tags overgeslagen — voer eerst supabase/update-v2-amfi-rangen-uren.sql uit (${e.message.slice(0, 120)})`); }
  const tickets = await sb('amfi_tickets?select=*&order=created_at.asc');   // * : ook kisten, als die kolom al bestaat
  const byTicket = new Map(posts.map(p => [p.ticket_id, p]));
  const ticketById = new Map(tickets.map(t => [t.id, t]));
  // ticket verwijderd op de site → bericht weg
  for (const p of posts) {
    if (ticketById.has(p.ticket_id)) continue;
    if (p.sig !== AMFI_WEG) await amfiWeg(p, 'verwijderd ticket');
    await sbDelete('amfi_discord', `ticket_id=eq.${p.ticket_id}`);
  }
  const since = Date.now() - 24 * HOUR;
  for (const t of tickets) {
    const msg = amfiMessage(t), sig = `${msg.embeds[0].title}\n${msg.embeds[0].description}`, post = byTicket.get(t.id);
    if (post && post.sig === AMFI_WEG) continue;
    if (amfiOpruimen(t)) {   // tijd om op te ruimen: weghalen (of nooit posten)
      if (post) { await amfiWeg(post, `ticket #${t.nr}`); await sbUpdate('amfi_discord', `ticket_id=eq.${t.id}`, { sig: AMFI_WEG }); }
      continue;
    }
    if (!post) {
      // nieuw → posten (enkel van de laatste 24u, zodat oude tickets er niet ineens allemaal in komen)
      if (new Date(t.created_at).getTime() < since) continue;
      // taggen (niet wie het ticket zelf maakte, en enkel als het nog in de wachtrij staat)
      const ids = t.status === 'wachtrij' ? (tagUsers || []).filter(u => u.id !== t.user_id).map(u => u.discord_id) : [];
      const sent = await discord(`/channels/${DISCORD_AMFI_CHANNEL_ID}/messages`, 'POST',
        ids.length ? { ...msg, content: `🔔 Nieuw amfi-ticket: ${ids.map(id => `<@${id}>`).join(' ')}`, allowed_mentions: { users: ids } } : msg);
      await sbInsert('amfi_discord', { ticket_id: t.id, channel_id: DISCORD_AMFI_CHANNEL_ID, message_id: sent.id, sig });
      console.log(`Amfi ticket gepost: #${t.nr} (${t.status})`);
    } else if (post.sig !== sig) {
      try {
        await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'PATCH', msg);
        await sbUpdate('amfi_discord', `ticket_id=eq.${t.id}`, { sig });
        console.log(`Amfi ticket bijgewerkt: #${t.nr} (${t.status})`);
      } catch (e) {
        // bericht verwijderd in Discord → niet opnieuw proberen
        if (e.status === 404) await sbUpdate('amfi_discord', `ticket_id=eq.${t.id}`, { sig });
        console.log(`Amfi ticket #${t.nr} bijwerken: ${e.message}`);
      }
    }
  }
  if (tagUsers) await amfiPanelBijwerken(tagUsers.map(u => u.discord_id), ticketById);
}

// ---------- wapen refund-tickets: melding in het lead-kanaal ----------
// Eén bericht per ticket (bijgehouden in refund_discord, supabase/update-v2-discord-refund.sql), bijgewerkt als de status
// verandert. Nieuw ticket → tag van de refund-medewerkers (users.access_refund, niet wie het ticket maakte).
// Afgesloten (goedgekeurd/afgekeurd/geannuleerd) → 24u later uit Discord. Op de site blijft alles bewaard.
// Antwoorden en beslissen gebeurt op het portaal (knop "Ticket openen"). Statussen = App.REFUND.STATUS op de site.
const REFUND_STATUS = {
  wachtrij:    { label: 'In wachtrij',    emoji: '🕓', color: 0x38bdf8 },
  bezig:       { label: 'In behandeling', emoji: '🛠️', color: 0xf0b24e },
  goedgekeurd: { label: 'Refund gegeven', emoji: '✅', color: 0x9be15d },
  afgekeurd:   { label: 'Afgekeurd',      emoji: '⛔', color: 0xf0645f },
  geannuleerd: { label: 'Geannuleerd',    emoji: '❌', color: 0x6b7280 }
};
const REFUND_WEG = 'weg';   // sig in refund_discord: bericht is al verwijderd (niet opnieuw posten)
const refundOpen = t => t.status === 'wachtrij' || t.status === 'bezig';
const kort = (tekst, n) => { tekst = String(tekst || '').trim(); return tekst.length > n ? tekst.slice(0, n - 1) + '…' : tekst; };
// 'YYYY-MM-DDTHH:MM' (Belgische tijd, zoals het formulier het geeft) → "27/12/2026 · 21:40"
const refundWanneer = w => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(w || '')); return m ? `${m[3]}/${m[2]}/${m[1]} · ${m[4]}:${m[5]}` : String(w || ''); };
function refundMessage(t) {
  const s = REFUND_STATUS[t.status] || REFUND_STATUS.wachtrij;
  const nr = String(t.nr).padStart(3, '0');
  const url = `${SITE_URL}#/refund/${t.id}`;
  const clip = /^https?:\/\/\S+$/i.test(t.clip || '') ? `[Clip bekijken](${t.clip.replace(/\)/g, '%29')})` : kort(t.clip, 200);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `Wapen refund - ${t.user_name} #${nr}`,
      url,
      description: `**${t.user_name}** vraagt een refund aan voor **${kort(t.items, 300)}**.\n` +
        `🕓 Gebeurd op ${refundWanneer(t.wanneer)} · 🎬 ${clip}\n\n**Uitleg:** ${kort(t.reden, 600)}\n\n` +
        `**Status:** ${s.emoji} ${s.label}${t.medewerker_naam && t.status !== 'wachtrij' ? ` — ${t.medewerker_naam}` : ''}`,
      color: s.color,
      footer: { text: 'Behandelen en antwoorden gebeurt op het portaal' }
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Ticket openen', emoji: { name: '🔫' }, url }] }]
  };
}
const refundSig = m => `${m.embeds[0].title}\n${m.embeds[0].description}`;
async function refundWeg(post, wat) {
  try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
  console.log(`Refund: ${wat} uit Discord gehaald.`);
}

// privébericht (DM) naar het lid als zijn ticket goedgekeurd / afgekeurd is (tabel refund_dm, gevuld door fn_refund_set_status)
const REFUND_DM_MAX = 5;   // pogingen (bv. DM's van de server staan uit bij het lid)
function refundDmMessage(d) {
  const nr = String(d.nr).padStart(3, '0'), ok = d.status === 'goedgekeurd';
  const contact = d.door_discord ? `Vragen? Stuur <@${d.door_discord}> gerust een bericht.` : 'Vragen? Stuur de medewerker gerust een bericht.';
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: ok ? `✅ Je wapen refund-ticket #${nr} is goedgekeurd` : `⛔ Je wapen refund-ticket #${nr} is afgekeurd`,
      description: (ok ? `Je krijgt terug: **${kort(d.tekst, 900)}**` : `Je ticket is afgekeurd hierdoor: **${kort(d.tekst, 900)}**`) +
        (d.items ? `\n\n**Je aanvraag:** ${kort(d.items, 300)}` : '') +
        `\n\nBehandeld door **${kort(d.door || 'een medewerker', 80)}**. ${contact}`,
      color: ok ? 0x9be15d : 0xf0645f,
      footer: { text: 'Varrios Los Aztecas · Wapen refund' }
    }]
  };
}
async function refundDms() {
  let rijen;
  try { rijen = await sb(`refund_dm?select=*&sent_at=is.null&pogingen=lt.${REFUND_DM_MAX}&order=id.asc`); }
  catch (e) { return; }   // supabase/update-v2-refund-dm.sql nog niet uitgevoerd
  for (const d of rijen) {
    if (!d.discord_id) {
      await sbUpdate('refund_dm', `id=eq.${d.id}`, { pogingen: REFUND_DM_MAX, fout: 'geen Discord gekoppeld' });
      console.log(`Refund-DM #${d.nr}: ${d.user_name} heeft geen Discord gekoppeld — overgeslagen.`);
      continue;
    }
    try {
      const kanaal = await discord('/users/@me/channels', 'POST', { recipient_id: d.discord_id });
      await discord(`/channels/${kanaal.id}/messages`, 'POST', refundDmMessage(d));
      await sbUpdate('refund_dm', `id=eq.${d.id}`, { sent_at: new Date().toISOString(), fout: null });
      console.log(`Refund-DM #${d.nr} (${d.status}) gestuurd naar ${d.user_name}.`);
    } catch (e) {
      await sbUpdate('refund_dm', `id=eq.${d.id}`, { pogingen: d.pogingen + 1, fout: kort(e.message, 300) });
      console.log(`Refund-DM #${d.nr} naar ${d.user_name} mislukt: ${e.message}`);
    }
  }
}

async function refund() {
  await refundDms();
  if (!DISCORD_REFUND_CHANNEL_ID) { console.log('Geen refund-kanaal ingesteld — overgeslagen.'); return; }
  let posts;
  try { posts = await sb('refund_discord?select=*'); }
  catch (e) { console.log('Refund-meldingen overgeslagen: voer eerst supabase/update-v2-discord-refund.sql uit in Supabase.'); return; }
  const tickets = await sb('refund_tickets?select=*&order=created_at.asc');
  // refund-medewerkers (vinkje in de Ledenlijst) + de eigenaar (bij hem kan het vinkje niet aan), met een gekoppelde Discord
  const staff = (await sb('users?select=id,discord_id,huurder&or=(access_refund.eq.true,is_owner.eq.true)')).filter(u => u.discord_id && !u.huurder);
  const byTicket = new Map(posts.map(p => [p.ticket_id, p]));
  const ticketById = new Map(tickets.map(t => [t.id, t]));
  for (const p of posts) {   // ticket verwijderd → bericht weg
    if (ticketById.has(p.ticket_id)) continue;
    if (p.sig !== REFUND_WEG) await refundWeg(p, 'verwijderd ticket');
    await sbDelete('refund_discord', `ticket_id=eq.${p.ticket_id}`);
  }
  const since = Date.now() - 24 * HOUR;
  for (const t of tickets) {
    const msg = refundMessage(t), sig = refundSig(msg), post = byTicket.get(t.id);
    if (post && post.sig === REFUND_WEG) continue;
    const oud = !refundOpen(t) && new Date(t.updated_at).getTime() < since;   // 24u afgesloten → opruimen
    if (oud) {
      if (post) { await refundWeg(post, `ticket #${t.nr}`); await sbUpdate('refund_discord', `ticket_id=eq.${t.id}`, { sig: REFUND_WEG }); }
      continue;
    }
    if (!post) {
      if (new Date(t.created_at).getTime() < since && !refundOpen(t)) continue;
      const ids = t.status === 'wachtrij' ? staff.filter(u => u.id !== t.user_id).map(u => u.discord_id) : [];
      const sent = await discord(`/channels/${DISCORD_REFUND_CHANNEL_ID}/messages`, 'POST',
        ids.length ? { ...msg, content: `🔔 Nieuw refund-ticket: ${ids.map(id => `<@${id}>`).join(' ')}`, allowed_mentions: { users: ids } } : msg);
      await sbInsert('refund_discord', { ticket_id: t.id, channel_id: DISCORD_REFUND_CHANNEL_ID, message_id: sent.id, sig });
      console.log(`Refund ticket gepost: #${t.nr} (${t.status})`);
    } else if (post.sig !== sig) {
      try {
        await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'PATCH', msg);
        await sbUpdate('refund_discord', `ticket_id=eq.${t.id}`, { sig });
        console.log(`Refund ticket bijgewerkt: #${t.nr} (${t.status})`);
      } catch (e) {
        if (e.status === 404) await sbUpdate('refund_discord', `ticket_id=eq.${t.id}`, { sig: REFUND_WEG });   // in Discord verwijderd
        console.log(`Refund ticket #${t.nr} bijwerken: ${e.message}`);
      }
    }
  }
}

// ---------- leden-lijst: één bericht met alle leden per rang ----------
// Bron = de Ledenlijst op de site (users.rank, volgorde = sort_order). Kanaal: DISCORD_LEDENLIJST_CHANNEL_ID,
// of anders het kanaal met "leden-lijst" in de naam op dezelfde server als de agenda.
// Het bot-bericht wordt teruggevonden in het kanaal (geen tabel nodig) en enkel aangepast als er iets veranderd is.
// Rang-logo's = emoji's van de bot zelf (application emojis, uit .github/assets/rangen/<id>.png), 1× geüpload.
// ⚠️ Volgorde en ids gelijk houden met App.RANKS in assets/js/config.js.
const RANGEN = [
  ['oprichter', 'Fundador', 'Oprichter'], ['kolonel', 'Coronel', 'Kolonel'], ['generaal', 'General', 'Generaal'],
  ['adviseur', 'Asesor', 'Adviseur'], ['kapitein', 'Capitán', 'Kapitein'], ['strateeg', 'Estratega', 'Strateeg'],
  ['coordinator', 'Coordinador', 'Coördinator'], ['veteraan', 'Veterano', 'Veteraan'], ['broeder', 'Hermano', 'Broeder'],
  ['lid', 'Miembro', 'Lid'], ['koerier', 'Mensajero', 'Koerier']
];
const RANK_MIGRATE = { boss: 'oprichter', underboss: 'kolonel', capo: 'kapitein', veterano: 'veteraan', soldado: 'lid', prospect: 'koerier' };
const MAX_LEDEN = 25;
const naamNet = n => String(n || '?').trim().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

async function rangEmojis() {
  const app = await discord('/applications/@me');
  const have = (await discord(`/applications/${app.id}/emojis`)).items || [];
  const out = {};
  for (const [id] of RANGEN) {
    const name = `vla_${id}`;
    let e = have.find(x => x.name === name);
    if (!e) {
      try {
        const png = await repoBestand(`.github/assets/rangen/${id}.png`, false);
        e = await discord(`/applications/${app.id}/emojis`, 'POST', { name, image: `data:image/png;base64,${base64(png)}` });
        console.log(`Rang-emoji geüpload: ${name}`);
      } catch (err) { console.log(`Rang-emoji ${name}: ${err.message}`); }
    }
    if (e) out[id] = `<:${name}:${e.id}>`;
  }
  return out;
}

// de server (guild) van het agenda-kanaal + al zijn kanalen — 1× per run opgehaald, gedeeld door leden-lijst en afwezigheid
let serverInfo = null;
const server = () => serverInfo || (serverInfo = (async () => {
  const agenda = await discord(`/channels/${DISCORD_AGENDA_CHANNEL_ID}`);
  return { guildId: agenda.guild_id, channels: await discord(`/guilds/${agenda.guild_id}/channels`) };
})());
// kanaalnaam vergelijkbaar maken: sierletters (𝙇𝙚𝙙𝙚𝙣-𝙇𝙞𝙟𝙨𝙩, 𝐀𝐟𝐰𝐞𝐳𝐢𝐠, …) → gewone letters (NFKC)
const kanaalNaam = n => String(n || '').normalize('NFKC');
// kanaal-ID uit een secret, of anders het tekstkanaal waarvan de naam past bij re
async function kanaalOpNaam(envNaam, re) {
  const vast = String(ENV[envNaam] || '').trim();
  if (vast) return vast;
  const c = (await server()).channels.find(ch => ch.type === 0 && re.test(kanaalNaam(ch.name)));
  return c ? c.id : null;
}
const ledenKanaal = () => kanaalOpNaam('DISCORD_LEDENLIJST_CHANNEL_ID', /leden-?lijst/i);

// tot = { user_id: 'YYYY-MM-DD' } voor wie vandaag afwezig is
// stand: 'alles' = onder elke naam aanwezig/afwezig · 'afwezig' = enkel bij wie afwezig is · 'kaal' = zonder (als het te lang wordt)
function ledenTekst(users, emo, tot = {}, stand = 'alles') {
  // alfabetisch binnen elke rang; geen lege regels tussen de blokken (zoals de lijst van Stijn)
  const leden = users.filter(u => String(u.name || '').trim().toLowerCase() !== 'gangpot')
    .map(u => ({ ...u, naam: naamNet(u.name) }))
    .sort((a, b) => a.naam.localeCompare(b.naam, 'nl'));
  const rangVan = u => RANK_MIGRATE[u.rank] || u.rank;
  const regel = u => {
    if (stand === 'kaal') return `- ${u.naam}`;
    const t = tot[u.id];
    if (t) return `${u.naam}\n-# 🔴 afwezig tot ${t.slice(8, 10)}/${t.slice(5, 7)}`;
    return stand === 'alles' ? `${u.naam}\n-# 🟢 aanwezig` : u.naam;
  };
  const blokken = RANGEN.map(([id, es, nl]) => {
    const namen = leden.filter(u => rangVan(u) === id).map(regel);
    return [`## ${emo[id] ? emo[id] + ' ' : ''}\\|\\| ${es} - ${nl}`, ...namen].join('\n');
  });
  const zonder = leden.filter(u => !RANGEN.some(([id]) => id === rangVan(u)));
  if (zonder.length) blokken.push(['## Nog geen rang', ...zonder.map(regel)].join('\n'));
  const nAfw = leden.filter(u => tot[u.id]).length;
  return `${blokken.join('\n')}\n\n-# Leden totaal: ${leden.length}/${MAX_LEDEN}${nAfw ? ` · ${nAfw} afwezig` : ''} · wordt automatisch bijgewerkt vanuit de website`;
}

async function ledenlijst() {
  try { await ledenlijstBijwerken(); }
  catch (e) {
    if (e.status === 403) { console.log('Leden-lijst: de bot mag niet lezen/sturen in het leden-lijst-kanaal — geef hem daar toegang.'); return; }
    throw e;
  }
}
async function ledenlijstBijwerken() {
  const kanaal = await ledenKanaal();
  if (!kanaal) { console.log('Geen leden-lijst-kanaal gevonden — overgeslagen.'); return; }
  const [users, emo, ik, berichten, absences] = await Promise.all([
    sb('users?select=*&order=sort_order.asc').then(l => l.filter(u => !u.huurder)),   // zonder huurders van de wiet loods
    rangEmojis(),
    discord('/users/@me'),
    discord(`/channels/${kanaal}/messages?limit=50`),
    sb('absences?select=user_id,van,tot,status&status=neq.afgekeurd').catch(() => [])
  ]);
  // wie is vandaag afwezig, en tot wanneer (bij aansluitende meldingen: de laatste einddatum)
  const vandaag = dkey(new Date()), tot = {};
  for (const a of absences) if (a.van <= vandaag && a.tot >= vandaag && (!tot[a.user_id] || a.tot > tot[a.user_id])) tot[a.user_id] = a.tot;
  let content = ledenTekst(users, emo, tot, 'alles');
  if (content.length > 2000) content = ledenTekst(users, emo, tot, 'afwezig');
  if (content.length > 2000) content = ledenTekst(users, emo, tot, 'kaal');
  if (content.length > 2000) { console.log(`Leden-lijst te lang (${content.length} tekens) — overgeslagen.`); return; }
  const msg = { content, allowed_mentions: { parse: [] } };
  const mijn = berichten.find(m => m.author && m.author.id === ik.id);
  if (!mijn) {
    await discord(`/channels/${kanaal}/messages`, 'POST', msg);
    console.log('Leden-lijst gepost.');
  } else if (mijn.content !== content) {
    await discord(`/channels/${kanaal}/messages/${mijn.id}`, 'PATCH', msg);
    console.log('Leden-lijst bijgewerkt.');
  }
}

// ---------- afwezigheid: #afwezigheid + rol "Afwezig" ----------
// 1. In het kanaal staat één bericht met de knop "Afwezigheid melden" (afw:open → Edge Function:
//    reden kiezen → venster van/tot → fn_add_absence → melding in het kanaal). Staat altijd onderaan (anders opnieuw gepost).
//    De meldingen erboven: langst weg bovenaan, eerst terug onderaan (afwVolgorde).
// 2. Meldingen van de site (laatste 24u) worden ook in het kanaal gezet; status/gegevens gewijzigd → bericht bijgewerkt;
//    melding verwijderd op de site of afwezigheid voorbij (dag na de einddatum) → bericht weg.
//    Bijgehouden in absence_discord (supabase/update-v2-discord-afwezig.sql).
// 3. Rol "Afwezig" (wordt aangemaakt als hij nog niet bestaat): wie vandaag afwezig is (van ≤ vandaag ≤ tot, niet afgekeurd)
//    krijgt hem, anders gaat hij eraf. Bestaat er een rol "Aanwezig", dan krijgt iedereen die NIET afwezig is die rol.
//    Enkel voor profielen met een Discord-ID. De bot heeft "Rollen beheren" nodig en zijn eigen rol moet hoger staan.
// absenceMessage() is een kopie van die in de Edge Function — hou ze gelijk.
const AFW_REDENEN = {
  vakantie: { label: 'Vakantie', emoji: '🏖️' },
  werk: { label: 'Werk / school', emoji: '💼' },
  ziek: { label: 'Ziek', emoji: '🤒' },
  familie: { label: 'Familie', emoji: '❤️' },
  andere: { label: 'Andere', emoji: '✏️' }
};
const AFW_STATUS = {
  aangevraagd: { label: 'Te keuren', emoji: '⏳', color: 0xf0b24e },
  goedgekeurd: { label: 'Goedgekeurd', emoji: '✅', color: 0x9be15d },
  afgekeurd: { label: 'Afgekeurd', emoji: '❌', color: 0xef4444 }
};
const datumBE = d => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
function absenceMessage(a, discordId) {
  const r = AFW_REDENEN[a.reden] || AFW_REDENEN.andere;
  const s = AFW_STATUS[a.status] || AFW_STATUS.aangevraagd;
  const reden = a.reden === 'andere' ? (a.toelichting || 'Andere') : r.label + (a.toelichting ? ` — ${a.toelichting}` : '');
  const lines = [
    `**Naam:** ${discordId ? `<@${discordId}>` : a.user_name}`,
    `**Begindatum:** ${datumBE(a.van)}`,
    `**Einddatum:** ${datumBE(a.tot)}`,
    `**Reden:** ${r.emoji} ${reden}`,
    '',
    `**Status:** ${s.emoji} ${s.label}${a.status !== 'aangevraagd' && a.beoordeeld_door ? ` — ${a.beoordeeld_door}` : ''}`
  ];
  if (a.reactie) lines.push(`💬 ${a.reactie}`);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{ title: `Afwezigheid — ${a.user_name}`, url: `${SITE_URL}#/afwezig`, description: lines.join('\n'), color: s.color }],
    components: a.status === 'aangevraagd' ? [{
      type: 1,
      components: [
        { type: 2, style: 3, label: 'Goedkeuren', emoji: { name: '✅' }, custom_id: `afw:ok:${a.id}` },
        { type: 2, style: 4, label: 'Afkeuren', emoji: { name: '❌' }, custom_id: `afw:nee:${a.id}` }
      ]
    }] : []
  };
}
const absenceSig = m => JSON.stringify([m.embeds[0].description, m.embeds[0].color, m.components.length]);

const afwPanel = () => ({
  allowed_mentions: { parse: [] },
  embeds: [{
    title: '📝 Afwezig melden',
    description: 'Ben je een tijdje afwezig? Klik op **Afwezigheid melden**, kies een reden en vul in **van wanneer tot wanneer**.\n\n' +
      '• Je melding komt hieronder en op de site; de Boss keurt ze goed.\n' +
      '• Zolang je afwezig bent, heb je de rol **Afwezig** — na de einddatum verdwijnt die vanzelf.\n' +
      '• Plannen veranderd? Verwijder je melding op de site.',
    color: 0xf472b6
  }],
  components: [{
    type: 1,
    components: [
      { type: 2, style: 1, label: 'Afwezigheid melden', emoji: { name: '📝' }, custom_id: 'afw:open' },
      { type: 2, style: 5, label: 'Open op de site', url: `${SITE_URL}#/afwezig` }
    ]
  }]
});
const isPanel = (m, botId) => m.author && m.author.id === botId &&
  (m.components || []).some(row => (row.components || []).some(c => c.custom_id === 'afw:open'));

async function afwezigheid() {
  const [absences, users] = await Promise.all([
    sb('absences?select=*&order=created_at.asc'),
    sb('users?select=*').then(l => l.filter(u => !u.huurder))   // zonder huurders van de wiet loods
  ]);
  const discordVan = new Map(users.map(u => [u.id, u.discord_id || null]));
  const results = await Promise.allSettled([afwKanaal(absences, discordVan), afwRollen(absences, users)]);
  results.forEach(r => { if (r.status === 'rejected') console.log(`Afwezigheid: ${r.reason && r.reason.message}`); });
}

async function afwKanaal(absences, discordVan) {
  const kanaal = await kanaalOpNaam('DISCORD_AFWEZIG_CHANNEL_ID', /afwezig/i);
  if (!kanaal) { console.log('Geen afwezigheid-kanaal gevonden — overgeslagen.'); return; }
  let posts = null;
  try { posts = await sb('absence_discord?select=*'); }
  catch (e) { console.log('Afwezigheid-meldingen overgeslagen: voer eerst supabase/update-v2-discord-afwezig.sql uit in Supabase.'); }

  if (posts) {
    const byId = new Map(posts.map(p => [p.absence_id, p]));
    const bestaat = new Set(absences.map(a => a.id));
    const since = Date.now() - 24 * HOUR;
    const vandaag = dkey(new Date());
    for (const a of absences) {
      const msg = absenceMessage(a, discordVan.get(a.user_id)), sig = absenceSig(msg), post = byId.get(a.id);
      // afwezigheid voorbij (de dag na de einddatum) → bericht weg uit het kanaal (op de site blijft ze staan)
      if (a.tot < vandaag) {
        if (!post) continue;
        try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'DELETE'); }
        catch (e) { if (e.status !== 404) { console.log(`Afgelopen afwezigheid verwijderen: ${e.message}`); continue; } }
        await sbDelete('absence_discord', `absence_id=eq.${a.id}`);
        console.log(`Afwezigheid voorbij — bericht weg: ${a.user_name} (tot ${a.tot})`);
        continue;
      }
      if (!post) {
        if (new Date(a.created_at).getTime() < since) continue;   // enkel nieuwe meldingen (van de site)
        const sent = await discord(`/channels/${kanaal}/messages`, 'POST', msg);
        await sbInsert('absence_discord', { absence_id: a.id, channel_id: kanaal, message_id: sent.id, sig });
        console.log(`Afwezigheid gepost: ${a.user_name} ${a.van} → ${a.tot}`);
      } else if (post.sig !== sig) {
        try { await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, 'PATCH', msg); }
        catch (e) { if (e.status !== 404) throw e; }
        await sbUpdate('absence_discord', `absence_id=eq.${a.id}`, { sig });
        console.log(`Afwezigheid bijgewerkt: ${a.user_name} (${a.status})`);
      }
    }
    // verwijderd op de site → bericht weg
    for (const p of posts.filter(p => !bestaat.has(p.absence_id))) {
      try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); }
      catch (e) { if (e.status !== 404) { console.log(`Afwezigheid-bericht verwijderen: ${e.message}`); continue; } }
      await sbDelete('absence_discord', `absence_id=eq.${p.absence_id}`);
      console.log(`Afwezigheid verwijderd op de site — bericht weg: ${p.absence_id}`);
    }
    await afwVolgorde(absences, discordVan, kanaal);
  }

  // het meld-bericht met de knop staat altijd ONDERAAN: is er iets na gekomen (melding, bericht van een lid), dan opnieuw posten
  const [ik, berichten] = await Promise.all([discord('/users/@me'), discord(`/channels/${kanaal}/messages?limit=100`)]);
  const panels = berichten.filter(m => isPanel(m, ik.id));   // nieuwste eerst
  const onderaan = berichten.length && isPanel(berichten[0], ik.id);
  for (const p of onderaan ? panels.slice(1) : panels) {
    try { await discord(`/channels/${kanaal}/messages/${p.id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
  }
  if (onderaan) return;
  await discord(`/channels/${kanaal}/messages`, 'POST', afwPanel());
  console.log('Afwezigheid: meld-knop (opnieuw) onderaan geplaatst.');
}

// Volgorde van de meldingen in #afwezigheid: wie het LANGST weg is (latere einddatum) bovenaan, wie het eerst terug is
// onderaan (net boven de meld-knop). Discord toont in volgorde van posten, dus wat verkeerd staat wordt opnieuw gepost
// (nieuw bericht, oud weg) — zelfde aanpak als reorder() bij de agenda.
async function afwVolgorde(absences, discordVan, kanaal) {
  const posts = await sb('absence_discord?select=*');
  const byId = new Map(absences.map(a => [a.id, a]));
  const vandaag = dkey(new Date());
  const lijst = posts.map(p => ({ p, a: byId.get(p.absence_id) }))
    .filter(x => x.a && x.a.tot >= vandaag && x.p.channel_id === kanaal)
    .sort((x, y) => y.a.tot.localeCompare(x.a.tot) || y.a.van.localeCompare(x.a.van) || String(x.a.created_at).localeCompare(String(y.a.created_at)));
  // langste begin van de lijst dat al in de juiste volgorde staat (bericht-ID's = tijdstip van posten)
  let keep = 0, last = 0n;
  for (const x of lijst) { const id = BigInt(x.p.message_id); if (id < last) break; last = id; keep++; }
  for (const x of lijst.slice(keep)) {
    const msg = absenceMessage(x.a, discordVan.get(x.a.user_id));
    const sent = await discord(`/channels/${kanaal}/messages`, 'POST', msg);
    await sbUpdate('absence_discord', `absence_id=eq.${x.a.id}`, { message_id: sent.id, sig: absenceSig(msg) });
    try { await discord(`/channels/${kanaal}/messages/${x.p.message_id}`, 'DELETE'); }
    catch (e) { if (e.status !== 404) console.log(`Oud afwezigheid-bericht verwijderen: ${e.message}`); }
    console.log(`Afwezigheid opnieuw geplaatst (volgorde): ${x.a.user_name} tot ${x.a.tot}`);
  }
}

async function afwRollen(absences, users) {
  const { guildId } = await server();
  const rollen = await discord(`/guilds/${guildId}/roles`);
  // op ID (DISCORD_AFWEZIG_ROLE_ID / DISCORD_AANWEZIG_ROLE_ID in de workflow), anders op naam
  const rol = (env, naam) => {
    const id = String(ENV[env] || '').trim();
    return (id && rollen.find(r => r.id === id)) || rollen.find(r => r.name.trim().toLowerCase().includes(naam));
  };
  let afw = rol('DISCORD_AFWEZIG_ROLE_ID', 'afwezig');
  const aanw = rol('DISCORD_AANWEZIG_ROLE_ID', 'aanwezig');
  if (ENV.DISCORD_AANWEZIG_ROLE_ID && !aanw) console.log('Rol "Aanwezig" met dat ID niet gevonden op de server.');
  if (!afw) {
    afw = await discord(`/guilds/${guildId}/roles`, 'POST', { name: 'Afwezig', color: 0x95a5a6, mentionable: false, hoist: false });
    console.log('Rol "Afwezig" aangemaakt.');
  }
  const vandaag = dkey(new Date());
  const nuAfwezig = new Set(absences.filter(a => a.status !== 'afgekeurd' && a.van <= vandaag && a.tot >= vandaag).map(a => a.user_id));
  for (const u of users.filter(x => x.discord_id && String(x.name || '').trim().toLowerCase() !== 'gangpot')) {
    let lid;
    try { lid = await discord(`/guilds/${guildId}/members/${u.discord_id}`); }
    catch (e) { if (e.status === 404) continue; throw e; }   // niet (meer) op de server
    const weg = nuAfwezig.has(u.id);
    const zet = async (rol, aan) => {
      if (!rol || lid.roles.includes(rol.id) === aan) return;
      try {
        await discord(`/guilds/${guildId}/members/${u.discord_id}/roles/${rol.id}`, aan ? 'PUT' : 'DELETE');
        console.log(`Rol ${rol.name} ${aan ? 'gegeven aan' : 'weggehaald bij'} ${u.name}`);
      } catch (e) {
        if (e.status === 403) console.log(`Rol ${rol.name}: de bot mag rollen niet beheren — geef hem "Rollen beheren" en zet zijn rol boven "${rol.name}".`);
        else throw e;
      }
    };
    await zet(afw, weg);
    await zet(aanw, !weg);
  }
}

// ---------- sollicitaties: vragenlijst in elk nieuw Ticket Tool-ticket ----------
// Categorie = DISCORD_SOLLI_CATEGORY_ID of anders de categorie met "sollicitatie ticket" in de naam (niet "Sollicitatie Hold").
// Elk tekstkanaal daarin dat < 48u oud is en nog geen vragenlijst heeft, krijgt de tekst uit .github/assets/sollicitatie.md
// (met een tag van wie het ticket opende). Oudere tickets en tickets waar de vragen al (met de hand) in staan: niets.
const SOLLI_FILE = '.github/assets/sollicitatie.md';
const SOLLI_STATE = '.github/state/sollicitaties.json';
const SOLLI_KLAAR = /wat is (je|uw) leeftijd/i;   // staat dit al in het kanaal, dan zijn de vragen er al
const kanaalTijd = id => Number((BigInt(id) >> 22n) + 1420070400000n);
function stukken(tekst, max = 1900) {   // Discord: max 2000 tekens per bericht → op regels splitsen
  const out = []; let cur = '';
  for (const regel of tekst.split('\n')) {
    if (cur && (cur.length + regel.length + 1) > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${regel}` : regel;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
async function sollicitaties() {
  const { channels } = await server();
  const vast = String(ENV.DISCORD_SOLLI_CATEGORY_ID || '').trim();
  const cat = vast || (channels.find(c => c.type === 4 && /sollicitatie\s*ticket/i.test(kanaalNaam(c.name))) || {}).id;
  if (!cat) { console.log('Sollicitaties: geen categorie "Sollicitatie ticket" gevonden — overgeslagen.'); return; }
  const nieuw = channels.filter(c => c.type === 0 && c.parent_id === cat && Date.now() - kanaalTijd(c.id) < 48 * HOUR);
  // in welke tickets de vragen al staan (tabel bot_gemeld, soort 'solli'): zo wordt er maar 1× gepost, ook als de bot
  // de berichtgeschiedenis van het kanaal niet mag lezen (dan geeft Discord een lege lijst)
  const st = await staat('solli', SOLLI_STATE, o => new Map(Object.entries(o || {})),
    m => JSON.stringify(Object.fromEntries([...m].filter(([, t]) => Date.now() - t < 14 * 24 * HOUR)), null, 2) + '\n');
  if (!st.lijst) {   // eerste keer: alle bestaande tickets als gedaan markeren, niets posten
    await st.zet(['_start', ...nieuw.map(c => c.id)]);   // _start: ook zonder tickets weten we dat het bijhouden loopt
    console.log(`Sollicitaties: bijhouden gestart (${nieuw.length} bestaande tickets overgeslagen).`);
    return;
  }
  const gedaan = Object.fromEntries(st.lijst);
  if (nieuw.every(c => gedaan[c.id])) return;
  let tekst;   // pas ophalen als er echt een nieuw ticket is (de klok kijkt elke 20 s)
  try { tekst = (await repoBestand(SOLLI_FILE)).trim(); } catch { console.log(`Sollicitaties: ${SOLLI_FILE} ontbreekt — overgeslagen.`); return; }
  if (!tekst) return;
  const ik = await discord('/users/@me');
  // {rol:Naam} in de tekst → echte rol-tag (bv. {rol:Ticket Support} → @Ticket Support)
  const rolIds = [];
  if (/\{rol:[^}]+\}/i.test(tekst)) {
    const rollen = await discord(`/guilds/${(await server()).guildId}/roles`);
    tekst = tekst.replace(/\{rol:([^}]+)\}/gi, (m, naam) => {
      const r = rollen.find(x => x.name.trim().toLowerCase() === naam.trim().toLowerCase());
      if (!r) return `@${naam.trim()}`;
      rolIds.push(r.id);
      return `<@&${r.id}>`;
    });
  }
  for (const ch of nieuw) {
    let berichten;
    try { berichten = await discord(`/channels/${ch.id}/messages?limit=50`); }
    catch (e) {
      if (e.status === 403) { console.log(`Sollicitaties: geen toegang tot #${ch.name} — geef de bot "Kanaal bekijken", "Berichten versturen" en "Berichtgeschiedenis lezen" in die tickets.`); continue; }
      throw e;
    }
    // dubbele vragenlijsten van de bot opruimen (de oudste blijft staan)
    const van_mij = berichten.filter(m => m.author && m.author.id === ik.id);   // nieuwste eerst
    for (const m of van_mij.slice(0, -stukken(tekst).length)) {
      try { await discord(`/channels/${ch.id}/messages/${m.id}`, 'DELETE'); } catch (e) { if (e.status !== 404) console.log(`Sollicitaties: dubbel bericht verwijderen: ${e.message}`); }
    }
    if (gedaan[ch.id]) continue;
    if (!berichten.length) console.log(`Sollicitaties: kan de berichten in #${ch.name} niet lezen — geef de bot "Berichtgeschiedenis lezen" (anders geen tag van de sollicitant).`);
    if (van_mij.length || berichten.some(m => SOLLI_KLAAR.test(m.content || ''))) { gedaan[ch.id] = Date.now(); await st.zet([ch.id]); continue; }
    // wie het ticket opende: de getagde persoon in het eerste bericht van Ticket Tool
    const eerste = berichten.filter(m => m.author && m.author.bot && m.mentions && m.mentions.length).pop();
    const wie = eerste ? eerste.mentions.find(u => !u.bot) : null;
    const delen = stukken(tekst);
    gedaan[ch.id] = Date.now(); await st.zet([ch.id]);   // eerst bewaren: liever 1× te weinig dan elke run opnieuw
    for (let i = 0; i < delen.length; i++) {
      await discord(`/channels/${ch.id}/messages`, 'POST', {
        content: (i === 0 && wie ? `<@${wie.id}>\n` : '') + delen[i],
        allowed_mentions: { users: wie ? [wie.id] : [], roles: rolIds }
      });
    }
    console.log(`Sollicitaties: vragenlijst gepost in #${ch.name}`);
  }
}

// ---------- loods-missies (los van de site) ----------
// Elke dag (Belgische tijd, kort na 00u) een nieuw bericht in DISCORD_LOODS_CHANNEL_ID met de 3 missies + de base in de loods.
// Het bericht van de vorige dag wordt verwijderd (sinds 26/11/2026; de base blijft gewoon bewaard). Knoppen → Edge Function (fn_loods_missie / fn_loods_reset).
// Vereist supabase/update-v2-discord-loods.sql. loodsMessage() staat ook in de Edge Function — hou ze gelijk.
const LOODS_MISSIES = [
  { id: 'handelaar',  label: 'Loods handelaar',  kort: 'Handelaar',  base: 600, geld: 30000, emoji: '🤝' },
  { id: 'skylift',    label: 'Loods skylift',    kort: 'Skylift',    base: 400, geld: 20000, emoji: '🚁' },
  { id: 'terrorbite', label: 'Loods terrorbite', kort: 'Terrorbite', base: 0,   geld: 25000, emoji: '✈️' },
];
const WEEKDAG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
const nlNum = n => Number(n || 0).toLocaleString('nl-BE');
const euro = n => `€ ${nlNum(n)}`;
const uurBE = iso => new Date(iso).toLocaleTimeString('nl-BE', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit' });
// wie nog geld krijgt: open (niet betaalde) missies van alle dagen, per persoon; wie niets open heeft staat er niet bij
function loodsTeBetalen(rows) {
  const per = new Map();
  for (const r of [...(rows || [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (!r.geld || r.betaald_at) continue;
    const key = r.discord_id || r.door || '?';
    const p = per.get(key) || { key, discord_id: r.discord_id, door: r.door, geld: 0, aantal: {} };
    p.geld += r.geld;
    p.aantal[r.type] = (p.aantal[r.type] || 0) + 1;
    if (r.door) p.door = r.door;   // laatst gekende naam
    per.set(key, p);
  }
  return [...per.values()].sort((a, b) => b.geld - a.geld || String(a.door).localeCompare(String(b.door)));
}
function loodsMessage(datum, missies, base, open = true, geld = []) {
  const dag = WEEKDAG[new Date(`${datum}T12:00:00Z`).getUTCDay()];
  const gedaan = id => missies.find(x => x.type === id);
  const klaar = LOODS_MISSIES.filter(m => gedaan(m.id)).length;
  const regels = LOODS_MISSIES.map((m, n) => {
    const x = gedaan(m.id);
    const status = x ? `✅ gedaan door ${x.discord_id ? `<@${x.discord_id}>` : `**${x.door || '?'}**`} · ${uurBE(x.at)}` : '❌ nog niet gedaan';
    return `${["1️⃣", "2️⃣", "3️⃣"][n] || `${n + 1}.`} **${m.emoji} ${m.label}**${m.base ? ` · +${nlNum(m.base)} base` : ''} · 💰 ${euro(m.geld)}\n${status}`;
  });
  const tb = loodsTeBetalen(geld);
  const geldTekst = tb.length
    ? `💰 **Nog uit te betalen**\n${tb.map(p => `${p.discord_id ? `<@${p.discord_id}>` : `**${p.door || '?'}**`} — **${euro(p.geld)}** · ${LOODS_MISSIES.filter(m => p.aantal[m.id]).map(m => `${m.emoji} ${p.aantal[m.id]}×`).join(' ')}`).join('\n')}\n**Totaal: ${euro(tb.reduce((s, p) => s + p.geld, 0))}**`
    : '💰 **Nog uit te betalen:** niemand';
  return {
    content: '',
    embeds: [{
      title: `📦 Loods missies — ${dag} ${datum.slice(8, 10)}/${datum.slice(5, 7)}`,
      description: `${regels.join('\n\n')}\n\n🧪 **Momenteel in loods: ${nlNum(base)} base**\n\n${geldTekst}`,
      color: !open ? 0x6b7280 : klaar === LOODS_MISSIES.length ? 0x22c55e : 0xf59e0b,
      footer: { text: open ? `${klaar}/${LOODS_MISSIES.length} gedaan · elke missie 1× per dag · om 00u komt een nieuw bericht` : `Dag afgesloten · ${klaar}/${LOODS_MISSIES.length} gedaan` },
    }],
    components: open ? [{
      type: 1, components: [
        ...LOODS_MISSIES.map(m => gedaan(m.id)
          ? { type: 2, style: 3, custom_id: `loods:m:${m.id}:${datum}`, label: `${m.kort} gedaan`, emoji: { name: '✅' }, disabled: true }
          : { type: 2, style: 1, custom_id: `loods:m:${m.id}:${datum}`, label: m.kort, emoji: { name: m.emoji } }),
      ],
    }, {
      type: 1, components: [
        { type: 2, style: 2, custom_id: `loods:aanp:${datum}`, label: 'Gedaan aanpassen', emoji: { name: '✏️' } },
        { type: 2, style: 3, custom_id: `loods:bet:${datum}`, label: 'Uitbetalen', emoji: { name: '💰' } },
        { type: 2, style: 4, custom_id: `loods:reset:${datum}`, label: 'Reset base', emoji: { name: '🗑️' } },
      ],
    }] : [],
    allowed_mentions: { parse: [] },
  };
}
async function loodsMissies() {
  const kanaal = String(ENV.DISCORD_LOODS_CHANNEL_ID || '').trim();
  if (!kanaal) return;
  let posts;
  try { posts = await sb('loods_discord?select=*&order=datum.desc&limit=14'); }
  catch (e) { console.log('Loods-missies overgeslagen: voer eerst supabase/update-v2-discord-loods.sql uit in Supabase.'); return; }
  const vandaag = dkey(new Date());   // TZ = Europe/Brussels (workflow)
  const voorraad = await sb('loods_voorraad?select=base&id=eq.true');
  const base = voorraad && voorraad[0] ? voorraad[0].base : 0;
  // open geld (zonder update-v2-discord-loods-geld.sql bestaan die kolommen niet → leeg)
  let geld = [];
  try { geld = await sb('loods_missies?select=type,discord_id,door,geld,at&betaald_at=is.null&geld=gt.0'); }
  catch (e) { console.log('Loods-missies: geen geld-kolommen — voer supabase/update-v2-discord-loods-geld.sql uit.'); }
  // vorige dagen: bericht uit het kanaal halen (ook de oude, al grijs gemaakte) en de rij opruimen
  for (const p of posts.filter(p => p.datum < vandaag)) {
    try { await discord(`/channels/${p.channel_id}/messages/${p.message_id}`, 'DELETE'); }
    catch (e) { if (e.status !== 404) throw e; }
    await sbDelete('loods_discord', `datum=eq.${p.datum}`);
    console.log(`Loods-missies: bericht van ${p.datum} verwijderd`);
  }
  // bericht van vandaag nakijken: klopt het niet meer (nieuwe versie van de knoppen/tekst), dan bijwerken
  const huidig = posts.find(p => p.datum === vandaag);
  if (huidig) {
    const missies = await sb(`loods_missies?select=*&datum=eq.${vandaag}`);
    const msg = loodsMessage(vandaag, missies, base, true, geld);
    const sig = m => JSON.stringify([
      m.embeds && m.embeds[0] ? [m.embeds[0].description, m.embeds[0].footer && m.embeds[0].footer.text, m.embeds[0].color] : null,
      (m.components || []).map(r => (r.components || []).map(c => `${c.custom_id}|${c.label}|${!!c.disabled}`)),
    ]);
    try {
      const nu = await discord(`/channels/${huidig.channel_id}/messages/${huidig.message_id}`);
      if (sig(nu) !== sig(msg)) {
        await discord(`/channels/${huidig.channel_id}/messages/${huidig.message_id}`, 'PATCH', msg);
        console.log(`Loods-missies: bericht van ${vandaag} bijgewerkt`);
      }
    } catch (e) {
      if (e.status !== 404) throw e;
      // bericht weggehaald in Discord → opnieuw posten
      const sent = await discord(`/channels/${kanaal}/messages`, 'POST', msg);
      await sbUpdate('loods_discord', `datum=eq.${vandaag}`, { channel_id: kanaal, message_id: sent.id });
      console.log(`Loods-missies: bericht van ${vandaag} was weg — opnieuw gepost`);
    }
  }
  // nieuw bericht voor vandaag
  if (!huidig) {
    const missies = await sb(`loods_missies?select=*&datum=eq.${vandaag}`);
    const sent = await discord(`/channels/${kanaal}/messages`, 'POST', loodsMessage(vandaag, missies, base, true, geld));
    await sbInsert('loods_discord', { datum: vandaag, channel_id: kanaal, message_id: sent.id });
    console.log(`Loods-missies: bericht voor ${vandaag} gepost`);
  }
}

// ---------- wiet loods verhuur ----------
// Kanaal DISCORD_HUUR_CHANNEL_ID (standaard 1537836804101775503): onderaan staat altijd één overzicht met wie de wiet loods
// huurt tot wanneer + de knoppen Sleutel geven / Verlengen / Sleutel intrekken (verwerkt door de Edge Function, enkel Lead/Boss).
// Elke run: fn_huur_verlopen() trekt de sleutels in van wie zijn einddatum voorbij is (huurder kan meteen niet meer op de site,
// lid → toegang Wiet loods terug zoals voor de huur) en de bot zet "Huur afgelopen" in het kanaal met een tag van
// DISCORD_HUUR_TAG_ID (standaard 1387964624401338428; rol of persoon, wordt zelf herkend). Tabel wiet_huur
// (supabase/update-v2-wiet-huur.sql). huurPanel() en huurLog() zijn kopieën van die in de Edge Function — hou ze gelijk.
const HUUR_KANAAL = String(ENV.DISCORD_HUUR_CHANNEL_ID || '1537836804101775503').trim();
const HUUR_TAG = String(ENV.DISCORD_HUUR_TAG_ID || '1387964624401338428').trim();
const unix = iso => Math.floor(new Date(iso).getTime() / 1000);
function huurPanel(actief, nu = Date.now()) {
  const lijst = [...actief].sort((a, b) => new Date(a.tot).getTime() - new Date(b.tot).getTime());
  const regels = lijst.map(h => {
    const t = unix(h.tot), bijna = new Date(h.tot).getTime() - nu < 24 * 3600000;
    return `${bijna ? '⚠️' : '🔑'} **${h.naam}** · <@${h.discord_id}>${h.was_lid ? ' · lid' : ''}\n` +
      `-# tot <t:${t}:f> · <t:${t}:R>${h.opmerking ? ` · 📝 ${h.opmerking}` : ''}`;
  });
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: '🔑 Wiet loods verhuur',
      url: `${SITE_URL}#/loods`,
      color: 0x9be15d,
      description: [
        `**Huurt nu de wiet loods (${lijst.length})**`,
        regels.length ? regels.join('\n') : '_Niemand huurt nu de wiet loods._',
        '',
        '**Zo werkt het**',
        '🔑 **Sleutel geven** → kies de persoon, vul de naam op de site en het aantal dagen in (standaard 7).',
        '💻 De huurder logt in op de site met Discord en ziet **enkel de Wiet loods** (geen klanten of andere afdelingen).',
        '⏰ Na de einddatum wordt de sleutel vanzelf ingetrokken en wordt de leiding hier getagd. ⚠️ = loopt af binnen 24u.'
      ].join('\n').slice(0, 4000),
      footer: { text: 'Enkel Lead (of wie het Boss menu heeft) kan deze knoppen gebruiken' }
    }],
    components: [{
      type: 1,
      components: [
        { type: 2, style: 3, label: 'Sleutel geven', emoji: { name: '🔑' }, custom_id: 'huur:nieuw' },
        { type: 2, style: 1, label: 'Verlengen', emoji: { name: '⏩' }, custom_id: 'huur:verleng', disabled: !lijst.length },
        { type: 2, style: 4, label: 'Sleutel intrekken', emoji: { name: '🛑' }, custom_id: 'huur:stop', disabled: !lijst.length },
        { type: 2, style: 5, label: 'Wiet loods', url: `${SITE_URL}#/loods` }
      ]
    }]
  };
}
const isHuurPanel = (m, botId) => m.author && m.author.id === botId &&
  (m.components || []).some(r => (r.components || []).some(c => c.custom_id === 'huur:nieuw'));
// logbericht in het kanaal: start / verleng / stop / af (afgelopen)
function huurLog(soort, h, door) {
  const t = unix(h.tot);
  const S = {
    start: { titel: `🔑 Sleutel gegeven — ${h.naam}`, kleur: 0x9be15d },
    verleng: { titel: `⏩ Huur verlengd — ${h.naam}`, kleur: 0x6fb7ff },
    stop: { titel: `🛑 Sleutel ingetrokken — ${h.naam}`, kleur: 0xef4444 },
    af: { titel: `⏰ Huur afgelopen — ${h.naam}`, kleur: 0xf0b24e }
  };
  const s = S[soort] || S.start;
  const lines = [`**Huurder:** <@${h.discord_id}>${h.was_lid ? ' (lid)' : ''}`];
  if (soort === 'start') {
    lines.push(`**Van:** <t:${unix(h.van)}:f>`, `**Tot:** <t:${t}:f> (<t:${t}:R>)`);
    if (h.opmerking) lines.push(`**Opmerking:** ${h.opmerking}`);
    lines.push('', h.was_lid ? 'Heeft al een profiel: de Wiet loods staat open tot de einddatum.' : `Logt in op ${SITE_URL} met Discord en ziet enkel de Wiet loods.`);
  }
  if (soort === 'verleng') lines.push(`**Nieuwe einddatum:** <t:${t}:f> (<t:${t}:R>)`);
  if (soort === 'stop') lines.push(`**Huur liep tot:** <t:${t}:f>`, '', h.was_lid ? 'Toegang tot de Wiet loods staat terug zoals voor de huur.' : 'Kan niet meer op de site.');
  if (soort === 'af') {
    lines.push(`**Huur:** <t:${unix(h.van)}:d> → <t:${t}:f>`, '',
      h.was_lid ? 'Toegang tot de Wiet loods staat terug zoals voor de huur.' : 'Sleutel ingetrokken: kan niet meer op de site.',
      'Nog zakjes klaar of tegoed? Ophalen namens de huurder kan via **Boss menu → Wiet loods**.');
  }
  return {
    allowed_mentions: { parse: [] },
    embeds: [{ title: s.titel, color: s.kleur, description: lines.join('\n'), ...(door ? { footer: { text: `door ${door}` } } : {}) }]
  };
}
const huurSig = m => JSON.stringify([m.embeds && m.embeds[0] ? m.embeds[0].description : null,
  (m.components || []).map(r => (r.components || []).map(c => `${c.custom_id || c.url}|${!!c.disabled}`))]);

async function wietHuur() {
  if (!HUUR_KANAAL) return;
  try { await sb('rpc/fn_huur_verlopen', { method: 'POST', body: '{}' }); }
  catch (e) { console.log(`Wiet-huur overgeslagen — voer eerst supabase/update-v2-wiet-huur.sql uit (${e.message.slice(0, 120)})`); return; }
  try { await wietHuurKanaal(); }
  catch (e) {
    if (e.status === 403 || e.status === 404) { console.log('Wiet-huur: de bot mag niet lezen/sturen in het verhuur-kanaal — geef hem daar toegang.'); return; }
    throw e;
  }
}
async function wietHuurKanaal() {
  const [af, actief] = await Promise.all([
    sb('wiet_huur?select=*&beeindigd_at=not.is.null&gemeld=eq.false&order=beeindigd_at.asc'),
    sb('wiet_huur?select=*&beeindigd_at=is.null&order=tot.asc')
  ]);
  // afgelopen → melding met een tag van de leiding (rol of persoon)
  if (af.length) {
    let isRol = false;
    try {
      const kanaal = await discord(`/channels/${HUUR_KANAAL}`);
      isRol = (await discord(`/guilds/${kanaal.guild_id}/roles`)).some(r => r.id === HUUR_TAG);
    } catch (e) { console.log(`Wiet-huur: rollen niet op te halen (${e.message.slice(0, 80)}) — tag als persoon.`); }
    const tag = isRol ? `<@&${HUUR_TAG}>` : `<@${HUUR_TAG}>`;
    for (const h of af) {
      await discord(`/channels/${HUUR_KANAAL}/messages`, 'POST', {
        ...huurLog('af', h), content: `${tag} — de huur van **${h.naam}** is afgelopen.`,
        allowed_mentions: isRol ? { roles: [HUUR_TAG] } : { users: [HUUR_TAG] }
      });
      await sbUpdate('wiet_huur', `id=eq.${h.id}`, { gemeld: true });
      console.log(`Wiet-huur afgelopen en gemeld: ${h.naam}`);
    }
  }
  // overzicht altijd ONDERAAN: staat er iets onder, dan opnieuw posten; anders enkel bijwerken als het veranderde
  const msg = huurPanel(actief);
  const [ik, berichten] = await Promise.all([discord('/users/@me'), discord(`/channels/${HUUR_KANAAL}/messages?limit=50`)]);
  const panels = berichten.filter(m => isHuurPanel(m, ik.id));   // nieuwste eerst
  const onderaan = berichten.length && isHuurPanel(berichten[0], ik.id);
  if (onderaan) {
    if (huurSig(berichten[0]) !== huurSig(msg)) {
      await discord(`/channels/${HUUR_KANAAL}/messages/${berichten[0].id}`, 'PATCH', msg);
      console.log('Wiet-huur: overzicht bijgewerkt.');
    }
  } else {
    await discord(`/channels/${HUUR_KANAAL}/messages`, 'POST', msg);
    console.log('Wiet-huur: overzicht (opnieuw) onderaan geplaatst.');
  }
  for (const p of onderaan ? panels.slice(1) : panels) {
    try { await discord(`/channels/${HUUR_KANAAL}/messages/${p.id}`, 'DELETE'); } catch (e) { if (e.status !== 404) throw e; }
  }
}

// ---------- zakjes klaar (Wiet loods): melding via de webhook als iemands inleg verwerkt is ----------
// Vroeger .github/scripts/discord-notify.mjs. Leest de wachtrij exact zoals de site (App.L in assets/js/core/loods-logic.js:
// computeQueueTimeline, buildPostCutoverLog) — hou deze kopie gelijk. Server-restarts in Belgische tijd.
// Gepauzeerd: de klok staat stil op paused_at (zoals de site). Wat al gemeld is: bot_gemeld, soort 'zakjes'.
const RATIO_IN = 2, LEGACY_RATIO_IN = 3;
const RESTART_WINDOWS = [['07:58', '08:03'], ['11:58', '12:03'], ['17:58', '18:03']];
function blackoutOverlap(start, end) {
  let best = null;
  for (let dag = -1; dag <= 2; dag++) {
    const d = dkey(new Date(start.getTime() + dag * 24 * HOUR));
    for (const [van, tot] of RESTART_WINDOWS) {
      const ws = belgisch(`${d}T${van}:00`), we = belgisch(`${d}T${tot}:00`);
      if (ws < end && we > start && (!best || ws < best.start)) best = { start: ws, end: we };
    }
  }
  return best;
}
function scheduleBatch(startDate, batchMinutes) {
  let start = new Date(startDate);
  for (;;) {
    const end = new Date(start.getTime() + batchMinutes * 60000);
    const overlap = blackoutOverlap(start, end);
    if (!overlap) return { start, end };
    start = new Date(overlap.end);
  }
}
function computeQueueTimeline(log, batchSize, batchMinutes, offsetMinutes) {
  batchSize = batchSize || 5; batchMinutes = batchMinutes || 1;
  const offsetMs = (offsetMinutes || 0) * 60000;
  const deposits = log.filter(e => e.type === 'inleg' && e.zakjes_delta > 0).slice().sort((a, b) => new Date(a.ts) - new Date(b.ts));
  const units = [];
  deposits.forEach((e, di) => { for (let i = 0; i < e.zakjes_delta; i++) units.push({ depositIndex: di, depositTs: new Date(e.ts) }); });
  const batches = [];
  for (let i = 0; i < units.length; i += batchSize) batches.push(units.slice(i, i + batchSize));
  let freeAt = null;
  const perDeposit = new Map();
  batches.forEach(batch => {
    const eligible = new Date(Math.max(...batch.map(u => u.depositTs.getTime())) + offsetMs);
    const { start, end } = scheduleBatch(freeAt && freeAt > eligible ? freeAt : eligible, batchMinutes);
    freeAt = end;
    batch.forEach(u => {
      if (!perDeposit.has(u.depositIndex)) perDeposit.set(u.depositIndex, { logId: deposits[u.depositIndex].id, userName: deposits[u.depositIndex].user_name, zakjes: 0, start, end });
      const d = perDeposit.get(u.depositIndex);
      d.zakjes += 1;
      if (start < d.start) d.start = start;
      if (end > d.end) d.end = end;
    });
  });
  return { deposits: [...perDeposit.values()] };
}
function buildPostCutoverLog(fullLog, users, cutoverAtIso) {
  if (!cutoverAtIso) return fullLog;
  const cutoverAt = new Date(cutoverAtIso);
  const legacyLeft = new Map(users.map(u => [u.id, (u.legacy_zakjes || 0) * LEGACY_RATIO_IN]));
  const trimmed = [];
  fullLog.filter(e => e.type === 'inleg' && e.zakjes_delta > 0).slice().sort((a, b) => new Date(a.ts) - new Date(b.ts)).forEach(d => {
    const left = legacyLeft.has(d.user_id) ? legacyLeft.get(d.user_id) : 0;
    const consumed = Math.min(d.amount, left);
    if (legacyLeft.has(d.user_id)) legacyLeft.set(d.user_id, left - consumed);
    const remainingAmount = d.amount - consumed;
    if (remainingAmount <= 0) return;
    const remainingZakjes = Math.floor(remainingAmount / RATIO_IN);
    if (remainingZakjes <= 0) return;
    trimmed.push({ ...d, amount: remainingAmount, zakjes_delta: remainingZakjes, ts: new Date(d.ts) < cutoverAt ? cutoverAt.toISOString() : d.ts });
  });
  return trimmed;
}
async function zakjes() {
  const webhook = String(ENV.DISCORD_WEBHOOK_URL || '').trim();
  if (!webhook) return;
  const [log, baselineRows, users] = await Promise.all([
    sb('loods_log?select=id,type,ts,user_id,user_name,zakjes_delta,amount&type=eq.inleg&order=ts.asc'),
    sb('loods_baseline?select=offset_minutes,batch_size,batch_minutes,paused,paused_at,ratio_cutover_at'),
    sb('users?select=id,name,discord_id,legacy_zakjes')
  ]);
  const baseline = baselineRows[0] || { offset_minutes: 0, batch_size: 5, batch_minutes: 1 };
  const discordByName = new Map(users.map(u => [u.name.toLowerCase(), u.discord_id]));
  const result = computeQueueTimeline(buildPostCutoverLog(log, users, baseline.ratio_cutover_at), baseline.batch_size, baseline.batch_minutes, baseline.offset_minutes);
  const now = baseline.paused && baseline.paused_at ? new Date(baseline.paused_at) : new Date();
  const ready = result.deposits.filter(d => d.end <= now);
  const st = await staat('zakjes', '.github/state/discord-notified.json', o => new Map((o.notifiedLogIds || []).map(id => [id, 0])),
    m => JSON.stringify({ notifiedLogIds: [...m.keys()] }, null, 2) + '\n');
  if (!st.lijst) {   // eerste keer: bestaande geschiedenis niet melden
    await st.zet(['_start', ...ready.map(d => d.logId)]);   // _start: ook zonder inleggen weten we dat het bijhouden loopt
    console.log(`Zakjes: bijhouden gestart (${ready.length} bestaande inleggen overgeslagen).`);
    return;
  }
  if (baseline.paused) return;
  for (const d of ready.filter(d => !st.lijst.has(d.logId))) {
    const discordId = discordByName.get(d.userName.toLowerCase());
    const mention = discordId ? `<@${discordId}>` : `**${d.userName}**`;
    const klok = t => t.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Brussels' });
    const dag = t => t.toLocaleDateString('nl-BE', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Brussels' });
    const content = `${mention} je zakjes zijn klaar! Verwerkt van **${klok(d.start)}** tot **${klok(d.end)}** (${dag(d.start)}). Je kan nu **${d.zakjes} zakje${d.zakjes === 1 ? '' : 's'}** ophalen.`;
    const res = await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, username: 'Wietloods', allowed_mentions: { parse: ['users'] } }) });
    if (!res.ok) throw new Error(`Discord webhook faalde: ${res.status} ${await res.text()}`);
    await st.zet([d.logId]);
    console.log(`Zakjes gemeld: ${d.userName} — ${d.zakjes} zakjes.`);
  }
}

// ---------- uitvoeren ----------
// onderdelen die de database meteen kan starten (namen = die in de triggers van update-v2-discord-direct.sql)
// + de klok in Supabase (pg_cron) start elke minuut alles en elke 20 s zakjes + sollicitaties
const TAKEN = { agenda: main, mededelingen: notices, amfi, refund, leden: ledenlijst, afwezig: afwezigheid,
  zakjes, sollicitaties, loods: loodsMissies, huur: wietHuur };
const slaap = ms => new Promise(r => setTimeout(r, ms));

// één onderdeel tegelijk: GitHub en de Edge Function mogen niet samen hetzelfde posten.
// fn_bot_slot geeft 'ok' (jij mag), 'wacht' (bezet, jij bent de volgende) of 'weg' (er wacht al iemand, die neemt jouw wijziging mee).
async function metSlot(naam) {
  const id = crypto.randomUUID();
  const rpc = (fn, body) => sb(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(body) });
  const einde = Date.now() + 100000;
  for (;;) {
    let stand;
    try { stand = await rpc('fn_bot_slot', { p_taak: naam, p_id: id, p_wachten: DIRECT }); }
    catch (e) {
      if (DIRECT || !/PGRST202|42883/.test(e.message)) throw e;
      return TAKEN[naam]();   // GitHub, en de SQL is nog niet uitgevoerd: gewoon zoals vroeger
    }
    if (stand === 'ok') break;
    if (stand === 'weg' || Date.now() > einde) { console.log(`${naam}: al bezig — overgeslagen.`); return; }
    await slaap(500);
  }
  try { await TAKEN[naam](); }
  finally { await rpc('fn_bot_slot_vrij', { p_taak: naam, p_id: id }).catch(e => console.log(`${naam}: slot vrijgeven: ${e.message}`)); }
}
// los van elkaar: een fout in het ene stopt het andere niet
async function voerUit(lijst) {
  serverInfo = null;   // kanalen/server elke ronde opnieuw ophalen
  const results = await Promise.allSettled(lijst);
  results.forEach(r => { if (r.status === 'rejected') console.error(r.reason); });
  return results.every(r => r.status === 'fulfilled');
}

if (DIRECT) {
  // de database stuurt { taken: ['amfi', …] }; meteen antwoorden, het werk loopt op de achtergrond verder
  Deno.serve(async req => {
    if (req.method !== 'POST') return new Response('Varrios discord-bot');
    if (req.headers.get('x-bot-sleutel') !== SLEUTEL) return new Response('geen toegang', { status: 401 });
    const body = await req.json().catch(() => ({}));
    const taken = [...new Set(Array.isArray(body.taken) ? body.taken : [])].filter(t => Object.hasOwn(TAKEN, t));
    // klok: na elke ronde onthouden (ook als één onderdeel faalde: dat staat in de logs), dan weet GitHub dat het niets meer hoeft te doen
    const werk = voerUit(taken.map(metSlot)).then(() => body.klok &&
      sbUpdate('bot_direct', 'id=eq.true', { laatste_klok: new Date().toISOString() }).catch(e => console.log(`klok: ${e.message}`)));
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(werk); else await werk;
    return new Response(JSON.stringify({ taken }), { status: 202, headers: { 'Content-Type': 'application/json' } });
  });
} else {
  // GitHub: kanaal-ID's doorgeven aan Supabase, en zolang de klok in Supabase nog niet loopt (SQL/functie nog niet klaar) alles zelf doen
  let supabaseDoetHet = false;
  try {
    const kanalen = Object.fromEntries(KANAAL_KEYS.map(k => [k, String(ENV[k] || '').trim()]).filter(([, v]) => v));
    const [rij] = await sb('bot_direct?select=kanalen,laatste_klok');
    if (rij && KANAAL_KEYS.some(k => (rij.kanalen || {})[k] !== kanalen[k])) { await sbUpdate('bot_direct', 'id=eq.true', { kanalen }); console.log('Direct: kanalen doorgegeven.'); }
    supabaseDoetHet = !!(rij && rij.laatste_klok && Date.now() - Date.parse(rij.laatste_klok) < 5 * 60000);
  } catch (e) { console.log('Supabase doet het nog niet: voer supabase/update-v2-discord-direct.sql uit en deploy de functie discord-bot.'); }
  if (supabaseDoetHet) console.log('De bot draait in Supabase (klok liep < 5 min geleden) — GitHub doet niets. Zet cron-job.org gerust uit.');
  else if (!await voerUit(Object.keys(TAKEN).map(metSlot))) process.exit(1);
}
