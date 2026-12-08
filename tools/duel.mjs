// Old heuristic Bot against the new one (not the Expert): reference decks, sides, decks and first player swapped.
//   node tools/duel.mjs <old src dir> [rounds] [first seed] [report.json seat]
// With a report, only the games of the deck of that seat are played (against every reference deck and itself).
// Each round plays every ordered pair of decks with both first players, each deal twice with the bots swapped.
// The interval is computed on these swapped deals, which share the same seed.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { parseDecks } from '../src/deckio.js';

const load = async f => (await import(pathToFileURL(path.resolve(process.argv[2], f)).href));
const { Bot: Old } = await load('bot.js');
const ROUNDS = +(process.argv[3] ?? 2), SEED = +(process.argv[4] ?? 1);
const dir = new URL('../decks/ref/', import.meta.url);
const decks = readdirSync(dir).filter(f => /^Deck_.*\.txt$/.test(f)).map(f => ({ ...parseDecks(readFileSync(new URL(f, dir), 'utf8'), f).decks[0], id: f }));

const [report, seat0] = process.argv.slice(5);
if (report) decks.push({ ...JSON.parse(readFileSync(report, 'utf8')).config.decks[+(seat0 ?? 1)], id: 'Report' });
const played = (i, j) => !report || i === decks.length - 1 || j === decks.length - 1;
const pairs = [], byDeck = decks.map(() => [[], []]); // byDeck: results of each deck, played by [old, new]
let seed = SEED, errors = 0;
for (let r = 0; r < ROUNDS; r++) for (let i = 0; i < decks.length; i++) for (let j = 0; j < decks.length; j++) for (const first of [0, 1]) {
  if (!played(i, j)) continue;
  seed++;
  const res = [];
  for (const seat of [0, 1]) { // seat of the new bot
    try {
      const { winner } = await new Game({ decks: [decks[i], decks[j]], names: ['A', 'B'], agents: [0, 1].map(s => (s === seat ? new Bot() : new Old())), seed, first }).run();
      const won = s => (winner === s ? 1 : winner === 1 - s ? 0 : 0.5);
      res.push(won(seat));
      byDeck[i][+(seat === 0)].push(won(0));
      byDeck[j][+(seat === 1)].push(won(1));
    } catch (e) { errors++; if (errors < 4) console.log(e.stack.split('\n').slice(0, 3).join(' ')); }
  }
  if (res.length === 2) pairs.push((res[0] + res[1]) / 2);
}
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const ci = a => 1.96 * Math.sqrt(a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1) / a.length);
console.log(`new bot: ${(100 * mean(pairs)).toFixed(2)} % ± ${(100 * ci(pairs)).toFixed(2)} (${2 * pairs.length} games, ${errors} errors)`);
decks.forEach((d, i) => console.log(`  ${d.id.replace(/Deck_|\.txt/g, '').padEnd(12)} old ${(100 * mean(byDeck[i][0])).toFixed(1)} %  new ${(100 * mean(byDeck[i][1])).toFixed(1)} %`));
