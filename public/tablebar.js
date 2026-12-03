// A slim bar at the bottom of the screen for tables you play IN the world (blackjack, dice, slots).
// No popup: you stay in first person, watch the cards and dice, and press keys (or tap the buttons).
import { handTotal } from './shared.js';
const BETS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
const MAX_BET = 100000; // the server's per-bet limit (server.js MAX_BET)
const PRESETS = [10, 50, 100, 500, 1000, 5000]; // blackjack quick wagers
const cardVal = c => { const r = c.slice(0, -1); return r === 'A' ? 11 : 'JQK'.includes(r) ? 10 : +r; };
const canSplit = my => !!my && !my.cards2 && my.cards.length === 2 && cardVal(my.cards[0]) === cardVal(my.cards[1]); // same rule as the server
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = n => n >= 1000 ? (n / 1000) + 'K' : String(n);
const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const cardHtml = code => code === '??' ? '<span class="pc back" title="face down"></span>'
  : `<span class="pc${'HD'.includes(code.slice(-1)) ? ' red' : ''}" title="${esc(code)}"><b>${esc(code.slice(0, -1))}</b><i>${SUIT[code.slice(-1)] || ''}</i></span>`;

export function createTableBar(app) {
  const el = document.getElementById('tbar');
  let kind = null, idx = 0, bet = +localStorage.getItem('ga_bet') || 50, target = +localStorage.getItem('ga_dice') || 50;
  let msg = '', cls = '', busy = false, timers = [], lastR = 0;
  let bjDealing = false, bjSent = 0; // time of the last bet/action sent; cleared by the next table snapshot
  if (!Number.isInteger(bet) || bet < 1 || bet > MAX_BET) bet = 50;
  function blackjack() {
    const st = app.state.bj;
    const seat = st?.seats.findIndex(s => s?.id === app.myId() && !s.left) ?? -1;
    const my = st?.seats[seat];
    const dealing = !!(my?.bet && st.phase === 'play' && !app.bjCardsLanded(seat, my.cards.length));
    const cur = my ? (my.cards2 && my.hand ? my.cards2 : my.cards) : []; // the hand in play
    return { st, seat, my, dealing, cur };
  }
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const setBet = v => { bet = v; localStorage.setItem('ga_bet', bet); };
  const stepBet = d => { let i = BETS.findIndex(b => b >= bet); if (i < 0) i = BETS.length - 1; setBet(BETS[Math.max(0, Math.min(BETS.length - 1, i + d))]); };
  const say = (t, c = '') => { msg = t; cls = c; if (c === 'win' || c === 'lose') app.banner(t.split(':')[0].replace(/^(WIN|Rolled)/, m => m === 'WIN' ? 'YOU WIN' : 'ROLLED'), c, t.includes(':') ? t.slice(t.indexOf(':') + 1).trim() : ''); render(); };
  const k = (code, label, extra = '') => `<button data-c="${code}"${extra}><kbd>${{ ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[code] || code.replace('Key', '')}</kbd>${label}</button>`;
  const betUi = () => `<span class="tb-bet">${k('ArrowDown', '')}<b>${bet.toLocaleString()}</b>${k('ArrowUp', '')}<small>bet</small></span>`;
  const amountOf = s => /^\d+$/.test(s.trim()) ? +s.trim() : NaN;
  // a wager the server would accept: whole coins, 1 to MAX_BET, no more than you have
  function wagerError(v) {
    if (!Number.isInteger(v) || v < 1) return 'Enter a whole number of coins (1 or more).';
    if (v > MAX_BET) return `The table limit is ${MAX_BET.toLocaleString()} per hand.`;
    const coins = app.coins ? app.coins() : Infinity;
    if (v > coins) return `You only have ${coins.toLocaleString()} coins.`;
    return '';
  }

  // ---- blackjack: the bar is built once and only the parts that changed are rewritten, so the custom amount box keeps
  // focus and whatever is being typed while the frame loop keeps the cards up to date
  let bjEls = null; const bjLast = {};
  const put = (key, node, html, prop = 'innerHTML') => { if (bjLast[key] !== html) { bjLast[key] = html; node[prop] = html; } };
  function buildBj() {
    el.innerHTML = `<div class="tb-title">Blackjack</div><div class="tb-status"></div><div class="tb-hands"></div>
      <div class="tb-wager hidden"><div class="tb-presets">${PRESETS.map(v => `<button data-amt="${v}">${short(v)}</button>`).join('')}</div>
      <label class="tb-custom">Bet <input id="tbAmt" type="text" inputmode="numeric" autocomplete="off" maxlength="9" aria-label="Custom bet in coins"> coins<kbd class="tb-ckey">C</kbd></label>
      <div class="tb-werr"></div></div><div class="tb-acts"></div>`;
    bjEls = { status: el.querySelector('.tb-status'), hands: el.querySelector('.tb-hands'), wager: el.querySelector('.tb-wager'), presets: el.querySelector('.tb-presets'),
      input: el.querySelector('#tbAmt'), werr: el.querySelector('.tb-werr'), acts: el.querySelector('.tb-acts') };
    for (const key in bjLast) delete bjLast[key];
    const inp = bjEls.input;
    inp.value = String(bet);
    inp.addEventListener('input', () => {
      renderBj(); // only checked while typing; the bet itself changes on Enter / leaving the box, so 12.5 never passes through as 12
    });
    // the text exactly as typed: anything but plain digits (12.5, 1,000, 1e3, -5) is refused, never rewritten into another bet.
    // The game's own key handler ignores keys typed into an INPUT; Enter confirms, Escape puts the last good amount back
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); if (e.key === 'Escape' || wagerError(amountOf(inp.value))) inp.value = String(bet); inp.blur(); renderBj(); }
    });
    inp.addEventListener('blur', () => { const v = amountOf(inp.value); if (wagerError(v)) inp.value = String(bet); else setBet(v); renderBj(); });
  }
  function renderBj() {
    if (!bjEls || !el.contains(bjEls.input)) buildBj();
    const { st, seat, my, dealing, cur } = blackjack();
    bjDealing = dealing;
    const left = st ? Math.max(0, Math.ceil((st.endAt - app.now()) / 1000)) : 0;
    const betting = !!(my && st && (st.phase === 'idle' || st.phase === 'bet') && !my.bet);
    const myTurn = !!(my && st.phase === 'play' && st.turn === seat && !dealing);
    let status = msg, statusClass = cls, acts = '';
    if (!my) status = 'Taking a seat...';
    else if (betting) { if (!status) status = 'Choose your bet, then deal'; }
    else if (st.phase === 'bet') status = `Waiting for the other players... ${left}s`;
    else if (st.phase === 'done' && !my.bet) status = msg || `Next hand starts in ${left}s`;
    else if (dealing) status = 'Dealing cards...';
    else if (myTurn) { status = my.cards2 ? `YOUR TURN · HAND ${(my.hand || 0) + 1}` : 'YOUR TURN'; statusClass = 'turn'; }
    else if (st.phase === 'play') status = st.seats[st.turn] ? esc(st.seats[st.turn].name) + "'s turn" : 'Dealing...';
    else if (st.phase === 'dealer') status = 'Dealer is drawing...';
    else if (st.phase === 'done' || msg) status = msg || (app.bjSettling() ? 'Settling wagers...' : esc(my.result || ''));
    else status = '';
    put('status', bjEls.status, status);
    put('statusClass', bjEls.status, 'tb-status ' + statusClass, 'className');
    // the cards as they lie on the felt (landed only; the hole card stays a card back until it has been turned over)
    const h = app.bjHand && my ? app.bjHand(seat) : { dealer: [], me: [], me2: [] };
    let hands = '';
    if (h.dealer.length || h.me.length) {
      const dHidden = h.dealer.includes('??'), dt = handTotal(h.dealer);
      const tot = cs => { const t = handTotal(cs); return cs.length ? (t > 21 ? 'Bust ' + t : t) : ''; };
      const row = (who, cards, total, extra) => `<div class="tb-row${extra}"><span class="tb-who">${who}</span><span class="tb-cards">${cards.map(cardHtml).join('')}</span><span class="tb-tot">${total}</span></div>`;
      hands = row('Dealer', h.dealer, h.dealer.length ? (dt > 21 ? 'Bust ' + dt : dHidden ? dt + ' + ?' : dt) : '', '');
      if (my.cards2) { // split: one row per hand, the one in play outlined
        const on = my.hand || 0;
        hands += row('Hand 1', h.me, tot(h.me), myTurn && on === 0 ? ' turn' : '') + row('Hand 2', h.me2 || [], tot(h.me2 || []), myTurn && on === 1 ? ' turn' : '');
      } else hands += row('You', h.me, tot(h.me), myTurn ? ' turn' : '');
    }
    put('hands', bjEls.hands, hands);
    // wager controls: quick presets plus a custom amount (only while you can bet)
    put('wagerHidden', bjEls.wager, betting ? 'tb-wager' : 'tb-wager hidden', 'className');
    const focused = document.activeElement === bjEls.input;
    if (!focused && bjEls.input.value !== String(bet)) bjEls.input.value = String(bet);
    const typed = focused ? amountOf(bjEls.input.value) : bet;
    const err = betting ? wagerError(typed) : '';
    put('werr', bjEls.werr, err ? esc(err) : '');
    const coins = app.coins ? app.coins() : Infinity;
    for (const b of bjEls.presets.children) { const v = +b.dataset.amt; b.classList.toggle('on', v === bet && !err); b.disabled = v > coins; }
    if (betting) acts = k('KeyE', 'Bet ' + (err ? '' : typed.toLocaleString() + ' & ') + 'deal', err ? ' disabled' : '');
    else if (myTurn) acts = k('KeyE', 'Hit') + k('KeyF', 'Stand') + (cur.length === 2 ? k('KeyR', 'Double') : '') + (canSplit(my) ? k('KeyX', 'Split') : '');
    put('acts', bjEls.acts, acts + k('KeyQ', 'Leave'));
  }

  function render() {
    document.getElementById('hud').classList.toggle('tb', !!kind);
    el.classList.toggle('bj', kind === 'bj');
    if (!kind) { el.classList.add('hidden'); bjEls = null; return; }
    el.classList.remove('hidden');
    if (kind === 'bj') { renderBj(); return; }
    bjEls = null;
    let title = '', status = msg, acts = '', statusClass = cls;
    if (kind === 'slot') {
      title = 'Slot Machine ' + (idx + 1); if (!status) status = 'Three in a row wins · two cherries pay 1.5x · 777 pays 300x';
      acts = betUi() + k('KeyE', busy ? 'Spinning...' : 'Pull lever');
    } else if (kind === 'dice') {
      title = 'Dice'; if (!status) status = `Roll under ${target} to win · pays ${(Math.floor(99 / target * 100) / 100).toFixed(2)}x · win chance ${target}%`;
      acts = betUi() + `<span class="tb-bet">${k('ArrowLeft', '')}<b>${target}</b>${k('ArrowRight', '')}<small>target</small></span>` + k('KeyE', busy ? 'Rolling...' : 'Throw dice');
    }
    el.innerHTML = `<div class="tb-title">${title}</div><div class="tb-status ${statusClass}">${status}</div><div class="tb-acts">${acts}${k('KeyQ', 'Leave')}</div>`;
  }
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.disabled || (app.blocked && app.blocked())) return;
    if (b.dataset.amt) { setBet(+b.dataset.amt); app.snd.play('chip'); if (bjEls) bjEls.input.value = String(bet); render(); return; }
    api.key({ code: b.dataset.c });
  });

  const api = {
    kind: () => kind, active: () => !!kind,
    open(kd, i = 0) { const keepBusy = kd === 'dice' && busy; api.close(true); kind = kd; idx = i; msg = ''; cls = ''; busy = keepBusy; if (keepBusy) later(() => { busy = false; render(); }, 1800); bjSent = 0; render(); },
    close(quiet) { timers.forEach(clearTimeout); timers = []; if (bjEls && document.activeElement === bjEls.input) bjEls.input.blur(); if (kind === 'bj' && !quiet) app.send({ t: 'bj_leave' }); kind = null; render(); },
    // returns true if the key was used
    key(e) {
      if (!kind) return false;
      const c = e.code;
      if (e.repeat && c !== 'ArrowUp' && c !== 'ArrowDown' && c !== 'ArrowLeft' && c !== 'ArrowRight') return true; // holding a key must not bet/hit/leave again
      if (c === 'KeyQ') { const wasSeat = kind !== 'dice'; api.close(); if (wasSeat) app.stand(); return true; }
      if (c === 'ArrowUp' || c === 'ArrowDown') { stepBet(c === 'ArrowUp' ? 1 : -1); app.snd.play('chip'); render(); return true; }
      if (kind === 'dice' && (c === 'ArrowLeft' || c === 'ArrowRight')) { target = Math.max(2, Math.min(98, target + (c === 'ArrowRight' ? 5 : -5))); localStorage.setItem('ga_dice', target); render(); return true; }
      if (kind === 'slot' && c === 'KeyE') { if (!busy) { busy = true; msg = ''; app.send({ t: 'slot', m: idx, bet }); later(() => { if (busy && !msg) { busy = false; render(); } }, 3000); render(); } return true; }
      if (kind === 'dice' && c === 'KeyE') { if (!busy) { busy = true; msg = ''; app.send({ t: 'dice', bet, target }); later(() => { busy = false; render(); }, 3000); render(); } return true; }
      if (kind === 'bj') {
        const { st, seat, my, dealing, cur } = blackjack();
        if (c === 'KeyC' && my && bjEls && (st.phase === 'idle' || st.phase === 'bet') && !my.bet) { // type a custom amount
          if (document.pointerLockElement) document.exitPointerLock();
          bjEls.input.focus(); bjEls.input.select(); return true;
        }
        if (c === 'KeyE' || c === 'KeyF' || c === 'KeyR' || c === 'KeyX') {
          if (!my || app.now() - bjSent < 1500) return true;
          if (c === 'KeyE' && !my.bet && (st.phase === 'idle' || st.phase === 'bet')) {
            const err = wagerError(bet);
            if (err) { say(err, 'lose'); return true; }
            app.send({ t: 'bj_bet', amt: bet }); bjSent = app.now();
          } else if (st.phase === 'play' && st.turn === seat && !dealing && (c !== 'KeyR' || cur.length === 2) && (c !== 'KeyX' || canSplit(my))) {
            app.send({ t: 'bj_act', a: { KeyE: 'hit', KeyF: 'stand', KeyR: 'double', KeyX: 'split' }[c] }); bjSent = app.now();
          }
          return true;
        }
      }
      return false;
    },
    onMsg(m) {
      if (!kind) return;
      if (m.t === 'err') { busy = false; bjSent = 0; if (kind === 'bj' && !blackjack().my) { api.close(true); app.banner(m.msg, 'lose'); return; } say(m.msg, 'lose'); return; }
      if (kind === 'slot' && m.t === 'slot' && m.m === idx && m.id === app.myId()) later(() => { busy = false; say(m.win ? `WIN ${m.win.toLocaleString()} coins (${m.mult}x)!` : 'No win. Pull again!', m.win ? 'win' : 'lose'); }, 2100);
      if (kind === 'dice' && m.t === 'dice_res') later(() => { busy = false; say(m.won ? `Rolled ${m.roll.toFixed(2)}, under ${m.target}: +${m.win.toLocaleString()} coins!` : `Rolled ${m.roll.toFixed(2)}, over ${m.target}. Lost.`, m.won ? 'win' : 'lose'); }, 1600);
      if (kind === 'bj') { if (m.t === 'bj_res') say(m.win ? `${m.result}: +${m.win.toLocaleString()} coins` : `${m.result}: lost ${m.bet.toLocaleString()}`, m.win > m.bet ? 'win' : m.win ? '' : 'lose'); else if (m.t === 'bj') { bjSent = 0; if (m.phase === 'idle') { msg = ''; cls = ''; } render(); } }
    },
    tick(now) {
      if (!kind) return;
      if (kind === 'dice') { const t = app.nearDice(); if (!t) { api.close(); return; } }
      if (kind === 'bj') { renderBj(); return; } // every frame, but only changed parts touch the page (cards land, the hole card turns over)
      if (now - lastR > 500) { lastR = now; render(); }
    },
  };
  return api;
}
