// Simulations sur tout le catalogue : decks aléatoires (souvent thématiques), agents aléatoires et bot.
import { Game, mulberry32 } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { CARDS, LIEUX, TEAMS, teamMatches, validateDeck } from '../src/data.js';

const N = +(process.argv[2] ?? 300), MODE = process.argv[3] ?? 'both';
const all = Object.values(CARDS);
const persos = all.filter(d => d.type === 'P'), songe = all.filter(d => d.type !== 'P');
const teamIds = Object.keys(TEAMS);

function randomDeck(r, i) {
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const team = r() < 0.6 ? pick(teamIds) : null;
  const counts = {};
  const groupe = [], so = [];
  let aura = 0;
  const addP = d => { if ((counts[d.id] ?? 0) >= 2 || aura + d.aura > 20) return false; counts[d.id] = (counts[d.id] ?? 0) + 1; groupe.push(d.id); aura += d.aura; return true; };
  if (team) persos.filter(d => teamMatches(TEAMS[team], d)).forEach(addP);
  for (let t = 0; t < 200 && (aura < 18 || groupe.length < 3); t++) addP(pick(persos));
  const kw = new Set(groupe.flatMap(id => CARDS[id].kw));
  if (team) for (let k = 0; k < 3; k++) { so.push(team); counts[team] = (counts[team] ?? 0) + 1; }
  for (let t = 0; so.length < 30 + Math.floor(r() * 6) && t < 2000; t++) {
    const d = pick(songe);
    const fits = d.kw.includes('BASE') || d.kw.some(k => kw.has(k)) || r() < 0.15;
    if (!fits || (counts[d.id] ?? 0) >= 4) continue;
    counts[d.id] = (counts[d.id] ?? 0) + 1;
    so.push(d.id);
  }
  return { id: 'd' + i, name: 'D' + i, lieu: pick(Object.keys(LIEUX)), groupe, songe: so };
}

const randomAgent = { ask(g, pid, req) {
  const n = req.options.length;
  if (req.max > 1 || (req.min === 0 && req.max >= 1)) {
    const k = req.min + Math.floor(g.rand() * (Math.min(req.max, n) - req.min + 1));
    const ids = [...req.options].sort(() => g.rand() - 0.5).slice(0, k).map(o => o.id);
    return req.max === 1 ? ids[0] : ids;
  }
  return req.options[Math.floor(g.rand() * n)].id;
} };

const zones = ['groupe', 'songe', 'hand', 'reserve', 'arena', 'supports', 'fosse', 'exil'];
let errors = 0, invalid = 0, conservation = 0, games = 0, totalSteps = 0;
const seenText = new Map();
const r = mulberry32(12345);
const t0 = Date.now();
for (let i = 0; i < N; i++) {
  const decks = [randomDeck(r, i * 2), randomDeck(r, i * 2 + 1)];
  for (const d of decks) if (!validateDeck(d).ok) { invalid++; }
  const useBot = MODE === 'bot' || (MODE === 'both' && i % 2);
  const agents = useBot ? [new Bot(), new Bot()] : [randomAgent, randomAgent];
  let steps = 0;
  const counting = agents.map(a => ({ ask: (g, pid, req) => { if (++steps > 20000) throw new Error('boucle infinie ?'); return a.ask(g, pid, req); } }));
  const g = new Game({ decks, names: ['A', 'B'], agents: counting, seed: i + 1 });
  try {
    await g.run();
    games++;
    totalSteps += steps;
    for (const pid of [0, 1]) {
      const p = g.p(pid);
      const n = zones.reduce((a, z) => a + p[z].length, 0);
      const ok = zones.every(z => p[z].every(c => c.zone === z && c.owner === pid));
      if (n !== decks[pid].groupe.length + decks[pid].songe.length || !ok) { conservation++; if (conservation < 4) console.log('conservation', i, pid, n, ok); }
    }
    for (const l of g.s.log) seenText.set(l.text, (seenText.get(l.text) ?? 0) + 1);
  } catch (e) {
    errors++;
    if (errors <= 5) { console.log(`partie ${i} (${useBot ? 'bot' : 'aléatoire'}) :`, e.stack.split('\n').slice(0, 6).join('\n')); console.log('  …', g.s.log.slice(-6).map(l => l.text).join(' | ')); }
  }
}
// Couverture : chaque capacité / Kick / dégât apparaît-il dans les journaux ?
const text = [...seenText.keys()].join('\n');
const missing = [];
for (const d of all) {
  const probes = d.type === 'K' ? [`pose ${d.name} (`] : [`active ${d.sub ?? d.name}`, `active ${d.name}`, `dégât ${d.name}`, `dégât ${d.name} — ${d.sub}`, `Combo de ${d.name} (${d.sub})`, `contre avec ${d.name}`, `(${d.name})`, `${d.name} — ${d.sub}`];
  if (!probes.some(p => text.includes(p))) missing.push(`${d.num} ${d.name}${d.sub ? ' — ' + d.sub : ''}`);
}
console.log({ games, errors, invalid, conservation, avgSteps: Math.round(totalSteps / Math.max(1, games)), ms: Date.now() - t0 });
console.log(`Cartes jamais vues en action (${missing.length}) :`, missing.join(' ; '));
