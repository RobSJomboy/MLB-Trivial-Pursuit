// unique Pinpoint names -> Lahman bbref id + MLBAM id
global.window = {};
require(process.env.HOME + '/Downloads/MLB-Pinpoint/mlbdata.js');
const D = window.MPP_DATA, fs = require('fs');
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\(.*?\)/g, '').replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z]/g, '');
const byN = {};
for (const [id, p] of Object.entries(D.players)) (byN[norm(p.n)] = byN[norm(p.n)] || []).push(id);
const yrs = {}, war = {};
for (const rows of [D.batting, D.pitching]) for (const r of rows) { const id = D.playerIndex[r[0]], y = r[2]; const v = yrs[id] = yrs[id] || [y, y]; v[0] = Math.min(v[0], y); v[1] = Math.max(v[1], y); }
for (const r of D.war) war[r[0]] = (war[r[0]] || 0) + Math.abs(r[3]);
const names = new Set();
for (const k of ['ppd', 'ppm']) for (const e of Object.values(JSON.parse(fs.readFileSync(k + '.json')).schedule)) for (const x of e.list || []) names.add(x.name);
const out = []; let un = 0, amb = 0;
for (const n of names) {
  let c = byN[norm(n)] || [];
  const tag = (n.match(/\((\d{4})\D+(\d{4})?\)/) || []);
  if (c.length > 1) {
    amb++;
    if (tag[1]) { const a = +tag[1], b = +(tag[2] || tag[1]); const f = c.filter(id => yrs[id] && yrs[id][0] <= b && yrs[id][1] >= a); if (f.length) c = f; }
    c = c.sort((x, y) => (war[y] || 0) - (war[x] || 0));
  }
  if (!c.length) un++;
  const id = c[0] || null, ph = id && D.photo[id];
  out.push({ name: n, bbref: id, mlbam: ph ? ph[0] : null, amb: (byN[norm(n)] || []).length > 1 });
}
fs.writeFileSync('names.json', JSON.stringify(out));
console.log(names.size, 'names', un, 'unmatched', amb, 'ambiguous', out.filter(x => x.mlbam).length, 'with mlbam');
console.log(out.filter(x => !x.bbref).slice(0, 25).map(x => x.name).join(' | '));
