// Bot regressions: replays the recorded `answers` of real reports and, at given indices (`#n` in the trace =
// answers[n]), asks the current Bot the very same question before playing the recorded answer.
//   node test/bot_regressions.mjs [filter]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Game, mulberry32 } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { LIEU_ACTIONS } from '../src/effects.js';
import { determinize } from '../src/expert.js';
import { CARDS, DECK_RULES } from '../src/data.js';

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

// ── A3: end of night (Rejoins-nous !) ────────────────────────
for (const [name, n] of [['P1', 165], ['P2', 33]])
  TESTS[`A3 ${name} #${n}: activates Rejoins-nous ! at the end of the night`] = () => replay(name, {
    async [n](g, pid, req, bot) {
      assert.equal(req.kind, 'window:finNuit');
      assert.match(labelOf(req, await bot.ask(g, pid, req)), /^Rejoins-nous/);
    },
  });

/** A game left in its initial state, with helpers to put cards where a test needs them. */
function board(night = 3) {
  const g = new Game({ ...REPORTS.P1.config, names: ['A', 'B'], agents: [null, null] });
  g.s.night = night;
  for (const p of g.s.players) for (const z of ['hand', 'reserve', 'arena', 'supports', 'fosse', 'exil', 'groupe', 'songe']) p[z] = [];
  let uid = 1000;
  const add = (pid, zone, ...ids) => ids.map(id => {
    const c = { uid: ++uid, id, owner: pid, zone, faceDown: false, markers: [], tmp: {}, ...(zone === 'supports' ? { slot: 0 } : {}) };
    g.p(pid)[zone].push(c);
    return c;
  });
  return { g, add };
}
const finNuit = (g, card) => new Bot().ask(g, 0, { kind: 'window:finNuit', min: 1, max: 1, title: '', options: [{ id: 'act:0', label: 'Rejoins', card, action: true }, { id: 'pass', label: 'Continuer' }] });
const FULL = ['TORO', 'JERZEY1', 'LOCKI', 'HUAM'];

TESTS['A3: no activation when the only entry shares a name with a better Perso in the Arena'] = async () => {
  const { g, add } = board(5);
  const [r] = add(0, 'supports', 'REJOINS');
  add(0, 'groupe', ...FULL); add(0, 'arena', 'MANIAC4'); add(0, 'reserve', 'MANIAC1');
  assert.equal(await finNuit(g, r), 'pass');
};
TESTS['A3: a Perso that is face down or too big does not count'] = async () => {
  const { g, add } = board(3);
  const [r] = add(0, 'supports', 'REJOINS');
  add(0, 'groupe', ...FULL); add(0, 'reserve', 'MANIAC4'); add(0, 'reserve', 'SABBA')[0].faceDown = true;
  assert.equal(await finNuit(g, r), 'pass');
};
TESTS['A3: last night, entering only matters for the tie-break'] = async () => {
  const { g, add } = board(6);
  const [r] = add(0, 'supports', 'REJOINS');
  add(0, 'groupe', ...FULL); add(0, 'reserve', 'SABBA'); add(0, 'arena', 'HUAM'); add(1, 'arena', 'TORO');
  assert.equal(await finNuit(g, r), 'act:0', 'tied game');
  g.p(1).renommee = 1;
  assert.equal(await finNuit(g, r), 'pass', 'not tied');
};
TESTS['A3: with a small Groupe, only for a useful draw up to 8 before the last night'] = async () => {
  const { g, add } = board(3);
  const [r] = add(0, 'supports', 'REJOINS');
  add(0, 'groupe', 'TORO'); add(0, 'hand', 'PUNCH', 'PUNCH'); add(0, 'songe', ...Array(6).fill('ETALE'));
  assert.equal(await finNuit(g, r), 'act:0', '6 cards to draw');
  g.p(0).songe.pop();
  assert.equal(await finNuit(g, r), 'pass', 'the Songe is too small for an 8th card');
  add(0, 'songe', 'ETALE');
  g.s.night = 6;
  assert.equal(await finNuit(g, r), 'pass', 'last night');
};

// ── A4: teleport and shared names ────────────────────────────
TESTS['A4 P1 #124: Teleportation brings a new name, not Maniac nor the Isaak who just left'] = () => replay('P1', {
  async 124(g, pid, req, bot) {
    assert.equal(req.kind, 'teleport');
    assert.match(labelOf(req, await bot.ask(g, pid, req)), /^(Locki|Huam)/);
  },
});
const teleport = (g, cards, { optional = true, title = '' } = {}) => new Bot().ask(g, 0, { kind: 'teleport', min: 1, max: 1, title,
  options: [...cards.map(c => ({ id: c.uid, label: c.id, card: c })), ...(optional ? [{ id: 'none', label: 'Aucune' }] : [])] });
TESTS['A4: an optional entry is refused when it only replaces a better Perso'] = async () => {
  const { g, add } = board(5);
  add(0, 'arena', 'MANIAC4');
  const [m] = add(0, 'reserve', 'MANIAC1');
  assert.equal(await teleport(g, [m]), 'none');
};
TESTS['A4: a mandatory entry takes the smallest loss'] = async () => {
  const { g, add } = board(5);
  add(0, 'arena', 'MANIAC4', 'SABBA');
  const [m, s] = add(0, 'reserve', 'MANIAC1', 'SABBA');
  assert.equal(await teleport(g, [m, s], { optional: false }), s.uid);
};
TESTS['A4: Sauve in extremis swaps the fighter only for a better Perso'] = async () => {
  const { g, add } = board(5);
  const [f] = add(0, 'arena', 'HIKARI_RAIDEN'), [weak] = add(0, 'reserve', 'HIKARI1');
  g.s.combat = { sides: { 0: { fighter: f.uid, kicks: [] }, 1: { kicks: [] } } };
  const title = 'Échanger votre combattant avec :';
  assert.equal(await teleport(g, [weak], { title }), 'none');
  g.p(0).arena = []; g.p(0).reserve = [];
  const [f2] = add(0, 'arena', 'HIKARI1'), [strong] = add(0, 'reserve', 'HIKARI_RAIDEN');
  g.s.combat.sides[0].fighter = f2.uid;
  assert.equal(await teleport(g, [strong], { title }), strong.uid);
};
TESTS['A4: at the end of the last night a tie-break entry is not refused'] = async () => {
  const { g, add } = board(6);
  g.s.phase = 'Fin de la nuit';
  const [s] = add(0, 'reserve', 'SABBA');
  assert.equal(await teleport(g, [s]), s.uid);
};

// ── A5: copies guessed by the Expert ─────────────────────────
TESTS['A5: guessed cards follow DECK_RULES.maxCopies, Persos included'] = () => replay('P1', {
  async 149(g) {
    const { maxCopies } = DECK_RULES, worlds = {};
    try {
      for (const max of [maxCopies, 1]) {
        DECK_RULES.maxCopies = max;
        worlds[max] = 0;
        for (let s = 0; s < 60; s++) {
          const w = { s: structuredClone({ ...g.s, trace: [], log: [] }), p: q => w.s.players[q], side: () => null };
          determinize(w, 0, mulberry32(s), null);
          const n = {}; // hidden cards only: what is already visible is not guessed
          for (const z of ['groupe', 'hand', 'songe']) for (const c of w.p(1)[z]) n[c.id] = (n[c.id] ?? 0) + 1;
          worlds[max] = Math.max(worlds[max], ...Object.entries(n).filter(([id]) => CARDS[id].type === 'P').map(x => x[1]));
        }
      }
    } finally { DECK_RULES.maxCopies = maxCopies; }
    assert.ok(worlds[maxCopies] >= 2 && worlds[maxCopies] <= maxCopies, `up to ${worlds[maxCopies]} copies`);
    assert.equal(worlds[1], 1);
  },
});

// ── Runner ───────────────────────────────────────────────────
let failed = 0;
for (const [name, fn] of Object.entries(TESTS)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`); }
}
console.log(failed ? `${failed} FAILED` : 'bot_regressions OK');
process.exitCode = failed ? 1 : 0;
