/* =====================================================================
   savant.js — shared data + drawing layer for Savant Guess Who
   (Talkin' Baseball).  Loaded by both control.html and display.html.

   Everything comes live off Baseball Savant and the MLB Stats API, both
   of which send `access-control-allow-origin: *`, so a browser — including
   the one inside an OBS Browser Source — can read them directly. There is
   no build step and no checked-in dataset to go stale.

   Two tiers of fetching:
     BULK   — six league-wide tables pulled once at load and cached in
              localStorage for six hours. ~1.5MB. Every percentile card,
              stat line, bio and pitch arsenal for the season lives here.
     ROUND  — a player's batted balls (spray chart) or strikeout pitches
              (zone chart) are pulled per player, ~120KB each, and cached
              in memory. Savant serves these behind Cloudflare with a
              20-minute cache, so the control page and the overlay asking
              for the same player is one origin hit, not two.

   The ntfy payload never carries any of it. Percentile numbers are small
   enough to travel (a card is ~15 ints); spray and zone data are not, so
   the overlay refetches those by player id. See the transport notes in
   control.html — ntfy turns anything over 4KB into a file attachment,
   which the overlay would not be able to read.
   ===================================================================== */
const SV = (() => {

/* Derived, not hardcoded: through April the newest season has barely any
   Statcast on it, so "current" means last year until the numbers exist. This
   is also what stops the whole thing quietly breaking on 1 January. */
const SEASON = (() => {
  const d = new Date();
  return (d.getMonth() + 1) < 5 ? d.getFullYear() - 1 : d.getFullYear();
})();
const FIRST_STATCAST = 2015;         /* percentile cards start here */
let YEAR = SEASON;                   /* the season currently loaded */
const SAVANT = 'https://baseballsavant.mlb.com';
const STATSAPI = 'https://statsapi.mlb.com/api/v1';
const CACHE_KEY = 'sgw_bulk_v7';
/* Savant recomputes once a day, so the cache is keyed to the calendar day
   rather than an age in hours: open the app tomorrow and you get tomorrow's
   numbers, open it twice in an afternoon and it costs nothing. */
const CACHE_TTL = 26 * 3600 * 1000;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};

/* ---------------------------------------------------------------
   RELAYS

   ntfy's anonymous rate limit is per server, per IP, and a public instance
   can also simply be having a bad day — ntfy.sh handed out 429s during
   testing while three mirrors answered fine. One relay is therefore a single
   point of failure in the middle of a taping.

   So the control page publishes the same message to every relay at once and
   the overlay subscribes to all of them, taking whichever copy lands first.
   Independent rate budgets, independent uptime: it takes all of them failing
   together to stop the show. Every payload carries a sequence number so the
   duplicate copies collapse and a slow relay can't deliver stale state on top
   of newer state.

   All of these were checked for `access-control-allow-origin: *` on POST, a
   working `/json?poll=` read-back, and live SSE delivery.
   --------------------------------------------------------------- */
const RELAYS = [
  { host:'ntfy.sh',          label:'ntfy.sh' },
  { host:'ntfy.envs.net',    label:'envs.net' },
  { host:'ntfy.mzte.de',     label:'mzte.de' },
  { host:'ntfy.hostux.net',  label:'hostux' }
];

/* ---------------------------------------------------------------
   CSV — Savant's first column is literally named "last_name, first_name",
   so a split(',') parser mangles the header and every name in the file.
   --------------------------------------------------------------- */
function parseCSV(text){
  if(text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let row = [], field = '', q = false;
  for(let i = 0; i < text.length; i++){
    const c = text[i];
    if(q){
      if(c === '"'){ if(text[i+1] === '"'){ field += '"'; i++; } else q = false; }
      else field += c;
    } else if(c === '"') q = true;
    else if(c === ','){ row.push(field); field = ''; }
    else if(c === '\n'){ row.push(field); field = ''; if(row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else if(c !== '\r') field += c;
  }
  row.push(field);
  if(row.length > 1 || row[0] !== '') rows.push(row);
  if(!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => {
    const o = {};
    head.forEach((h, i) => o[h] = (r[i] === undefined ? '' : r[i]));
    return o;
  });
}

const num = v => (v === '' || v === null || v === undefined || isNaN(+v)) ? null : +v;

/* Every request gets a deadline. Without one a single stalled fetch hangs the
   whole load with no error and no feedback — the app just sits there, which is
   worse than failing. */
const FETCH_TIMEOUT = 20000;
function timedFetch(url, ms){
  if(typeof AbortController === 'undefined') return fetch(url);
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms || FETCH_TIMEOUT);
  return fetch(url, { signal:ac.signal }).finally(() => clearTimeout(t));
}
async function getCSV(url){
  const res = await timedFetch(url);
  if(!res.ok) throw new Error(`${res.status} ${url.slice(0,70)}`);
  return parseCSV(await res.text());
}
async function getJSON(url){
  const res = await timedFetch(url);
  if(!res.ok) throw new Error(`${res.status} ${url.slice(0,70)}`);
  return res.json();
}

/* ---------------------------------------------------------------
   THE CARD — which rows a Savant percentile card shows, in order,
   what to call them, and how to print the raw value underneath.
   `val` is the key in the custom-leaderboard table that holds the
   actual number behind the percentile.
   --------------------------------------------------------------- */
const FMT = {
  three: v => (v === null ? '—' : (+v).toFixed(3).replace(/^0/, '')),
  one:   v => (v === null ? '—' : (+v).toFixed(1)),
  pct1:  v => (v === null ? '—' : (+v).toFixed(1) + '%'),
  int:   v => (v === null ? '—' : Math.round(v)),
  mph:   v => (v === null ? '—' : (+v).toFixed(1) + ' mph'),
  ftsec: v => (v === null ? '—' : (+v).toFixed(1) + ' ft/s'),
  ft:    v => (v === null ? '—' : (+v).toFixed(1) + ' ft'),
  rpm:   v => (v === null ? '—' : Math.round(v) + ' rpm'),
  deg:   v => (v === null ? '—' : (+v).toFixed(1) + '°'),
  era:   v => (v === null ? '—' : (+v).toFixed(2)),
  plain: v => (v === null ? '—' : v)
};

const BAT_ROWS = [
  { k:'xwoba',            lab:'xwOBA',              val:'xwoba',                f:'three' },
  { k:'xba',              lab:'xBA',                val:'xba',                  f:'three' },
  { k:'xslg',             lab:'xSLG',               val:'xslg',                 f:'three' },
  { k:'exit_velocity',    lab:'Avg Exit Velocity',  val:'exit_velocity_avg',    f:'mph'   },
  { k:'max_ev',           lab:'Max Exit Velocity',  val:'max_ev_computed',      f:'mph'   },
  { k:'brl_percent',      lab:'Barrel %',           val:'barrel_batted_rate',   f:'pct1'  },
  { k:'hard_hit_percent', lab:'Hard Hit %',         val:'hard_hit_percent',     f:'pct1'  },
  { k:'bat_speed',        lab:'Bat Speed',          val:'avg_swing_speed',      f:'mph'   },
  { k:'squared_up_rate',  lab:'Squared-Up %',       val:'squared_up_contact', f:'pct1'  },
  { k:'swing_length',     lab:'Swing Length',       val:'avg_swing_length',     f:'ft'    },
  { k:'chase_percent',    lab:'Chase Rate',         val:'oz_swing_percent',     f:'pct1'  },
  { k:'whiff_percent',    lab:'Whiff %',            val:'whiff_percent',        f:'pct1'  },
  { k:'k_percent',        lab:'K %',                val:'k_percent',            f:'pct1'  },
  { k:'bb_percent',       lab:'BB %',               val:'bb_percent',           f:'pct1'  },
  { k:'sprint_speed',     lab:'Sprint Speed',       val:'sprint_speed',         f:'ftsec' },
  { k:'arm_strength',     lab:'Arm Strength',       val:'arm_strength_val',     f:'mph'   },
  { k:'oaa',              lab:'Outs Above Average', val:'oaa_val',              f:'int'   }
];

const PIT_ROWS = [
  { k:'xera',             lab:'xERA',               val:'xera',                 f:'era'   },
  { k:'xwoba',            lab:'xwOBA',              val:'xwoba',                f:'three' },
  { k:'xba',              lab:'xBA',                val:'xba',                  f:'three' },
  { k:'xslg',             lab:'xSLG',               val:'xslg',                 f:'three' },
  { k:'k_percent',        lab:'K %',                val:'k_percent',            f:'pct1'  },
  { k:'bb_percent',       lab:'BB %',               val:'bb_percent',           f:'pct1'  },
  { k:'whiff_percent',    lab:'Whiff %',            val:'whiff_percent',        f:'pct1'  },
  { k:'chase_percent',    lab:'Chase Rate',         val:'oz_swing_percent',     f:'pct1'  },
  { k:'brl_percent',      lab:'Barrel %',           val:'barrel_batted_rate',   f:'pct1'  },
  { k:'exit_velocity',    lab:'Avg Exit Velocity',  val:'exit_velocity_avg',    f:'mph'   },
  { k:'hard_hit_percent', lab:'Hard Hit %',         val:'hard_hit_percent',     f:'pct1'  },
  { k:'fb_velocity',      lab:'Fastball Velo',      val:'fastball_avg_speed',   f:'mph'   },
  { k:'fb_spin',          lab:'Fastball Spin',      val:'fastball_avg_spin',    f:'rpm'   },
  { k:'curve_spin',       lab:'Curve Spin',         val:null,                   f:'rpm'   },
  { k:'arm_strength',     lab:'Arm Strength',       val:'arm_strength_val',     f:'mph'   }
];

/* ---------------------------------------------------------------
   TEAMS — colours for the reveal, plus league/division so the
   clue ladder can hand out "he's in the AL East" as a hint.
   --------------------------------------------------------------- */
const TEAMS = {
  108:{ab:'LAA',n:'Angels',      c:'#BA0021',c2:'#003263',lg:'AL',div:'West'},
  109:{ab:'ARI',n:'D-backs',     c:'#A71930',c2:'#E3D4AD',lg:'NL',div:'West'},
  110:{ab:'BAL',n:'Orioles',     c:'#DF4601',c2:'#000000',lg:'AL',div:'East'},
  111:{ab:'BOS',n:'Red Sox',     c:'#BD3039',c2:'#0C2340',lg:'AL',div:'East'},
  112:{ab:'CHC',n:'Cubs',        c:'#0E3386',c2:'#CC3433',lg:'NL',div:'Central'},
  113:{ab:'CIN',n:'Reds',        c:'#C6011F',c2:'#000000',lg:'NL',div:'Central'},
  114:{ab:'CLE',n:'Guardians',   c:'#00385D',c2:'#E50022',lg:'AL',div:'Central'},
  115:{ab:'COL',n:'Rockies',     c:'#33006F',c2:'#C4CED4',lg:'NL',div:'West'},
  116:{ab:'DET',n:'Tigers',      c:'#0C2340',c2:'#FA4616',lg:'AL',div:'Central'},
  117:{ab:'HOU',n:'Astros',      c:'#EB6E1F',c2:'#002D62',lg:'AL',div:'West'},
  118:{ab:'KC', n:'Royals',      c:'#004687',c2:'#BD9B60',lg:'AL',div:'Central'},
  119:{ab:'LAD',n:'Dodgers',     c:'#005A9C',c2:'#EF3E42',lg:'NL',div:'West'},
  120:{ab:'WSH',n:'Nationals',   c:'#AB0003',c2:'#14225A',lg:'NL',div:'East'},
  121:{ab:'NYM',n:'Mets',        c:'#002D72',c2:'#FF5910',lg:'NL',div:'East'},
  133:{ab:'ATH',n:"Athletics",   c:'#003831',c2:'#EFB21E',lg:'AL',div:'West'},
  134:{ab:'PIT',n:'Pirates',     c:'#27251F',c2:'#FDB827',lg:'NL',div:'Central'},
  135:{ab:'SD', n:'Padres',      c:'#2F241D',c2:'#FFC425',lg:'NL',div:'West'},
  136:{ab:'SEA',n:'Mariners',    c:'#0C2C56',c2:'#005C5C',lg:'AL',div:'West'},
  137:{ab:'SF', n:'Giants',      c:'#FD5A1E',c2:'#27251F',lg:'NL',div:'West'},
  138:{ab:'STL',n:'Cardinals',   c:'#C41E3A',c2:'#0C2340',lg:'NL',div:'Central'},
  139:{ab:'TB', n:'Rays',        c:'#092C5C',c2:'#8FBCE6',lg:'AL',div:'East'},
  140:{ab:'TEX',n:'Rangers',     c:'#003278',c2:'#C0111F',lg:'AL',div:'West'},
  141:{ab:'TOR',n:'Blue Jays',   c:'#134A8E',c2:'#E8291C',lg:'AL',div:'East'},
  142:{ab:'MIN',n:'Twins',       c:'#002B5C',c2:'#D31145',lg:'AL',div:'Central'},
  143:{ab:'PHI',n:'Phillies',    c:'#E81828',c2:'#002D72',lg:'NL',div:'East'},
  144:{ab:'ATL',n:'Braves',      c:'#CE1141',c2:'#13274F',lg:'NL',div:'East'},
  145:{ab:'CWS',n:'White Sox',   c:'#27251F',c2:'#C4CED4',lg:'AL',div:'Central'},
  146:{ab:'MIA',n:'Marlins',     c:'#00A3E0',c2:'#000000',lg:'NL',div:'East'},
  147:{ab:'NYY',n:'Yankees',     c:'#003087',c2:'#0C2340',lg:'AL',div:'East'},
  158:{ab:'MIL',n:'Brewers',     c:'#12284B',c2:'#FFC52F',lg:'NL',div:'Central'}
};

/* Cities east of the Mississippi — a yes/no question that actually
   narrows the board, unlike "is he in the AL". */
const EAST_OF_MISSISSIPPI = new Set([110,111,112,113,114,116,120,121,134,139,141,142,143,144,145,146,147,158,138]);

const headshot = id => `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:67:current.png/w_426,q_auto:best/v1/people/${id}/headshot/67/current`;
const silo     = id => `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:silo:current.png/w_426,q_auto:best/v1/people/${id}/headshot/silo/current`;

/* ---------------------------------------------------------------
   BULK LOAD
   --------------------------------------------------------------- */
const BAT_SEL = ['player_age','ab','pa','hit','single','double','triple','home_run','strikeout','walk',
  'k_percent','bb_percent','batting_avg','slg_percent','on_base_percent','on_base_plus_slg','xba','xslg',
  'xwoba','xobp','xiso','exit_velocity_avg','launch_angle_avg','sweet_spot_percent','barrel_batted_rate',
  'hard_hit_percent','avg_best_speed','whiff_percent','swing_percent','oz_swing_percent','iz_contact_percent',
  'groundballs_percent','flyballs_percent','linedrives_percent','popups_percent','pull_percent',
  'straightaway_percent','opposite_percent','avg_swing_speed','fast_swing_rate','squared_up_contact','blasts_contact',
  'avg_swing_length','attack_angle','sprint_speed','r_total_stolen_base'].join(',');

const PIT_SEL = ['player_age','p_game','p_formatted_ip','p_win','p_loss','p_era','p_save','p_strikeout',
  'p_walk','k_percent','bb_percent','batting_avg','slg_percent','on_base_percent','xba','xslg','xwoba',
  'xobp','xiso','xera','exit_velocity_avg','launch_angle_avg','barrel_batted_rate','hard_hit_percent',
  'whiff_percent','swing_percent','oz_swing_percent','f_strike_percent','groundballs_percent',
  'flyballs_percent','linedrives_percent','popups_percent','fastball_avg_speed','fastball_avg_spin',
  'breaking_avg_speed','offspeed_avg_speed','arm_angle'].join(',');

const SOURCES = [
  { name:'batter percentiles',  url:()=>`${SAVANT}/leaderboard/percentile-rankings?type=batter&year=${YEAR}&position=&team=&min=q&csv=true`, csv:1 },
  { name:'pitcher percentiles', url:()=>`${SAVANT}/leaderboard/percentile-rankings?type=pitcher&year=${YEAR}&position=&team=&min=q&csv=true`, csv:1 },
  { name:'batter stats',        url:()=>`${SAVANT}/leaderboard/custom?year=${YEAR}&type=batter&filter=&min=1&selections=${BAT_SEL}&chart=false&x=xba&y=xba&r=no&chartType=beeswarm&csv=true`, csv:1 },
  { name:'pitcher stats',       url:()=>`${SAVANT}/leaderboard/custom?year=${YEAR}&type=pitcher&filter=&min=1&selections=${PIT_SEL}&chart=false&x=xba&y=xba&r=no&chartType=beeswarm&csv=true`, csv:1 },
  { name:'pitch arsenals',      url:()=>`${SAVANT}/leaderboard/pitch-arsenal-stats?type=pitcher&pitchType=&year=${YEAR}&team=&min=25&csv=true`, csv:1 },
  { name:'pitch velocities',    url:()=>`${SAVANT}/leaderboard/pitch-arsenals?year=${YEAR}&min=25&type=avg_speed&hand=&csv=true`, csv:1 },
  { name:'sprint speed',        url:()=>`${SAVANT}/leaderboard/sprint_speed?year=${YEAR}&position=&team=&min=5&csv=true`, csv:1 },
  { name:'swing paths',         url:()=>`${SAVANT}/leaderboard/bat-tracking/swing-path-attack-angle?type=batter&year=${YEAR}&min=q&csv=true`, csv:1 },
  { name:'batting stances',     url:()=>`${SAVANT}/visuals/batting-stance?year=${YEAR}&csv=true`, csv:1 },
  { name:'arm strength',        url:()=>`${SAVANT}/leaderboard/arm-strength?type=player&year=${YEAR}&minThrows=25&pos=&team=&csv=true`, csv:1 },
  { name:'outs above average',  url:()=>`${SAVANT}/leaderboard/outs_above_average?type=Fielder&startYear=${YEAR}&endYear=${YEAR}&split=no&team=&range=year&min=1&pos=&roles=&viz=hide&csv=true`, csv:1 },
  /* `fields=` is a flat list of keys to keep at any depth. Same records, a
     third of the bytes, which is most of the app's cold-start cost. */
  { name:'player bios',         url:()=>`${STATSAPI}/sports/1/players?season=${YEAR}&fields=` +
      'people,id,fullName,currentTeam,name,primaryPosition,abbreviation,batSide,code,pitchHand,' +
      'currentAge,height,weight,birthCountry,birthStateProvince,birthCity,mlbDebutDate,primaryNumber', csv:0 },
  { name:'pitching lines',      url:()=>`${STATSAPI}/stats?stats=season&group=pitching&season=${YEAR}&sportId=1&limit=1500&playerPool=All`, csv:0 },
  /* All-Star selections and the big awards are the closest thing to a fame
     column that exists anywhere — trimmed to ids only, which is 210KB for
     every selection in history rather than 300KB+. */
  { name:'accolades',           url:()=>`${STATSAPI}/awards/ALAS/recipients?fields=awards,player,id`, csv:0 },
  { name:'accolades',           url:()=>`${STATSAPI}/awards/NLAS/recipients?fields=awards,player,id`, csv:0 },
  { name:'accolades',           url:()=>`${STATSAPI}/awards/ALMVP/recipients?fields=awards,player,id`, csv:0 },
  { name:'accolades',           url:()=>`${STATSAPI}/awards/NLMVP/recipients?fields=awards,player,id`, csv:0 },
  { name:'accolades',           url:()=>`${STATSAPI}/awards/ALCY/recipients?fields=awards,player,id`, csv:0 },
  { name:'accolades',           url:()=>`${STATSAPI}/awards/NLCY/recipients?fields=awards,player,id`, csv:0 }
];
const AWARD_WEIGHT = { ALAS:1, NLAS:1, ALMVP:6, NLMVP:6, ALCY:5, NLCY:5 };

let INDEX = null;          /* id -> player record */
let LIST = [];             /* array view, sorted by playing time */

function splitName(s){
  const i = s.indexOf(',');
  if(i < 0) return { first:'', last:s.trim(), full:s.trim() };
  const last = s.slice(0, i).trim(), first = s.slice(i+1).trim();
  return { first, last, full:`${first} ${last}` };
}

function build(raw){
  const [pctB, pctP, valB, valP, ars, velo, spd, swing, stance, arm, oaa, people, pitchLines] = raw;
  /* everything past the fixed sources is an award list */
  const acc = {};
  raw.slice(13).forEach(a => {
    ((a && a.awards) || []).forEach(w => {
      const id = w.player && w.player.id;
      if(id) acc[id] = (acc[id] || 0) + (AWARD_WEIGHT[w.id] || 1);
    });
  });
  const idx = {};

  const bio = {};
  (people.people || []).forEach(p => {
    bio[p.id] = {
      name: (p.fullName || '').replace(/ Sr\.$/, ''),
      teamId: p.currentTeam ? p.currentTeam.id : null,
      pos: p.primaryPosition ? p.primaryPosition.abbreviation : '',
      posName: p.primaryPosition ? p.primaryPosition.name : '',
      bats: p.batSide ? p.batSide.code : '',
      throws: p.pitchHand ? p.pitchHand.code : '',
      age: p.currentAge, ht: p.height, wt: p.weight,
      country: p.birthCountry, state: p.birthStateProvince, city: p.birthCity,
      debut: p.mlbDebutDate ? p.mlbDebutDate.slice(0,4) : '',
      num: p.primaryNumber || ''
    };
  });

  const gs = {};
  ((pitchLines.stats || [])[0] || { splits:[] }).splits.forEach(s => {
    if(s.player) gs[s.player.id] = { gs:+(s.stat.gamesStarted||0), g:+(s.stat.gamesPlayed||0), sv:+(s.stat.saves||0) };
  });

  /* Bat tracking. Attack Direction is signed toward PULL or OPPO against the
     home-plate-to-centre line; the sign isn't documented in the CSV, so it was
     checked against Savant's own pull_percent across all 203 qualifiers —
     correlation -0.70, and the extremes agree (Coby Mayo at -16.6 deg pulls 52%
     of his batted balls, Justin Crawford at +10.6 pulls 27%). Negative is pull. */
  const swingBy = {}, stanceBy = {};
  swing.forEach(r => {
    const id = +r.id; if(!id) return;
    swingBy[id] = {
      side: r.side, batSpeed: num(r.avg_bat_speed), tilt: num(r.swing_tilt),
      attackAngle: num(r.attack_angle), attackDir: num(r.attack_direction),
      idealRate: num(r.ideal_attack_angle_rate), swings: num(r.competitive_swings),
      interceptPlate: num(r.avg_intercept_y_vs_plate),
      interceptBatter: num(r.avg_intercept_y_vs_batter)
    };
  });
  /* A switch hitter gets one row per side, so this stays a list. */
  stance.forEach(r => {
    const id = +r.id; if(!id) return;
    (stanceBy[id] = stanceBy[id] || []).push({
      side: r.side, x: num(r.avg_batter_x_position), y: num(r.avg_batter_y_position),
      footSep: num(r.avg_foot_sep), angle: num(r.avg_stance_angle),
      interceptPlate: num(r.avg_intercept_y_vs_plate),
      interceptBatter: num(r.avg_intercept_y_vs_batter)
    });
  });

  const sprint = {}, armv = {}, oaav = {};
  spd.forEach(r => { sprint[+r.player_id] = num(r.sprint_speed); });
  arm.forEach(r => { armv[+r.player_id] = num(r.arm_overall); });
  oaa.forEach(r => { oaav[+r.player_id] = num(r.outs_above_average); });

  function seed(id, type){
    if(!idx[id]) idx[id] = { id, type, pct:{}, val:{}, bio: bio[id] || {}, arsenal:[] };
    else if(type === 'pit' && idx[id].type === 'bat') idx[id].type = 'pit';
    return idx[id];
  }

  function pctInto(rows, type){
    rows.forEach(r => {
      const id = +r.player_id; if(!id) return;
      const p = seed(id, type);
      Object.keys(r).forEach(k => {
        if(['player_name','player_id','year'].includes(k)) return;
        const v = num(r[k]); if(v !== null) p.pct[k] = v;
      });
      if(!p.bio.name) p.bio.name = splitName(r.player_name || '').full;
      if(p.pt == null) p.pt = 0;
    });
  }
  pctInto(pctB, 'bat');
  pctInto(pctP, 'pit');

  function valInto(rows, type){
    rows.forEach(r => {
      const id = +r.player_id; if(!id) return;
      const p = seed(id, type);
      Object.keys(r).forEach(k => {
        if(['last_name, first_name','player_id','year'].includes(k)) return;
        const v = num(r[k]);
        p.val[k] = (v === null ? (r[k] || null) : v);
      });
      if(!p.bio.name) p.bio.name = splitName(r['last_name, first_name'] || '').full;
    });
  }
  valInto(valB, 'bat');
  valInto(valP, 'pit');

  /* the arsenal-stats table has usage and whiff per pitch but no velocity;
     the arsenals table has velocity per pitch but keyed by type code. */
  const veloBy = {};
  velo.forEach(r => {
    const id = +r.pitcher; if(!id) return;
    veloBy[id] = {};
    Object.keys(r).forEach(k => {
      const m = /^([a-z]{2})_avg_speed$/.exec(k);
      if(m && num(r[k]) !== null) veloBy[id][m[1].toUpperCase()] = num(r[k]);
    });
  });

  ars.forEach(r => {
    const id = +r.player_id; if(!idx[id]) return;
    idx[id].arsenal.push({
      name: r.pitch_name, type: r.pitch_type,
      usage: num(r.pitch_usage), whiff: num(r.whiff_percent),
      putaway: num(r.put_away), ba: num(r.ba), woba: num(r.woba),
      rv100: num(r.run_value_per_100), n: num(r.pitches),
      velo: (veloBy[id] || {})[r.pitch_type] ?? null
    });
  });

  Object.values(idx).forEach(p => {
    p.arsenal.sort((a,b) => (b.usage||0) - (a.usage||0));
    if(sprint[p.id] != null) p.val.sprint_speed = sprint[p.id];
    if(armv[p.id]   != null) p.val.arm_strength_val = armv[p.id];
    p.acc = acc[p.id] || 0;
    p.swing  = swingBy[p.id]  || null;
    p.stance = stanceBy[p.id] || null;
    /* Mirror the bat-tracking and stance numbers into `val` under their own
       keys. Everything downstream — the league-spread maths, the over/under
       stat list — reads `val`, so this is what lets "how many inches between
       his feet" be a line you can bet on without special-casing it. */
    if(p.swing){
      p.val.sw_attack_angle = p.swing.attackAngle;
      p.val.sw_attack_dir   = p.swing.attackDir;
      p.val.sw_tilt         = p.swing.tilt;
      p.val.sw_ideal_rate   = p.swing.idealRate == null ? null : p.swing.idealRate * 100;
      p.val.sw_intercept    = p.swing.interceptPlate;
    }
    const st0 = p.stance && (p.stance.find(x => x.side === (p.bio.bats === 'S' ? 'L' : p.bio.bats)) || p.stance[0]);
    if(st0){
      p.val.st_foot_sep   = st0.footSep;
      p.val.st_plate_dist = st0.x;
      p.val.st_open       = st0.angle == null ? null : Math.abs(st0.angle);
    }
    if(oaav[p.id]   != null) p.val.oaa_val = oaav[p.id];
    const g = gs[p.id];
    if(g){ p.val.p_gamesstarted = g.gs; p.val.p_game_api = g.g; p.val.p_save_api = g.sv; }
    const t = TEAMS[p.bio.teamId];
    p.team = t || null;
    /* playing time drives both the search ranking and the "star / regular /
       deep cut" pools, so a random pull can be aimed at how well known
       the guy is instead of always coughing up a September call-up. */
    p.pt = p.type === 'pit'
      ? (num(String(p.val.p_formatted_ip || '0').replace(/\..*$/, m => m)) || 0)
      : (p.val.pa || 0);
    p.rows = p.type === 'pit' ? PIT_ROWS : BAT_ROWS;
    p.cardRows = p.rows.filter(r => p.pct[r.k] != null);
    p.full = p.cardRows.length >= (p.type === 'pit' ? 10 : 11);
  });

  return idx;
}

/* The first two sources alone can draw a card and fill the guess list; the
   rest add teams, bios, arsenals and the bat-tracking diagrams. Splitting the
   load means the first screen arrives after ~700KB instead of ~2MB. */
const PHASE1 = 3;   /* batter + pitcher percentiles, and the (slimmed) bios */

async function load(onProgress, opts){
  opts = opts || {};
  if(opts.season) YEAR = opts.season;
  const cached = (() => {
    try{
      const c = JSON.parse(localStorage.getItem(CACHE_KEY + '_' + YEAR) || 'null');
      /* a finished season never changes, so only the live one expires daily */
      const fresh = YEAR < SEASON ? true : (c && c.day === today() && Date.now() - c.at < CACHE_TTL);
      if(c && fresh && c.season === YEAR) return c.idx;
    }catch(e){}
    return null;
  })();

  if(cached){
    INDEX = cached;
    Object.values(INDEX).forEach(p => {
      p.rows = p.type === 'pit' ? PIT_ROWS : BAT_ROWS;
      p.cardRows = p.rows.filter(r => p.pct[r.k] != null);
    });
    if(onProgress) onProgress('cache', 1, 1);
    finish();
    /* The cached path has to fire the same callbacks as a network load, or a
       returning visitor — which is nearly everybody — sits on the loading
       screen forever waiting for an onReady that never comes. */
    if(opts.onReady) opts.onReady(LIST);
    if(opts.onComplete) opts.onComplete(LIST);
    return LIST;
  }

  const raw = [];
  const order = SOURCES.map((s, i) => i);
  /* the three the first screen needs, then everything else */
  const bios = SOURCES.findIndex(s => s.name === 'player bios');
  /* the two All-Star lists come along early, because the daily's pick depends
     on the fame score and the fame score depends on them */
  const allStar = SOURCES.map((s, i) => [s, i]).filter(([s]) => s.name === 'accolades')
                         .slice(0, 2).map(([, i]) => i);
  const first = [0, 1, bios, ...allStar];
  const rest = order.filter(i => !first.includes(i));

  async function grab(i){
    const s = SOURCES[i];
    raw[i] = s.csv ? await getCSV(s.url()) : await getJSON(s.url());
  }
  /* one flaky source shouldn't sink a whole season — the build tolerates gaps */
  async function grabSoft(i){
    try{ await grab(i); }
    catch(e){ raw[i] = SOURCES[i].csv ? [] : {}; }
  }

  /* the two percentile tables are the only ones the game can't do without */
  for(let n = 0; n < first.length; n++){
    if(onProgress) onProgress('players', n, first.length + 1);
    if(n < 2) await grab(first[n]); else await grabSoft(first[n]);
  }
  if(onProgress) onProgress('building', first.length, first.length + 1);
  /* fill the gaps with empties so build() can run on a partial set */
  order.forEach(i => { if(!raw[i]) raw[i] = SOURCES[i].csv ? [] : {}; });
  INDEX = build(raw);
  finish();
  if(opts.onReady) opts.onReady(LIST);

  /* the remainder, in the background — the app is already playable */
  const tail = (async () => {
    for(const i of rest) await grabSoft(i);
    INDEX = build(raw);
    finish();
    try{
      const slim = {};
      Object.entries(INDEX).forEach(([k, p]) => {
        slim[k] = { id:p.id, type:p.type, pct:p.pct, val:p.val, bio:p.bio, acc:p.acc,
                    arsenal:p.arsenal, team:p.team, pt:p.pt, full:p.full,
                    swing:p.swing, stance:p.stance };
      });
      localStorage.setItem(CACHE_KEY + '_' + YEAR, JSON.stringify({ at:Date.now(), day:today(), season:YEAR, idx:slim }));
    }catch(e){}
    if(opts.onComplete) opts.onComplete(LIST);
    return LIST;
  })();
  if(opts.phased) return LIST;
  await tail;
  finish();
  return LIST;
}

function finish(){
  LIST = Object.values(INDEX).sort((a,b) => (b.pt||0) - (a.pt||0));
}

const get = id => INDEX ? INDEX[id] : null;
const all = () => LIST;

/* Pools for the random-player buttons. "Star" is the top of the playing-time
   list among players who have a full card — those are the guys the room
   will actually recognise. */
function pool(kind, type){
  const base = LIST.filter(p => p.full && (!type || p.type === type));
  if(kind === 'star')   return base.slice(0, type ? 70 : 110);
  if(kind === 'reg')    return base.slice(0, type ? 180 : 300);
  return base;
}
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

function search(q, type){
  q = (q || '').toLowerCase().trim();
  if(!q) return [];
  return LIST.filter(p => {
    if(type && p.type !== type) return false;
    return (p.bio.name || '').toLowerCase().includes(q);
  }).slice(0, 40);
}

/* League medians for the bat-tracking numbers, so a swing can be described
   as steeper or flatter than the field instead of just quoted. */
let SWING_MED = null;
function swingMedians(){
  if(SWING_MED) return SWING_MED;
  const grab = (pick) => {
    const v = LIST.map(pick).filter(x => x != null && !isNaN(x)).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
  };
  SWING_MED = {
    tilt:        grab(p => p.swing && p.swing.tilt),
    attackAngle: grab(p => p.swing && p.swing.attackAngle),
    attackDir:   grab(p => p.swing && p.swing.attackDir),
    idealRate:   grab(p => p.swing && p.swing.idealRate),
    batSpeed:    grab(p => p.swing && p.swing.batSpeed),
    footSep:     grab(p => p.stance && p.stance[0] && p.stance[0].footSep),
    stanceAngle: grab(p => p.stance && p.stance[0] && p.stance[0].angle),
    plateDist:   grab(p => p.stance && p.stance[0] && p.stance[0].x),
    boxDepth:    grab(p => p.stance && p.stance[0] && p.stance[0].y),
    intercept:   grab(p => p.swing && p.swing.interceptPlate)
  };
  return SWING_MED;
}
/* the stance row for the side he actually hits from (switch hitters have two) */
function stanceFor(p, side){
  if(!p.stance || !p.stance.length) return null;
  const want = side || (p.bio.bats === 'S' ? 'L' : p.bio.bats);
  return p.stance.find(s => s.side === want) || p.stance[0];
}

/* ---------------------------------------------------------------
   CARD VALUES
   --------------------------------------------------------------- */
function card(p, opts){
  opts = opts || {};
  const rows = (opts.rows || p.cardRows || []).filter(r => p.pct[r.k] != null);
  return rows.map(r => ({
    k:r.k, lab:r.lab,
    pct: Math.round(p.pct[r.k]),
    val: r.val ? FMT[r.f](p.val[r.val] === undefined ? null : p.val[r.val]) : null
  }));
}

/* Savant's blue → grey → red percentile ramp. */
function pctColor(v){
  const stops = [[0,[50,90,161]],[50,[176,176,176]],[100,[210,45,73]]];
  v = Math.max(0, Math.min(100, v));
  let a = stops[0], b = stops[1];
  if(v > 50){ a = stops[1]; b = stops[2]; }
  const t = (v - a[0]) / (b[0] - a[0]);
  const c = a[1].map((x, i) => Math.round(x + (b[1][i] - x) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/* ---------------------------------------------------------------
   PERCENTILE CARD — DOM, so the bars can animate in on reveal.
   --------------------------------------------------------------- */
function drawCard(el, rows, opts){
  opts = opts || {};
  el.innerHTML = '';
  el.className = 'sv-card' + (opts.compact ? ' compact' : '') + (opts.blind ? ' blind' : '');
  if(opts.u) el.style.setProperty('--u', opts.u + 'px');
  rows.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'sv-row';
    if(opts.flag && opts.flag.includes(r.k)) row.classList.add('flagged');
    const lab = document.createElement('div');
    lab.className = 'sv-lab';
    lab.textContent = opts.blindLabels ? '—————' : r.lab;
    const track = document.createElement('div');
    track.className = 'sv-track';
    const fill = document.createElement('div');
    fill.className = 'sv-fill';
    fill.style.background = pctColor(r.pct);
    const bub = document.createElement('div');
    bub.className = 'sv-bub';
    bub.style.background = pctColor(r.pct);
    bub.textContent = r.pct;
    track.appendChild(fill); track.appendChild(bub);
    const val = document.createElement('div');
    val.className = 'sv-val';
    val.textContent = opts.hideValues ? '' : (r.val || '');
    row.appendChild(lab); row.appendChild(track); row.appendChild(val);
    el.appendChild(row);
    const w = Math.max(2, Math.min(100, r.pct));
    if(opts.animate){
      fill.style.width = '0%'; bub.style.left = '0%'; bub.style.opacity = '0';
      setTimeout(() => {
        fill.style.width = w + '%';
        bub.style.left = w + '%';
        bub.style.opacity = '1';
      }, 60 + i * 45);
    } else {
      fill.style.width = w + '%'; bub.style.left = w + '%';
    }
  });
}

/* ---------------------------------------------------------------
   SPRAY CHART

   Savant ships hit coordinates in its own scoreboard pixel space.
   The standard conversion — verified against hit_distance_sc on a
   season of home runs, which came back within a few feet — is
     x_ft = (hc_x - 125.42) * 2.5
     y_ft = (198.27 - hc_y) * 2.5
   with home plate at the origin, +x toward right field.
   --------------------------------------------------------------- */
const sprayXY = r => ({ x:(r.hc_x - 125.42) * 2.5, y:(198.27 - r.hc_y) * 2.5 });

const HIT_COLOR = {
  home_run:'#d22d49', triple:'#f0a51a', double:'#f5d76e', single:'#4aa564',
  out:'#5b7185', error:'#8f7fd1'
};
const hitClass = ev =>
  ev === 'home_run' ? 'home_run' :
  ev === 'triple'   ? 'triple'   :
  ev === 'double'   ? 'double'   :
  (ev === 'single') ? 'single'   :
  (ev === 'field_error') ? 'error' : 'out';

const sprayCache = new Map();
async function fetchSpray(id){
  if(sprayCache.has(id)) return sprayCache.get(id);
  const url = `${SAVANT}/statcast_search/csv?hfGT=R%7C&hfSea=${YEAR}%7C` +
              `&hfBBT=fly_ball%7Cground_ball%7Cline_drive%7Cpopup%7C` +
              `&player_type=batter&batters_lookup%5B%5D=${id}&type=details&all=true`;
  const rows = await getCSV(url);
  const pts = rows.filter(r => r.hc_x && r.hc_y).map(r => ({
    hc_x:+r.hc_x, hc_y:+r.hc_y, ev:r.events, bb:r.bb_type,
    ls:num(r.launch_speed), la:num(r.launch_angle), dist:num(r.hit_distance_sc),
    stand:r.stand, date:r.game_date
  }));
  sprayCache.set(id, pts);
  const p = INDEX && INDEX[id];
  if(p){
    const mx = pts.reduce((m, q) => Math.max(m, q.ls || 0), 0);
    if(mx) p.val.max_ev_computed = mx;
  }
  return pts;
}

function fieldPath(){
  /* A generic park: 330 down the lines, 400 to centre, drawn as a smooth
     arc between the two foul poles. Real fences differ, but the point of
     this chart is where the guy hits the ball, not the wall he clears. */
  const pts = [];
  for(let a = -45; a <= 45; a += 1.5){
    const r = 330 + 70 * Math.cos(a * Math.PI / 90);
    const rad = a * Math.PI / 180;
    pts.push([Math.sin(rad) * r, Math.cos(rad) * r]);
  }
  return pts;
}

/* One mark per outcome, distinguishable without colour at all:
   home run a ringed circle, triple a triangle, double a diamond, single a
   plain circle, out a small hollow dot. */
function shapeAt(mk, cls, x, y, mono){
  const fill = mono ? '#9fb4c7' : HIT_COLOR[cls];
  const X = +x.toFixed(1), Y = +y.toFixed(1);
  const common = { fill, stroke:'rgba(0,0,0,.4)', 'stroke-width':0.8,
                   opacity: mono ? 0.85 : (cls === 'out' ? 0.7 : 0.95) };
  if(cls === 'home_run')
    return mk('circle', { ...common, cx:X, cy:Y, r:7, stroke:'#fff', 'stroke-width':2 });
  if(cls === 'triple'){
    const r = 7.5;
    return mk('path', { ...common,
      d:`M${X},${Y - r} L${(X + r * 0.87).toFixed(1)},${(Y + r * 0.5).toFixed(1)} ` +
        `L${(X - r * 0.87).toFixed(1)},${(Y + r * 0.5).toFixed(1)} Z` });
  }
  if(cls === 'double'){
    const r = 6.4;
    return mk('path', { ...common,
      d:`M${X},${Y - r} L${X + r},${Y} L${X},${Y + r} L${X - r},${Y} Z` });
  }
  if(cls === 'error'){
    const r = 5.6;
    return mk('rect', { ...common, x:X - r, y:Y - r, width:r * 2, height:r * 2, rx:1.4 });
  }
  if(cls === 'out')
    return mk('circle', { ...common, cx:X, cy:Y, r:4, fill:'none',
                          stroke: mono ? '#8ba2b6' : HIT_COLOR.out, 'stroke-width':2 });
  return mk('circle', { ...common, cx:X, cy:Y, r:5.4 });
}

/* The legend has to draw the same marks the chart does, or the shape encoding
   is invisible to the person who needs it most. Shared so the app and the
   overlay can't drift apart. */
const LEGEND_ROWS = [['home_run','home run','HR'], ['triple','triple','3B'],
                     ['double','double','2B'], ['single','single','1B'], ['out','out','out']];
function legendHTML(size, longLabels){
  const s = size || 20, c2 = s / 2;
  return LEGEND_ROWS.map(([cls, long, short]) => {
    const col = HIT_COLOR[cls];
    const r = s * 0.33;
    const shape =
        cls === 'home_run' ? `<circle cx="${c2}" cy="${c2}" r="${r}" fill="${col}" stroke="#fff" stroke-width="${s*0.11}"/>`
      : cls === 'triple'   ? `<path d="M${c2},${c2-r} L${c2+r*0.87},${c2+r*0.5} L${c2-r*0.87},${c2+r*0.5} Z" fill="${col}"/>`
      : cls === 'double'   ? `<path d="M${c2},${c2-r} L${c2+r},${c2} L${c2},${c2+r} L${c2-r},${c2} Z" fill="${col}"/>`
      : cls === 'out'      ? `<circle cx="${c2}" cy="${c2}" r="${r*0.8}" fill="none" stroke="${col}" stroke-width="${s*0.13}"/>`
      :                      `<circle cx="${c2}" cy="${c2}" r="${r*0.9}" fill="${col}"/>`;
    return `<span><svg width="${s}" height="${s}" viewBox="0 0 ${s} ${s}" ` +
           `style="flex:0 0 ${s}px">${shape}</svg>${longLabels ? long : short}</span>`;
  }).join('');
}

function drawSpray(svg, pts, opts){
  opts = opts || {};
  const NS = 'http://www.w3.org/2000/svg';
  /* Sized off the real extremes rather than the drawn fence. Across a dozen
     star hitters' 2026 seasons the balls in play reach 307 feet either side of
     the plate, 467 out, and 72 feet *behind* it (foul pops and bunts), all of
     which a box drawn around a 400-foot outfield clips. */
  const W = 660, H = 565;
  svg.setAttribute('viewBox', `-330 -480 ${W} ${H}`);
  svg.innerHTML = '';
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('transform', 'scale(1,-1)');   /* feet are y-up, SVG is y-down */
  svg.appendChild(g);

  const mk = (t, a) => { const e = document.createElementNS(NS, t); Object.entries(a).forEach(([k,v]) => e.setAttribute(k, v)); g.appendChild(e); return e; };

  const fence = fieldPath();
  mk('path', { d:`M0,0 ${fence.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} Z`,
               fill:'rgba(46,86,58,0.30)', stroke:'rgba(255,255,255,0.30)', 'stroke-width':1.6 });
  /* infield dirt */
  mk('path', { d:'M0,0 L67,67 L0,134 L-67,67 Z', fill:'rgba(150,105,66,0.34)', stroke:'rgba(255,255,255,0.30)', 'stroke-width':1.4 });
  [[-1,0],[1,0]].forEach(s => mk('line', { x1:0, y1:0, x2:s[0]*330, y2:330, stroke:'rgba(255,255,255,0.45)', 'stroke-width':1.4 }));
  mk('circle', { cx:0, cy:60.5, r:9, fill:'rgba(150,105,66,0.5)', stroke:'rgba(255,255,255,0.25)', 'stroke-width':1 });
  [[63.6,63.6],[0,127.3],[-63.6,63.6]].forEach(b =>
    mk('rect', { x:b[0]-3, y:b[1]-3, width:6, height:6, fill:'#fff', opacity:.85, transform:`rotate(45 ${b[0]} ${b[1]})` }));

  const shown = (opts.filter ? pts.filter(opts.filter) : pts);
  const order = ['out','error','single','double','triple','home_run'];
  shown.slice().sort((a,b) => order.indexOf(hitClass(a.ev)) - order.indexOf(hitClass(b.ev)))
    .forEach((p, i) => {
      const { x, y } = sprayXY(p);
      const cls = hitClass(p.ev);
      /* Outcome is carried by shape as well as colour. The old palette ran
         red / orange / yellow / green, which is the one combination roughly
         eight percent of men can't separate — and this audience is mostly men. */
      const c = shapeAt(mk, cls, x, y, opts.mono);
      if(opts.animate){
        c.style.transformOrigin = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
        c.style.transform = 'scale(0)';
        c.style.transition = 'transform 260ms cubic-bezier(.2,1.5,.4,1)';
        setTimeout(() => { c.style.transform = 'scale(1)'; }, 20 + i * 6);
      }
    });
  return shown.length;
}

/* ---------------------------------------------------------------
   ZONE CHART — where a pitcher finishes hitters off.
   Catcher's view, same as Savant: plate_x plotted as-is.
   --------------------------------------------------------------- */
const zoneCache = new Map();
async function fetchZone(id, mode){
  const key = id + '|' + (mode || 'k');
  if(zoneCache.has(key)) return zoneCache.get(key);
  const filter = mode === 'whiff'
    ? '&hfC=&hfPR=swinging%5C.%5C.strike%7Cswinging%5C.%5C.strike%5C.%5C.blocked%7C'
    : '&hfAB=strikeout%7C';
  const url = `${SAVANT}/statcast_search/csv?hfGT=R%7C&hfSea=${YEAR}%7C${filter}` +
              `&player_type=pitcher&pitchers_lookup%5B%5D=${id}&type=details&all=true`;
  const rows = await getCSV(url);
  const pts = rows.filter(r => r.plate_x && r.plate_z).map(r => ({
    x:+r.plate_x, z:+r.plate_z, pitch:r.pitch_name, desc:r.description,
    velo:num(r.release_speed), stand:r.stand,
    top:num(r.sz_top), bot:num(r.sz_bot)
  }));
  zoneCache.set(key, pts);
  return pts;
}

const PITCH_COLOR = {
  '4-Seam Fastball':'#d22d49', 'Sinker':'#fe9d00', 'Cutter':'#933f2c',
  'Slider':'#c8c800', 'Sweeper':'#ddb33a', 'Slurve':'#93afd4',
  'Curveball':'#00d1ed', 'Knuckle Curve':'#6236cd', 'Slow Curve':'#888888',
  'Changeup':'#1dbe3a', 'Split-Finger':'#3bacac', 'Screwball':'#60db33',
  'Forkball':'#55ccab', 'Knuckleball':'#3f3f3f', 'Eephus':'#888888',
  'Other':'#9f9f9f'
};
const pitchColor = n => PITCH_COLOR[n] || PITCH_COLOR.Other;

function drawZone(host, pts, opts){
  opts = opts || {};
  /* host holds a canvas (heat) and an svg (zone box + dots) stacked */
  const cv = host.querySelector('canvas');
  const svg = host.querySelector('svg');
  const NS = 'http://www.w3.org/2000/svg';

  /* feet -> view units. x in [-2.2, 2.2], z in [0, 5] */
  const VW = 440, VH = 500;
  const fx = x => (x + 2.2) / 4.4 * VW;
  const fz = z => VH - (z / 5) * VH;

  cv.width = VW; cv.height = VH;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, VW, VH);

  if(opts.heat && pts.length){
    /* Gaussian accumulation on a coarse grid, then upscaled with the
       browser's own smoothing — cheap and it reads exactly like Savant's. */
    const G = 44, grid = new Float32Array(G * G);
    const sig = 2.1;
    pts.forEach(p => {
      const gx = (p.x + 2.2) / 4.4 * G, gz = (1 - p.z / 5) * G;
      const r = Math.ceil(sig * 2.6);
      for(let i = Math.max(0, Math.floor(gx - r)); i < Math.min(G, gx + r); i++)
        for(let j = Math.max(0, Math.floor(gz - r)); j < Math.min(G, gz + r); j++){
          const d2 = (i + .5 - gx) ** 2 + (j + .5 - gz) ** 2;
          grid[j * G + i] += Math.exp(-d2 / (2 * sig * sig));
        }
    });
    let mx = 0; for(const v of grid) if(v > mx) mx = v;
    const small = document.createElement('canvas');
    small.width = G; small.height = G;
    const sc = small.getContext('2d');
    const img = sc.createImageData(G, G);
    for(let i = 0; i < G * G; i++){
      const t = mx ? grid[i] / mx : 0;
      /* transparent -> blue -> yellow -> red */
      const ramp = [[0,[13,31,45,0]],[0.15,[40,80,150,120]],[0.45,[240,205,110,205]],[1,[210,45,73,240]]];
      let a = ramp[0], b = ramp[1];
      for(let s = 0; s < ramp.length - 1; s++) if(t >= ramp[s][0]){ a = ramp[s]; b = ramp[s+1]; }
      const u = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0] || 1)));
      for(let c = 0; c < 4; c++) img.data[i*4+c] = Math.round(a[1][c] + (b[1][c] - a[1][c]) * u);
    }
    sc.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, G, G, 0, 0, VW, VH);
  }

  svg.setAttribute('viewBox', `0 0 ${VW} ${VH}`);
  svg.innerHTML = '';
  const mk = (t, a, parent) => { const e = document.createElementNS(NS, t); Object.entries(a).forEach(([k,v]) => e.setAttribute(k, v)); (parent||svg).appendChild(e); return e; };

  /* strike zone: league-average top/bottom unless the data says otherwise */
  const tops = pts.map(p => p.top).filter(v => v), bots = pts.map(p => p.bot).filter(v => v);
  const zt = tops.length ? tops.reduce((a,b) => a+b, 0) / tops.length : 3.4;
  const zb = bots.length ? bots.reduce((a,b) => a+b, 0) / bots.length : 1.6;
  const HP = 0.708;   /* half of a 17-inch plate, in feet */

  mk('rect', { x:fx(-HP), y:fz(zt), width:fx(HP)-fx(-HP), height:fz(zb)-fz(zt),
               fill:'none', stroke:'rgba(255,255,255,0.9)', 'stroke-width':2.5 });
  for(let i = 1; i < 3; i++){
    mk('line', { x1:fx(-HP + i*2*HP/3), y1:fz(zt), x2:fx(-HP + i*2*HP/3), y2:fz(zb), stroke:'rgba(255,255,255,0.32)', 'stroke-width':1 });
    mk('line', { x1:fx(-HP), y1:fz(zt - i*(zt-zb)/3), x2:fx(HP), y2:fz(zt - i*(zt-zb)/3), stroke:'rgba(255,255,255,0.32)', 'stroke-width':1 });
  }
  /* home plate, drawn in perspective at the bottom */
  mk('path', { d:`M${fx(-HP)},${fz(0.28)} L${fx(HP)},${fz(0.28)} L${fx(HP*0.72)},${fz(0.10)} L0.5,${fz(0.02)} L${fx(-HP*0.72)},${fz(0.10)} Z`
               .replace('0.5,', `${fx(0)},`),
               fill:'rgba(255,255,255,0.20)', stroke:'rgba(255,255,255,0.5)', 'stroke-width':1.4 });

  if(opts.dots){
    pts.forEach((p, i) => {
      const c = mk('circle', { cx:fx(p.x).toFixed(1), cy:fz(p.z).toFixed(1), r:8.5,
        fill: opts.mono ? '#9fb4c7' : pitchColor(p.pitch),
        stroke:'rgba(0,0,0,.45)', 'stroke-width':1, opacity:.88 });
      if(opts.animate){
        c.style.transformOrigin = `${fx(p.x).toFixed(1)}px ${fz(p.z).toFixed(1)}px`;
        c.style.transform = 'scale(0)';
        c.style.transition = 'transform 240ms cubic-bezier(.2,1.5,.4,1)';
        setTimeout(() => { c.style.transform = 'scale(1)'; }, 20 + i * 5);
      }
    });
  }
  return pts.length;
}

/* ---------------------------------------------------------------
   PITCH ARSENAL — usage bars, coloured with Savant's pitch palette.
   `hideNames` is the "Name That Arsenal" mode: the shapes and speeds
   stay, the pitch names go.
   --------------------------------------------------------------- */
const PITCH_LETTER = i => 'Pitch ' + ('ABCDEFG'[i] || '?');

function drawArsenal(el, ars, opts){
  opts = opts || {};
  el.innerHTML = '';
  el.className = 'sv-ars';
  const shown = (ars || []).filter(a => (a.usage || 0) >= (opts.minUsage || 1.5));
  const mx = Math.max(1, ...shown.map(a => a.usage || 0));
  /* "Pitch C is a sweeper" is its own clue, so one row can be named while the
     rest of the arsenal stays anonymous */
  const named = i => !opts.hideNames || (opts.reveal || []).includes(i);
  shown.forEach((a, i) => {
    const row = document.createElement('div');
    row.className = 'sv-ars-row' + (opts.hideNames && named(i) ? ' revealed' : '');
    const dot = document.createElement('i');
    dot.className = 'sv-ars-dot';
    dot.style.background = named(i) ? pitchColor(a.name) : '#7f95a8';
    const nm = document.createElement('div');
    nm.className = 'sv-ars-name';
    nm.textContent = named(i)
      ? (opts.hideNames ? `${PITCH_LETTER(i)} — ${a.name}` : a.name)
      : PITCH_LETTER(i);
    const bar = document.createElement('div');
    bar.className = 'sv-ars-bar';
    const fill = document.createElement('i');
    fill.style.background = named(i) ? pitchColor(a.name) : '#7f95a8';
    bar.appendChild(fill);
    const pc = document.createElement('div');
    pc.className = 'sv-ars-pct';
    pc.textContent = (a.usage == null ? '—' : a.usage.toFixed(1) + '%');
    const vl = document.createElement('div');
    vl.className = 'sv-ars-velo';
    vl.textContent = a.velo == null ? '' : a.velo.toFixed(1) + ' mph';
    row.append(dot, nm, bar, pc, vl);
    el.appendChild(row);
    const w = (a.usage || 0) / mx * 100;
    if(opts.animate){ setTimeout(() => { fill.style.width = w + '%'; }, 60 + i * 70); }
    else fill.style.width = w + '%';
  });
  return shown.length;
}

function sayArsenal(p, ars){
  const shown = (ars || []).filter(a => (a.usage || 0) >= 5);
  if(!shown.length) return '';
  return `${shown.length} pitches. ` + shown.map(a =>
    `${a.name.toLowerCase()} ${Math.round(a.usage)}%` + (a.velo ? ` at ${a.velo.toFixed(0)}` : '')
  ).join(', ') + '.';
}

/* ---------------------------------------------------------------
   BAT TRACKING VISUALS

   Savant's swing-path metrics, drawn the way Savant draws them.

   Attack Angle is the vertical direction of the sweet spot at impact, and
   5-20 degrees is the "ideal" window. Swing Path Tilt is the angle of the
   plane the bat travels in over the last 40ms — higher is steeper. Attack
   Direction is the horizontal component, signed toward pull or oppo against
   the plate-to-centre line (negative is pull; see the note in build()).

   One honest caveat, called out on screen: `avg_batter_x_position` is a
   distance from the middle of the plate and is drawn to scale, but the origin
   of `avg_batter_y_position` isn't documented, so box depth is drawn against
   the league's own range rather than pretending to an absolute datum. The
   comparison to the field is right either way, and that's the part that
   identifies a hitter.
   --------------------------------------------------------------- */
const NSVG = 'http://www.w3.org/2000/svg';
function mkSvg(svg, vb){
  svg.setAttribute('viewBox', vb);
  svg.innerHTML = '';
  return (t, a, parent) => {
    const e = document.createElementNS(NSVG, t);
    Object.entries(a).forEach(([k, v]) => {
      if(k === 'text') e.textContent = v; else e.setAttribute(k, v);
    });
    (parent || svg).appendChild(e);
    return e;
  };
}
const LBL = { 'font-family':'DM Sans, sans-serif', 'font-size':19, fill:'#9dbad2',
              'letter-spacing':1.8, 'text-anchor':'middle' };
const NUM = { 'font-family':'Bebas Neue, sans-serif', 'font-size':42, fill:'#fff', 'text-anchor':'middle' };

/* --- side view: attack angle against the ideal window ---
   Floating labels next to lines and arrows collided with them at some attack
   angles, so anything explanatory lives in a fixed legend and the only marks
   in the drawing area are the geometry itself. */
function drawSwingPath(svg, p){
  const w = p.swing; if(!w) return 0;
  const med = swingMedians();
  const mk = mkSvg(svg, '0 0 900 420');
  const cx = 250, cy = 252, R = 200;
  const pt = (deg, r) => [cx + Math.cos(-deg * Math.PI / 180) * r, cy + Math.sin(-deg * Math.PI / 180) * r];
  const f1 = n => n.toFixed(1);

  /* legend — keeps the drawing area free of text */
  const leg = [['rgba(63,191,111,.45)', 'IDEAL 5–20°', 0],
               ['rgba(255,255,255,.45)', med.attackAngle != null ? `LEAGUE ${med.attackAngle.toFixed(1)}°` : 'LEAGUE', 1],
               ['#fbcc7a', 'HIS SWING', 2]];
  leg.forEach(([col, lab, i]) => {
    mk('rect', { x:56, y:36 + i * 34, width:34, height:10, rx:5, fill:col });
    mk('text', { x:100, y:47 + i * 34, text:lab, ...LBL, 'text-anchor':'start', 'font-size':18 });
  });

  const a1 = pt(5, R), a2 = pt(20, R);
  mk('path', { d:`M${cx},${cy} L${f1(a1[0])},${f1(a1[1])} A${R},${R} 0 0 0 ${f1(a2[0])},${f1(a2[1])} Z`,
               fill:'rgba(63,191,111,0.22)', stroke:'rgba(63,191,111,0.5)', 'stroke-width':1.4 });
  mk('line', { x1:cx - 180, y1:cy, x2:cx + R + 30, y2:cy,
               stroke:'rgba(255,255,255,.32)', 'stroke-width':1.5, 'stroke-dasharray':'5 5' });

  if(med.attackAngle != null){
    const m = pt(med.attackAngle, R);
    mk('line', { x1:cx, y1:cy, x2:f1(m[0]), y2:f1(m[1]),
                 stroke:'rgba(255,255,255,.5)', 'stroke-width':2.5, 'stroke-dasharray':'7 5' });
  }
  const e = pt(w.attackAngle, R);
  mk('line', { x1:cx, y1:cy, x2:f1(e[0]), y2:f1(e[1]), stroke:'#fbcc7a', 'stroke-width':7, 'stroke-linecap':'round' });
  const b1 = pt(w.attackAngle + 6, R - 26), b2 = pt(w.attackAngle - 6, R - 26);
  mk('path', { d:`M${f1(e[0])},${f1(e[1])} L${f1(b1[0])},${f1(b1[1])} L${f1(b2[0])},${f1(b2[1])} Z`, fill:'#fbcc7a' });
  mk('circle', { cx, cy, r:10, fill:'#fff' });

  /* the headline number sits above the widest the wedge or arrow can reach */
  mk('text', { x:300, y:112, text:`${w.attackAngle.toFixed(1)}°`,
               'font-family':'Bebas Neue, sans-serif', 'font-size':96, fill:'#fbcc7a', 'text-anchor':'start' });
  mk('text', { x:306, y:142, text:'ATTACK ANGLE', ...LBL, 'text-anchor':'start', 'font-size':20 });
  mk('text', { x:306, y:168,
               text:(w.attackAngle >= 5 && w.attackAngle <= 20) ? 'inside the ideal window' : 'outside the ideal window',
               ...LBL, 'text-anchor':'start', 'font-size':18,
               fill:(w.attackAngle >= 5 && w.attackAngle <= 20) ? '#7fdca0' : '#ff9d95' });

  /* front view: how steep the swing plane is */
  const tx = 730, ty = 152, TR = 92;
  mk('text', { x:tx, y:48, text:'SWING TILT', ...LBL, 'font-size':20 });
  mk('circle', { cx:tx, cy:ty, r:TR, fill:'none', stroke:'rgba(255,255,255,.12)', 'stroke-width':1.4 });
  mk('line', { x1:tx - TR, y1:ty, x2:tx + TR, y2:ty,
               stroke:'rgba(255,255,255,.20)', 'stroke-width':1.2, 'stroke-dasharray':'4 4' });
  mk('ellipse', { cx:tx, cy:ty, rx:TR, ry:Math.max(6, TR * Math.sin(w.tilt * Math.PI / 180) * 0.30).toFixed(1),
                  fill:'rgba(251,204,122,.16)', stroke:'#fbcc7a', 'stroke-width':3,
                  transform:`rotate(${(-w.tilt).toFixed(1)} ${tx} ${ty})` });
  mk('text', { x:tx, y:ty + TR + 52, text:`${w.tilt.toFixed(1)}°`, ...NUM, 'font-size':60 });
  mk('text', { x:tx, y:ty + TR + 78,
               text: med.tilt != null ? (w.tilt > med.tilt ? 'steeper than most' : 'flatter than most') : '',
               ...LBL, 'font-size':18, fill:'#fbcc7a' });

  const strip = [
    ['BAT SPEED', w.batSpeed != null ? w.batSpeed.toFixed(1) + ' mph' : '—'],
    ['IN THE IDEAL WINDOW', w.idealRate != null ? Math.round(w.idealRate * 100) + '%' : '—'],
    ['CONTACT POINT', w.interceptPlate != null
        ? `${Math.abs(w.interceptPlate).toFixed(1)}" ${w.interceptPlate >= 0 ? 'out front' : 'deep'}` : '—'],
    ['SWINGS TRACKED', w.swings != null ? String(w.swings) : '—']
  ];
  strip.forEach(([k, v], i) => {
    const x = 130 + i * 214;
    mk('text', { x, y:368, text:v, ...NUM, 'font-size':40 });
    mk('text', { x, y:396, text:k, ...LBL, 'font-size':16 });
  });
  return 1;
}

/* --- top-down: where he stands and how wide ---
   The batter's boxes are 4ft by 6ft and sit 6 inches off the *edge* of the
   plate, so their inner edge is 14.5 inches from the centreline — drawing them
   6 inches from the centre put them on top of the plate. Lateral distance is
   to scale; depth is drawn against the league's own spread, with the median
   marked, because the datum for the raw number isn't documented. */
function drawStance(svg, p, side){
  const st = stanceFor(p, side); if(!st) return 0;
  const med = swingMedians();
  const mk = mkSvg(svg, '-260 -250 520 500');
  const S = 3.3;
  const lefty = st.side === 'L';
  /* The view looks out from behind the plate with the pitcher at the top, so
     first base is on the right — which puts a LEFT-handed hitter in the box on
     the RIGHT of the picture. This was mirrored, drawing lefties on the
     third-base side. `SIDE` is now the single source of that sign; the stance
     rotation below keeps its own mirror, which is correct once the side is. */
  const SIDE = lefty ? 1 : -1;
  const f1 = n => n.toFixed(1);

  const HW = 8.5 * S, HD = 8.5 * S;
  const BIN = 14.5 * S, BOUT = 62.5 * S, BDEP = 36 * S;

  [-1, 1].forEach(sgn => {
    const mine = sgn === SIDE;
    mk('rect', { x:Math.min(sgn * BIN, sgn * BOUT), y:-BDEP,
                 width:BOUT - BIN, height:BDEP * 2,
                 fill: mine ? 'rgba(251,204,122,.07)' : 'rgba(255,255,255,.03)',
                 stroke: mine ? 'rgba(251,204,122,.45)' : 'rgba(255,255,255,.22)', 'stroke-width':1.6 });
  });
  mk('path', { d:`M${-HW},${-HD} L${HW},${-HD} L${HW},0 L0,${HD} L${-HW},0 Z`,
               fill:'rgba(255,255,255,.26)', stroke:'rgba(255,255,255,.7)', 'stroke-width':1.8 });
  mk('text', { x:0, y:-BDEP - 20, text:'↑  PITCHER', ...LBL, 'font-size':19 });
  mk('text', { x:f1(SIDE * (BIN + BOUT) / 2), y:f1(BDEP + 28),
               text:`BATS ${lefty ? 'LEFT' : 'RIGHT'}`, ...LBL, 'font-size':17, fill:'#fbcc7a' });

  /* the average hitter's depth, for comparison */
  const lo = 9, hi = 36;
  const depthY = v => (0.5 - Math.max(0, Math.min(1, (v - lo) / (hi - lo)))) * (BDEP * 1.7);
  if(med.boxDepth != null){
    const my = depthY(med.boxDepth);
    mk('line', { x1:f1(SIDE * BIN), y1:f1(my), x2:f1(SIDE * BOUT), y2:f1(my),
                 stroke:'rgba(255,255,255,.42)', 'stroke-width':1.6, 'stroke-dasharray':'6 4' });
    mk('text', { x:f1(SIDE * (BOUT + 8)), y:f1(my + 5), text:'league',
                 ...LBL, 'font-size':16, 'text-anchor':SIDE < 0 ? 'end' : 'start' });
  }

  const fx = SIDE * st.x * S;
  const fy = depthY(st.y == null ? med.boxDepth : st.y);
  const half = (st.footSep || 0) / 2 * S;
  /* open stances come back negative from Savant; mirroring by side keeps the
     front foot pulling away from the plate on both sides of the box */
  const ang = (st.angle || 0) * -SIDE;
  const g = mk('g', { transform:`translate(${f1(fx)},${f1(fy)}) rotate(${f1(ang)})` });
  mk('line', { x1:0, y1:-half, x2:0, y2:half, stroke:'rgba(251,204,122,.6)', 'stroke-width':2.5,
               'stroke-dasharray':'5 4' }, g);
  mk('ellipse', { cx:0, cy:f1(-half), rx:11, ry:18, fill:'#fbcc7a', stroke:'#fff', 'stroke-width':2 }, g);
  mk('ellipse', { cx:0, cy:f1(half),  rx:11, ry:18, fill:'#e0a94f', stroke:'#fff', 'stroke-width':2 }, g);

  if(st.interceptPlate != null){
    const iy = -HD - st.interceptPlate * S;
    mk('circle', { cx:0, cy:f1(iy), r:8, fill:'none', stroke:'#3fbf6f', 'stroke-width':3 });
  }

  /* "narrower than most" for a tenth of an inch is noise, not information */
  const cmp = (v, m, hi_, lo_, tol) =>
    (v == null || m == null) ? '' :
    (Math.abs(v - m) < (tol || 0) ? 'about average' : (v > m ? hi_ : lo_));
  const strip = [
    ['STANCE WIDTH', `${(st.footSep || 0).toFixed(0)}"`, cmp(st.footSep, med.footSep, 'wider than most', 'narrower than most', 1.5)],
    ['OFF THE PLATE', `${(st.x || 0).toFixed(0)}"`, cmp(st.x, med.plateDist, 'stands off it', 'crowds it', 1.0)],
    ['STANCE ANGLE', `${Math.abs(st.angle || 0).toFixed(0)}°`,
      (st.angle || 0) < -30 ? 'wide open' : (st.angle || 0) < -12 ? 'open' : 'square']
  ];
  strip.forEach(([k, v, note], i) => {
    const x = -168 + i * 168;
    mk('text', { x, y:198, text:v, ...NUM, 'font-size':48 });
    mk('text', { x, y:222, text:k, ...LBL, 'font-size':15 });
    mk('text', { x, y:242, text:note, ...LBL, 'font-size':15, fill:'#fbcc7a' });
  });
  return 1;
}

/* --- attack direction as a pull/oppo gauge ---
   Savant's Attack Direction is measured "towards the PULL or OPPO direction",
   i.e. it is already relative to the hitter rather than to a fixed left/right
   field frame — so the same sign means pull for a lefty and a righty and it
   must NOT be mirrored by handedness. Confirmed against Savant's own
   pull_percent within each group separately: -0.699 for left-handed hitters
   and -0.717 for right-handed. A fixed field frame would have produced
   opposite signs.

   That is easy to misread on screen, though, because "pull" is right field for
   a lefty and left field for a righty. So the gauge names the actual field
   under each end for the hitter in question. */
function drawAttackDir(svg, p){
  const w = p.swing; if(!w || w.attackDir == null) return 0;
  const med = swingMedians();
  const lefty = (p.swing && p.swing.side === 'L') || p.bio.bats === 'L';
  const pullField = lefty ? 'RIGHT FIELD' : 'LEFT FIELD';
  const oppoField = lefty ? 'LEFT FIELD' : 'RIGHT FIELD';
  const mk = mkSvg(svg, '-250 -240 500 400');
  const R = 180, LO = -20, HI = 14;
  const at = (v, r) => {
    const a = (-90 + (Math.max(LO, Math.min(HI, v)) - LO) / (HI - LO) * 180) * Math.PI / 180;
    return [Math.sin(a) * r, -Math.cos(a) * r];
  };
  const f1 = n => n.toFixed(1);

  const p0 = at(LO, R), p1 = at(HI, R), z = at(0, R);
  mk('path', { d:`M${f1(p0[0])},${f1(p0[1])} A${R},${R} 0 0 1 ${f1(p1[0])},${f1(p1[1])}`,
               fill:'none', stroke:'rgba(255,255,255,.16)', 'stroke-width':24, 'stroke-linecap':'round' });
  mk('path', { d:`M${f1(p0[0])},${f1(p0[1])} A${R},${R} 0 0 1 ${f1(z[0])},${f1(z[1])}`,
               fill:'none', stroke:'rgba(210,45,73,.45)', 'stroke-width':24, 'stroke-linecap':'round' });
  mk('text', { x:-196, y:30, text:'PULL', 'font-family':'Bebas Neue, sans-serif',
               'font-size':34, fill:'#e2453c', 'text-anchor':'middle', 'letter-spacing':3 });
  mk('text', { x:-196, y:54, text:pullField, ...LBL, 'font-size':15, fill:'rgba(226,69,60,.85)' });
  mk('text', { x:196, y:30, text:'OPPO', 'font-family':'Bebas Neue, sans-serif',
               'font-size':34, fill:'#4aa564', 'text-anchor':'middle', 'letter-spacing':3 });
  mk('text', { x:196, y:54, text:oppoField, ...LBL, 'font-size':15, fill:'rgba(74,165,100,.85)' });

  if(med.attackDir != null){
    const a = at(med.attackDir, R + 22), b = at(med.attackDir, R - 22);
    mk('line', { x1:f1(a[0]), y1:f1(a[1]), x2:f1(b[0]), y2:f1(b[1]),
                 stroke:'rgba(255,255,255,.65)', 'stroke-width':2.5, 'stroke-dasharray':'5 3' });
    const t = at(med.attackDir, R + 40);
    mk('text', { x:f1(t[0]), y:f1(t[1]), text:'LEAGUE', ...LBL, 'font-size':17 });
  }
  const n = at(w.attackDir, R - 14);
  mk('line', { x1:0, y1:0, x2:f1(n[0]), y2:f1(n[1]), stroke:'#fbcc7a', 'stroke-width':8, 'stroke-linecap':'round' });
  mk('circle', { cx:0, cy:0, r:15, fill:'#fbcc7a', stroke:'#0d1f2d', 'stroke-width':4 });
  mk('text', { x:0, y:100, text:`${w.attackDir > 0 ? '+' : ''}${w.attackDir.toFixed(1)}°`, ...NUM, 'font-size':82 });
  mk('text', { x:0, y:134, text:'ATTACK DIRECTION', ...LBL, 'font-size':21 });
  mk('text', { x:0, y:166, text:`where the bat is heading at contact · bats ${lefty ? 'left' : 'right'}`,
               ...LBL, 'font-size':17 });
  return 1;
}

/* --- batted-ball profile: what comes off the bat, and where --- */
function drawBattedBall(el, p){
  el.innerHTML = '';
  el.className = 'sv-prof';
  const groups = [
    ['OFF THE BAT', [['Ground balls','groundballs_percent','#8a6a4a'], ['Line drives','linedrives_percent','#3fbf6f'],
                     ['Fly balls','flyballs_percent','#4aa5d6'], ['Pop ups','popups_percent','#9f8fd1']]],
    ['WHERE IT GOES', [['Pulled','pull_percent','#d22d49'], ['Up the middle','straightaway_percent','#c8a84b'],
                       ['The other way','opposite_percent','#4aa564']]]
  ];
  let drew = 0;
  groups.forEach(([title, set], gi) => {
    if(gi){ const gap = document.createElement('div'); gap.className = 'sv-prof-gap'; el.appendChild(gap); }
    const h = document.createElement('div');
    h.className = 'sv-prof-h';
    h.textContent = title;
    el.appendChild(h);
    set.forEach(([lab, k, col]) => {
      const v = p.val[k];
      if(v == null || v === '') return;
      drew++;
      const row = document.createElement('div');
      row.className = 'sv-prof-row';
      row.innerHTML = `<div class="sv-prof-lab"></div><div class="sv-prof-bar"><i></i></div><div class="sv-prof-val"></div>`;
      row.querySelector('.sv-prof-lab').textContent = lab;
      row.querySelector('.sv-prof-val').textContent = (+v).toFixed(1) + '%';
      const fill = row.querySelector('.sv-prof-bar i');
      fill.style.background = col;
      /* scaled to 60% so a 40%-groundball hitter doesn't read as nearly full */
      requestAnimationFrame(() => { fill.style.width = Math.min(100, +v / 60 * 100) + '%'; });
      el.appendChild(row);
    });
  });
  return drew;
}

/* --- pitcher arm slot ---
   Drawn from the pitcher's own point of view, and the only text in the arc is
   the tick degrees — the slot's name goes under the number instead of being
   scattered along the arc where the arm crosses it. */
function drawArmAngle(svg, p){
  const a = p.val.arm_angle;
  if(a == null || a === '') return 0;
  const lefty = p.bio.throws === 'L';
  const sgn = lefty ? -1 : 1;
  const R = 196;
  const mk = mkSvg(svg, `${lefty ? -270 : -230} -262 500 424`);
  const f1 = n => n.toFixed(1);
  const d = +a;

  mk('line', { x1:-R - 10, y1:0, x2:R + 10, y2:0,
               stroke:'rgba(255,255,255,.20)', 'stroke-width':1.5, 'stroke-dasharray':'5 5' });
  const arc0 = [sgn * R, 0], arc1 = [0, -R];
  mk('path', { d:`M${f1(arc0[0])},0 A${R},${R} 0 0 ${sgn > 0 ? 0 : 1} ${f1(arc1[0])},${f1(arc1[1])}`,
               fill:'none', stroke:'rgba(255,255,255,.14)', 'stroke-width':16 });
  [0, 15, 30, 45, 60, 75, 90].forEach(t => {
    const r = t * Math.PI / 180;
    const inner = R - (t % 30 === 0 ? 24 : 12);
    mk('line', { x1:f1(sgn * Math.cos(r) * inner), y1:f1(-Math.sin(r) * inner),
                 x2:f1(sgn * Math.cos(r) * R),     y2:f1(-Math.sin(r) * R),
                 stroke:'rgba(255,255,255,.34)', 'stroke-width':t % 30 === 0 ? 2 : 1.2 });
    if(t % 30 === 0)
      mk('text', { x:f1(sgn * Math.cos(r) * (R + 28)), y:f1(-Math.sin(r) * (R + 28) + 6),
                   text:t + '°', ...LBL, 'font-size':18 });
  });
  const r = d * Math.PI / 180;
  mk('line', { x1:0, y1:0, x2:f1(sgn * Math.cos(r) * R), y2:f1(-Math.sin(r) * R),
               stroke:'#fbcc7a', 'stroke-width':10, 'stroke-linecap':'round' });
  mk('circle', { cx:0, cy:0, r:16, fill:'#fbcc7a', stroke:'#0d1f2d', 'stroke-width':4 });

  const slot = d >= 70 ? 'OVER THE TOP' : d >= 45 ? 'THREE-QUARTERS'
             : d >= 25 ? 'LOW THREE-QUARTERS' : 'SIDEARM';
  mk('text', { x:0, y:76, text:`${d.toFixed(1)}°`, ...NUM, 'font-size':88 });
  mk('text', { x:0, y:114, text:slot, 'font-family':'Bebas Neue, sans-serif',
               'font-size':40, fill:'#fbcc7a', 'text-anchor':'middle', 'letter-spacing':4 });
  mk('text', { x:0, y:146, text:`THROWS ${lefty ? 'LEFT' : 'RIGHT'} · PITCHER'S POINT OF VIEW`,
               ...LBL, 'font-size':17 });
  return 1;
}

function saySwing(p){
  const w = p.swing; if(!w) return '';
  const med = swingMedians();
  const lefty = w.side === 'L' || p.bio.bats === 'L';
  const bits = [`His swing: ${w.attackAngle.toFixed(1)} degree attack angle`];
  bits.push(w.attackAngle >= 5 && w.attackAngle <= 20 ? 'right in the ideal window' : 'outside the ideal 5 to 20 window');
  bits.push(`${w.tilt.toFixed(0)} degrees of tilt, ${med.tilt != null && w.tilt > med.tilt ? 'steeper' : 'flatter'} than the league`);
  if(w.batSpeed != null) bits.push(`${w.batSpeed.toFixed(1)} mile an hour bat speed`);
  if(w.idealRate != null) bits.push(`and he's in that ideal window ${Math.round(w.idealRate * 100)}% of the time`);
  let out = bits.join(', ') + '.';
  if(w.attackDir != null){
    const pullSide = w.attackDir < 0;
    const field = pullSide ? (lefty ? 'right field' : 'left field') : (lefty ? 'left field' : 'right field');
    out += ` At contact the bat is heading ${Math.abs(w.attackDir).toFixed(1)} degrees ` +
           `to the ${pullSide ? 'pull' : 'opposite-field'} side — that's ${field} for him.`;
  }
  return out;
}
function sayStance(p, side){
  const st = stanceFor(p, side); if(!st) return '';
  const med = swingMedians();
  const openness = st.angle < -30 ? 'a wide open stance' : st.angle < -12 ? 'an open stance' : 'a fairly square stance';
  return `Top down look at the box. ${openness}, feet ${(st.footSep || 0).toFixed(0)} inches apart — ` +
         `${med.footSep != null && st.footSep > med.footSep ? 'wider' : 'narrower'} than most — ` +
         `standing ${(st.x || 0).toFixed(0)} inches off the middle of the plate, ` +
         `${med.plateDist != null && st.x > med.plateDist ? 'farther off it' : 'closer to it'} than the league.`;
}
function sayProfile(p){
  const g = p.val.groundballs_percent, f = p.val.flyballs_percent, l = p.val.linedrives_percent;
  const pl = p.val.pull_percent, op = p.val.opposite_percent;
  if(g == null) return '';
  return `Batted ball profile: ${Math.round(g)}% on the ground, ${Math.round(l || 0)}% line drives, ` +
         `${Math.round(f || 0)}% in the air. ${Math.round(pl || 0)}% pulled against ${Math.round(op || 0)}% the other way.`;
}
function sayArmAngle(p){
  const a = p.val.arm_angle;
  if(a == null || a === '') return '';
  const d = +a;
  const kind = d >= 70 ? 'nearly over the top' : d >= 40 ? 'a three-quarters slot' : d >= 20 ? 'a low three-quarters slot' : 'a true sidearm slot';
  return `He throws from ${kind} — ${d.toFixed(0)} degrees, ${p.bio.throws === 'L' ? 'left' : 'right'} handed.`;
}

/* ---------------------------------------------------------------
   RADIO — a line the host can read out so the podcast audience
   isn't sitting through silence while the screen does the work.
   --------------------------------------------------------------- */
const ORDINAL = n => {
  const s = ['th','st','nd','rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

function sayCard(p, rows){
  if(!rows || !rows.length) return '';
  const sorted = rows.slice().sort((a,b) => b.pct - a.pct);
  const hi = sorted.filter(r => r.pct >= 75).slice(0, 3);
  const lo = sorted.slice().reverse().filter(r => r.pct <= 25).slice(0, 3);
  const bits = [];
  bits.push(p.type === 'pit' ? "This is a pitcher's Savant card." : "This is a hitter's Savant card.");
  if(hi.length) bits.push('Red — ' + hi.map(r => `${r.lab} at the ${ORDINAL(r.pct)}`).join(', ') + '.');
  else bits.push('Not much red on it at all.');
  if(lo.length) bits.push('Blue — ' + lo.map(r => `${r.lab} down at the ${ORDINAL(r.pct)}`).join(', ') + '.');
  else bits.push('And basically no blue.');
  const mid = rows.filter(r => r.pct > 25 && r.pct < 75).length;
  bits.push(`${mid} of the ${rows.length} bars are middle of the pack.`);
  return bits.join(' ');
}

function sprayAngle(p, q){
  /* +x is right field, verified against a season of left-handed home runs, so
     "pulled" is a positive angle for a lefty and a negative one for a righty. */
  const { x, y } = sprayXY(q);
  const ang = Math.atan2(x, y) * 180 / Math.PI;
  return ang * (p.bio.bats === 'L' ? 1 : -1);
}

function saySpray(p, pts){
  if(!pts || !pts.length) return '';
  const n = pts.length;
  let pull = 0, oppo = 0, hr = 0, deep = 0, maxEV = 0;
  pts.forEach(q => {
    const a = sprayAngle(p, q);
    if(a > 15) pull++;
    if(a < -15) oppo++;
    if(q.ev === 'home_run') hr++;
    if((q.dist || 0) >= 380) deep++;
    if((q.ls || 0) > maxEV) maxEV = q.ls;
  });
  /* Savant publishes its own pull/oppo splits; prefer them and only fall back
     to the angles above when the leaderboard has nothing for him. */
  const pl = p.val.pull_percent != null ? Math.round(p.val.pull_percent) : Math.round(pull/n*100);
  const op = p.val.opposite_percent != null ? Math.round(p.val.opposite_percent) : Math.round(oppo/n*100);
  return `Spray chart — ${n} balls in play. ${pl}% pulled, ` +
         `${op}% the other way, ${hr} of them over the fence` +
         (deep ? `, and ${deep} hit 380 feet or more.` : '.') +
         (maxEV ? ` Hardest ball he hit: ${maxEV.toFixed(1)}.` : '');
}

function sayZone(p, pts){
  if(!pts || !pts.length) return '';
  const n = pts.length;
  const HP = 0.708;
  let low = 0, up = 0, glove = 0, arm = 0;
  pts.forEach(q => {
    if(q.z < 2.2) low++; else if(q.z > 3.1) up++;
    if(q.x < -0.3) glove++; else if(q.x > 0.3) arm++;
  });
  const top = {};
  pts.forEach(q => top[q.pitch] = (top[q.pitch] || 0) + 1);
  const best = Object.entries(top).sort((a,b) => b[1] - a[1])[0];
  return `${n} strikeout pitches. ${Math.round(low/n*100)}% of them down, ` +
         `${Math.round(up/n*100)}% up at the top of the zone. ` +
         (best ? `The pitch he finishes with most is the ${best[0].toLowerCase()} — ${Math.round(best[1]/n*100)}%.` : '');
}

/* ---------------------------------------------------------------
   YES / NO BANK — every answer computed off the data, so the host
   never has to know it, and a wrong call can't happen on air.
   Returns null when the underlying number is missing, and those
   questions get greyed out instead of guessed at.
   --------------------------------------------------------------- */
const inches = ht => { const m = /(\d+)'\s*(\d+)/.exec(ht || ''); return m ? +m[1]*12 + +m[2] : null; };

const QUESTIONS = [
  { q:'Is he a pitcher?',                     a:p => p.type === 'pit' },
  { q:'Does he hit left-handed?',             a:p => p.bio.bats === 'L' ? true : (p.bio.bats === 'S' ? 'switch hitter' : false) },
  { q:'Is he a switch hitter?',               a:p => p.bio.bats === 'S' },
  { q:'Does he throw left-handed?',           a:p => p.bio.throws === 'L' },
  { q:'Is he in the American League?',        a:p => p.team ? p.team.lg === 'AL' : null },
  { q:'Is his team east of the Mississippi?', a:p => p.bio.teamId ? EAST_OF_MISSISSIPPI.has(p.bio.teamId) : null },
  { q:'Is he in an East division?',           a:p => p.team ? p.team.div === 'East' : null },
  { q:'Is he a catcher?',                     a:p => p.bio.pos === 'C' },
  { q:'Is he an outfielder?',                 a:p => ['LF','CF','RF','OF'].includes(p.bio.pos) },
  { q:'Is he an infielder?',                  a:p => ['1B','2B','3B','SS'].includes(p.bio.pos) },
  { q:'Is he a starting pitcher?',            a:p => p.type !== 'pit' ? false : (p.val.p_gamesstarted == null ? null : p.val.p_gamesstarted >= 5) },
  { q:'Is he over 30?',                       a:p => p.bio.age == null ? null : p.bio.age > 30 },
  { q:'Is he under 25?',                      a:p => p.bio.age == null ? null : p.bio.age < 25 },
  { q:'Is he 6 foot 3 or taller?',            a:p => inches(p.bio.ht) == null ? null : inches(p.bio.ht) >= 75 },
  { q:'Is he over 220 pounds?',               a:p => p.bio.wt == null ? null : +p.bio.wt > 220 },
  { q:'Was he born outside the US?',          a:p => p.bio.country ? p.bio.country !== 'USA' : null },
  { q:'Did he debut before 2020?',            a:p => p.bio.debut ? +p.bio.debut < 2020 : null },
  { q:'Is this his first or second season?',  a:p => p.bio.debut ? +p.bio.debut >= SEASON - 1 : null },
  { q:'Has he hit 20 home runs?',             a:p => p.val.home_run == null ? null : p.val.home_run >= 20 },
  { q:'Has he hit 30 home runs?',             a:p => p.val.home_run == null ? null : p.val.home_run >= 30 },
  { q:'Is he hitting over .270?',             a:p => p.val.batting_avg == null ? null : +p.val.batting_avg > .270 },
  { q:'Is he slugging over .500?',            a:p => p.val.slg_percent == null ? null : +p.val.slg_percent > .500 },
  { q:'Has he stolen 15 bases?',              a:p => p.val.r_total_stolen_base == null ? null : p.val.r_total_stolen_base >= 15 },
  { q:'Is his ERA under 3.50?',               a:p => p.val.p_era == null ? null : +p.val.p_era < 3.5 },
  { q:'Has he struck out 150 guys?',          a:p => p.val.p_strikeout == null ? null : p.val.p_strikeout >= 150 },
  { q:'Does his fastball average 95+?',       a:p => p.val.fastball_avg_speed == null ? null : +p.val.fastball_avg_speed >= 95 },
  { q:'Does he throw a curveball?',           a:p => p.arsenal.length ? p.arsenal.some(x => /Curve/i.test(x.name)) : null },
  { q:'Does he throw a changeup or a split?', a:p => p.arsenal.length ? p.arsenal.some(x => /Changeup|Split/i.test(x.name)) : null },
  { q:'Does he throw four or more pitches?',  a:p => p.arsenal.length ? p.arsenal.filter(x => (x.usage||0) >= 5).length >= 4 : null },
  { q:'Is he top 10% in exit velocity?',      a:p => p.pct.exit_velocity == null ? null : p.pct.exit_velocity >= 90 },
  { q:'Is he top 10% in bat speed?',          a:p => p.pct.bat_speed == null ? null : p.pct.bat_speed >= 90 },
  { q:'Is he faster than average?',           a:p => p.pct.sprint_speed == null ? null : p.pct.sprint_speed > 50 },
  { q:'Does he chase less than most?',        a:p => p.pct.chase_percent == null ? null : p.pct.chase_percent > 50 },
  { q:'Is he in the top 25% in xwOBA?',       a:p => p.pct.xwoba == null ? null : p.pct.xwoba >= 75 },
  { q:'Does he strike out more than average?',a:p => p.pct.k_percent == null ? null : p.pct.k_percent < 50 },
  { q:'Is there any blue on his card?',       a:p => { const c = card(p); return c.length ? c.some(r => r.pct <= 25) : null; } },
  { q:'Is he a Statcast darling — 5+ bars at 90 or better?',
    a:p => { const c = card(p); return c.length ? c.filter(r => r.pct >= 90).length >= 5 : null; } }
];

function questions(p){
  return QUESTIONS.map((Q, i) => {
    let a = null;
    try{ a = Q.a(p); }catch(e){ a = null; }
    return { i, q:Q.q, a };
  });
}

/* ---------------------------------------------------------------
   CLUE LADDER — hard at the front, easier as it goes.
   `power` is how much a clue narrows the field; the ladder is
   sorted ascending so the first ones asked barely help and the
   last ones basically hand it over.
   --------------------------------------------------------------- */
/* ---------------------------------------------------------------
   DAILY

   One player a day, the same one for everybody, with no server to ask. The
   date seeds a hash which indexes a pool sorted by player id — id order is
   stable in a way that "sorted by plate appearances" is not, so the pick
   doesn't move around as the season's numbers change underneath it.

   It isn't bulletproof: the pool is whoever currently has a full Savant card,
   so a player crossing the qualifying line can shift the list by one. Over a
   day that's rare, and the alternative is running a server.
   --------------------------------------------------------------- */
const DAY_ONE = '2026-08-01';
function dayNumber(dayStr){
  const a = new Date(DAY_ONE + 'T00:00:00'), b = new Date((dayStr || today()) + 'T00:00:00');
  return Math.max(1, Math.round((b - a) / 86400000) + 1);
}
function hashStr(s){
  let h = 2166136261 >>> 0;                 /* FNV-1a */
  for(let i = 0; i < s.length; i++){
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
/* Recognisable enough to be fair. Filtering on a workload threshold alone left
   the daily landing on September call-ups, so this takes the busiest hitters and
   pitchers — the names a fan actually knows — and then sorts by id, because the
   *order* has to be stable even though the membership shifts slowly. */
const DAILY_BAT = 140, DAILY_PIT = 90;

/* There is no "fame" column anywhere, so this is a proxy: how much he plays,
   plus how good the card is. A everyday star on a good team scores high; a
   regular having a quiet year on a bad one scores lower. Good enough to sort
   a daily by recognisability, which is all it's for. */
function fame(p){
  const pts = [];
  const rows = (p.type === 'pit' ? PIT_ROWS : BAT_ROWS);
  rows.forEach(r => { if(p.pct[r.k] != null) pts.push(p.pct[r.k]); });
  const quality = pts.length ? pts.reduce((a, b) => a + b, 0) / pts.length : 50;
  const workload = p.type === 'pit'
    ? Math.min(1, (p.pt || 0) / 190)
    : Math.min(1, (p.pt || 0) / 620);
  /* headline counting stats carry a lot of a hitter's public profile */
  const punch = p.type === 'pit'
    ? Math.min(1, (+p.val.p_strikeout || 0) / 240)
    : Math.min(1, (+p.val.home_run || 0) / 45);
  /* Accolades carry the most weight, because a good season and a famous player
     are not the same thing — the first cut of this had Miguel Vargas fourth.
     Service time is a weaker version of the same idea: a ten-year veteran is
     better known than a rookie with identical numbers. */
  const accolades = Math.min(1, (p.acc || 0) / 7);
  const service = p.bio.debut ? Math.min(1, Math.max(0, YEAR - +p.bio.debut) / 10) : 0;
  return accolades * 38 + service * 14 + workload * 26 + (quality / 100) * 14 + punch * 8;
}
function dailyPool(){
  const byPT = t => LIST.filter(p => p.full && p.type === t)
                        .sort((a, b) => (b.pt || 0) - (a.pt || 0))
                        .slice(0, t === 'pit' ? DAILY_PIT : DAILY_BAT);
  /* famous first — the pick below is biased toward the top of this list */
  return byPT('bat').concat(byPT('pit')).sort((a, b) => fame(b) - fame(a));
}

/* Which season today's puzzle comes from. In the offseason there is no live
   season to draw on, and the same 230 players would cycle for five months —
   so the daily reaches back through the Statcast era instead. Guessing a 2019
   card is a better game than guessing this year's utility infielder anyway. */
function dailySeason(dayStr){
  const d = dayStr || today();
  const month = +d.split('-')[1];
  const h = hashStr('season|' + d);
  const years = [];
  for(let y = FIRST_STATCAST; y <= SEASON; y++) years.push(y);
  const inSeason = month >= 5 && month <= 10;
  if(inSeason && (h % 100) < 70) return SEASON;
  return years[h % years.length];
}

/* Difficulty runs on a fixed weekly cycle rather than being left to the hash.
   Biasing a random pick toward the famous end still let it cluster — a test run
   produced nine straight days of Kyle Leahy and Noah Cameron, which is exactly
   how you lose somebody in week two. This guarantees the mix, in the same order
   for everyone: five gettable days and one deep cut a week.
   1 = household name, 2 = a regular, 3 = you follow this closely. */
const TIER_CYCLE = [1, 1, 2, 1, 3, 1, 2];
const TIER_BAND = { 1:[0, 0.22], 2:[0.22, 0.55], 3:[0.55, 1] };

function dailyTier(dayStr){
  return TIER_CYCLE[(dayNumber(dayStr) - 1) % TIER_CYCLE.length];
}
function dailyPlayer(dayStr){
  const pool = dailyPool();
  if(!pool.length) return null;
  const d = dayStr || today();
  const [lo, hi] = TIER_BAND[dailyTier(d)];
  const a = Math.floor(pool.length * lo);
  const b = Math.max(a + 1, Math.floor(pool.length * hi));
  return pool[a + (hashStr('sgw|' + d) % (b - a))];
}

/* ---------------------------------------------------------------
   GUESS FEEDBACK

   The thing that makes this a puzzle rather than a recognition test. A wrong
   guess on its own teaches you nothing; comparing it to the answer turns every
   guess into a deduction step, which is how the crossword-adjacent daily games
   all work.

   Nothing here leaks the answer directly — each row says only whether the two
   players match on that attribute, or which way the number went.
   --------------------------------------------------------------- */
const POS_GROUP = p => p.type === 'pit' ? 'P'
  : (['LF','CF','RF','OF'].includes(p.bio.pos) ? 'OF'
  : (['1B','2B','3B','SS'].includes(p.bio.pos) ? 'IF' : (p.bio.pos || '?')));

function compare(g, a){
  const out = [];
  const row = (label, value, verdict) => out.push({ label, value, verdict });

  row('Type', g.type === 'pit' ? 'Pitcher' : 'Hitter', g.type === a.type ? 'hit' : 'miss');

  const gt = g.team, at = a.team;
  row('Team', gt ? gt.ab : '—', (gt && at && gt.ab === at.ab) ? 'hit' : 'miss');
  row('Division', gt ? `${gt.lg} ${gt.div}` : '—',
      (gt && at) ? (gt.lg === at.lg && gt.div === at.div ? 'hit'
                  : gt.lg === at.lg ? 'close' : 'miss') : 'miss');
  row('Position', g.bio.pos || '—',
      g.bio.pos && g.bio.pos === a.bio.pos ? 'hit'
      : POS_GROUP(g) === POS_GROUP(a) ? 'close' : 'miss');
  row('Bats', g.bio.bats === 'S' ? 'Switch' : (g.bio.bats === 'L' ? 'Left' : 'Right'),
      g.bio.bats === a.bio.bats ? 'hit' : 'miss');

  const ga = g.bio.age, aa = a.bio.age;
  row('Age', ga == null ? '—' : String(ga),
      (ga == null || aa == null) ? 'miss'
      : ga === aa ? 'hit'
      : Math.abs(ga - aa) <= 2 ? (ga > aa ? 'down-close' : 'up-close')
      : (ga > aa ? 'down' : 'up'));
  return out;
}

/* Half a card — the top rows, which on Savant's ordering are the expected
   stats and the contact quality. Enough to be recognisable, not enough to be
   conclusive, which is what an opening clue wants to be. Both pages derive it
   the same way so it never has to travel. */
function halfCard(p){
  const c = card(p);
  return c.slice(0, Math.ceil(c.length / 2));
}

/* ---------------------------------------------------------------
   CLUE LADDER — hard at the front, easier as it goes.

   `power` is how much a clue narrows the field; the ladder sorts ascending, so
   the first thing asked barely helps and the last basically hands it over.

   The opening is deliberately substantial: half the card, then the whole card.
   Starting on a lone percentile ("swing length: 61") gave the room nothing to
   work with for the first several turns. Half a card is a real look at a
   hitter and they can take a swing at it immediately.

   Which is also why there are no single-percentile clues any more: every one
   of them was a row of the card, so once the card is up they reveal nothing.
   What's left all adds something the card doesn't carry — the bat-tracking
   diagrams, the spray chart, the arsenal, and the biography.
   --------------------------------------------------------------- */
function clues(p){
  const c = [], has = k => p.pct[k] != null;
  const B = (power, label, text) => c.push({ power, label, text });
  const V = (power, label, kind) => c.push({ power, label, visual:kind });

  /* the opening pair */
  if(card(p).length >= 6){
    V(0, 'Half the card', 'halfcard');
    V(1, 'The whole card', 'card');
  } else {
    V(1, 'The whole card', 'card');
  }

  if(p.type === 'bat'){
    if(p.swing){
      V(2, 'His swing path', 'swingpath');
      V(3, 'Pull or oppo?', 'attackdir');
    }
    if(p.val.groundballs_percent != null) V(3, 'What comes off his bat', 'profile');
    if(p.stance && p.stance.length) V(4, 'Where he stands in the box', 'stance');
    V(5, 'His spray chart', 'spray');
  } else {
    V(2, 'His arsenal, names hidden', 'arsenal');
    if(p.val.arm_angle != null && p.val.arm_angle !== '') V(3, 'His arm slot', 'armangle');
    V(4, 'Where he gets his strikeouts', 'zone');
    /* naming one pitch at a time. A fastball tells you almost nothing; a
       knuckleball or a screwball hands the whole thing over. */
    const ODDNESS = { 'Knuckleball':9, 'Eephus':9, 'Screwball':9, 'Forkball':8, 'Slow Curve':7,
                      'Split-Finger':6, 'Slurve':6, 'Knuckle Curve':6, 'Sweeper':5,
                      'Cutter':4, 'Curveball':3, 'Changeup':3, 'Sinker':3, 'Slider':2,
                      '4-Seam Fastball':2 };
    p.arsenal.filter(a => (a.usage || 0) >= 1.5).forEach((a, i) => {
      /* never before the arsenal itself, or the letters mean nothing */
      c.push({ power:Math.max(3, ODDNESS[a.name] || 4), label:`${PITCH_LETTER(i)} is…`,
               text:a.name + (a.velo != null ? `, ${a.velo.toFixed(0)} mph` : ''),
               pitch:i });
    });
  }

  if(p.bio.bats)  B(3, 'Bats',    p.bio.bats === 'S' ? 'Switch' : (p.bio.bats === 'L' ? 'Left' : 'Right'));
  if(p.bio.throws)B(3, 'Throws',  p.bio.throws === 'L' ? 'Left' : 'Right');
  if(p.team)      B(4, 'League',  p.team.lg);
  if(p.bio.age)   B(4, 'Age',     String(p.bio.age));
  if(p.bio.pos)   B(5, 'Position', p.bio.posName || p.bio.pos);
  if(p.bio.ht)    B(5, 'Height / weight', `${p.bio.ht}, ${p.bio.wt} lbs`);
  if(p.bio.country) B(5, 'Born in', p.bio.country === 'USA' ? (p.bio.state || 'the USA') : p.bio.country);
  if(p.bio.debut) B(5, 'Big-league debut', p.bio.debut);
  if(p.type === 'bat' && p.val.home_run != null)
    B(6, 'Season line', `${p.val.home_run} HR, ${FMT.three(p.val.batting_avg)} / ${FMT.three(p.val.on_base_percent)} / ${FMT.three(p.val.slg_percent)}`);
  if(p.type === 'pit' && p.val.p_era != null)
    B(6, 'Season line', `${p.val.p_era} ERA, ${p.val.p_formatted_ip} IP, ${p.val.p_strikeout} K`);
  if(p.team)      B(7, 'Division', `${p.team.lg} ${p.team.div}`);
  if(p.bio.num)   B(7, 'Jersey number', `#${p.bio.num}`);
  B(8, 'First initial', (p.bio.name || '?')[0] + '.');
  V(8, 'His face, out of focus', 'face');
  if(p.team)      B(9, 'Team', p.team.n);

  /* stable shuffle inside each power tier so the same guy doesn't produce the
     same ladder twice — but the opening pair is fixed, not shuffled */
  const head = c.filter(x => x.power <= 1).sort((a, b) => a.power - b.power);
  const tail = c.filter(x => x.power > 1)
    .map(x => ({ ...x, r:Math.random() }))
    .sort((a, b) => a.power - b.power || a.r - b.r)
    .map(({ r, ...x }) => x);
  return head.concat(tail);
}

/* PERCENTILE -> VALUE

   A doctored bar with a blank number next to it gives the game away, so a
   moved percentile needs a plausible raw value to go with it. The league
   table already pairs every percentile with its real value, which makes it a
   lookup: sort the pairs and interpolate. Built once per stat, on demand. */
const rampCache = {};
function pctRamp(type, key){
  const ck = type + '|' + key;
  if(rampCache[ck]) return rampCache[ck];
  const row = (type === 'pit' ? PIT_ROWS : BAT_ROWS).find(r => r.k === key);
  const pairs = [];
  if(row && row.val){
    LIST.forEach(q => {
      if(q.type !== type) return;
      const pc = q.pct[key], vv = q.val[row.val];
      if(pc == null || vv == null || vv === '' || isNaN(+vv)) return;
      pairs.push([pc, +vv]);
    });
    pairs.sort((a, b) => a[0] - b[0]);
  }
  return (rampCache[ck] = { pairs, row });
}
function valueAtPct(p, key, pct){
  const { pairs, row } = pctRamp(p.type, key);
  if(!pairs.length || !row) return null;
  let lo = pairs[0], hi = pairs[pairs.length - 1];
  for(let i = 0; i < pairs.length; i++){
    if(pairs[i][0] <= pct) lo = pairs[i];
    if(pairs[i][0] >= pct){ hi = pairs[i]; break; }
  }
  const span = hi[0] - lo[0];
  const v = span ? lo[1] + (hi[1] - lo[1]) * ((pct - lo[0]) / span) : lo[1];
  return FMT[row.f](v);
}

/* LEAGUE SPREAD

   For OVER/UNDER the line has to be close enough to be a real question. A
   flat percentage of the value doesn't work across stats — 8% off a .250
   xBA is a coin flip, 8% off an 89 mph exit velocity is a number nobody in
   baseball has. So the offset is measured in standard deviations instead. */
const spreadCache = {};
function statSpread(type, key){
  const ck = type + '|' + key;
  if(spreadCache[ck]) return spreadCache[ck];
  const vals = [];
  LIST.forEach(q => {
    if(q.type !== type || !q.full) return;
    const v = q.val[key];
    if(v == null || v === '' || isNaN(+v)) return;
    vals.push(+v);
  });
  let mean = 0, sd = 0;
  if(vals.length){
    mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
  }
  return (spreadCache[ck] = { n:vals.length, mean, sd,
    min:vals.length ? Math.min(...vals) : 0, max:vals.length ? Math.max(...vals) : 0 });
}

/* A fake card for TRUE/FALSE: either wholesale someone else's, or the
   real one with a handful of bars moved. The reveal reports which. */
function fakeCard(p, kind){
  const real = card(p);
  if(kind === 'swap'){
    const cands = pool('reg', p.type).filter(q => q.id !== p.id && card(q).length === real.length);
    const other = pick(cands.length ? cands : pool('all', p.type).filter(q => q.id !== p.id));
    const oc = card(other);
    return { rows: real.map((r, i) => ({ ...r, pct: oc[i] ? oc[i].pct : r.pct, val: oc[i] ? oc[i].val : r.val })),
             changed: [], how:`that was ${other.bio.name}'s card, start to finish`, other };
  }
  const n = Math.min(4, Math.max(2, Math.round(real.length / 4)));
  const idxs = [];
  while(idxs.length < n){ const i = Math.floor(Math.random() * real.length); if(!idxs.includes(i)) idxs.push(i); }
  const rows = real.map((r, i) => {
    if(!idxs.includes(i)) return { ...r };
    let np = r.pct + (Math.random() < .5 ? -1 : 1) * (34 + Math.round(Math.random() * 40));
    np = Math.max(1, Math.min(99, np));
    if(Math.abs(np - r.pct) < 28) np = r.pct > 50 ? Math.max(1, r.pct - 40) : Math.min(99, r.pct + 40);
    /* a value that matches the moved bar, so the blank isn't the giveaway */
    return { ...r, pct:np, val: valueAtPct(p, r.k, np) || r.val };
  });
  return { rows, changed: idxs.map(i => real[i].k), how:`${n} bars moved`, other:null };
}


/* ---------------------------------------------------------------
   WIRE FORMAT

   ntfy turns any message over 4096 bytes into a file attachment, which the
   overlay can't read — so a card travels as [key, percentile, printedValue]
   triples and the overlay rebuilds the labels from the tables above. A
   17-row card costs about 370 bytes this way instead of 900.
   --------------------------------------------------------------- */
function wireCard(rows){
  return (rows || []).map(r => [r.k, r.pct, r.val || '']);
}
function unwireCard(arr, type){
  const tbl = {};
  (type === 'pit' ? PIT_ROWS : BAT_ROWS).forEach(r => tbl[r.k] = r.lab);
  return (arr || []).map(a => ({ k:a[0], pct:a[1], val:a[2] || '', lab:tbl[a[0]] || a[0] }));
}

return { SEASON, FIRST_STATCAST, RELAYS, load, year:() => YEAR,
         fame, dailySeason, dailyTier, compare, POS_GROUP, get, all, pool, pick, search, card, halfCard, clues,
         today, dayNumber, dailyPlayer, dailyPool, hashStr, questions, fakeCard, sprayAngle,
         PITCH_LETTER,
         wireCard, unwireCard, valueAtPct, statSpread, swingMedians, stanceFor,
         drawCard, drawSpray, shapeAt, legendHTML, drawZone, drawArsenal, sayArsenal, fetchSpray, fetchZone, sprayXY, hitClass,
         drawSwingPath, drawStance, drawAttackDir, drawBattedBall, drawArmAngle,
         saySwing, sayStance, sayProfile, sayArmAngle,
         HIT_COLOR, PITCH_COLOR, pitchColor, pctColor, headshot, silo, TEAMS,
         BAT_ROWS, PIT_ROWS, FMT, sayCard, saySpray, sayZone, splitName, parseCSV, ORDINAL };
})();
