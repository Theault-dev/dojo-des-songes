// Expert against Expert, each with its own VALUE_MODEL, on paired deals: every deal (decks, seed, first player) is played
// twice, the models swapping seats. The interval is computed on these pairs.
//   node tools/expert/duel-models.mjs <new.json|current> <old.json|current> [--deals 200] [--sims 60] [--seed 1] [--workers 14]
//     [--reports a.json,b.json] [--only-reports] [--new-opts '{"horizon":2}'] [--old-opts '{}'] [--crep-sims 1000]
// --new-opts / --old-opts: other ExpertBot options for each side (the same model may then play on both sides).
// --crep-sims: simulations for the decisions of a Crépuscule, on both sides (`--sims` for the others).
// Decks: the reference decks, plus the decks of the reports (`--only-reports`: only games where a report deck plays).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Game } from '../../src/engine.js';
import { ExpertBot, VALUE_MODEL } from '../../src/expert.js';
import { parseDecks } from '../../src/deckio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const loadModel = f => (f === 'current' ? VALUE_MODEL : JSON.parse(fs.readFileSync(f, 'utf8')));

class DuelBot extends ExpertBot {
  async ask(g, pid, req) {
    const n = g.s.phase.startsWith('Crépuscule') ? this.crepSims : this.sims;
    this.maxSims = { key: n, kick: n, mid: n };
    return super.ask(g, pid, req);
  }
}

async function play(deal, sides, sims, crepSims) {
  const agents = sides.map(({ model, opts }) => Object.assign(new DuelBot({ model, knowList: true, budget: { key: 1e9, kick: 1e9, mid: 1e9 }, ...opts }), { sims, crepSims }));
  const g = new Game({ decks: deal.decks, names: ['A', 'B'], agents, seed: deal.seed, first: deal.first, mulligan: 'joint', oppCrep: true });
  const r = await g.run();
  return r.winner == null || r.winner < 0 ? [0.5, 0.5] : [r.winner === 0 ? 1 : 0, r.winner === 1 ? 1 : 0];
}

if (!isMainThread) {
  const { jobs, sides: models, sims, crepSims } = workerData;
  for (const deal of jobs) {
    try {
      const a = await play(deal, [models[0], models[1]], sims, crepSims); // new side in seat 0
      const b = await play(deal, [models[1], models[0]], sims, crepSims); // new side in seat 1
      parentPort.postMessage({ deal: deal.k, score: (a[0] + b[1]) / 2 });
    } catch (e) { parentPort.postMessage({ err: String(e?.stack ?? e) }); }
  }
  parentPort.postMessage({ done: true });
} else {
  const args = process.argv.slice(2), opt = (n, d) => { const x = args.indexOf(`--${n}`); return x < 0 ? d : args[x + 1]; };
  const sides = [{ model: loadModel(args[0]), opts: JSON.parse(opt('new-opts', '{}')) }, { model: loadModel(args[1]), opts: JSON.parse(opt('old-opts', '{}')) }];
  const DEALS = +opt('deals', 200), SIMS = +opt('sims', 60), SEED = +opt('seed', 1);
  const WORKERS = +opt('workers', Math.max(1, os.cpus().length - 2)), reports = opt('reports', '').split(',').filter(Boolean);
  const dir = path.join(ROOT, 'decks/ref');
  const decks = fs.readdirSync(dir).filter(f => /^Deck_.*\.txt$/.test(f)).map(f => ({ ...parseDecks(fs.readFileSync(path.join(dir, f), 'utf8'), f).decks[0], id: f }));
  const nRef = decks.length;
  for (const r of reports) for (const d of JSON.parse(fs.readFileSync(r, 'utf8')).config.decks) if (!decks.some(x => x.name === d.name)) decks.push(d);
  const n = decks.length, pairs = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (!args.includes('--only-reports') || i >= nRef || j >= nRef) pairs.push([i, j]);
  const jobs = Array.from({ length: DEALS }, (_, k) => { const [i, j] = pairs[k % pairs.length]; return { k, decks: [decks[i], decks[j]], seed: SEED * 7919 + k, first: Math.floor(k / pairs.length) % 2 }; });
  const scores = [], t0 = Date.now();
  let done = 0, errs = 0;
  const show = () => {
    const m = scores.reduce((a, b) => a + b, 0) / scores.length;
    const ci = 1.96 * Math.sqrt(scores.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, scores.length - 1) / scores.length);
    return `${scores.length} deals: new side ${(100 * m).toFixed(1)} ± ${(100 * ci).toFixed(1)} % (${errs} errors, ${((Date.now() - t0) / 60000).toFixed(0)} min)`;
  };
  await new Promise(resolve => {
    for (let w = 0; w < WORKERS; w++) {
      const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { sides, sims: SIMS, crepSims: +opt('crep-sims', SIMS), jobs: jobs.filter((_, x) => x % WORKERS === w) } });
      wk.on('message', m => {
        if (m.score != null) { scores.push(m.score); if (scores.length % 20 === 0) console.error(show()); }
        if (m.err && errs++ < 3) console.error(m.err);
        if (m.done && ++done === WORKERS) resolve();
      });
      wk.on('error', e => { console.error(e); if (++done === WORKERS) resolve(); });
    }
  });
  console.log(show());
}
