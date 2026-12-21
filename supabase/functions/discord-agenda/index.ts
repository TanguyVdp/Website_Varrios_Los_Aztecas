// ============================================================
// Varrios portaal — Discord-bot voor de agenda: knoppen verwerken
//
// Supabase Edge Function "discord-agenda". Discord stuurt elke klik op een knop
// (✅ Aanwezig / 🤔 Misschien / ❌ Afwezig) naar deze functie (Interactions Endpoint URL).
// De functie zoekt het profiel bij de Discord-ID (users.discord_id), registreert het
// antwoord met fn_set_rsvp (zelfde als op de site) en werkt het agenda-bericht bij.
//
// Secrets (Supabase → Edge Functions → Secrets): DISCORD_PUBLIC_KEY, DISCORD_BOT_TOKEN, SITE_URL
// SUPABASE_URL en SUPABASE_SERVICE_ROLE_KEY zijn er automatisch.
// "Verify JWT" moet UIT staan voor deze functie (Discord stuurt geen Supabase-token).
//
// buildMessage() is een kopie van die in .github/scripts/agenda-bot.mjs — hou ze gelijk.
// Ook voor #afwezigheid: knop "Afwezigheid melden" → reden → venster (van/tot) → fn_add_absence,
// en de Boss-knoppen Goedkeuren/Afkeuren. absenceMessage() is ook een kopie uit agenda-bot.mjs.
// Loods-missies: knoppen Handelaar/Skylift/Terrorbite (fn_loods_missie) en Reset base (code = secret LOODS_RESET_CODE).
// loodsMessage() is ook een kopie uit agenda-bot.mjs.
// Wiet loods verhuur: knoppen Sleutel geven / Verlengen / Sleutel intrekken (enkel Lead/Boss) → fn_huur_start/verleng/stop.
// huurPanel() en huurLog() zijn ook kopieën uit agenda-bot.mjs.
// Amfi-tickets: knoppen "Tag mij" / "Geen tag" (tabel amfi_tags). amfiPanel() is ook een kopie uit agenda-bot.mjs.
// ============================================================
import nacl from "npm:tweetnacl@1.0.3";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const PUBLIC_KEY = Deno.env.get("DISCORD_PUBLIC_KEY") ?? "";
const BOT_TOKEN = Deno.env.get("DISCORD_BOT_TOKEN") ?? "";
const SITE_URL = (Deno.env.get("SITE_URL") ?? "https://tanguyvdp.github.io/Website_Varrios_Los_Aztecas/").replace(/\/?$/, "/");
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const API = "https://discord.com/api/v10";

// ---------- agenda-bericht (kopie van agenda-bot.mjs) ----------
const RSVP = [
  { id: "aanwezig", label: "Aanwezig", emoji: "✅", style: 3 },
  { id: "misschien", label: "Misschien", emoji: "🤔", style: 2, old: true },   // geen knop meer; oude antwoorden blijven zichtbaar
  { id: "afwezig", label: "Afwezig", emoji: "❌", style: 4 },
];
const TYPES: Record<string, { label: string; emoji: string; color: number }> = {
  vergadering: { label: "Vergadering", emoji: "👥", color: 0x8b7cf6 },
  actie: { label: "Actie", emoji: "🔥", color: 0xef4444 },
  deal: { label: "Deal", emoji: "🤝", color: 0x9be15d },
  feest: { label: "Feest", emoji: "👑", color: 0xf4b41a },
  andere: { label: "Andere", emoji: "📌", color: 0x22d3ee },
};
const dayLabel = (datum: string) => {
  const s = new Date(datum + "T12:00:00Z").toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
// één naam per regel, met een bolletje; leeg = streepje
const names = (list: string[]) => (list.length ? list.map((n) => `• ${n}`).join("\n") : "—").slice(0, 1024);
// "nog niet geantwoord" verdeeld over 3 kolommen (de 2e en 3e kolom hebben een onzichtbare titel)
const columns = (title: string, list: string[]) => {
  const per = Math.max(1, Math.ceil(list.length / 3));
  return [0, 1, 2].map((i) => ({ name: i === 0 ? title : "​", value: names(list.slice(i * per, (i + 1) * per)).replace(/^—$/, i === 0 ? "—" : "​"), inline: true }));
};

// één veld per antwoord ("misschien" enkel als iemand dat vroeger koos), aangevuld tot een volle rij van 3
// deno-lint-ignore no-explicit-any
const rsvpFields = (mine: any[]) => {
  const f = RSVP.map((s) => {
    const l = mine.filter((r) => r.status === s.id).map((r) => r.user_name + (r.reden ? ` *(${r.reden})*` : ""));
    return s.old && !l.length ? null : { name: `${s.emoji} ${s.label} (${l.length})`, value: names(l), inline: true };
  }).filter(Boolean);
  while (f.length % 3) f.push({ name: "​", value: "​", inline: true });
  return f;
};

// deno-lint-ignore no-explicit-any
function buildMessage(ev: any, rsvps: any[], members: any[], closed = false) {
  const t = TYPES[ev.type] || TYPES.andere;
  const mine = rsvps.filter((r) => r.event_id === ev.id);
  const answered = new Set(mine.map((r) => r.user_id));
  const open = members.filter((u) => !answered.has(u.id)).map((u) => u.name);
  const lines = [`🗓️ **${dayLabel(ev.datum)}**${ev.tijd ? ` om **${ev.tijd}**` : ""}`];
  if (ev.plaats) lines.push(`📍 ${ev.plaats}`);
  if (ev.info) lines.push("", ev.info);
  lines.push("", closed ? "🔒 Aanmelden is gesloten." : "Ben jij erbij? Klik hieronder — je kan je antwoord altijd nog wijzigen.");
  return {
    embeds: [{
      title: `${t.emoji} ${ev.titel}`,
      url: `${SITE_URL}#/agenda/${ev.id}`,
      description: lines.join("\n"),
      color: t.color,
      fields: [
        ...rsvpFields(mine),
        ...(open.length ? columns(`⏳ Geen antwoord (${open.length})`, open) : [{ name: "⏳ Geen antwoord (0)", value: "Iedereen heeft geantwoord 🎉" }]),
      ],
      footer: { text: `${t.label} · geplaatst door ${ev.door || "Boss"}` },
    }],
    components: [{
      type: 1,
      components: [
        ...RSVP.filter((s) => !s.old).map((s) => ({ type: 2, style: s.style, label: s.label, emoji: { name: s.emoji }, custom_id: `rsvp:${ev.id}:${s.id}`, disabled: closed })),
        { type: 2, style: 5, label: "Open op de site", url: `${SITE_URL}#/agenda/${ev.id}` },
      ],
    }],
  };
}

// wie die dag afwezig gemeld is (niet afgekeurd) en zelf nog niets antwoordde → automatisch "afwezig" (niet opgeslagen;
// een eigen antwoord gaat altijd voor). Kopie van metAfwezig() in agenda-bot.mjs (= App.agendaRsvps op de site) — hou ze gelijk.
// deno-lint-ignore no-explicit-any
function metAfwezig(events: any[], rsvps: any[], members: any[], absences: any[]) {
  // deno-lint-ignore no-explicit-any
  const extra: any[] = [];
  for (const ev of events) {
    const answered = new Set(rsvps.filter((r) => r.event_id === ev.id).map((r) => r.user_id));
    for (const u of members) {
      if (answered.has(u.id)) continue;
      const a = absences.find((x) => x.user_id === u.id && x.status !== "afgekeurd" && x.van <= ev.datum && x.tot >= ev.datum);
      if (!a) continue;
      const r = AFW_REDENEN[a.reden] || AFW_REDENEN.andere;
      const reden = a.reden === "andere" ? (a.toelichting || "Andere") : r.label + (a.toelichting ? ` — ${a.toelichting}` : "");
      extra.push({ event_id: ev.id, user_id: u.id, user_name: u.name, status: "afwezig", reden: `${reden} · afwezigheid gemeld`, auto: true });
    }
  }
  return [...rsvps, ...extra];
}

// redenen bij "afwezig" — zelfde lijst als App.AGENDA.AFWEZIG in assets/js/config.js (labels moeten gelijk zijn)
const REDENEN = [
  { id: "werk", label: "Werk", emoji: "💼" },
  { id: "school", label: "School", emoji: "📚" },
  { id: "prive", label: "Privé", emoji: "🏠" },
  { id: "ziek", label: "Ziek", emoji: "🤒" },
  { id: "familie", label: "Familie", emoji: "❤️" },
  { id: "vakantie", label: "Vakantie", emoji: "🏖️" },
  { id: "andere", label: "Andere (zelf typen)", emoji: "✏️" },
];

// ---------- afwezigheid (kopie van absenceMessage in agenda-bot.mjs — hou ze gelijk) ----------
// redenen = App.ABSENCE.REASONS in assets/js/config.js (ids moeten gelijk zijn, de database controleert ze)
const AFW_REDENEN: Record<string, { label: string; emoji: string }> = {
  vakantie: { label: "Vakantie", emoji: "🏖️" },
  werk: { label: "Werk / school", emoji: "💼" },
  ziek: { label: "Ziek", emoji: "🤒" },
  familie: { label: "Familie", emoji: "❤️" },
  andere: { label: "Andere", emoji: "✏️" },
};
const AFW_STATUS: Record<string, { label: string; emoji: string; color: number }> = {
  aangevraagd: { label: "Te keuren", emoji: "⏳", color: 0xf0b24e },
  goedgekeurd: { label: "Goedgekeurd", emoji: "✅", color: 0x9be15d },
  afgekeurd: { label: "Afgekeurd", emoji: "❌", color: 0xef4444 },
};
const datumBE = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
// deno-lint-ignore no-explicit-any
function absenceMessage(a: any, discordId: string | null) {
  const r = AFW_REDENEN[a.reden] || AFW_REDENEN.andere;
  const s = AFW_STATUS[a.status] || AFW_STATUS.aangevraagd;
  const reden = a.reden === "andere" ? (a.toelichting || "Andere") : r.label + (a.toelichting ? ` — ${a.toelichting}` : "");
  const lines = [
    `**Naam:** ${discordId ? `<@${discordId}>` : a.user_name}`,
    `**Begindatum:** ${datumBE(a.van)}`,
    `**Einddatum:** ${datumBE(a.tot)}`,
    `**Reden:** ${r.emoji} ${reden}`,
    "",
    `**Status:** ${s.emoji} ${s.label}${a.status !== "aangevraagd" && a.beoordeeld_door ? ` — ${a.beoordeeld_door}` : ""}`,
  ];
  if (a.reactie) lines.push(`💬 ${a.reactie}`);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{ title: `Afwezigheid — ${a.user_name}`, url: `${SITE_URL}#/afwezig`, description: lines.join("\n"), color: s.color }],
    components: a.status === "aangevraagd" ? [{
      type: 1,
      components: [
        { type: 2, style: 3, label: "Goedkeuren", emoji: { name: "✅" }, custom_id: `afw:ok:${a.id}` },
        { type: 2, style: 4, label: "Afkeuren", emoji: { name: "❌" }, custom_id: `afw:nee:${a.id}` },
      ],
    }] : [],
  };
}
// deno-lint-ignore no-explicit-any
const absenceSig = (m: any) => JSON.stringify([m.embeds[0].description, m.embeds[0].color, m.components.length]);

// vandaag in België als 'YYYY-MM-DD'
const vandaag = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });
// "24/11", "24-11", "24/11/2026" of "24/11/26" → 'YYYY-MM-DD' (zonder jaar: dit jaar, of volgend jaar als het al > 30 dagen voorbij is)
function parseDag(txt: string): string | null {
  const m = String(txt || "").trim().match(/^(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?$/);
  if (!m) return null;
  const d = +m[1], mo = +m[2];
  const today = vandaag();
  let y = m[3] ? +m[3] : +today.slice(0, 4);
  if (y < 100) y += 2000;
  const k = (yy: number) => `${yy}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const ok = (yy: number) => { const t = new Date(Date.UTC(yy, mo - 1, d)); return t.getUTCFullYear() === yy && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d; };
  if (!ok(y)) return null;
  if (!m[3]) {
    const verschil = (Date.parse(today) - Date.parse(k(y))) / 86400000;
    if (verschil > 30 && ok(y + 1)) y += 1;
  }
  return k(y);
}
// Lead-rangen (lead: true in App.RANKS) — enkel zij keuren afwezigheden goed/af in Discord (+ de eigenaar)
const LEAD: Record<string, string> = { oprichter: "Oprichter", kolonel: "Kolonel", generaal: "Generaal" };
const LEAD_MIGRATE: Record<string, string> = { boss: "oprichter", underboss: "kolonel" };   // oude rang-ids (App.RANK_MIGRATE)
const AFW_FOUT: Record<string, string> = {
  EINDE_VOOR_START: "De einddatum ligt vóór de begindatum.",
  DATUM_VERLEDEN: "Die periode is al voorbij.",
  AFWEZIG_OVERLAP: "Je hebt in die periode al een afwezigheid gemeld. Bekijk of verwijder ze op de site.",
  TOELICHTING_NODIG: "Schrijf erbij waarom je afwezig bent.",
  GEEN_REDEN: "Kies een reden.",
};

// ---------- loods-missies (kopie uit .github/scripts/agenda-bot.mjs — hou ze gelijk) ----------
const HUUR_FOUT: Record<string, string> = {
  AL_ACTIEF: "Die persoon heeft al een sleutel — gebruik **Verlengen**.",
  NAAM_BESTAAT_AL: "Die naam bestaat al op de site — kies een andere naam.",
  ONGELDIGE_NAAM: "De naam moet 2 tot 24 tekens lang zijn.",
  ONGELDIGE_DAGEN: "Aantal dagen: een getal van 1 tot 90.",
  ONGELDIG_DISCORD_ID: "Ongeldige Discord-gebruiker.",
  HUUR_NIET_GEVONDEN: "Deze huur bestaat niet meer (of is al gestopt).",
  "does not exist": "De database is nog niet bijgewerkt: voer eerst supabase/update-v2-wiet-huur.sql uit.",
};
const LOODS_MISSIES = [
  { id: "handelaar",  label: "Loods handelaar",  kort: "Handelaar",  base: 600, geld: 30000, emoji: "🤝" },
  { id: "skylift",    label: "Loods skylift",    kort: "Skylift",    base: 400, geld: 20000, emoji: "🚁" },
  { id: "terrorbite", label: "Loods terrorbite", kort: "Terrorbite", base: 0,   geld: 25000, emoji: "✈️" },
];
const WEEKDAG = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const nlNum = (n: number) => Number(n || 0).toLocaleString("nl-BE");
const euro = (n: number) => `€ ${nlNum(n)}`;
const uurBE = (iso: string) => new Date(iso).toLocaleTimeString("nl-BE", { timeZone: "Europe/Brussels", hour: "2-digit", minute: "2-digit" });
// wie nog geld krijgt: open (niet betaalde) missies van alle dagen, per persoon; wie niets open heeft staat er niet bij
function loodsTeBetalen(rows: any[]) {
  const per = new Map<string, any>();
  for (const r of [...(rows || [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (!r.geld || r.betaald_at) continue;
    const key = r.discord_id || r.door || "?";
    const p = per.get(key) || { key, discord_id: r.discord_id, door: r.door, geld: 0, aantal: {} as Record<string, number> };
    p.geld += r.geld;
    p.aantal[r.type] = (p.aantal[r.type] || 0) + 1;
    if (r.door) p.door = r.door;   // laatst gekende naam
    per.set(key, p);
  }
  return [...per.values()].sort((a, b) => b.geld - a.geld || String(a.door).localeCompare(String(b.door)));
}
function loodsMessage(datum: string, missies: any[], base: number, open = true, geld: any[] = []) {
  const dag = WEEKDAG[new Date(`${datum}T12:00:00Z`).getUTCDay()];
  const gedaan = (id: string) => missies.find((x) => x.type === id);
  const klaar = LOODS_MISSIES.filter((m) => gedaan(m.id)).length;
  const regels = LOODS_MISSIES.map((m, n) => {
    const x = gedaan(m.id);
    const status = x ? `✅ gedaan door ${x.discord_id ? `<@${x.discord_id}>` : `**${x.door || "?"}**`} · ${uurBE(x.at)}` : "❌ nog niet gedaan";
    return `${["1️⃣", "2️⃣", "3️⃣"][n] || `${n + 1}.`} **${m.emoji} ${m.label}**${m.base ? ` · +${nlNum(m.base)} base` : ""} · 💰 ${euro(m.geld)}\n${status}`;
  });
  const tb = loodsTeBetalen(geld);
  const geldTekst = tb.length
    ? `💰 **Nog uit te betalen**\n${tb.map((p) => `${p.discord_id ? `<@${p.discord_id}>` : `**${p.door || "?"}**`} — **${euro(p.geld)}** · ${LOODS_MISSIES.filter((m) => p.aantal[m.id]).map((m) => `${m.emoji} ${p.aantal[m.id]}×`).join(" ")}`).join("\n")}\n**Totaal: ${euro(tb.reduce((s, p) => s + p.geld, 0))}**`
    : "💰 **Nog uit te betalen:** niemand";
  return {
    content: "",
    embeds: [{
      title: `📦 Loods missies — ${dag} ${datum.slice(8, 10)}/${datum.slice(5, 7)}`,
      description: `${regels.join("\n\n")}\n\n🧪 **Momenteel in loods: ${nlNum(base)} base**\n\n${geldTekst}`,
      color: !open ? 0x6b7280 : klaar === LOODS_MISSIES.length ? 0x22c55e : 0xf59e0b,
      footer: { text: open ? `${klaar}/${LOODS_MISSIES.length} gedaan · elke missie 1× per dag · om 00u komt een nieuw bericht` : `Dag afgesloten · ${klaar}/${LOODS_MISSIES.length} gedaan` },
    }],
    components: open ? [{
      type: 1, components: [
        ...LOODS_MISSIES.map((m) => gedaan(m.id)
          ? { type: 2, style: 3, custom_id: `loods:m:${m.id}:${datum}`, label: `${m.kort} gedaan`, emoji: { name: "✅" }, disabled: true }
          : { type: 2, style: 1, custom_id: `loods:m:${m.id}:${datum}`, label: m.kort, emoji: { name: m.emoji } }),
      ],
    }, {
      type: 1, components: [
        { type: 2, style: 2, custom_id: `loods:aanp:${datum}`, label: "Gedaan aanpassen", emoji: { name: "✏️" } },
        { type: 2, style: 3, custom_id: `loods:bet:${datum}`, label: "Uitbetalen", emoji: { name: "💰" } },
        { type: 2, style: 4, custom_id: `loods:reset:${datum}`, label: "Reset base", emoji: { name: "🗑️" } },
      ],
    }] : [],
    allowed_mentions: { parse: [] },
  };
}

// ---------- wiet loods verhuur (kopie van agenda-bot.mjs) ----------
const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
// deno-lint-ignore no-explicit-any
function huurPanel(actief: any[], nu = Date.now()) {
  const lijst = [...actief].sort((a, b) => new Date(a.tot).getTime() - new Date(b.tot).getTime());
  const regels = lijst.map((h) => {
    const t = unix(h.tot), bijna = new Date(h.tot).getTime() - nu < 24 * 3600000;
    return `${bijna ? "⚠️" : "🔑"} **${h.naam}** · <@${h.discord_id}>${h.was_lid ? " · lid" : ""}\n` +
      `-# tot <t:${t}:f> · <t:${t}:R>${h.opmerking ? ` · 📝 ${h.opmerking}` : ""}`;
  });
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: "🔑 Wiet loods verhuur",
      url: `${SITE_URL}#/loods`,
      color: 0x9be15d,
      description: [
        `**Huurt nu de wiet loods (${lijst.length})**`,
        regels.length ? regels.join("\n") : "_Niemand huurt nu de wiet loods._",
        "",
        "**Zo werkt het**",
        "🔑 **Sleutel geven** → kies de persoon, vul de naam op de site en het aantal dagen in (standaard 7).",
        "💻 De huurder logt in op de site met Discord en ziet **enkel de Wiet loods** (geen klanten of andere afdelingen).",
        "⏰ Na de einddatum wordt de sleutel vanzelf ingetrokken en wordt de leiding hier getagd. ⚠️ = loopt af binnen 24u.",
      ].join("\n").slice(0, 4000),
      footer: { text: "Enkel Lead (of wie het Boss menu heeft) kan deze knoppen gebruiken" },
    }],
    components: [{
      type: 1,
      components: [
        { type: 2, style: 3, label: "Sleutel geven", emoji: { name: "🔑" }, custom_id: "huur:nieuw" },
        { type: 2, style: 1, label: "Verlengen", emoji: { name: "⏩" }, custom_id: "huur:verleng", disabled: !lijst.length },
        { type: 2, style: 4, label: "Sleutel intrekken", emoji: { name: "🛑" }, custom_id: "huur:stop", disabled: !lijst.length },
        { type: 2, style: 5, label: "Wiet loods", url: `${SITE_URL}#/loods` },
      ],
    }],
  };
}
// deno-lint-ignore no-explicit-any
const isHuurPanel = (m: any, botId: string) => m.author && m.author.id === botId &&
  // deno-lint-ignore no-explicit-any
  (m.components || []).some((r: any) => (r.components || []).some((c: any) => c.custom_id === "huur:nieuw"));
// logbericht in het kanaal: start / verleng / stop / af (afgelopen)
// deno-lint-ignore no-explicit-any
function huurLog(soort: string, h: any, door?: string) {
  const t = unix(h.tot);
  const S: Record<string, { titel: string; kleur: number }> = {
    start: { titel: `🔑 Sleutel gegeven — ${h.naam}`, kleur: 0x9be15d },
    verleng: { titel: `⏩ Huur verlengd — ${h.naam}`, kleur: 0x6fb7ff },
    stop: { titel: `🛑 Sleutel ingetrokken — ${h.naam}`, kleur: 0xef4444 },
    af: { titel: `⏰ Huur afgelopen — ${h.naam}`, kleur: 0xf0b24e },
  };
  const s = S[soort] || S.start;
  const lines = [`**Huurder:** <@${h.discord_id}>${h.was_lid ? " (lid)" : ""}`];
  if (soort === "start") {
    lines.push(`**Van:** <t:${unix(h.van)}:f>`, `**Tot:** <t:${t}:f> (<t:${t}:R>)`);
    if (h.opmerking) lines.push(`**Opmerking:** ${h.opmerking}`);
    lines.push("", h.was_lid ? "Heeft al een profiel: de Wiet loods staat open tot de einddatum." : `Logt in op ${SITE_URL} met Discord en ziet enkel de Wiet loods.`);
  }
  if (soort === "verleng") lines.push(`**Nieuwe einddatum:** <t:${t}:f> (<t:${t}:R>)`);
  if (soort === "stop") lines.push(`**Huur liep tot:** <t:${t}:f>`, "", h.was_lid ? "Toegang tot de Wiet loods staat terug zoals voor de huur." : "Kan niet meer op de site.");
  if (soort === "af") {
    lines.push(`**Huur:** <t:${unix(h.van)}:d> → <t:${t}:f>`, "",
      h.was_lid ? "Toegang tot de Wiet loods staat terug zoals voor de huur." : "Sleutel ingetrokken: kan niet meer op de site.",
      "Nog zakjes klaar of tegoed? Ophalen namens de huurder kan via **Boss menu → Wiet loods**.");
  }
  return {
    allowed_mentions: { parse: [] },
    embeds: [{ title: s.titel, color: s.kleur, description: lines.join("\n"), ...(door ? { footer: { text: `door ${door}` } } : {}) }],
  };
}

// ---------- amfi-tickets: tag-knoppen (kopie van amfiPanel in agenda-bot.mjs — hou ze gelijk) ----------
// ids = Discord-ID's van wie getagd wordt bij een nieuw ticket
function amfiPanel(ids: string[]) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: "🔔 Tag bij nieuwe amfi-tickets",
      description: `Wil je een tag krijgen als iemand een ticket maakt? Kies hieronder, je kan het altijd wijzigen.\n\n**Krijgt een tag:** ${ids.length ? ids.map((id) => `<@${id}>`).join(" ") : "nog niemand"}`,
      color: 0x38bdf8,
      footer: { text: "Tickets kunnen op maandag en donderdag van 12u tot 21u" },
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: "Tag mij", emoji: { name: "🔔" }, custom_id: "amfi:aan" },
      { type: 2, style: 2, label: "Geen tag", emoji: { name: "🔕" }, custom_id: "amfi:uit" },
    ] }],
  };
}

// ---------- hulp ----------
const hex =(s: string) => new Uint8Array((s.match(/.{1,2}/g) ?? []).map((b) => parseInt(b, 16)));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ephemeral = (content: string) => json({ type: 4, data: { content, flags: 64 } });
const discord = (path: string, method: string, body: unknown) => fetch(`${API}${path}`, {
  method, headers: { Authorization: `Bot ${BOT_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
}).catch(() => null);

async function loadForEvent(eventId: string) {
  const [{ data: ev }, { data: rsvps }, { data: users }, { data: absences }] = await Promise.all([
    sb.from("events").select("*").eq("id", eventId).maybeSingle(),
    sb.from("event_rsvps").select("*").eq("event_id", eventId),
    // alle profielen (behalve gangpot), ook wie nog nooit ingelogd heeft — zelfde lijst als in agenda-bot.mjs
    sb.from("users").select("*").order("sort_order"),
    sb.from("absences").select("user_id,van,tot,reden,toelichting,status").neq("status", "afgekeurd"),
  ]);
  // huurders van de wiet loods zijn geen leden
  const members = (users ?? []).filter((u) => u.name.trim().toLowerCase() !== "gangpot" && !u.huurder);
  // + automatisch afwezig voor wie die dag afwezigheid meldde en nog niet antwoordde
  return { ev, rsvps: ev ? metAfwezig([ev], rsvps ?? [], members, absences ?? []) : (rsvps ?? []), members };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Varrios agenda-bot");
  const sig = req.headers.get("X-Signature-Ed25519") ?? "";
  const ts = req.headers.get("X-Signature-Timestamp") ?? "";
  const body = await req.text();
  let ok = false;
  try { ok = nacl.sign.detached.verify(new TextEncoder().encode(ts + body), hex(sig), hex(PUBLIC_KEY)); } catch { ok = false; }
  if (!ok) return new Response("ongeldige handtekening", { status: 401 });

  const i = JSON.parse(body);
  if (i.type === 1) return json({ type: 1 });               // PING van Discord bij het instellen
  if (i.type !== 3 && i.type !== 5) return ephemeral("Onbekende actie.");   // 3 = knop/keuzelijst, 5 = ingevuld venster

  // custom_id: rsvp:<event>:<status> (knop) · reden:<event>[:<dm-bericht>] (keuzelijst) · redentxt:<event>[:<dm-bericht>] (venster)
  const [kind, eventId, arg] = String(i.data?.custom_id ?? "").split(":");
  const dm = !i.guild_id;

  const discordId = i.member?.user?.id ?? i.user?.id;

  // ---------- loods-missies (los van de site: iedereen die het kanaal ziet, ook zonder profiel) ----------
  // custom_id: loods:m:<missie>:<datum> (knop) · loods:reset:<datum> (knop → venster) · loods:resetf:<datum> (venster met code)
  //            loods:aanp:<datum> (knop → venster) · loods:aanpf:<datum> (venster met code → keuzelijst) · loods:aanps:<datum> (keuzelijst)
  //            loods:bet:<datum> (knop → venster) · loods:betf:<datum> (venster met code → keuzelijst) · loods:bets:<datum> (wie uitbetaald, "*" = iedereen)
  if (kind === "loods") {
    const [, sub, a, b] = String(i.data?.custom_id ?? "").split(":");
    const datum = sub === "m" ? b : a;
    const door = String(i.member?.nick || i.member?.user?.global_name || i.member?.user?.username || "?");
    if (datum !== vandaag()) return ephemeral("Dit is het bericht van een vorige dag — gebruik het nieuwste bericht in het kanaal.");
    // open geld van alle dagen (zonder update-v2-discord-loods-geld.sql bestaan die kolommen niet → leeg)
    const geldRijen = async () => {
      const { data, error } = await sb.from("loods_missies").select("type,discord_id,door,geld,at").is("betaald_at", null).gt("geld", 0);
      return error ? [] : (data ?? []);
    };
    const laden = async () => {
      const [{ data: missies }, { data: vr }, geld] = await Promise.all([
        sb.from("loods_missies").select("*").eq("datum", datum),
        sb.from("loods_voorraad").select("base").eq("id", true).maybeSingle(),
        geldRijen(),
      ]);
      return loodsMessage(datum, missies ?? [], vr?.base ?? 0, true, geld);
    };
    const kanaalBijwerken = async () => {
      const { data: post } = await sb.from("loods_discord").select("channel_id,message_id").eq("datum", datum).maybeSingle();
      if (post) await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, "PATCH", await laden());
    };
    // keuzelijst (enkel zichtbaar voor wie de code invulde): aankruisen = uitbetaald
    const betaalLijst = async (tekst: string) => {
      const open = loodsTeBetalen(await geldRijen()).slice(0, 24);
      if (!open.length) return { flags: 64, content: `${tekst}\n✅ Iedereen is uitbetaald.`, components: [] };
      return { flags: 64, content: tekst, components: [{ type: 1, components: [{
        type: 3, custom_id: `loods:bets:${datum}`, placeholder: "Wie is uitbetaald?", min_values: 1, max_values: open.length + 1,
        options: [
          ...open.map((p) => ({ label: `${p.door || "?"} — ${euro(p.geld)}`.slice(0, 100), value: String(p.key).slice(0, 100), emoji: { name: "💰" },
            description: LOODS_MISSIES.filter((m) => p.aantal[m.id]).map((m) => `${m.kort} ${p.aantal[m.id]}×`).join(" · ").slice(0, 100) })),
          { label: "Iedereen (alles op 0)", value: "*", emoji: { name: "🗑️" }, description: "Alles is uitbetaald / geld resetten" },
        ],
      }] }] };
    };
    const bijwerken = async () => json({ type: 7, data: await laden() });
    const codeFout = () => {   // null = code juist
      const code = String(i.data?.components?.[0]?.components?.[0]?.value ?? "").trim();
      const juist = (Deno.env.get("LOODS_RESET_CODE") ?? "").trim();
      if (!juist) return "De code is nog niet ingesteld (secret LOODS_RESET_CODE in Supabase).";
      return code === juist ? null : "❌ Verkeerde code.";
    };
    const codeVenster = (id: string, titel: string) => json({ type: 9, data: { custom_id: id, title: titel, components: [{
      type: 1, components: [{ type: 4, custom_id: "code", label: "Code", style: 1, min_length: 1, max_length: 20, required: true, placeholder: "Vul de code in" }],
    }] } });
    // keuzelijst (enkel zichtbaar voor wie de code invulde): aangevinkt = gedaan
    const aanpasLijst = async (tekst: string) => {
      const { data: missies } = await sb.from("loods_missies").select("type").eq("datum", datum);
      const klaar = new Set((missies ?? []).map((x: any) => x.type));
      return { flags: 64, content: tekst, components: [{ type: 1, components: [{
        type: 3, custom_id: `loods:aanps:${datum}`, placeholder: "Welke missies zijn gedaan?", min_values: 0, max_values: LOODS_MISSIES.length,
        options: LOODS_MISSIES.map((m) => ({ label: m.label, value: m.id, emoji: { name: m.emoji }, default: klaar.has(m.id),
          description: m.base ? `+${nlNum(m.base)} base` : "geen base" })),
      }] }] };
    };
    if (sub === "aanp") return codeVenster(`loods:aanpf:${datum}`, "Gedaan aanpassen");
    if (sub === "aanpf") {
      const fout = codeFout();
      if (fout) return ephemeral(fout);
      return json({ type: 4, data: await aanpasLijst("✏️ **Gedaan aanpassen** — vink aan wat vandaag gedaan is (afvinken haalt de base er weer af).") });
    }
    if (sub === "aanps") {
      const gekozen = new Set<string>((i.data?.values ?? []) as string[]);
      const { data: missies } = await sb.from("loods_missies").select("type").eq("datum", datum);
      const klaar = new Set((missies ?? []).map((x: any) => x.type));
      for (const m of LOODS_MISSIES) {
        const aan = gekozen.has(m.id);
        if (aan === klaar.has(m.id)) continue;
        const { error } = await sb.rpc("fn_loods_zet", { p_datum: datum, p_type: m.id, p_aan: aan, p_discord_id: discordId, p_door: door });
        if (error) return json({ type: 7, data: { content: `⚠️ Er ging iets mis: ${error.message}`, components: [] } });
      }
      await kanaalBijwerken();
      const samen = LOODS_MISSIES.map((m) => `${gekozen.has(m.id) ? "✅" : "❌"} ${m.kort}`).join(" · ");
      return json({ type: 7, data: await aanpasLijst(`✏️ **Opgeslagen:** ${samen}`) });
    }
    if (sub === "m") {
      const { error } = await sb.rpc("fn_loods_missie", { p_datum: datum, p_type: a, p_discord_id: discordId, p_door: door });
      if (error) {
        const m = String(error.message ?? "");
        if (/AL_GEDAAN/.test(m)) return ephemeral("Die missie is vandaag al gedaan.");
        if (/ANDERE_DAG/.test(m)) return ephemeral("Dit is het bericht van een vorige dag — gebruik het nieuwste bericht in het kanaal.");
        return ephemeral(`Er ging iets mis: ${m}`);
      }
      return bijwerken();
    }
    if (sub === "bet") return codeVenster(`loods:betf:${datum}`, "Uitbetalen");
    if (sub === "betf") {
      const fout = codeFout();
      if (fout) return ephemeral(fout);
      return json({ type: 4, data: await betaalLijst("💰 **Uitbetalen** — kruis aan wie zijn geld gekregen heeft.") });
    }
    if (sub === "bets") {
      const gekozen = ((i.data?.values ?? []) as string[]);
      const alles = gekozen.includes("*");
      const namen = alles ? "iedereen" : loodsTeBetalen(await geldRijen()).filter((p) => gekozen.includes(String(p.key).slice(0, 100))).map((p) => p.door || "?").join(", ");
      const { error } = await sb.rpc("fn_loods_betaald", { p_keys: alles ? null : gekozen, p_door: door });
      if (error) return json({ type: 7, data: { content: `⚠️ Er ging iets mis: ${error.message}`, components: [] } });
      await kanaalBijwerken();
      return json({ type: 7, data: await betaalLijst(`💰 **Uitbetaald:** ${namen || "—"}`) });
    }
    if (sub === "reset") return codeVenster(`loods:resetf:${datum}`, "Base coke resetten");
    if (sub === "resetf") {
      const fout = codeFout();
      if (fout) return ephemeral(`${fout} De base is niet gereset.`);
      const { error } = await sb.rpc("fn_loods_reset", { p_door: door });
      if (error) return ephemeral(`Er ging iets mis: ${error.message}`);
      return bijwerken();
    }
    return ephemeral("Onbekende actie.");
  }

  const { data: user } = await sb.from("users").select("*").eq("discord_id", discordId).limit(1).maybeSingle();
  if (!user) return ephemeral("Je Discord is nog niet gekoppeld aan een profiel op de site. Vraag de Boss om je Discord-ID in te stellen (Boss menu → Ledenlijst).");
  if (user.huurder) return ephemeral("Je huurt enkel de Wiet loods — de rest van de gang (agenda, afwezigheid, …) is enkel voor leden.");

  // ---------- amfi-tickets: zelf kiezen of je een tag krijgt (iedereen die het kanaal ziet) ----------
  // custom_id: amfi:aan · amfi:uit
  if (kind === "amfi") {
    if (eventId !== "aan" && eventId !== "uit") return ephemeral("Onbekende knop.");
    const { error } = eventId === "aan"
      ? await sb.from("amfi_tags").upsert({ user_id: user.id }, { onConflict: "user_id" })
      : await sb.from("amfi_tags").delete().eq("user_id", user.id);
    if (error) return ephemeral(`Er ging iets mis: ${error.message}`);
    const [{ data: wil }, { data: users }] = await Promise.all([
      sb.from("amfi_tags").select("user_id"),
      sb.from("users").select("id,discord_id").order("sort_order"),
    ]);
    const aan = new Set((wil ?? []).map((r) => r.user_id));
    return json({ type: 7, data: amfiPanel((users ?? []).filter((u) => aan.has(u.id) && u.discord_id).map((u) => u.discord_id)) });
  }

  // ---------- wiet loods verhuur (enkel Lead / Boss) ----------
  // custom_id: huur:nieuw (knop → wie?) · huur:wie (gebruiker kiezen → venster) · huur:form:<discord-id> (venster)
  //            huur:verleng (knop → keuzelijst) · huur:vkies (keuzelijst → venster) · huur:vform:<huur-id> (venster)
  //            huur:stop (knop → keuzelijst) · huur:skies (keuzelijst → bevestigen) · huur:sok:<huur-id> / huur:sneen (knoppen)
  if (kind === "huur") {
    const sub = eventId;
    const lead = LEAD[LEAD_MIGRATE[user.rank] || user.rank];
    if (!lead && !user.is_owner && !user.perm_boss) return ephemeral("Enkel **Lead** (Oprichter, Kolonel, Generaal) of wie het Boss menu heeft, kan de wiet loods verhuren.");
    const door = `${lead || (user.is_owner ? "Eigenaar" : "Boss")} ${user.name}`;
    // deno-lint-ignore no-explicit-any
    const val = (id: string) => String((i.data?.components ?? []).flatMap((r: any) => r.components ?? []).find((c: any) => c.custom_id === id)?.value ?? "").trim();
    const klaar = (content: string) => json({ type: 7, data: { content, components: [], embeds: [], allowed_mentions: { parse: [] } } });
    // deno-lint-ignore no-explicit-any
    const fout = (error: any) => {
      const m = String(error?.message ?? "");
      const code = Object.keys(HUUR_FOUT).find((k) => m.includes(k));
      return code ? HUUR_FOUT[code] : `Er ging iets mis: ${m}`;
    };
    const actief = async () => (await sb.from("wiet_huur").select("*").is("beeindigd_at", null).order("tot")).data ?? [];
    const kanaal = String(i.channel_id ?? "");
    // logbericht in het kanaal + het overzicht opnieuw onderaan (op de achtergrond: Discord wil binnen 3s antwoord)
    // deno-lint-ignore no-explicit-any
    const nawerk = async (soort: string, h: any) => {
      if (!BOT_TOKEN || !kanaal) return;
      await discord(`/channels/${kanaal}/messages`, "POST", huurLog(soort, h, door));
      const res = await discord(`/channels/${kanaal}/messages?limit=50`, "GET", undefined);
      // deno-lint-ignore no-explicit-any
      const oud = (res && res.ok ? await res.json() : []).filter((m: any) => isHuurPanel(m, String(i.application_id)));
      await discord(`/channels/${kanaal}/messages`, "POST", huurPanel(await actief()));
      for (const m of oud) await discord(`/channels/${kanaal}/messages/${m.id}`, "DELETE", undefined);
    };
    const later = async (p: Promise<unknown>) => {
      // deno-lint-ignore no-explicit-any
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(p.catch((e) => console.error(e)));
      else await p.catch((e) => console.error(e));
    };
    const tekstVeld = (id: string, label: string, value: string, placeholder: string, required = true, max = 24, min = 1) =>
      ({ type: 1, components: [{ type: 4, custom_id: id, label, style: 1, required, max_length: max, min_length: required ? min : 0, placeholder, ...(value ? { value } : {}) }] });
    const datumUur = (iso: string) => new Date(iso).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const kiesLijst = async (id: string, tekst: string, emoji: string) => {
      const lijst = await actief();
      if (!lijst.length) return ephemeral("Er huurt nu niemand de wiet loods.");
      return json({ type: 4, data: { flags: 64, content: tekst, components: [{ type: 1, components: [{
        type: 3, custom_id: id, placeholder: "Kies de huurder…",
        options: lijst.slice(0, 25).map((h) => ({ label: String(h.naam).slice(0, 100), value: h.id, emoji: { name: emoji }, description: `tot ${datumUur(h.tot)}` })),
      }] }] } });
    };

    // 1. Sleutel geven → wie?
    if (sub === "nieuw") {
      return json({ type: 4, data: { flags: 64, content: "🔑 **Sleutel geven** — wie huurt de wiet loods?", components: [{
        type: 1, components: [{ type: 5, custom_id: "huur:wie", placeholder: "Kies de huurder…", min_values: 1, max_values: 1 }],
      }] } });
    }
    // 2. persoon gekozen → venster (naam op de site, aantal dagen, opmerking)
    if (sub === "wie") {
      const id = String(i.data?.values?.[0] ?? "");
      const du = i.data?.resolved?.users?.[id], gm = i.data?.resolved?.members?.[id];
      if (!id) return klaar("Niemand gekozen.");
      if (du?.bot) return klaar("Dat is een bot — kies een persoon.");
      const { data: loopt } = await sb.from("wiet_huur").select("tot").eq("discord_id", id).is("beeindigd_at", null).limit(1).maybeSingle();
      if (loopt) return klaar(`<@${id}> heeft al een sleutel tot <t:${unix(loopt.tot)}:f> — gebruik **Verlengen**.`);
      const { data: prof } = await sb.from("users").select("*").eq("discord_id", id).limit(1).maybeSingle();
      const lid = !!prof && !prof.huurder;
      const naam = String(prof?.name || gm?.nick || du?.global_name || du?.username || "").slice(0, 24);
      const velden = [];
      if (!lid) velden.push(tekstVeld("naam", "Naam op de site", naam, "bv. Carlos M.", true, 24, 2));
      velden.push(tekstVeld("dagen", "Aantal dagen", "7", "7 = één week", true, 2));
      velden.push(tekstVeld("opmerking", "Opmerking (mag leeg)", "", "bv. betaald: € 250.000", false, 100));
      return json({ type: 9, data: { custom_id: `huur:form:${id}`, title: (lid ? `Sleutel voor ${prof.name} (lid)` : "Wiet loods verhuren").slice(0, 45), components: velden } });
    }
    // 3. venster ingevuld → huur starten
    if (sub === "form") {
      const dagen = Number(val("dagen").replace(/[^\d]/g, "") || 0);
      const { data: h, error } = await sb.rpc("fn_huur_start", { p_discord_id: arg, p_naam: val("naam"), p_dagen: dagen, p_door: door, p_opmerking: val("opmerking") || null });
      if (error || !h) return klaar(`⚠️ ${fout(error)}\nKlik opnieuw op **Sleutel geven** om het nog eens te proberen.`);
      await later(nawerk("start", h));
      return klaar(`✅ <@${arg}> heeft een sleutel tot <t:${unix(h.tot)}:f> (<t:${unix(h.tot)}:R>).${h.was_lid ? "" : " Inloggen op de site gaat met Discord."}`);
    }
    // verlengen
    if (sub === "verleng") return await kiesLijst("huur:vkies", "⏩ **Verlengen** — wiens huur?", "⏩");
    if (sub === "vkies") {
      const id = String(i.data?.values?.[0] ?? "");
      const { data: h } = await sb.from("wiet_huur").select("*").eq("id", id).is("beeindigd_at", null).maybeSingle();
      if (!h) return klaar("Deze huur bestaat niet meer (of is al gestopt).");
      return json({ type: 9, data: { custom_id: `huur:vform:${id}`, title: `Verlengen — ${h.naam}`.slice(0, 45), components: [
        tekstVeld("dagen", "Hoeveel dagen erbij?", "7", "7 = één week", true, 2),
      ] } });
    }
    if (sub === "vform") {
      const dagen = Number(val("dagen").replace(/[^\d]/g, "") || 0);
      const { data: h, error } = await sb.rpc("fn_huur_verleng", { p_id: arg, p_dagen: dagen, p_door: door });
      if (error || !h) return klaar(`⚠️ ${fout(error)}`);
      await later(nawerk("verleng", h));
      return klaar(`✅ Huur van **${h.naam}** verlengd tot <t:${unix(h.tot)}:f> (<t:${unix(h.tot)}:R>).`);
    }
    // sleutel intrekken (met bevestiging)
    if (sub === "stop") return await kiesLijst("huur:skies", "🛑 **Sleutel intrekken** — van wie?", "🛑");
    if (sub === "skies") {
      const id = String(i.data?.values?.[0] ?? "");
      const { data: h } = await sb.from("wiet_huur").select("*").eq("id", id).is("beeindigd_at", null).maybeSingle();
      if (!h) return klaar("Deze huur bestaat niet meer (of is al gestopt).");
      return json({ type: 7, data: { content: `🛑 Sleutel van **${h.naam}** nu intrekken? De huur liep nog tot <t:${unix(h.tot)}:f>.${h.was_lid ? "" : " De huurder kan dan meteen niet meer op de site."}`,
        allowed_mentions: { parse: [] }, components: [{ type: 1, components: [
          { type: 2, style: 4, label: "Ja, intrekken", emoji: { name: "🛑" }, custom_id: `huur:sok:${id}` },
          { type: 2, style: 2, label: "Annuleren", custom_id: "huur:sneen" },
        ] }] } });
    }
    if (sub === "sneen") return klaar("Niets gewijzigd.");
    if (sub === "sok") {
      const { data: h, error } = await sb.rpc("fn_huur_stop", { p_id: arg, p_door: door });
      if (error || !h) return klaar(`⚠️ ${fout(error)}`);
      await later(nawerk("stop", h));
      return klaar(`🛑 Sleutel van **${h.naam}** ingetrokken.`);
    }
    return ephemeral("Onbekende knop.");
  }

  // ---------- afwezigheid melden (#afwezigheid) ----------
  // custom_id: afw:open (knop) · afw:reden (keuzelijst) · afw:form:<reden> (venster) · afw:ok:<id> / afw:nee:<id> (Boss)
  if (kind === "afw") {
    const sub = eventId;
    // 1. knop → reden kiezen (enkel zichtbaar voor wie klikte)
    if (sub === "open") {
      return json({ type: 4, data: { flags: 64, content: "📝 **Afwezigheid melden** — waarom ben je afwezig?", components: [{
        type: 1, components: [{ type: 3, custom_id: "afw:reden", placeholder: "Kies een reden…",
          options: Object.entries(AFW_REDENEN).map(([id, r]) => ({ label: r.label, value: id, emoji: { name: r.emoji } })) }],
      }] } });
    }
    // 2. reden gekozen → venster met de datums
    if (sub === "reden") {
      const v = i.data?.values?.[0];
      const r = AFW_REDENEN[v];
      if (!r) return json({ type: 7, data: { content: "Onbekende reden.", components: [] } });
      const nu = vandaag();
      const input = (id: string, label: string, placeholder: string, style = 1, required = true, max = 10) =>
        ({ type: 1, components: [{ type: 4, custom_id: id, label, style, required, max_length: max, placeholder }] });
      return json({ type: 9, data: { custom_id: `afw:form:${v}`, title: `Afwezig — ${r.label}`, components: [
        input("van", "Vanaf (dag/maand)", `bv. ${datumBE(nu).slice(0, 5)}`),
        input("tot", "Tot en met (dag/maand)", `bv. ${datumBE(nu).slice(0, 5)}`),
        input("toelichting", v === "andere" ? "Waarom ben je afwezig?" : "Toelichting (mag leeg)", "bv. examens, op reis, …", 2, v === "andere", 140),
      ] } });
    }
    // 3. venster ingevuld → opslaan (zelfde als op de site), bericht in het kanaal posten
    if (sub === "form") {
      const reden = arg;
      // deno-lint-ignore no-explicit-any
      const val = (id: string) => String((i.data?.components ?? []).flatMap((r: any) => r.components ?? []).find((c: any) => c.custom_id === id)?.value ?? "").trim();
      const van = parseDag(val("van")), tot = parseDag(val("tot"));
      const fout = (m: string) => json({ type: 7, data: { content: `⚠️ ${m}\nKlik opnieuw op **Afwezigheid melden** om het nog eens te proberen.`, components: [] } });
      if (!van || !tot) return fout("Ik begrijp de datum niet. Schrijf ze als dag/maand, bv. 24/11.");
      const { data: id, error } = await sb.rpc("fn_add_absence", { p_user_id: user.id, p_van: van, p_tot: tot, p_reden: reden, p_toelichting: val("toelichting") || null });
      if (error) {
        const code = Object.keys(AFW_FOUT).find((k) => error.message.includes(k));
        return fout(code ? AFW_FOUT[code] : "Er ging iets mis: " + error.message);
      }
      const { data: a } = await sb.from("absences").select("*").eq("id", id).maybeSingle();
      if (a && BOT_TOKEN && i.channel_id) {
        const msg = absenceMessage(a, discordId);
        const res = await discord(`/channels/${i.channel_id}/messages`, "POST", msg);
        const sent = res && res.ok ? await res.json() : null;
        if (sent) await sb.from("absence_discord").insert({ absence_id: a.id, channel_id: i.channel_id, message_id: sent.id, sig: absenceSig(msg) });
      }
      const nu = vandaag();
      return json({ type: 7, data: { components: [], content:
        `✅ Bedankt, ${user.name}! Je afwezigheid van **${datumBE(van)}** tot en met **${datumBE(tot)}** is gemeld en staat ook op de site.\n` +
        (van <= nu ? "Je krijgt binnen een paar minuten de rol **Afwezig**." : `Vanaf ${datumBE(van)} krijg je automatisch de rol **Afwezig**.`) +
        " Na de einddatum verdwijnt die vanzelf." } });
    }
    // 4. Lead keurt goed / af: eerst een venster om eventueel iets bij te schrijven
    const lead = LEAD[LEAD_MIGRATE[user.rank] || user.rank];
    if (sub === "ok" || sub === "nee") {
      if (!lead && !user.is_owner) return ephemeral("Enkel **Lead** (Oprichter, Kolonel, Generaal) kan een afwezigheid goed- of afkeuren.");
      const goed = sub === "ok";
      return json({ type: 9, data: { custom_id: `afw:${sub}f:${arg}`, title: goed ? "Afwezigheid goedkeuren" : "Afwezigheid afkeuren", components: [{
        type: 1, components: [{ type: 4, custom_id: "reactie", label: "Iets bijschrijven? (mag leeg)", style: 2, required: false, max_length: 200,
          placeholder: goed ? "bv. Veel succes met je examens!" : "bv. Die dag hebben we je echt nodig." }],
      }] } });
    }
    // 5. venster ingevuld → status + reactie opslaan en het bericht zelf bijwerken
    if (sub === "okf" || sub === "neef") {
      if (!lead && !user.is_owner) return ephemeral("Enkel **Lead** (Oprichter, Kolonel, Generaal) kan een afwezigheid goed- of afkeuren.");
      const status = sub === "okf" ? "goedgekeurd" : "afgekeurd";
      const reactie = String(i.data?.components?.[0]?.components?.[0]?.value ?? "").trim().slice(0, 200);
      const door = `${lead || "Eigenaar"} ${user.name}`;
      const { data: a, error } = await sb.from("absences")
        .update({ status, beoordeeld_door: door, beoordeeld_at: new Date().toISOString(), ...(reactie ? { reactie } : {}) })
        .eq("id", arg).select("*").maybeSingle();
      if (error || !a) return ephemeral("Deze afwezigheid bestaat niet meer.");
      const { data: wie } = await sb.from("users").select("discord_id").eq("id", a.user_id).maybeSingle();
      const msg = absenceMessage(a, wie?.discord_id ?? null);
      await sb.from("absence_discord").update({ sig: absenceSig(msg) }).eq("absence_id", a.id);
      return json({ type: 7, data: msg });   // het bericht zelf bijwerken
    }
    return ephemeral("Onbekende knop.");
  }

  // antwoord opslaan, het kanaalbericht (en eventueel de DM) bijwerken, en de bedanking teruggeven
  async function save(status: string, reden: string | null, how: "button" | "update", dmMessageId?: string) {
    const { error } = await sb.rpc("fn_set_rsvp", { p_event_id: eventId, p_user_id: user!.id, p_status: status, p_reden: reden });
    if (error) {
      const m = error.message.includes("EVENT_VOORBIJ") ? "Deze activiteit is al voorbij."
        : error.message.includes("REDEN_NODIG") ? "Kies een reden waarom je er niet bij bent."
        : error.message.includes("NIET_GEVONDEN") ? "Deze activiteit bestaat niet meer."
        : "Er ging iets mis: " + error.message;
      return how === "update" ? json({ type: 7, data: { content: m, components: [] } }) : ephemeral(m);
    }
    const { ev, rsvps, members } = await loadForEvent(eventId);
    const msg = ev ? buildMessage(ev, rsvps, members) : null;
    const { data: post } = await sb.from("agenda_discord").select("*").eq("event_id", eventId).maybeSingle();
    if (msg && post && BOT_TOKEN) await discord(`/channels/${post.channel_id}/messages/${post.message_id}`, "PATCH", msg);

    const s = RSVP.find((x) => x.id === status)!;
    const wat = `**${s.label.toLowerCase()}**${reden ? ` (${reden})` : ""}`;
    const thanks = `${s.emoji} Bedankt, ${user!.name}! Je antwoord ${wat}${ev ? ` voor **${ev.titel}**` : ""} is opgeslagen.\nVan gedacht veranderd? Klik gewoon op een andere knop.`;
    // afwezig via een DM: ook het herinneringsbericht zelf bijwerken
    if (msg && dmMessageId && BOT_TOKEN) await discord(`/channels/${i.channel_id}/messages/${dmMessageId}`, "PATCH", { content: thanks, ...msg });
    if (how === "update") return json({ type: 7, data: { content: thanks, components: [] } });   // de keuzelijst vervangen
    if (dm && msg) return json({ type: 7, data: { content: thanks, ...msg } });                    // het DM-bericht zelf
    return ephemeral(thanks);                                                                       // enkel zichtbaar voor wie klikte
  }

  // 1. knop
  if (kind === "rsvp") {
    if (arg === "misschien") return ephemeral("\"Misschien\" kan niet meer — kies ✅ Aanwezig of ❌ Afwezig.");
    if (!RSVP.some((s) => s.id === arg && !s.old)) return ephemeral("Onbekende knop.");
    if (arg !== "afwezig") return await save(arg, null, "button");
    // afwezig → eerst een reden kiezen (keuzelijst, enkel zichtbaar voor wie klikte)
    const ref = dm ? `:${i.message?.id ?? ""}` : "";
    return json({ type: 4, data: { flags: 64, content: "❌ Jammer! Waarom ben je er niet bij?", components: [{
      type: 1, components: [{ type: 3, custom_id: `reden:${eventId}${ref}`, placeholder: "Kies een reden…",
        options: REDENEN.map((r) => ({ label: r.label, value: r.id, emoji: { name: r.emoji } })) }],
    }] } });
  }

  // 2. reden gekozen in de keuzelijst
  if (kind === "reden") {
    const v = i.data?.values?.[0];
    if (v === "andere") {
      return json({ type: 9, data: { custom_id: `redentxt:${eventId}${arg ? `:${arg}` : ""}`, title: "Waarom ben je er niet bij?", components: [{
        type: 1, components: [{ type: 4, custom_id: "txt", label: "Reden", style: 1, min_length: 2, max_length: 120, required: true, placeholder: "bv. moet die avond werken" }],
      }] } });
    }
    const r = REDENEN.find((x) => x.id === v);
    if (!r) return json({ type: 7, data: { content: "Onbekende reden.", components: [] } });
    return await save("afwezig", r.label, "update", arg || undefined);
  }

  // 3. zelf getypte reden (venster)
  if (kind === "redentxt") {
    const txt = String(i.data?.components?.[0]?.components?.[0]?.value ?? "").trim().slice(0, 120);
    return await save("afwezig", txt || null, "update", arg || undefined);
  }

  return ephemeral("Onbekende knop.");
});
