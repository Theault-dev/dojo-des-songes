// Tournoi bot contre bot : chaque paire de decks joue N parties en alternant le premier joueur.
import { readFileSync, readdirSync } from 'node:fs';
import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { parseDecks } from '../src/deckio.js';
import { validateDeck } from '../src/data.js';

const dir = process.env.DECKS_DIR ?? new URL('../decks/ref/', import.meta.url).pathname;
const files = readdirSync(dir).filter(f => f.startsWith('') && /Deck_.*\.txt$/.test(f));
const decks = [];
for (const f of files) {
  const r = parseDecks(readFileSync(`${dir}/${f}`, 'utf8'), f);
  const d = { ...r.decks[0], id: f };
  const v = validateDeck(d);
  if (r.errors.length || !v.ok) console.log('⚠', d.name, r.errors, v.errors);
  decks.push(d);
}
const PER = +(process.argv[2] ?? 112);
const n = decks.length, stats = decks.map(() => ({ w: 0, l: 0, t: 0, fame: 0 }));
const pair = Array.from({ length: n }, () => Array(n).fill(0));
let errors = 0, seed = 1;
const t0 = Date.now();
for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = 0; k < PER; k++) {
  const g = new Game({ decks: [decks[i], decks[j]], names: ['A', 'B'], agents: [new Bot(), new Bot()], seed: seed++, first: k % 2 });
  let r;
  try { r = await g.run(); } catch (e) { errors++; continue; }
  stats[i].fame += r.scores[0]; stats[j].fame += r.scores[1];
  if (r.winner === 0) { stats[i].w++; stats[j].l++; pair[i][j]++; }
  else if (r.winner === 1) { stats[j].w++; stats[i].l++; pair[j][i]++; }
  else { stats[i].t++; stats[j].t++; pair[i][j] += 0.5; pair[j][i] += 0.5; }
}
const rate = s => (s.w + s.t / 2) / (s.w + s.l + s.t);
const order = decks.map((d, i) => i).sort((a, b) => rate(stats[b]) - rate(stats[a]));
console.log(`\n${(Date.now() - t0) / 1000}s, erreurs: ${errors}\n`);
console.log('Rang | Deck | Parties | V-D-N | % victoire | Renommée moy.');
order.forEach((i, r) => { const s = stats[i], g = s.w + s.l + s.t; console.log(`${r + 1} | ${decks[i].name} | ${g} | ${s.w}-${s.l}-${s.t} | ${(rate(s) * 100).toFixed(1)} % | ${(s.fame / g).toFixed(1)}`); });
console.log('\nMatrice (% de victoire de la ligne contre la colonne)');
console.log(['', ...order.map(i => decks[i].name.slice(0, 7))].join('\t'));
for (const i of order) console.log([decks[i].name.slice(0, 7), ...order.map(j => i === j ? '—' : Math.round(pair[i][j] / PER * 100))].join('\t'));
