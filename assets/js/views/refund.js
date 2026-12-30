/* Wapen refund: tickets. Een lid vult het formulier in (clip, items, reden, wanneer) en komt in de wachtrij.
 * Refund-medewerkers (vinkje in de Ledenlijst) en de Boss nemen op, chatten en keuren goed of af.
 * Privé: een gewoon lid ziet enkel zijn eigen tickets — geen tickets, namen of aantallen van anderen. */
(function (App) {
  const U = App.U, C = App.C, I = App.icon, RF = App.REFUND;
  const ui = { tab: 'mijn' };
  const nr = RF.nr;

  const actor = ctx => ({ userId: ctx.me.id, name: ctx.me.name });
  const byQueue = (a, b) => new Date(a.created_at) - new Date(b.created_at);
  const pill = k => { const s = RF.STATUS[k]; return `<span class="rpill" style="--accent:var(--${s.tone})">${I(s.icon, 11)}${s.label}</span>`; };
  const clipLink = (url, label) => RF.isUrl(url) ? `<a class="rf-clip" href="${U.esc(url)}" target="_blank" rel="noopener noreferrer">${I('film', 14)} ${label || 'Clip bekijken'}</a>` : U.esc(url);

  // ---------- lijsten ----------
  function ticketRow(t, ctx, staffView) {
    const pos = RF.position(ctx.state.refunds, t);
    const u = ctx.state.users.find(x => x.id === t.user_id) || { name: t.user_name };
    const last = t.messages[t.messages.length - 1];
    const n = (t.user_id === ctx.me.id || t.medewerker_id === ctx.me.id) ? RF.unread(t, ctx.me.id) : 0;
    return `
      <div class="tk-row is-${t.status}" data-open="${t.id}" tabindex="0" role="link">
        <span class="tk-nr mono">${nr(t)}${n ? `<i class="tk-new">+${n}</i>` : ''}</span>
        ${staffView ? C.avatar(u, 34) : `<span class="tk-ic">${I('crosshair', 16)}</span>`}
        <div class="tk-main">
          <div class="abs-top">${staffView ? `<b class="tcap">${U.esc(t.user_name)}</b>` : `<b>${U.esc(t.items)}</b>`}${pill(t.status)}</div>
          <div class="tk-meta">
            ${staffView ? `<span>${I('crosshair', 12)} ${U.esc(t.items)}</span>` : ''}
            <span>${I('calendar', 12)} ${RF.wanneer(t.wanneer)}</span>
            ${t.status === 'wachtrij' ? `<span class="sky">plaats ${pos} in de wachtrij</span>` : ''}
            ${t.medewerker_naam ? `<span>${I('shield', 12)} <span class="tcap">${U.esc(t.medewerker_naam)}</span></span>` : ''}
          </div>
          ${last ? `<div class="tk-last">${last.from === 'bot' ? `${I('sparkle', 11)} ` : `<b class="tcap">${U.esc(last.user_name)}:</b> `}${U.esc(last.text.split('\n')[0])}</div>` : ''}
        </div>
        <div class="abs-side">
          <span class="abs-when">${U.ago(t.updated_at)}</span>
          ${staffView && t.status === 'wachtrij' ? `<button class="btn danger sm" data-claim="${t.id}">${I('check', 13)} Ik help</button>` : ''}
        </div>
      </div>`;
  }

  function listView(ctx) {
    const { state, me } = ctx;
    const staff = RF.isStaff(me);
    const all = state.refunds || [];
    const mine = all.filter(t => t.user_id === me.id).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const tab = staff ? ui.tab : 'mijn';
    // aantallen in de wachtrij enkel voor medewerkers — een gewoon lid ziet niets van de tickets van anderen
    const queue = staff ? all.filter(t => t.status === 'wachtrij').sort(byQueue) : [];
    const busy = staff ? all.filter(t => t.status === 'bezig').sort(byQueue) : [];
    const done = staff ? all.filter(t => !RF.OPEN(t.status)).sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)) : [];
    const openMine = mine.filter(t => RF.OPEN(t.status));
    return `
      <section class="abs-hero rf-hero">
        <div class="abs-hero-text">
          <span class="lh-eyebrow rf">${I('crosshair', 13)} Wapen refund</span>
          <h2>Wapen kwijt? <span class="danger-tx">Open een ticket</span></h2>
          <p class="muted">Vul het formulier in met een clip van ongeveer 2 minuten (met geluid, vanuit je eigen POV). Een refund-medewerker bekijkt het en helpt je verder in je ticket.</p>
          <div class="lh-meta">
            <span>${I('lock', 13)} Enkel jij en de refund-medewerkers zien je ticket</span>
            ${staff ? `<span>${I('clock', 13)} ${queue.length} in de wachtrij</span><span>${I('message', 13)} ${busy.length} in behandeling</span>` : ''}
          </div>
        </div>
        <button class="btn danger lg" data-new>${I('plus', 16)} Nieuw refund-ticket</button>
      </section>
      ${staff ? `<div class="page-tools">${C.seg('tab', [{ value: 'mijn', label: 'Mijn tickets', icon: 'user', count: mine.length }, { value: 'staff', label: 'Alle tickets (medewerker)', icon: 'list', count: queue.length + busy.length }], tab)}</div>` : ''}
      ${tab === 'mijn' ? `
        <section class="card">
          ${C.cardHead('Mijn refund-tickets', 'message', openMine.length ? `<span class="muted small">${openMine.length} open</span>` : '')}
          <div class="tk-list">${mine.map(t => ticketRow(t, ctx, false)).join('') || `<div class="tk-empty">${C.empty('Je hebt nog geen refund-tickets.', 'crosshair')}<button class="btn danger" data-new>${I('plus', 14)} Eerste ticket aanmaken</button></div>`}</div>
        </section>` : `
        <section class="card">
          ${C.cardHead('In de wachtrij', 'clock', `<span class="muted small">eerst binnen, eerst geholpen</span>`)}
          <div class="tk-list">${queue.map(t => ticketRow(t, ctx, true)).join('') || C.empty('Niemand in de wachtrij.', 'check')}</div>
        </section>
        <section class="card">
          ${C.cardHead('In behandeling', 'message')}
          <div class="tk-list">${busy.map(t => ticketRow(t, ctx, true)).join('') || C.empty('Geen tickets in behandeling.', 'inbox')}</div>
        </section>
        <section class="card">
          ${C.cardHead('Afgehandeld', 'check', done.length ? `<span class="muted small">${done.length} · verwijderen kan in het ticket</span>` : '')}
          <div class="tk-list">${done.map(t => ticketRow(t, ctx, true)).join('') || C.empty('Nog niets afgehandeld.', 'inbox')}</div>
        </section>`}`;
  }

  // ---------- nieuw ticket (zelfde vragen als het Discord-formulier) ----------
  function newTicketModal(ctx) {
    const pad = n => String(n).padStart(2, '0');
    const d = new Date(), nowLocal = `${U.dkey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const field = (label, input) => `<label class="field"><span>${label} <em class="req">*</em></span>${input}</label>`;
    C.modal.open(`
      <div class="af-head"><span class="af-ic" style="--accent:var(--danger)">${I('crosshair', 18)}</span><div><h3>Vul dit in om je ticket door te zetten</h3><p class="muted small">Wapen refund · alle velden zijn verplicht</p></div></div>
      <div class="rf-note">${I('alert', 15)}<span>Enkel jij en de refund-medewerkers kunnen dit ticket zien. Deel geen wachtwoorden of andere gevoelige informatie.</span></div>
      <form class="stack" id="rf-form" autocomplete="off">
        ${field('Heb je een clip van wat er gebeurd is, met werkend geluid?', `<input class="input" id="rf-clip" type="url" maxlength="${RF.MAX.clip}" placeholder="Plak hier de link naar je clip" required>`)}
        ${field('Wat wil je refunden?', `<input class="input" id="rf-items" maxlength="${RF.MAX.items}" placeholder="Vul de items hierin" required>`)}
        ${field('Wat is de reden dat je het wilt refunden?', `<textarea class="input" id="rf-reden" rows="3" maxlength="${RF.MAX.reden}" placeholder="Stuur hier de uitleg van de situatie" required></textarea>`)}
        ${field('Wanneer vond het scenario plaats?', `<input class="input" id="rf-wanneer" type="datetime-local" max="${nowLocal}" required>`)}
        <div class="err" id="rf-err"></div>
        <div class="row-2">
          <button type="button" class="btn ghost" data-modal-close>Annuleren</button>
          <button class="btn danger" type="submit" id="rf-submit">${I('message', 15)} Verzenden</button>
        </div>
      </form>`, modal => {
      const $ = q => modal.querySelector(q);
      $('#rf-form').addEventListener('submit', e => {
        e.preventDefault();
        C.busy($('#rf-submit'), async () => {
          try {
            const t = await App.store.createRefundTicket(ctx.me.id, {
              clip: $('#rf-clip').value, items: $('#rf-items').value, reden: $('#rf-reden').value, wanneer: $('#rf-wanneer').value
            });
            C.modal.close(); C.toast(`Refund-ticket ${nr(t)} aangemaakt — je staat in de wachtrij`); App.go('refund/' + t.id);
          } catch (ex) { $('#rf-err').textContent = U.friendlyError(ex); }
        });
      });
      $('#rf-clip').focus();
    }, { wide: true });
  }

  // ---------- één ticket ----------
  function bubble(m, ctx) {
    const mine = m.user_id && m.user_id === ctx.me.id;
    const u = m.user_id ? (ctx.state.users.find(x => x.id === m.user_id) || { name: m.user_name }) : null;
    const who = m.from === 'bot' ? `<span class="avatar logo-av" style="--s:30px;background-image:url('assets/img/logo.png')"></span>` : C.avatar(u, 30);
    return `
      <div class="msg from-${m.from} ${mine ? 'mine' : ''}">
        ${mine ? '' : who}
        <div class="msg-body">
          <div class="msg-head"><b class="${m.from === 'bot' ? '' : 'tcap'}">${U.esc(m.user_name)}</b>${m.from === 'bot' ? '<span class="rpill" style="--accent:var(--violet)">bot</span>' : m.from === 'staff' ? '<span class="rpill" style="--accent:var(--danger)">medewerker</span>' : ''}<span class="msg-time">${U.clock(m.ts)}</span></div>
          <div class="msg-text">${U.esc(m.text).replace(/\n/g, '<br>')}</div>
        </div>
      </div>`;
  }

  function ticketView(ctx, t) {
    const staff = RF.isStaff(ctx.me), owner = t.user_id === ctx.me.id;
    const pos = RF.position(ctx.state.refunds, t), open = RF.OPEN(t.status);
    const actions = !open ? '' : [
      staff && t.status === 'wachtrij' ? `<button class="btn danger block" data-claim="${t.id}">${I('check', 15)} Ik help deze persoon</button>` : '',
      staff && t.status === 'bezig' ? `<button class="btn primary block" data-status="goedgekeurd">${I('check', 15)} Refund goedkeuren</button>
              <button class="btn ghost block danger-text" data-status="afgekeurd">${I('x', 14)} Refund afkeuren</button>
              <button class="btn ghost block" data-status="wachtrij">${I('refresh', 14)} Terug in de wachtrij</button>` : '',
      owner && t.status === 'wachtrij' ? `<button class="btn ghost block danger-text" data-status="geannuleerd">${I('x', 14)} Ticket annuleren</button>` : ''
    ].join('');
    return `
      <div class="boss-sec-head" style="--accent:var(--danger);--accent-soft:var(--danger-soft)">
        <a class="auth-back" href="#/refund">${I('back', 14)} Refund-tickets</a>
        <div class="bsh-title"><span class="btile-ic sm">${I('crosshair', 18)}</span><h2>Refund ${nr(t)}</h2>${pill(t.status)}</div>
      </div>
      <div class="tk-layout rf-page">
        <section class="card flush chat-card">
          <div class="chat" id="chat">${t.messages.map(m => bubble(m, ctx)).join('')}</div>
          ${open ? `
          <form class="chat-form" id="chat-form" autocomplete="off">
            <textarea class="input" id="chat-text" rows="1" maxlength="500" placeholder="${owner ? 'Stuur een bericht naar de medewerker…' : `Stuur een bericht naar ${U.esc(t.user_name)}…`}"></textarea>
            <button class="btn danger" type="submit" aria-label="Versturen">${I('arrowRight', 16)}</button>
          </form>` : `<div class="chat-closed">${I('lock', 13)} Dit ticket is ${RF.STATUS[t.status].label.toLowerCase()} — je kan niet meer reageren.</div>`}
        </section>
        <aside class="tk-side">
          <section class="card">
            ${C.cardHead('Aanvraag', 'crosshair')}
            <ul class="qs-facts">
              <li><span>Van</span><b class="tcap">${U.esc(t.user_name)}</b></li>
              <li><span>Clip</span><b>${clipLink(t.clip)}</b></li>
              <li><span>Refunden</span><b>${U.esc(t.items)}</b></li>
              
              <li><span>Wanneer</span><b>${RF.wanneer(t.wanneer)}</b></li>
              <li><span>Status</span><b>${t.status === 'wachtrij' ? `plaats ${pos} in de wachtrij` : RF.STATUS[t.status].label}</b></li>
              <li><span>Medewerker</span><b class="tcap">${t.medewerker_naam ? U.esc(t.medewerker_naam) : '—'}</b></li>
              ${t.afhandeling ? `<li><span>${t.status === 'afgekeurd' ? 'Reden' : 'Teruggegeven'}</span><b>${U.esc(t.afhandeling)}</b></li>` : ''}
              <li><span>Aangemaakt</span><b>${U.ts(t.created_at)}</b></li>
            </ul>
            <div class="rf-reden"><span class="eyebrow">Uitleg van de situatie</span><p>${U.esc(t.reden).replace(/\n/g, '<br>')}</p></div>
          </section>
          ${actions ? `<section class="card tk-actions">${actions}</section>` : ''}
          ${App.can('boss') ? `<section class="card tk-actions"><button class="btn ghost block danger-text" data-delete>${I('trash', 14)} Ticket verwijderen</button></section>` : ''}
        </aside>
      </div>`;
  }

  const back = msg => `<a class="auth-back" href="#/refund">${I('back', 14)} Refund-tickets</a>${C.empty(msg, 'lock')}`;
  const findTicket = ctx => ctx.params[0] && (ctx.state.refunds || []).find(x => x.id === ctx.params[0]);

  App.views.refund = {
    title: ctx => { const t = findTicket(ctx); return t && RF.canSee(t, ctx.me) ? `Refund ${nr(t)}` : 'Wapen refund'; },
    render(ctx) {
      if (ctx.params[0]) {
        const t = findTicket(ctx);
        // bestaat niet of niet van jou → zelfde melding, zodat je niet kan raden welke tickets er zijn
        return t && RF.canSee(t, ctx.me) ? ticketView(ctx, t) : back('Ticket niet gevonden of je hebt er geen toegang toe.');
      }
      return listView(ctx);
    },
    mount(ctx, root) {
      root.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => newTicketModal(ctx)));
      C.bindSeg(root, (name, value) => { ui.tab = value; App.rerender(); });
      root.querySelectorAll('[data-open]').forEach(el => {
        const go = e => { if (e.target.closest('[data-claim]')) return; App.go('refund/' + el.dataset.open); };
        el.addEventListener('click', go);
        el.addEventListener('keydown', e => { if (e.key === 'Enter') go(e); });
      });
      root.querySelectorAll('[data-claim]').forEach(b => b.addEventListener('click', e => {
        e.stopPropagation();
        C.busy(b, async () => {
          try { await App.store.claimRefund(b.dataset.claim, actor(ctx)); C.toast('Je helpt deze persoon nu'); App.go('refund/' + b.dataset.claim); }
          catch (ex) { C.toast(U.friendlyError(ex), 'error'); }
        });
      }));
      const t = findTicket(ctx);
      if (!t || !RF.canSee(t, ctx.me)) return;
      // ticket bekeken → nieuwe berichten gelezen (na de render, anders herteken je midden in deze mount)
      if (RF.unread(t, ctx.me.id)) setTimeout(() => App.store.markRefundRead(t.id, ctx.me.id), 0);
      const chat = root.querySelector('#chat');
      if (chat) chat.scrollTop = chat.scrollHeight;
      const form = root.querySelector('#chat-form');
      if (form) {
        const ta = form.querySelector('#chat-text');
        const send = () => C.busy(form.querySelector('button'), async () => {
          try { await App.store.refundMessage(t.id, actor(ctx), ta.value); ta.value = ''; root.querySelector('#chat-text')?.focus(); }
          catch (ex) { C.toast(U.friendlyError(ex), 'error'); }
        });
        form.addEventListener('submit', e => { e.preventDefault(); send(); });
        ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
        ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(innerWidth >= 1024 ? 320 : 140, ta.scrollHeight) + 'px'; });
      }
      const del = root.querySelector('[data-delete]');
      if (del) del.addEventListener('click', () => {
        C.modal.open(`<h3>Ticket ${nr(t)} verwijderen?</h3><p class="muted">Het ticket en de chat verdwijnen definitief, ook uit het Discord-kanaal. Dit kan je niet ongedaan maken.</p>
          <div class="row-2"><button class="btn ghost" data-modal-close>Terug</button><button class="btn ghost danger-text" id="del-ok">${I('trash', 14)} Verwijderen</button></div>`,
        modal => modal.querySelector('#del-ok').addEventListener('click', () => {
          C.modal.close();
          C.busy(del, async () => {
            try { await App.store.deleteRefund(t.id); C.toast(`Ticket ${nr(t)} verwijderd`); App.go('refund'); }
            catch (ex) { C.toast(U.friendlyError(ex), 'error'); }
          });
        }));
      });
      root.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => {
        const st = b.dataset.status;
        const go = tekst => C.busy(b, async () => {
          try {
            await App.store.setRefundStatus(t.id, st, actor(ctx), tekst);
            C.toast({ goedgekeurd: `Refund ${nr(t)} goedgekeurd`, afgekeurd: `Refund ${nr(t)} afgekeurd`, wachtrij: 'Ticket terug in de wachtrij', geannuleerd: `Ticket ${nr(t)} geannuleerd` }[st]);
          }
          catch (ex) { C.toast(U.friendlyError(ex), 'error'); }
        });
        const weg = 'Het ticket blijft bewaard onder "Afgehandeld".';
        // goedkeuren / afkeuren: invullen wat hij terugkrijgt of waarom → de bot stuurt dat als privébericht in Discord
        const vraag = { goedgekeurd: ['goedkeuren', 'Wat krijgt hij terug?', `bv. ${U.esc(t.items)}`, 'Goedkeuren', 'check',
            `Geef het in-game terug. <b class="tcap">${U.esc(t.user_name)}</b> krijgt dit als privébericht van de bot in Discord.`],
          afgekeurd: ['afkeuren', 'Waarom wordt het afgekeurd?', 'bv. niet te zien op de clip', 'Afkeuren', 'x',
            `<b class="tcap">${U.esc(t.user_name)}</b> krijgt in Discord een privébericht: "Je ticket is afgekeurd hierdoor: …"`] }[st];
        if (vraag) {
          C.modal.open(`<h3>Ticket ${nr(t)} ${vraag[0]}?</h3><p class="muted">${vraag[5]} ${weg}</p>
            <label class="field"><span>${vraag[1]}</span>
              <textarea class="input" id="rf-dm" rows="3" maxlength="500" placeholder="${vraag[2]}"></textarea></label>
            <div class="row-2"><button class="btn ghost" data-modal-close>Terug</button><button class="btn ${st === 'goedgekeurd' ? 'primary' : 'ghost danger-text'}" id="cx-ok" disabled>${I(vraag[4], 14)} ${vraag[3]}</button></div>`,
          modal => {
            const ta = modal.querySelector('#rf-dm'), ok = modal.querySelector('#cx-ok');
            ta.addEventListener('input', () => { ok.disabled = !ta.value.trim(); });
            ta.focus();
            ok.addEventListener('click', () => { const tekst = ta.value.trim(); if (!tekst) return; C.modal.close(); go(tekst); });
          });
          return;
        }
        const confirm = { geannuleerd: ['annuleren', `Het ticket verdwijnt uit de wachtrij. ${weg}`, 'Annuleren', 'x'] }[st];
        if (confirm) {
          C.modal.open(`<h3>Ticket ${nr(t)} ${confirm[0]}?</h3><p class="muted">${confirm[1]}</p>
            <div class="row-2"><button class="btn ghost" data-modal-close>Terug</button><button class="btn ${st === 'goedgekeurd' ? 'primary' : 'ghost danger-text'}" id="cx-ok">${I(confirm[3], 14)} ${confirm[2]}</button></div>`,
          modal => modal.querySelector('#cx-ok').addEventListener('click', () => { C.modal.close(); go(); }));
        } else go();
      }));
    }
  };
})(window.App);
