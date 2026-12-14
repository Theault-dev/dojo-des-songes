// Runs the Expert search again on one recorded decision, with several seeds and budgets.
//   node tools/expert/probe.mjs <report.json> <answerIndex> [--sims 200,900] [--seeds 8] [--workers 4] [--horizon 1] [--time ms]
//     [--know-list | --no-know-list] [--old-puzzle] [--json] [--model file.json]
// The UI splits the budget between independent workers and merges their statistics: --workers does the same, one after the other.
// SRC=<dir> probes the sources of another checkout (also before the semantic keys: `search` then still needs `optionIds`).
// The search knows the opponent's decklist as in the game when the report says so (`bot.knowList`, older reports: no).
// --old-puzzle: the condition of Puzzle Village before its fix, to replay the reports recorded then.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2), opt = (name, def) => { const i = args.indexOf(`--${name}`); return i < 0 ? def : args[i + 1]; };
const [report, at] = [args[0], +args[1]];
const SIMS = String(opt('sims', '200,900')).split(',').map(Number), SEEDS = +opt('seeds', 8), WORKERS = +opt('workers', 4);
const HORIZON = +opt('horizon', 1), TIME = +opt('time', 1e9);
const src = f => pathToFileURL(path.resolve(process.env.SRC ?? new URL('../../src', import.meta.url).pathname, f)).href;
const { Game } = await import(src('engine.js'));
const { Bot, withoutBlocked } = await import(src('bot.js'));
const { search, bestOf, searchTier, VALUE_MODEL: CURRENT_MODEL } = await import(src('expert.js'));
// --model <file.json>: search with another value model (from tools/expert/value-fit.mjs)
const VALUE_MODEL = opt('model', null) ? JSON.parse(fs.readFileSync(opt('model'), 'utf8')) : CURRENT_MODEL;
const { LIEU_ACTIONS } = await import(src('effects.js'));
if (args.includes('--old-puzzle')) LIEU_ACTIONS.CRANE[1].can = (g, pid) => g.ownKicks(pid).every(k => !k.markers.length);

// Replay up to the decision
const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
// Reports recorded before the single mulligan made two decisions
rep.config = { mulligan: 'split', oppCrep: false, kickWindows: false, ...rep.config };
const KNOW = args.includes('--know-list') || (!args.includes('--no-know-list') && !!rep.bot?.knowList);
class Reached { constructor(d) { this.d = d; } }
let i = 0;
const agent = { ask: async (g, pid, req) => {
  if (i < at) return rep.answers[i++];
  const r = withoutBlocked(req);
  throw new Reached({ pid, kind: req.kind, tier: searchTier(r), options: r.options.map(o => ({ id: o.id, label: o.label })), heuristic: await new Bot().ask(g, pid, req), answers: [...g.s.answers] });
} };
let d;
try { await new Game({ ...rep.config, names: ['Joueur', 'Bot'], agents: [agent, agent] }).run(); }
catch (e) { if (!(e instanceof Reached)) throw e; d = e.d; }
if (!d) throw new Error(`no decision #${at}`);
const label = id => d.options.find(o => o.id === id)?.label ?? String(id);

const out = { at, knowList: KNOW, kind: d.kind, tier: d.tier, options: d.options.length, heuristic: label(d.heuristic), recorded: label(rep.answers[at]), runs: [] };
for (const sims of SIMS) {
  const choices = {}, perOption = {}, t0 = performance.now();
  let total = 0;
  for (let s = 0; s < SEEDS; s++) {
    const stats = [];
    for (let w = 0; w < WORKERS; w++) {
      const r = await search({ cfg: rep.config, answers: d.answers, pid: d.pid, kind: d.kind, optionIds: d.options.map(o => o.id), budgetMs: TIME,
        maxSims: sims / WORKERS, knowList: KNOW, model: VALUE_MODEL, horizon: HORIZON, seed: 1000 * s + w + 1 });
      if (r.error) throw new Error(r.error);
      stats.push(...r.stats); total += r.sims;
    }
    const pick = label(bestOf(stats, d.heuristic));
    choices[pick] = (choices[pick] ?? 0) + 1;
    const run = {};
    for (const x of stats) { const o = (run[x.id] ??= { n: 0, w: 0 }); o.n += x.n; o.w += x.w; }
    // One line per option id, so that identical copies stay visible on older sources
    for (const [id, x] of Object.entries(run)) {
      const l = label(d.options.find(o => String(o.id) === id)?.id), o = (perOption[`${l}#${id}`] ??= { label: l, n: [], w: 0, sum: 0, rates: [] });
      o.n.push(x.n); o.w += x.w; o.sum += x.n; if (x.n) o.rates.push(x.w / x.n);
    }
  }
  const sec = (performance.now() - t0) / 1000;
  out.runs.push({ sims, perSec: Math.round(total / sec), simsDone: Math.round(total / SEEDS), choices,
    options: Object.values(perOption).map(o => ({ label: o.label, n: Math.round(o.sum / SEEDS), min: Math.min(...o.n), max: Math.max(...o.n), rate: o.sum ? o.w / o.sum : null,
      sd: Math.sqrt(o.rates.reduce((a, x) => a + (x - o.w / o.sum) ** 2, 0) / Math.max(1, o.rates.length - 1)) })).sort((a, b) => b.n - a.n) });
}
if (args.includes('--json')) console.log(JSON.stringify(out));
else {
  console.log(`#${at} ${d.kind} (${d.tier ?? 'not searched'}, ${out.options} options, decklist ${KNOW ? 'known' : 'unknown'}) | heuristic: ${out.heuristic} | recorded: ${out.recorded}`);
  for (const r of out.runs) {
    console.log(`\n${r.sims} sims (${r.simsDone} done) × ${SEEDS} seeds, ${WORKERS} workers, ${r.perSec} sims/s in one thread`);
    console.log('  choice: ' + Object.entries(r.choices).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}/${SEEDS}`).join(' | '));
    for (const o of r.options) console.log(`  ${o.label.slice(0, 60).padEnd(60)} n ${String(o.n).padStart(5)} [${o.min}-${o.max}]  w/n ${o.rate == null ? '—' : (100 * o.rate).toFixed(1)} % (sd between seeds ${(100 * o.sd).toFixed(1)})`);
  }
}
