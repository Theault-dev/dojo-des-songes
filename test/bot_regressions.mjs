// Bot regressions: replays the recorded `answers` of real reports and, at given indices (`#n` in the trace =
// answers[n]), asks the current Bot the very same question before playing the recorded answer.
//   node test/bot_regressions.mjs [filter]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { LIEU_ACTIONS } from '../src/effects.js';

const load = seed => JSON.parse(fs.readFileSync(new URL(`./fixtures/report-${seed}.json`, import.meta.url), 'utf8'));
const REPORTS = { P1: load(708723035), P2: load(613853960) };
const BOT = 1; // seat of the bot in both reports

/**
 * Replays a report. `probes[n](g, pid, req, bot)` runs right before answer n is played; `bot` is a Bot that has
 * answered every previous decision of that player, so its inner state is as stale as in the real game.
 */
async function replay(name, probes) {
  const rep = REPORTS[name], bots = [new Bot(), new Bot()], done = new Set();
  let i = 0;
  const agent = {
    async ask(g, pid, req) {
      const n = i++;
      if (probes[n]) { await probes[n](g, pid, req, bots[pid]); done.add(String(n)); }
      else await bots[pid].ask(g, pid, req);
      return rep.answers[n];
    },
  };
  // The reports were recorded before continuous markers counted for Puzzle Village: keep the old condition here
  const spec = LIEU_ACTIONS.CRANE[1], can = spec.can;
  spec.can = (g, pid) => g.ownKicks(pid).every(k => !k.markers.length);
  try {
    const g = new Game({ ...rep.config, names: ['Joueur', 'Bot'], agents: [agent, agent] });
    await g.run();
    assert.deepEqual(g.s.result, rep.result, `${name}: replay diverged`);
    assert.deepEqual(g.s.log.map(l => `N${l.night} ${l.text}`), rep.log, `${name}: replay log diverged`);
    assert.deepEqual([...done].sort(), Object.keys(probes).sort(), `${name}: some probes did not run`);
  } finally { spec.can = can; }
}

const labelOf = (req, id) => req.options.find(o => o.id === id)?.label ?? id;
const TESTS = {};

// ── A1: Provoc' / Baston target ──────────────────────────────
for (const [name, n] of [['P1', 149], ['P2', 194]])
  TESTS[`A1 ${name} #${n}: Provoc' targets the best pair of the actual fighter`] = () => replay(name, {
    async [n](g, pid, req, bot) {
      assert.equal(req.kind, 'provocTarget');
      assert.match(labelOf(req, await bot.ask(g, pid, req)), /^Terrence/, 'bot with a stale plan');
      assert.match(labelOf(req, await new Bot().ask(g, pid, req)), /^Terrence/, 'fresh bot');
    },
  });
TESTS['A1 P1 #131: a fresh bot targets the best pair of the Baston fighter'] = () => replay('P1', {
  async 131(g, pid, req) {
    assert.equal(req.kind, 'bastonTarget');
    assert.match(labelOf(req, await new Bot().ask(g, pid, req)), /^Maniac/);
  },
});

// ── A2: Songe mulligan ───────────────────────────────────────
for (const name of ['P1', 'P2'])
  TESTS[`A2 ${name} #0: the Songe mulligan keeps Puissance des Indomptables`] = () => replay(name, {
    async 0(g, pid, req, bot) {
      assert.equal(req.ctx.zone, 'songe');
      const out = await bot.ask(g, pid, req), kept = req.options.filter(o => !out.includes(o.id));
      assert.ok(kept.some(o => o.card.id === 'INDOMPTABLES'), `mulligan: ${out.map(id => labelOf(req, id))}`);
      assert.ok(kept.filter(o => g.def(o.card).type === 'K').length >= 3, `kept: ${kept.map(o => o.label)}`);
    },
  });
// Values forced on a synthetic hand: only Kicks are taken back, best first, and no Soutien is added to `out`
TESTS['A2: a Kick-poor hand takes back its best Kicks and keeps its Soutiens'] = async () => {
  const value = { PUNCH: 9, DEBOITAGE: 3, BOULE_FEU: 2, ETALE: 1, REJOINS: 9, MUR_FORCE: 0 };
  class Fixed extends Bot { deckCardValue(g, c) { return value[c.id] ?? 5; } }
  const g = new Game({ ...REPORTS.P1.config, names: ['A', 'B'], agents: [null, null] });
  const options = Object.keys(value).map((id, i) => ({ id: 1000 + i, card: { id, owner: 0, zone: 'hand', markers: [], tmp: {} } }));
  const out = new Fixed().songeMulligan(g, 0, options).map(o => o.card.id);
  assert.deepEqual(out.sort(), ['ETALE', 'MUR_FORCE']);
};

// ── Runner ───────────────────────────────────────────────────
let failed = 0;
for (const [name, fn] of Object.entries(TESTS)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`); }
}
console.log(failed ? `${failed} FAILED` : 'bot_regressions OK');
process.exitCode = failed ? 1 : 0;
