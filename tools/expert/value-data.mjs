// Training positions for VALUE_MODEL: heuristic Bot against itself, as in the rollouts of the Expert search.
// At the first question of each night (where the search truncates its rollouts), `features` is recorded for both players,
// with the final result. Decks: the reference decks, plus the decks of the reports given (both seats).
// `--random p`: each seat plays instead, with probability p, a fresh random themed deck (as in tools/simfull.mjs), so that the
// model does not only learn the decks it is trained on. `--no-reports-decks`: leave the report decks out (to test on them).
//   node tools/expert/value-data.mjs <out.jsonl> [--games 20000] [--seed 1] [--workers 12] [--reports a.json,b.json] [--random 0.5]
// One JSON line per position: { g: game, d: [deck ids], n: night, pid, f: features, y: 1 win / 0 loss / 0.5 draw }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Game, mulberry32 } from '../../src/engine.js';
import { CARDS, LIEUX, TEAMS, teamMatches, validateDeck } from '../../src/data.js';
import { Bot } from '../../src/bot.js';
import { features } from '../../src/expert.js';
import { parseDecks } from '../../src/deckio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadDecks(reports) {
  const dir = path.join(ROOT, 'decks/ref');
  const decks = fs.readdirSync(dir).filter(f => /^Deck_.*\.txt$/.test(f))
    .map(f => ({ ...parseDecks(fs.readFileSync(path.join(dir, f), 'utf8'), f).decks[0], id: f.replace(/^Deck_|\.txt$/g, '') }));
  const seen = new Set(decks.map(d => JSON.stringify([d.lieu, d.groupe, d.songe])));
  for (const r of reports) for (const d of JSON.parse(fs.readFileSync(r, 'utf8')).config.decks) {
    const k = JSON.stringify([d.lieu, d.groupe, d.songe]);
    if (!seen.has(k)) { seen.add(k); decks.push({ ...d, id: d.name ?? d.id }); }
  }
  return decks;
}

// Same generator as tools/simfull.mjs (kept apart: simfull runs its games when imported)
function randomDeck(r, i) {
  const all = Object.values(CARDS), persos = all.filter(d => d.type === 'P'), songe = all.filter(d => d.type !== 'P'), teamIds = Object.keys(TEAMS);
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const team = r() < 0.6 ? pick(teamIds) : null;
  const counts = {}, groupe = [], so = [];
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
  return { id: 'rnd' + i, name: 'rnd' + i, lieu: pick(Object.keys(LIEUX)), groupe, songe: so };
}

async function playOne(decks, i, j, seed, first) {
  const rows = [];
  let night = 0;
  const bots = [new Bot(), new Bot()];
  const agent = { ask: async (g, pid, req) => {
    if (g.s.night > night) {
      night = g.s.night;
      if (night >= 2) for (const p of [0, 1]) rows.push({ n: night, pid: p, f: features(g, p) });
    }
    return bots[pid].ask(g, pid, req);
  } };
  const g = new Game({ decks: [decks[i], decks[j]], names: ['A', 'B'], agents: [agent, agent], seed, first, mulligan: 'joint', oppCrep: true });
  const res = await g.run();
  for (const r of rows) r.y = res.winner === r.pid ? 1 : res.winner == null || res.winner < 0 ? 0.5 : 0;
  return rows;
}

if (!isMainThread) {
  const { decks: fixed, jobs, random } = workerData;
  for (const { k, i, j, seed, first } of jobs) {
    let rows;
    const r = mulberry32(seed ^ 0x5bd1e995), decks = [fixed[i], fixed[j]];
    for (const s of [0, 1]) if (r() < random) for (let t = 0; t < 20; t++) { const d = randomDeck(r, `${k}.${s}`); if (validateDeck(d).ok) { decks[s] = d; break; } }
    try { rows = await playOne(decks, 0, 1, seed, first); } catch (e) { parentPort.postMessage({ err: String(e?.stack ?? e) }); continue; }
    parentPort.postMessage({ lines: rows.map(x => JSON.stringify({ g: k, d: [decks[0].id, decks[1].id], ...x })).join('\n') });
  }
  parentPort.postMessage({ done: true });
} else {
  const args = process.argv.slice(2), opt = (n, d) => { const x = args.indexOf(`--${n}`); return x < 0 ? d : args[x + 1]; };
  const out = args[0], GAMES = +opt('games', 20000), SEED = +opt('seed', 1);
  const WORKERS = +opt('workers', Math.max(1, os.cpus().length - 2)), reports = opt('reports', '').split(',').filter(Boolean);
  const decks = loadDecks(args.includes('--no-reports-decks') ? [] : reports), n = decks.length, RANDOM = +opt('random', 0);
  const jobs = [];
  for (let k = 0; k < GAMES; k++) {
    const i = k % n, j = Math.floor(k / n) % n; // every ordered pair in turn, mirrors included
    jobs.push({ k, i, j, seed: SEED * 1000003 + k, first: Math.floor(k / (n * n)) % 2 });
  }
  const fd = fs.openSync(out, 'w'), t0 = Date.now();
  let done = 0, games = 0, errs = 0;
  await new Promise(resolve => {
    for (let w = 0; w < WORKERS; w++) {
      const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { decks, random: RANDOM, jobs: jobs.filter((_, x) => x % WORKERS === w) } });
      wk.on('message', m => {
        if (m.lines) { if (m.lines) fs.writeSync(fd, m.lines + '\n'); if (++games % 2000 === 0) console.error(`${games} games, ${((Date.now() - t0) / 1000).toFixed(0)} s`); }
        if (m.err) { if (errs++ < 3) console.error(m.err); }
        if (m.done && ++done === WORKERS) resolve();
      });
      wk.on('error', e => { console.error(e); if (++done === WORKERS) resolve(); });
    }
  });
  fs.closeSync(fd);
  console.error(`${games} games (${errs} errors), ${decks.length} decks: ${decks.map(d => d.id).join(', ')}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
