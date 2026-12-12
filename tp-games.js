// The two extra games that share the Trivial Pursuit stage: Savant Guess Who (sv) and MLB Pinpoint (pp).
// Each renders into the centre box; the score bars on the cam lines come from tp.js.
// Photos are ESPN (MLB pulled its headshots during the lockout); every Savant number still comes from Savant via savant.js.
window.TP_PHOTO = (() => {
  'use strict';
  const LS = 'tp-espn-v1';
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(LS)) || {}; } catch {}
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(cache)); } catch {} };
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\(.*?\)/g, '').replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z]/g, '');
  const url = id => `https://a.espncdn.com/i/headshots/mlb/players/full/${id}.png`;
  // ESPN's site search covers retired players too (the common/v3 player search only has active ones)
  async function byName(name) {
    const q = String(name || '').replace(/\(.*?\)/g, '').trim();
    if (!q) return null;
    const k = norm(q);
    if (k in cache) return cache[k];
    try {
      const r = await fetch(`https://site.web.api.espn.com/apis/search/v2?query=${encodeURIComponent(q)}&limit=8&type=player`, { signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      let hit = null;
      for (const g of j.results || []) for (const c of g.contents || []) {
        if (hit || (c.defaultLeagueSlug || '') !== 'mlb' || norm(c.displayName) !== k) continue;
        const id = (String(c.uid || '').match(/~a:(\d+)/) || [])[1];
        if (id) hit = { id, img: (c.image && c.image.default) ? url(id) : null, name: c.displayName };
      }
      cache[k] = hit; save();
      return hit;
    } catch { return null; }
  }
  // Pinpoint lists: the prebuilt map (pp-photos.js) first — ESPN, else Baseball-Reference — then a live ESPN search
  let ppIdx = null;
  function fromMap(name) {
    const P = window.PP_PHOTOS; if (!P) return null;
    if (!ppIdx) { ppIdx = {}; for (const k in P.m) { const nk = norm(k); ppIdx[nk] = nk in ppIdx ? null : P.m[k]; } }
    const v = P.m[name] || ppIdx[norm(name)];
    if (!v) return null;
    const img = v[0] === 'e' ? url(v.slice(1)) : v[0] === 'h' ? `https://www.baseball-reference.com/req/${P.req}/images/headshots/${v.slice(1)}.jpg` : 'https://www.baseball-reference.com/req/' + v.slice(1);
    return { img, name };
  }
  async function forList(name) { return fromMap(name) || byName(name); }
  // MLBAM id → ESPN via the shared Savant Spotlight map, then by name
  async function byMlbam(id, name) {
    const e = window.SS_PHOTOS && window.SS_PHOTOS.e && window.SS_PHOTOS.e[id];
    if (e) return { id: e, img: url(e), name };
    return byName(name);
  }
  // Trivia answers: only a player gets a photo. "Shea Langeliers, Cristian Pache…" → first name in the list.
  async function forAnswer(answer) {
    const first = String(answer || '').replace(/\(.*?\)/g, '').split(/,| and | & |\//)[0].trim();
    if (!first || first.split(/\s+/).length < 2) return null;
    return byName(first);
  }
  return { byName, byMlbam, forAnswer, forList, fromMap, norm, url };
})();

window.TP_GAMES = (() => {
  'use strict';
  const MARK_SV = `<svg viewBox="0 0 120 60" height="58"><rect x="4" y="22" width="112" height="16" rx="8" fill="#dfe5ec"/><rect x="4" y="22" width="86" height="16" rx="8" fill="#d22d49"/>
    <circle cx="90" cy="30" r="24" fill="#d22d49" stroke="#fff" stroke-width="4"/><text x="90" y="40" text-anchor="middle" style="font:700 28px Oswald,sans-serif;fill:#fff">99</text></svg>`;
  const MARK_PP = `<svg viewBox="0 0 70 60" height="58"><path d="M35 3l8.6 17.8 19.4 2.6-14.1 13.5 3.5 19.3L35 47l-17.4 9.2 3.5-19.3L7 23.4l19.4-2.6z" fill="#e9b949" stroke="#173a5e" stroke-width="4" stroke-linejoin="round"/>
    <text x="35" y="40" text-anchor="middle" style="font:700 22px Oswald,sans-serif;fill:#173a5e">#</text></svg>`;
  const STAR = (rank, size = 190) => `<svg class="star" viewBox="0 0 100 100" width="${size}" height="${size}"><path d="M50 3l12.6 26 28.6 3.9-20.8 20 5.1 28.4L50 67.8 24.5 81.3l5.1-28.4-20.8-20 28.6-3.9z" fill="#e9b949" stroke="#173a5e" stroke-width="4" stroke-linejoin="round"/>
    <text x="50" y="${String(rank).length > 2 ? 58 : 60}" text-anchor="middle" style="font:700 ${String(rank).length > 2 ? 22 : 28}px Oswald,sans-serif;fill:#173a5e">#${rank}</text></svg>`;
  const SIL = `<svg class="sil" viewBox="0 0 200 220"><circle cx="100" cy="72" r="46" fill="rgba(255,255,255,.28)"/><path d="M20 220c6-60 40-92 80-92s74 32 80 92z" fill="rgba(255,255,255,.28)"/></svg>`;
  const last = n => { const p = String(n).replace(/\(.*?\)/g, '').trim().split(/\s+/); return p.length > 1 && /^(jr\.?|sr\.?|ii|iii|iv)$/i.test(p[p.length - 1]) ? p[p.length - 2] : p[p.length - 1]; };
  const clean = n => String(n || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const team = (S, id) => S.teams.find(t => t.id === id);
  const src_ = u => /espncdn/.test(u) ? 'es' : 'bb';
  const photoHTML = src => SIL + (src ? `<img class="ph ${src_(src)}" src="${src}" alt="" onerror="this.parentNode.classList.remove('has');this.remove()">` : '');

  // ═════════════════════════ SAVANT GUESS WHO ═════════════════════════
  let svLoad = null;
  function svReady(rerender) {
    if (typeof SV === 'undefined') return false;
    if (SV.all().length) return true;
    if (!svLoad) svLoad = SV.load(() => {}).then(() => rerender()).catch(() => { svLoad = null; });
    return false;
  }
  const SV_TITLES = {
    card: ['PERCENTILE RANKINGS', 'no name attached'], halfcard: ['PERCENTILE RANKINGS', 'the top half of it'],
    arsenal: ['PITCH ARSENAL', 'usage and velocity'], swingpath: ['SWING PATH', 'attack angle and swing tilt'],
    attackdir: ['ATTACK DIRECTION', 'which way the bat is going at contact'], stance: ['BATTING STANCE', "top down · depth against the league's range"],
    armangle: ['ARM SLOT', 'where the ball comes from'], profile: ['BATTED BALL PROFILE', 'off the bat, and where it goes'],
    spray: ['SPRAY CHART', 'every ball in play'], zone: ['STRIKEOUT LOCATIONS', "catcher's view"], face: ['COMING INTO FOCUS', ''],
  };
  async function paintSV(host, titleEl, subEl, v, p, isStale) {
    const set = (t, s) => { titleEl.textContent = t; subEl.textContent = s || ''; };
    const kind = v.visual;
    if (!v || (!kind && !v.text)) { host.innerHTML = '<div class="vempty">FIRST CLUE COMING UP</div>'; set('SAVANT GUESS WHO', ''); return; }
    if (v.pitch != null && kind == null) { /* naming a pitch: show the arsenal with that one named */ }
    if (!kind && v.text) {
      set('CLUE', '');
      const cls = v.text.length > 30 ? 'xlong' : v.text.length > 15 ? 'long' : '';
      host.innerHTML = `<div class="factCard"><div class="fl"></div><div class="fv ${cls}"></div></div>`;
      host.querySelector('.fl').textContent = v.label || '';
      host.querySelector('.fv').textContent = v.text;
      return;
    }
    const [t, sub] = SV_TITLES[kind] || ['SAVANT CLUE', ''];
    set(`${SV.year ? SV.year() : ''} ${t}`.trim(), v.mc ? 'whose card is this?' : sub);
    if (!p) { host.innerHTML = '<div class="vempty">LOADING SAVANT…</div>'; return; }
    if (kind === 'card' || kind === 'halfcard') {
      const rows = kind === 'halfcard' ? SV.halfCard(p) : SV.card(p);
      host.innerHTML = '<div class="cardfit"></div>';
      const el = host.firstChild; SV.drawCard(el, rows, { animate: true });
      const u = Math.max(19, Math.min(44, Math.floor(host.clientHeight / (rows.length * 1.12))));
      el.style.setProperty('--u', u + 'px');
      return;
    }
    if (kind === 'arsenal') {
      const shown = v.pitchShown || [];
      host.innerHTML = '<div class="arsfit"></div>';
      SV.drawArsenal(host.firstChild, p.arsenal, { animate: true, hideNames: !v.namesOn, reveal: shown });
      if (shown.length && !v.namesOn) subEl.textContent = `${shown.length} named so far · usage and velocity`;
      if (v.pitch != null) { titleEl.textContent = `${v.label} ${v.text}`.toUpperCase(); subEl.textContent = 'pitch arsenal'; }
      return;
    }
    const diag = { swingpath: '0 0 900 420', attackdir: '-250 -240 500 400', stance: '-260 -250 520 500', armangle: '-250 -262 500 424' }[kind];
    if (diag) {
      host.innerHTML = `<div class="diagWrap"><svg class="sv-diagram" viewBox="${diag}"></svg></div>`;
      const svg = host.querySelector('svg');
      ({ swingpath: SV.drawSwingPath, attackdir: SV.drawAttackDir, stance: SV.drawStance, armangle: SV.drawArmAngle })[kind](svg, p);
      return;
    }
    if (kind === 'profile') { host.innerHTML = '<div class="proffit"></div>'; SV.drawBattedBall(host.firstChild, p); return; }
    if (kind === 'face') {
      const f = Math.max(0, Math.min(1, v.focus ?? 0)), px = (1 - f) * 40;
      subEl.textContent = `${Math.round(f * 100)}% there`;
      host.innerHTML = v.photo ? `<div class="faceWrap"><img src="${v.photo}" style="filter:blur(${px.toFixed(1)}px) saturate(${(0.25 + f * 0.75).toFixed(2)})"></div>` : '<div class="vempty">NO PHOTO ON ESPN</div>';
      return;
    }
    if (kind === 'spray') {
      host.innerHTML = '<div class="sprayfit"><svg class="sv-spray"></svg><div class="sv-legend"></div></div>';
      const pts = await SV.fetchSpray(p.id).catch(() => []);
      if (isStale()) return;
      const n = SV.drawSpray(host.querySelector('svg'), pts, { animate: true });
      host.querySelector('.sv-legend').innerHTML = SV.legendHTML(20, true);
      subEl.textContent = `${n} balls in play`;
      return;
    }
    if (kind === 'zone') {
      host.innerHTML = '<div class="sv-zone zonefit"><canvas></canvas><svg></svg></div>';
      const pts = await SV.fetchZone(p.id, 'k').catch(() => []);
      if (isStale()) return;
      SV.drawZone(host.querySelector('.sv-zone'), pts, { heat: true, animate: true });
      subEl.textContent = `${pts.length} strikeouts · catcher's view`;
      return;
    }
    host.innerHTML = '<div class="vempty">—</div>';
  }

  function renderSV({ ctr, S, esc, fit, header, rerender, st }) {
    const sv = S.sv || {};
    const ready = svReady(rerender);
    const at = S.teams[S.turn] || S.teams[0];
    const mode = sv.mode || 'gw', mc = mode === 'mc';
    const TITLE = { gw: 'Savant Guess Who', mc: 'Whose Card Is It?', kz: 'Name That Arm' }[mode];
    const tag = sv.reveal ? '' : !sv.pid ? '' : mc ? `${at.name} picks · worth ${sv.worth ?? 0}` : `Clue ${sv.n || 0} · worth ${sv.worth ?? 0}`;
    const frame = `sv|${mode}|${tag}|${at.id}`;
    if (st.frame !== frame) {
      const keep = st.frame && st.mode === mode && ctr.querySelector('.s-sv');
      st.mode = mode;
      st.frame = frame;
      if (!keep) {
        ctr.innerHTML = `<div class="scene s-sv m-${mode}">${header(TITLE, tag, at.color, MARK_SV)}
          <div class="svscr"><div class="svh"><div><div class="svt"></div><div class="svs"></div></div><div class="svn"></div></div>
            <div class="svmid"><div class="svb"></div>${mc ? '<div class="mcch"></div>' : ''}</div>
            <div class="svfoot"></div></div>
          <div class="rv"></div></div>`;
        st.vis = '';
      } else {
        const h = ctr.querySelector('.hdr'); h.outerHTML = header(TITLE, tag, at.color, MARK_SV);
      }
    }
    const root = ctr.querySelector('.s-sv');
    // ladder dots
    const foot = root.querySelector('.svfoot');
    const fk = `${sv.n}|${sv.max}|${sv.worth}`;
    if (foot.dataset.k !== fk) {
      foot.dataset.k = fk;
      foot.innerHTML = mc ? '' : sv.pid ? `<span class="k">CLUES</span><span class="dots">${Array.from({ length: Math.min(sv.max || 0, 20) }, (_, i) => `<i class="${i < (sv.n || 0) ? 'on' : ''}"></i>`).join('')}</span>
        <span class="w">${sv.worth ?? 0}<small>PTS IF YOU GET IT NOW</small></span>` : '';
    }
    root.querySelector('.svn').textContent = mc ? (sv.pid ? 'A · B · C · D' : '') : sv.pid && sv.n ? `CLUE ${sv.n}` : '';
    if (mc) {
      const box = root.querySelector('.mcch'), opts = (sv.mc && sv.mc.opts) || [];
      const mk = JSON.stringify([opts, sv.by, S.teams.map(t => t.color + t.name)]);
      if (box.dataset.k !== mk) {
        box.dataset.k = mk;
        box.innerHTML = opts.map((o, i) => {
          const wt = o.wrong && team(S, o.wrong), win = o.ok && sv.result === 'right' && team(S, sv.by);
          return `<div class="mco${o.ok ? ' ok' : ''}${o.ok === false ? ' out' : ''}${wt ? ' no' : ''}" ${wt ? `style="--tc:${esc(wt.color)}"` : win ? `style="--tc:${esc(win.color)}"` : ''}>
            <div class="mcph${o.photo ? ' has' : ''}" style="--pc:${esc(o.color || '#ffffff')}">${photoHTML(o.photo)}</div><b class="mcl">${'ABCD'[i]}</b>
            <div class="mctx"><div class="mcn">${esc(o.name)}</div><div class="mcm">${esc(o.meta || '')}</div></div>
            ${wt ? `<div class="mctag">✕ ${esc(wt.name)}</div>` : o.ok && sv.result ? `<div class="mctag good">${win ? `+${sv.got} ${esc(win.name)}` : 'THE ANSWER'}</div>` : ''}</div>`;
        }).join('');
        box.querySelectorAll('.mcn').forEach(e => fit(e, 34, 18));
      }
    }
    // visual
    const v = sv.clue || {};
    const vk = JSON.stringify([sv.pid, sv.n, v, ready]);
    if (st.vis !== vk) {
      st.vis = vk; const seq = st.seq = (st.seq || 0) + 1;
      const p = ready && sv.pid ? SV.get(sv.pid) : null;
      paintSV(root.querySelector('.svb'), root.querySelector('.svt'), root.querySelector('.svs'), sv.pid ? (mc ? { visual: 'card', mc: true } : v) : {}, p, () => st.seq !== seq)
        .catch(() => { root.querySelector('.svb').innerHTML = '<div class="vempty">SAVANT DIDN\'T ANSWER — TRY THE NEXT CLUE</div>'; });
      if (sv.pid && !ready) root.querySelector('.svb').innerHTML = '<div class="vempty">LOADING SAVANT…</div>';
    }
    // reveal
    const rv = root.querySelector('.rv');
    const rk = JSON.stringify([mc ? null : sv.reveal, sv.result]);
    if (rv.dataset.k !== rk) {
      rv.dataset.k = rk;
      const r = mc ? null : sv.reveal;
      root.classList.toggle('revd', !!r);
      if (r) {
        const t = team(S, sv.by);
        rv.innerHTML = `<div class="rvph" style="--pc:${esc(r.color || '#173a5e')}">${photoHTML(r.photo)}</div>
          <div class="rvtx"><small>IT WAS</small><div class="rvn">${esc(r.name)}</div><div class="rvm">${esc(r.meta || '')}</div>
          ${sv.result === 'right' && t ? `<div class="rvp" style="--tc:${esc(t.color)}">+${sv.got} for ${esc(t.name)}</div>` : ''}</div>
          ${sv.result ? `<div class="stamp2 ${sv.result}">${sv.result === 'right' ? 'Correct!' : 'Nobody got it'}</div>` : ''}`;
        fit(rv.querySelector('.rvn'), 86, 40);
      } else rv.innerHTML = '';
    }
  }

  // ═════════════════════════ PINPOINT ═════════════════════════
  function renderPP({ ctr, S, esc, fit, header, st }) {
    const pp = S.pp || {};
    const at = S.teams[S.turn] || S.teams[0];
    const allOut = S.teams.every(t => t.out);
    const tag = !pp.size ? '' : allOut || pp.full ? 'Round over' : `${at.name} up`;
    const hk = `${tag}|${at.id}|${pp.title}|${pp.stat}|${pp.size}`;
    if (st.hk !== hk) {
      st.hk = hk;
      ctr.innerHTML = `<div class="scene s-pp">${header('MLB Pinpoint', tag, at.color, MARK_PP)}
        <div class="ppband"><div class="ppt"></div><div class="pps"></div></div>
        <div class="ppbody"><div class="ppcard"></div><div class="ppgrid"></div></div></div>`;
      st.card = st.grid = '';
      const t = ctr.querySelector('.ppt'); t.textContent = pp.title || 'Load a list on the control page';
      ctr.querySelector('.pps').innerHTML = pp.size ? `<b>TOP ${pp.size}</b>${esc(pp.stat || '')}` : '';
      fit(t, 46, 26);
    }
    const root = ctr.querySelector('.s-pp');
    const card = pp.card;
    root.classList.toggle('hascard', !!card);
    const ck = JSON.stringify(card);
    if (st.card !== ck) {
      st.card = ck;
      const el = root.querySelector('.ppcard');
      if (card) {
        const t = team(S, card.t) || at;
        el.innerHTML = `<div class="ppph" style="--pc:${esc(t.color)}">${photoHTML(card.photo)}</div>
          <div class="ppinfo"><div class="ppwho" style="--tc:${esc(t.color)}">${esc(t.name)}</div><div class="ppn"></div>
            ${card.hit ? `<div class="ppv"><b>${esc(card.v)}</b> ${esc(pp.stat || '')}</div><div class="pppts">+${card.r} PTS</div>`
                       : `<div class="ppmiss">NOT ON THE LIST</div>`}</div>
          ${card.hit ? `<div class="ppstar">${STAR(card.r)}</div>` : '<div class="ppx">✕</div>'}
          ${card.hit && card.r === pp.size ? '<div class="pppin">PINPOINT!</div>' : ''}`;
        const n = el.querySelector('.ppn'); n.textContent = clean(card.n); fit(n, 72, 26);
        el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
        el.classList.toggle('miss', !card.hit);
      } else el.innerHTML = '';
    }
    const gk = JSON.stringify([pp.size, pp.found, pp.full, card && card.n, S.teams.map(t => t.color)]);
    if (st.grid !== gk) {
      st.grid = gk;
      const n = pp.size || 0, grid = root.querySelector('.ppgrid');
      const cols = n <= 10 ? 2 : n <= 20 ? 4 : n <= 30 ? 5 : n <= 50 ? 7 : 10, rows = Math.ceil(n / cols);
      grid.dataset.cols = cols;
      grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
      grid.classList.toggle('dense', cols >= 10);
      const found = {}; (pp.found || []).forEach(f => { found[f.r] = f; });
      const full = {}; (pp.full || []).forEach(f => { (full[f.r] = full[f.r] || []).push(f); });
      const last = (pp.found || [])[pp.found.length - 1];
      grid.innerHTML = Array.from({ length: n }, (_, i) => {
        const r = i + 1, f = found[r], u = !f && full[r] && full[r][0], x = f || u;
        const t = f && team(S, f.t);
        if (!x) return `<div class="cell"><span class="r0">${r}</span></div>`;
        const nm = clean(x.n).split(/\s+/), ln = nm.length > 1 ? nm.pop() : nm[0], fn = nm.length && nm[0] !== ln ? nm.join(' ') : '';
        const sfx = /^(jr\.?|sr\.?|ii|iii|iv)$/i.test(ln) && fn ? fn.split(' ').pop() + ' ' + ln : ln, fst = sfx !== ln ? fn.split(' ').slice(0, -1).join(' ') : fn;
        return `<div class="cell${f ? ' got' : ' miss'}${f && last && f.r === last.r && f.n === last.n ? ' new' : ''}" ${t ? `style="--tc:${esc(t.color)}"` : ''}>
          <div class="cph">${x.ph ? `<img class="${src_(x.ph)}" src="${esc(x.ph)}" alt="" onerror="this.parentNode.classList.remove('has');this.remove()">` : SIL}</div>
          <span class="rk">${r}</span>
          <div class="ctx"><span class="fn">${esc(fst)}</span><span class="ln">${esc(sfx)}</span><span class="v">${esc(x.v)}${f ? ` · <b>+${r}</b>` : ''}</span></div></div>`;
      }).join('');
      grid.querySelectorAll('.fn, .ln, .v').forEach(e => { let fs = parseFloat(getComputedStyle(e).fontSize); while (e.scrollWidth > e.clientWidth + 1 && fs > 8) { fs -= .5; e.style.fontSize = fs + 'px'; } });
      root.classList.toggle('dense', cols >= 10);
    }
  }
  const last_ = last;

  return { sv: { render: renderSV }, pp: { render: renderPP } };
})();
