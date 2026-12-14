// Compares the options of one recorded decision on paired games: same state, same hidden cards, same random seed.
//   node tools/expert/paired.mjs <report.json> <answerIndex> [--worlds 400] [--from 0] [--policy bot|search] [--sims 120]
//     [--tails 1] [--only "label|label"] [--time seconds] [--rows file.json] [--know-list | --no-know-list] [--old-puzzle] [--model file.json]
// Hidden cards are drawn from the real decklists. Two policies play on, for both players:
//   bot     the heuristic Bot, until the end of the game;
//   search  the Expert search (`--sims` per decision, in one tree) until the end of the night, then the Bot;
//           it knows the opponent's decklist as in the game when the report says so (`bot.knowList`).
// Both policies are biased in their own way: read them together. Both also answer for the opponent with the heuristic,
// which may miss its best reply (Rejoins-nous ! entering the wrong Perso): check that reply before calling a move an error.
// `--tails` plays the end of the game several times (piles shuffled again) after the first night. Pairing is exact until the options make the draws differ.
// SRC=<dir> uses the sources of another checkout.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2), opt = (name, def) => { const i = args.indexOf(`--${name}`); return i < 0 ? def : args[i + 1]; };
const [report, at] = [args[0], +args[1]];
const WORLDS = +opt('worlds', 400), FROM = +opt('from', 0), POLICY = opt('policy', 'bot'), SIMS = +opt('sims', 120), TAILS = +opt('tails', 1);
const ONLY = opt('only', null)?.split('|'), TIME = +opt('time', 3600), ROWS = opt('rows', null);
const src = f => pathToFileURL(path.resolve(process.env.SRC ?? new URL('../../src', import.meta.url).pathname, f)).href;
const { Game, mulberry32 } = await import(src('engine.js'));
const { Bot, withoutBlocked } = await import(src('bot.js'));
const { determinize, search, bestOf, searchTier, searchable, optionKey, VALUE_MODEL: CURRENT_MODEL } = await import(src('expert.js'));
// --model <file.json>: search with another value model (from tools/expert/value-fit.mjs)
const VALUE_MODEL = opt('model', null) ? JSON.parse(fs.readFileSync(opt('model'), 'utf8')) : CURRENT_MODEL;
const { LIEU_ACTIONS } = await import(src('effects.js'));
if (args.includes('--old-puzzle')) LIEU_ACTIONS.CRANE[1].can = (g, pid) => g.ownKicks(pid).every(k => !k.markers.length); // see probe.mjs

const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
// Reports recorded before the single mulligan made two decisions
rep.config = { mulligan: 'split', oppCrep: false, kickWindows: false, ...rep.config };
const past = rep.answers.slice(0, at);
const KNOW = args.includes('--know-list') || (!args.includes('--no-know-list') && !!rep.bot?.knowList);

// Every game of this process (also the ones replayed by `search`) draws its hidden cards right before decision `at`
let world = 0, actor = null, night = null;
const ask = Game.prototype.ask;
Game.prototype.ask = function (pid, req) {
  const auto = (req.max ?? 1) === 1 && req.options.length === 1 && (req.min ?? 1) === 1 && !req.forcePrompt;
  if (!auto && actor != null && this.s.answers.length === at) determinize(this, actor, mulberry32(world), true);
  return ask.call(this, pid, req);
};
const game = agent => new Game({ ...rep.config, names: ['A', 'B'], agents: [agent, agent] });
class Reached {}
class NightOver { constructor(answers) { this.answers = answers; } }

let options;
try {
  let i = 0;
  await game({ ask: async (g, pid, req) => {
    if (i < at) return past[i++];
    // Same question as the Expert: an entry into the Arena (several Persos) is a choice among the best sets.
    // `answer` is what the game receives (the uids of a set), `id` only names the option.
    const bot = new Bot(), raw = await bot.ask(g, pid, req);
    const { r, heur: h, answer } = searchable(bot, g, pid, withoutBlocked(req), raw), groups = new Map();
    for (const o of r.options) { const k = optionKey(g, pid, r, o); if (!groups.has(k)) groups.set(k, { id: o.id, label: o.label, answer: answer(o.id) }); }
    options = [...groups.values()];
    actor = pid; night = g.s.night;
    // The recorded answer may lie outside the heuristic's best sets: compare it too
    const key = a => JSON.stringify([].concat(a).map(String).sort()), rec = rep.answers[at];
    if (rec != null && !options.some(o => key(o.answer) === key(rec))) {
      const label = [].concat(rec).map(id => req.options.find(o => String(o.id) === String(id))?.label ?? id).join(' + ');
      options.push({ id: 'recorded', label: `${label} (recorded)`, answer: rec });
    }
    options.heur = options.find(o => o.id === h) ?? options.find(o => key(o.answer) === key(raw));
    throw new Reached();
  } }).run();
} catch (e) { if (!(e instanceof Reached)) throw e; }
const heur = options.heur;
if (ONLY) options = options.filter(o => o === heur || ONLY.some(l => o.label.startsWith(l)));
if (options.length < 2) throw new Error('fewer than two options left');

/** Plays on from `answers`; `piles` shuffles both players' piles again once these answers are consumed. */
async function play(answers, { stop = false, piles = null } = {}) {
  let i = 0, shuffled = piles == null;
  const bot = new Bot();
  const agent = { ask: async (g, pid, req) => {
    if (i < answers.length) return answers[i++];
    if (!shuffled) {
      shuffled = true;
      g.rand = mulberry32(piles);
      for (const p of g.s.players) { g.shuffle(p.songe); g.shuffle(p.groupe); }
    }
    if (stop && g.s.night > night) throw new NightOver([...g.s.answers]);
    // Same options as the Expert: the search would otherwise also take root at a later, unsearched decision
    const raw = await bot.ask(g, pid, req), { r: q, heur: h, answer } = searchable(bot, g, pid, req, raw);
    if (!stop || !searchTier(q)) return raw;
    const r = await search({ cfg: rep.config, answers: [...g.s.answers], pid, kind: req.kind, budgetMs: 1e9, maxSims: SIMS, knowList: KNOW, model: VALUE_MODEL, horizon: 1, seed: world + 17 });
    if (r.error) throw new Error(r.error);
    return answer(bestOf(r.stats, h));
  } };
  const g = game(agent);
  const r = await g.run();
  return { win: r.winner === actor ? 1 : r.winner === 1 - actor ? 0 : 0.5, fame: r.scores[actor] - r.scores[1 - actor] };
}

async function outcome(o) {
  let answers = [...past, o.answer];
  if (POLICY === 'search') {
    try { return await play(answers, { stop: true }); }
    catch (e) { if (!(e instanceof NightOver)) throw e; answers = e.answers; }
  }
  if (TAILS === 1 && POLICY === 'bot') return play(answers);
  let win = 0, fame = 0;
  for (let t = 0; t < TAILS; t++) { const r = await play(answers, { piles: 7919 * world + t + 1 }); win += r.win / TAILS; fame += r.fame / TAILS; }
  return { win, fame };
}

const rows = [], t0 = Date.now();
for (let n = FROM; n < FROM + WORLDS && Date.now() - t0 < TIME * 1000; n++) {
  world = 100003 * (n + 1);
  const row = [];
  for (const o of options) row.push(await outcome(o));
  rows.push(row);
  if (ROWS) fs.writeFileSync(ROWS, JSON.stringify({ at, policy: POLICY, labels: options.map(o => o.label), heur: options.indexOf(heur), rows }));
}
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const ci = a => 1.96 * Math.sqrt(mean(a.map(x => (x - mean(a)) ** 2)) / (a.length - 1));
const h = options.indexOf(heur);
console.log(`#${at} night ${night}, ${rows.length} worlds, policy ${POLICY}${POLICY === 'search' ? ` (${SIMS} sims, ${TAILS} tails, decklist ${KNOW ? 'known' : 'unknown'})` : ''}, ${((Date.now() - t0) / 1000).toFixed(0)} s, recorded: ${rep.answers[at]}`);
options.forEach((o, k) => {
  const w = rows.map(r => r[k].win), d = rows.map(r => r[k].win - r[h].win), f = rows.map(r => r[k].fame - r[h].fame);
  console.log(`  ${o.label.slice(0, 40).padEnd(40)} win ${(100 * mean(w)).toFixed(1)} %` + (k === h ? '  (heuristic)' : `  vs heuristic ${(100 * mean(d)).toFixed(1)} ± ${(100 * ci(d)).toFixed(1)} pts, fame ${mean(f).toFixed(2)} ± ${ci(f).toFixed(2)}`));
});
