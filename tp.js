// MLB Trivial Pursuit — shared engine for control.html (preview) and display.html (OBS).
// Stage renderer for the Talkin' Baseball 4-shot, the default question set, and the relay transport
// (Jomboy Cloudflare relay + BroadcastChannel), same as Savant Spotlight.
const TP = (() => {
  'use strict';
  const BUILD = 20261214.1;
  const HUB_DEFAULT = 'https://jomboy-relay.jomboymedia.workers.dev';

  // 4-shot layout (TB 1920×1080): the red middle box, and each side's pair of cams.
  // `line` is the y of the white rule between a side's top and bottom cam — the score sits centred on it.
  const CENTER = { x: 462, y: 10, w: 992, h: 970 };
  const SIDES = { left: { x: 10, w: 442, line: 508 }, right: { x: 1464, w: 446, line: 518 } };

  // classic six wedge colours
  const CAT_COLORS = ['#2f6fed', '#e8418c', '#f2b705', '#8b5a2b', '#1d9a55', '#f07f1a'];

  // Default set: the questions from the team's Trivia wheel (Talkin' Baseball vs JM Baseball).
  const DEFAULT_CATS = [
    { name: 'Trevia (Trev Trivia)', qs: [
      ['Trev made his MLB debut on 5/21/2010 against the Milwaukee Brewers. Who was the ace of the 2010 Brewers (led the rotation in WAR, K\'s, ERA, and wins + made the All-Star team)?', 'Yovani Gallardo'],
      ['In 2014, Trev was 4th in the AL with 40 doubles. Who led the league that season?', 'Miguel Cabrera'],
      ['Trev shared a lineup with Joe Mauer for years. Who is the only other Hall of Famer that Trev shared a lineup with?', 'Jim Thome'],
      ['Trev had 8.2 WAR in his time in Minnesota. Who is the only Twins third baseman since 2000 with more?', 'Corey Koskie (19.8)'],
      ['Trev won AL Player of the Week for the week of 8/24/2014. Which third baseman won the NL Player of the Week that week, his first of 9 wins?', 'Nolan Arenado'],
      ['Trev went to Crespi Carmelite HS in Encino, California. What pitcher who played from 1995-2012 and won 2006 NLCS MVP also went to Crespi Carmelite HS?', 'Jeff Suppan'] ] },
    { name: 'Players of the Month', qs: [
      ['August 2019 · CIN RF\n.320/.391/.767  14 HR  33 RBI', 'Aristides Aquino'],
      ['August 2021 · COL 1B\n.387/.463/.828  11 HR  34 RBI', 'CJ Cron'],
      ['September 2019 · TB RF\n.378/.472/.744  9 HR  20 RBI', 'Austin Meadows'],
      ['July 2024 · COL CF\n.333/.394/.800  11 HR  27 RBI', 'Brenton Doyle'],
      ['September 2025 · WSN RF\n.391/.440/.772  6 HR  19 RBI', 'Daylen Lile'],
      ['July 2025 · MIA LF\n.364/.451/.818  10 HR  20 RBI', 'Kyle Stowers'],
      ['September 2021 · STL LF\n.303/.353/.661  11 HR  27 RBI', 'Tyler O\'Neill'] ] },
    { name: 'He finished his career where?', qs: [
      ['For what team did Matt Kemp play his last MLB game?', 'Colorado Rockies'],
      ['For what team did Robinson Cano play his last MLB game?', 'Atlanta Braves'],
      ['For what team did Adam Dunn play his last MLB game?', 'Oakland Athletics'],
      ['For what team did Jered Weaver play his last MLB game?', 'San Diego Padres'],
      ['For what team did Bartolo Colon play his last MLB game?', 'Texas Rangers'],
      ['For what team did Corey Kluber play his last MLB game?', 'Boston Red Sox'] ] },
    { name: 'Trades', qs: [
      ['Who did the Marlins receive from the A\'s for Starling Marte? (2021)', 'Jesús Luzardo'],
      ['Name one of the 4 players the A\'s received in exchange for Matt Olson from the Braves. (2022)', 'Shea Langeliers, Cristian Pache, Joey Estes, Ryan Cusick'],
      ['Who did the Twins get from the Rays in exchange for Nelson Cruz? (2021)', 'Joe Ryan (and Drew Strotman)'],
      ['Who did the Red Sox get from the Braves in exchange for Chris Sale? (2024)', 'Vaughn Grissom'],
      ['Name either player the Dodgers gave to the Rays for Tyler Glasnow and Manuel Margot. (2024)', 'Ryan Pepiot and Jonny DeLuca'],
      ['Name one of the 4 players the Nationals received in exchange for Trea Turner and Max Scherzer. (2021)', 'Keibert Ruiz, Josiah Gray, Gerardo Carrillo, Donovan Casey'] ] },
    { name: 'The last player to…', qs: [
      ['Who is the last pitcher to throw a solo no-hitter?', 'Blake Snell (8/2/24)'],
      ['Who is the last player to make the All-Star Game as a teenager?', 'Bryce Harper (2012)'],
      ['Who is the last player to hit 4 home runs in a game?', 'Kyle Schwarber (8/28/25)'],
      ['Who is the last player to hit for the cycle?', 'JJ Bleday (8/22/26)'],
      ['Who is the last third baseman to win MVP?', 'Kris Bryant'],
      ['Who is the last relief pitcher to win the Cy Young?', 'Eric Gagne'] ] },
    { name: 'The 2010s', qs: [
      ['Who had the most home runs of the 2010s?', 'Nelson Cruz (347)'],
      ['Who had the most stolen bases of the 2010s?', 'Dee Strange-Gordon (330)'],
      ['Which pitcher had the most strikeouts of the 2010s?', 'Max Scherzer (2,452)'],
      ['Which pitcher had the most saves of the 2010s?', 'Craig Kimbrel (346)'],
      ['Who had the most hits of the 2010s?', 'Robinson Cano (1,695)'],
      ['Which pitcher threw the most innings in the 2010s?', 'Justin Verlander (2,142)'] ] },
  ];
  const uid = () => Math.random().toString(36).slice(2, 9);
  function defaultCats() {
    return DEFAULT_CATS.map((c, i) => ({ id: uid(), name: c.name, color: CAT_COLORS[i % 6], qs: c.qs.map(([q, a]) => ({ id: uid(), q, a })) }));
  }
  const DEFAULT_TEAMS = () => [
    { id: uid(), name: "Talkin' Baseball", color: '#d6452f', side: 'left' },
    { id: uid(), name: 'JM Baseball', color: '#0a8fd1', side: 'right' },
  ];

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ── geometry ──
  const P = (cx, cy, r, deg) => [cx + r * Math.sin(deg * Math.PI / 180), cy - r * Math.cos(deg * Math.PI / 180)];
  function slicePath(cx, cy, r, a0, a1) {
    if (a1 - a0 >= 359.9) return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
    const [x0, y0] = P(cx, cy, r, a0), [x1, y1] = P(cx, cy, r, a1);
    return `M${cx} ${cy}L${x0} ${y0}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}Z`;
  }
  // the scoring pie: every category a wedge, grey until won
  function pieSVG(cats, won, fresh = []) {
    const n = Math.max(1, cats.length), seg = 360 / n;
    const wedges = cats.map((c, i) => {
      const got = won.includes(c.id);
      return `<path class="wd${got && fresh.includes(c.id) ? ' new' : ''}" d="${slicePath(100, 100, 84, i * seg, (i + 1) * seg)}" fill="${got ? esc(c.color) : '#8d97a3'}"
        ${got ? '' : 'fill-opacity=".38"'} stroke="#f6f1e5" stroke-width="4" stroke-linejoin="round"/>`;
    }).join('');
    return `<svg viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="97" fill="#0f2742" stroke="#e9b949" stroke-width="6"/>${wedges}
      <circle cx="100" cy="100" r="17" fill="#fff" stroke="#f6f1e5" stroke-width="3"/>
      <path d="M90 89q5 11 0 22M110 89q-5 11 0 22" fill="none" stroke="#c8102e" stroke-width="2.4"/></svg>`;
  }
  function wrap(s, max, maxLines) {
    const out = []; let cur = '';
    for (const w of String(s).trim().split(/\s+/)) {
      if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] = out[maxLines - 1].replace(/.?$/, '…'); }
    return out;
  }
  function wheelSVG(cats, owned) {
    const n = cats.length, seg = 360 / n;
    const slices = cats.map((c, i) => {
      const a0 = i * seg, mid = a0 + seg / 2, own = owned.includes(c.id);
      const fs = n > 8 ? 22 : n > 6 ? 26 : 31, lines = wrap(c.name, n > 6 ? 11 : 13, 3);
      const ty = 400 - 268 - (lines.length - 1) * fs * 0.55;
      return `<g class="slice" data-cat="${esc(c.id)}"><path d="${slicePath(400, 400, 380, a0, a0 + seg)}" fill="${esc(c.color)}" stroke="#f6f1e5" stroke-width="6" stroke-linejoin="round"/>
        ${own ? `<path class="own" d="${slicePath(400, 400, 380, a0, a0 + seg)}"/>` : ''}
        <g transform="rotate(${mid} 400 400)">
          <text class="lbl" text-anchor="middle" x="400" y="${ty}" style="font-size:${fs}px">${lines.map((l, k) => `<tspan x="400" dy="${k ? fs * 1.1 : 0}">${esc(l)}</tspan>`).join('')}</text>
          ${own ? `<circle cx="400" cy="${400 - 330}" r="24" fill="#1d7f45" stroke="#fff" stroke-width="4"/><text class="chk" x="400" y="${400 - 318}" text-anchor="middle">✓</text>` : ''}
        </g></g>`;
    }).join('');
    return `<g class="rot">${slices}<circle cx="400" cy="400" r="384" fill="none" stroke="#173a5e" stroke-width="10"/></g>`;
  }
  const POINTER = `<svg class="pointer" viewBox="0 0 64 78"><path d="M32 76 4 18a28 28 0 0 1 56 0Z" fill="#e9b949" stroke="#173a5e" stroke-width="5" stroke-linejoin="round"/><circle cx="32" cy="24" r="9" fill="#173a5e"/></svg>`;

  // shrink text until it fits its box
  function fit(el, max, min) {
    if (!el) return;
    const box = el.parentElement; let s = max;
    el.style.fontSize = s + 'px';
    const one = getComputedStyle(el).whiteSpace === 'nowrap';
    while (s > min && (el.scrollHeight > box.clientHeight + 1 || el.scrollWidth > box.clientWidth + 1 || (one && el.scrollWidth > el.clientWidth + 1))) { s -= 2; el.style.fontSize = s + 'px'; }
  }

  // ════════════════════════════════════════════════════════════════════
  //  STAGE
  // ════════════════════════════════════════════════════════════════════
  // S (the wire payload): { on, scores, scene: title|board|question|win, teams:[{id,name,color,side,won:[catId]}], turn,
  //   cats:[{id,name,color}], q:{id,cat,team,text,answer,revealed,result}, spin:{rot,t0,dur,cat}, sfx:{n,kind,t}, winner, logo }
  function createStage(host, opts = {}) {
    const base = opts.base || '';
    const el = document.createElement('div');
    el.className = 'stage';
    el.innerHTML = `<div class="guide">${['l1','l2','r1','r2'].map(k => `<i class="${k}">CAM</i>`).join('')}<b class="lt"></b></div>
      <div class="ctr" style="left:${CENTER.x}px;top:${CENTER.y}px;width:${CENTER.w}px;height:${CENTER.h}px"></div>
      <div class="score left"></div><div class="score right"></div>`;
    host.appendChild(el);
    const ctr = el.querySelector('.ctr');
    const sc = { left: el.querySelector('.score.left'), right: el.querySelector('.score.right') };
    for (const side of ['left', 'right']) {
      const g = SIDES[side];
      Object.assign(sc[side].style, { left: g.x + 'px', width: g.w + 'px', top: (g.line - 36) + 'px' });
    }
    const LOGO = base + 'assets/logo.png';
    let curGame = 'tp', gameState = {}, sfxN = null, ctrKey = '', scKey = { left: '', right: '' }, lastWon = {}, spinSeen = 0, landTimer = 0;
    const audio = {};
    function play(kind) {
      if (!opts.sound) return;
      try {
        const a = audio[kind] || (audio[kind] = new Audio(`${base}assets/${kind === 'right' ? 'correct' : 'wrong'}.mp3`));
        a.currentTime = 0; a.volume = opts.volume ?? 1; a.play().catch(() => {});
      } catch {}
    }

    // Wheel ticks: a short synthesized click each time a peg (slice edge) passes the pointer.
    // Click times come from the wheel's own easing curve (same cubic-bezier as tp.css .wheel .rot)
    // and are queued on the audio clock up front, so they stay in step whatever the frame rate.
    const EASE = [.12, .7, .08, 1];
    let actx = null, noise = null, queued = [];
    function ac() {
      if (!actx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; try { actx = new C(); } catch { return null; } }
      if (actx.state === 'suspended') actx.resume().catch(() => {});
      return actx;
    }
    function tickAt(a, t) {
      const v = (opts.volume ?? 1) * 0.9;
      if (!noise) { const n = Math.floor(a.sampleRate * 0.03); noise = a.createBuffer(1, n, a.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3; }
      const src = a.createBufferSource(), bp = a.createBiquadFilter(), g = a.createGain();
      src.buffer = noise; bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.1;
      g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      src.connect(bp).connect(g).connect(a.destination); src.start(t);
      const o = a.createOscillator(), og = a.createGain();
      o.type = 'triangle'; o.frequency.setValueAtTime(1500, t); o.frequency.exponentialRampToValueAtTime(700, t + 0.025);
      og.gain.setValueAtTime(v * 0.35, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      o.connect(og).connect(a.destination); o.start(t); o.stop(t + 0.04);
      queued.push(src, o);
    }
    function tickSpin(from, to, secs, n) {
      queued.forEach(x => { try { x.stop(); } catch {} }); queued = [];
      if (!(opts.sound || opts.ticks) || n < 2 || !(secs > 0)) return;
      const a = ac(); if (!a || a.state !== 'running') return;
      const seg = 360 / n, [x1, y1, x2, y2] = EASE, bz = (p1, p2, u) => 3 * p1 * u * (1 - u) ** 2 + 3 * p2 * u * u * (1 - u) + u ** 3;
      const t0 = a.currentTime + 0.02, N = 4000;
      let k = Math.floor(from / seg), lastT = -1;
      for (let i = 1; i <= N; i++) {
        const u = i / N, ang = from + (to - from) * bz(y1, y2, u), kk = Math.floor(ang / seg);
        if (kk !== k) { k = kk; const t = bz(x1, x2, u) * secs; if (t - lastT > 0.012) { tickAt(a, t0 + t); lastT = t; } }
      }
    }

    function header(title, tag, tc, mark) {
      return `<div class="hdr"><span class="lp">${mark || `<img src="${LOGO}" alt="">`}</span><div class="ttl"><small>TALKIN' BASEBALL × JM BASEBALL</small>${esc(title)}</div>
        ${tag ? `<div class="tag" style="--tc:${esc(tc)}">${esc(tag)}</div>` : ''}</div>`;
    }
    function sceneHTML(S) {
      const team = id => S.teams.find(t => t.id === id) || S.teams[S.turn] || S.teams[0];
      const at = S.teams[S.turn] || S.teams[0];
      const hdr = (tag, tc) => header('MLB Trivial Pursuit', tag, tc);
      if (S.scene === 'board') {
        return `<div class="scene s-board">${hdr(at.name + ' at bat', at.color)}<div class="body">
          <div class="wheel">${POINTER}<svg viewBox="0 0 800 800">${wheelSVG(S.cats, at.won)}
            <circle cx="400" cy="400" r="108" fill="${esc(at.color)}" stroke="#e9b949" stroke-width="10"/>
            <text x="400" y="372" text-anchor="middle" style="font:700 20px var(--cond);letter-spacing:.18em;fill:#fff">AT BAT</text>
            ${wrap(at.name, 10, 2).map((l, k) => `<text x="400" y="${414 + k * 40}" text-anchor="middle" style="font:700 38px var(--head);fill:#fff;text-transform:uppercase">${esc(l)}</text>`).join('')}
          </svg></div>
          <div class="cap" style="--tc:${esc(at.color)}"></div></div></div>`;
      }
      if (S.scene === 'question' && S.q) {
        const c = S.cats.find(x => x.id === S.q.cat) || { name: '', color: '#173a5e' }, t = team(S.q.team);
        const idx = S.cats.indexOf(c), n = S.cats.length, seg = 360 / Math.max(1, n);
        const other = S.teams.find(x => x.id !== t.id);
        return `<div class="scene s-q" style="--cc:${esc(c.color)};--tc:${esc(t.color)}">
          <div class="band"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="47" fill="#0f2742" stroke="#fff" stroke-width="4"/>
            <path d="${slicePath(50, 50, 40, idx * seg, (idx + 1) * seg)}" fill="${esc(c.color)}" stroke="#fff" stroke-width="3"/></svg>
            <div class="cn"><small>CATEGORY</small>${esc(c.name)}</div>
            <div class="for">For ${esc(t.name)}</div></div>
          <div class="qbox"><div class="qt">${esc(S.q.text)}</div></div>
          <div class="ans"><img class="ph" alt=""><div class="k">ANSWER</div><div class="hid"><i></i><i></i><i></i></div><div class="at"></div></div>
          <div class="stamp"><span class="sw"></span><small class="ss"></small></div>
          <template class="sub-right">+ ${esc(c.name)} wedge</template><template class="sub-wrong">${other ? 'Over to ' + esc(other.name) : ''}</template></div>`;
      }
      if (S.scene === 'win') {
        const w = team(S.winner);
        return `<div class="scene s-win" style="--tc:${esc(w.color)}"><img class="logo" src="${LOGO}" alt="">
          <div class="pie">${pieSVG(S.cats, S.cats.map(c => c.id))}</div>
          <div class="wn">${esc(w.name)}</div><div class="ws">wins MLB Trivial Pursuit</div></div>`;
      }
      // title
      const L = S.teams.find(t => t.side === 'left') || S.teams[0], R = S.teams.find(t => t !== L) || S.teams[1];
      return `<div class="scene s-title"><img class="logo" src="${LOGO}" alt="MLB Trivial Pursuit">
        <div class="vs"><span class="t" style="--tc:${esc(L.color)}">${esc(L.name)}</span><i>VS</i><span class="t" style="--tc:${esc(R.color)}">${esc(R.name)}</span></div></div>`;
    }

    function scoreHTML(S, t, fresh) {
      if (S.game && S.game !== 'tp') {
        const k = S.strikesMax || 0, st = t.strikes || 0;
        return `<div class="bar"></div><div class="ab">${S.game === 'pp' ? 'UP' : 'AT BAT'}</div><div class="nm"><span>${esc(t.name)}</span></div>
          <div class="pw pts${fresh.length ? ' pop' : ''}"><div class="ring"></div><svg viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="97" fill="#0f2742" stroke="#e9b949" stroke-width="6"/>
            <circle cx="100" cy="100" r="80" fill="${esc(t.color)}"/><text x="100" y="${String(t.pts ?? 0).length > 2 ? 124 : 132}" text-anchor="middle" style="font:700 ${String(t.pts ?? 0).length > 2 ? 72 : 92}px var(--head);fill:#fff">${t.pts ?? 0}</text></svg></div>
          <div class="ct">${k ? `<span class="xs">${Array.from({ length: k }, (_, i) => `<i class="${i < st ? 'on' : ''}">✕</i>`).join('')}</span><small>${t.out ? 'OUT' : 'STRIKES'}</small>` : `PTS<small>${S.game === 'sv' ? 'SAVANT' : ''}</small>`}</div>`;
      }
      const need = S.need || S.cats.length;
      const got = t.won.filter(id => S.cats.some(c => c.id === id)).length;
      return `<div class="bar"></div><div class="ab">AT BAT</div><div class="nm"><span>${esc(t.name)}</span></div>
        <div class="pw${fresh.length ? ' pop' : ''}"><div class="ring"></div>${pieSVG(S.cats, t.won, fresh)}</div>
        <div class="ct">${got}/${need}<small>WEDGES</small></div>`;
    }

    function render(S) {
      if (!S || !S.teams) return; S.cats = S.cats || [];
      el.classList.toggle('ctr-off', !S.on);
      el.classList.toggle('sc-off', !S.scores);
      // centre
      const gm = S.game || 'tp';
      if (gm !== curGame) { curGame = gm; ctrKey = ''; ctr.innerHTML = ''; gameState = {}; }
      if (gm !== 'tp') {
        const G = (window.TP_GAMES || {})[gm];
        if (G) G.render({ ctr, S, esc, fit, header, base, LOGO, st: gameState, rerender: () => render(S) });
      } else {
      const key = sceneHTML(S);
      if (key !== ctrKey) {
        ctrKey = key; ctr.innerHTML = key;
        const qt = ctr.querySelector('.qt'); if (qt) fit(qt, 76, 34);
        spinSeen = 0;
      }
      const sq = ctr.querySelector('.s-q');
      if (sq && S.q) {
        const rev = !!(S.q.revealed || S.q.result);
        sq.classList.toggle('rev', rev);
        const at = sq.querySelector('.at');
        const ph = sq.querySelector('.ans .ph'), want = rev && S.q.photo ? S.q.photo : '';
        if ((ph.dataset.src || '') !== want) {
          ph.dataset.src = want; sq.classList.remove('has-ph');
          if (want) { ph.onload = () => { if (ph.dataset.src === want) sq.classList.add('has-ph'); }; ph.onerror = () => sq.classList.remove('has-ph'); ph.src = want; }
          else ph.removeAttribute('src');
          at.textContent = '';
        }
        if (rev && at.textContent !== (S.q.answer || '')) { at.textContent = S.q.answer || ''; fit(at, 60, 28); }
        for (const r of ['right', 'wrong']) {
          if (sq.classList.contains(r) !== (S.q.result === r)) sq.classList.toggle(r, S.q.result === r);
        }
        if (S.q.result) {
          sq.querySelector('.sw').textContent = S.q.result === 'right' ? 'Correct!' : 'Wrong!';
          sq.querySelector('.ss').textContent = sq.querySelector('.sub-' + S.q.result).innerHTML.replace(/&amp;/g, '&').replace(/&#39;/g, "'");
        }
      }
      // wheel spin
      const rot = ctr.querySelector('.wheel .rot');
      if (rot && !S.spin && !spinSeen) { spinSeen = -1; const cap = ctr.querySelector('.cap'), at = S.teams[S.turn] || S.teams[0]; if (cap) cap.innerHTML = `<b>${esc(at.name)}</b> — spin the wheel`; }
      if (rot && S.spin) {
        const sp = S.spin, now = Date.now(), end = sp.t0 + sp.dur * 1000;
        if (sp.t0 !== spinSeen) {
          spinSeen = sp.t0;
          clearTimeout(landTimer);
          ctr.querySelectorAll('.slice.land').forEach(s => s.classList.remove('land'));
          const left = (end - now) / 1000;
          if (left > 0.3 && sp.from != null) {
            rot.style.transition = 'none'; rot.style.transform = `rotate(${sp.from}deg)`; rot.getBoundingClientRect();
            rot.style.transition = ''; rot.style.transitionDuration = left + 's'; rot.style.transform = `rotate(${sp.rot}deg)`;
            tickSpin(sp.from, sp.rot, left, ctr.querySelectorAll('.wheel .slice').length);
          } else { rot.style.transition = 'none'; rot.style.transform = `rotate(${sp.rot}deg)`; }
          const cap = ctr.querySelector('.cap'), cat = S.cats.find(c => c.id === sp.cat);
          if (cap) cap.textContent = sp.cat ? 'Spinning…' : '';
          const landed = () => {
            const s = sp.cat && ctr.querySelector(`.slice[data-cat="${CSS.escape(sp.cat)}"]`);
            if (s) s.classList.add('land');
            if (cap) cap.innerHTML = cat ? `<b>${esc(cat.name)}</b>` : '';
          };
          const at = S.teams[S.turn] || S.teams[0];
          if (left > 0) landTimer = setTimeout(landed, left * 1000);
          else if (now - end < 4000) landed();
          else if (cap) cap.innerHTML = `<b>${esc(at.name)}</b> — spin the wheel`;
        }
      }
      } // end tp
      // sound
      if (S.sfx && sfxN != null && S.sfx.n > sfxN && Date.now() - S.sfx.t < 8000) play(S.sfx.kind);
      sfxN = S.sfx ? S.sfx.n : (sfxN ?? 0);
      // scores
      for (const side of ['left', 'right']) {
        const t = S.teams.find(x => x.side === side);
        const box = sc[side];
        if (!t) { box.innerHTML = ''; scKey[side] = ''; continue; }
        const prev = lastWon[t.id];
        const gm = S.game || 'tp';
        const fresh = gm === 'tp' ? (Array.isArray(prev) ? t.won.filter(id => !prev.includes(id)) : []) : (prev != null && prev !== t.pts ? ['x'] : []);
        const k = JSON.stringify([gm, t.name, t.color, t.won, S.cats, S.need, t.pts, t.strikes, t.out, S.strikesMax]);
        if (k !== scKey[side]) {
          scKey[side] = k; box.innerHTML = scoreHTML(S, t, fresh);
          fit(box.querySelector('.nm span'), 27, 16);
        }
        lastWon[t.id] = gm === 'tp' ? t.won.slice() : t.pts;
        box.style.setProperty('--tc', t.color);
        box.classList.toggle('at', (gm !== 'tp' || S.scene !== 'win') && !S.noTurn && S.teams[S.turn]?.id === t.id);
      }
    }
    return { el, render, play, setSound: v => { opts.sound = v; }, setTicks: v => { opts.ticks = v; if (v) ac(); }, unlock: () => ac() };
  }

  // ════════════════════════════════════════════════════════════════════
  //  TRANSPORT
  // ════════════════════════════════════════════════════════════════════
  function hubOf(params) { return (params.get('hub') || HUB_DEFAULT).replace(/\/$/, ''); }
  function publisher(hub, getRoom, onStatus) {
    let bc = null, bcRoom = null, inflight = 0;
    return async payload => {
      const room = getRoom();
      if (bcRoom !== room) { try { bc && bc.close(); bc = new BroadcastChannel('tp-' + room); bcRoom = room; } catch { bc = null; } }
      try { bc && bc.postMessage(payload); } catch {}
      const my = ++inflight;
      onStatus('sending…', '');
      try {
        const r = await fetch(`${hub}/r/${encodeURIComponent('tp-' + room)}`, { method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(6000) });
        const j = await r.json().catch(() => ({}));
        if (my !== inflight) return;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        onStatus(`sent · ${j.sent ?? 0} screen${j.sent === 1 ? '' : 's'} connected`, 'ok');
      } catch {
        if (my === inflight) onStatus('relay unreachable — OBS will not update (a display window on this computer still will)', 'bad');
      }
    };
  }
  function subscribe(hub, room, apply) {
    try { new BroadcastChannel('tp-' + room).onmessage = e => apply(e.data); } catch {}
    const url = `${hub}/r/${encodeURIComponent('tp-' + room)}`;
    let backoff = 2000;
    const open = () => {
      try {
        const ws = new WebSocket(url.replace(/^http/, 'ws'));
        ws.onopen = () => { backoff = 2000; };
        ws.onmessage = ev => { try { apply(JSON.parse(ev.data)); } catch {} };
        ws.onclose = () => { setTimeout(open, backoff); backoff = Math.min(backoff * 2, 30000); };
      } catch { setTimeout(open, backoff); }
    };
    open();
    const poll = async () => {
      try {
        const r = await fetch(url + '?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        const t = await r.text();
        if (t && t !== 'null') apply(JSON.parse(t));
      } catch {}
    };
    poll();
    setInterval(poll, 30000);
  }

  return { BUILD, fit, wrap, HUB_DEFAULT, CENTER, SIDES, CAT_COLORS, defaultCats, DEFAULT_TEAMS, uid, esc, pieSVG, slicePath, createStage, hubOf, publisher, subscribe };
})();
