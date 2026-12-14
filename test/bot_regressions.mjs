// Bot regressions: replays the recorded `answers` of real reports and, at given indices (`#n` in the trace =
// answers[n]), asks the current Bot the very same question before playing the recorded answer.
//   node test/bot_regressions.mjs [filter]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Game, mulberry32, reportConfig } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { LIEU_ACTIONS, PERSO_ACTIONS } from '../src/effects.js';
import { ExpertBot, determinize, search, searchTier, searchable, bestOf, optionKey, VALUE_MODEL } from '../src/expert.js';
import { CARDS, DECK_RULES } from '../src/data.js';

const load = seed => JSON.parse(fs.readFileSync(new URL(`./fixtures/report-${seed}.json`, import.meta.url), 'utf8'));
const REPORTS = { P1: load(708723035), P2: load(613853960), P3: load(807370304), P4: load(148668291) };
/** Reports recorded before continuous markers counted for Puzzle Village. */
const OLD_PUZZLE = new Set(['P1', 'P2', 'P3']);
/** Reports recorded while Étalé en un coup compared the posed Kicks to the Kick limit (Isaak raised it), not to the Aura. */
const OLD_ETALE = new Set(['P1', 'P2']);
/** Reports recorded while Fan Boy targeted the Arena only, and his lock fell when the target left it. */
const OLD_FANBOY = new Set(['P2']);
const BOT = 1; // seat of the bot in every report

/**
 * Replays a report. `probes[n](g, pid, req, bot)` runs right before answer n is played; `bot` is a Bot that has
 * answered every previous decision of that player, so its inner state is as stale as in the real game.
 */
async function replay(name, probes) {
  const rep = REPORTS[name], bots = [new Bot(), new Bot()], done = new Set();
  let i = 0;
  const agent = {
    async ask(g, pid, req) {
      // Les rapports précèdent le choix de l'ordre sous le Groupe : on garde l'ordre d'alors (celui des options)
      if (req.kind === 'groupeOrder') return req.options.map(o => o.id);
      const n = i++;
      if (probes[n]) { await probes[n](g, pid, req, bots[pid]); done.add(String(n)); }
      else await bots[pid].ask(g, pid, req);
      return rep.answers[n];
    },
  };
  // The first reports were recorded before continuous markers counted for Puzzle Village: keep the old condition there
  const spec = LIEU_ACTIONS.CRANE[1], can = spec.can;
  if (OLD_PUZZLE.has(name)) spec.can = (g, pid) => g.ownKicks(pid).every(k => !k.markers.length);
  const liveMarker = Game.prototype.liveMarker;
  if (OLD_ETALE.has(name)) Game.prototype.liveMarker = function (k) {
    if (k.id !== 'ETALE' || !this.kickActive(k)) return liveMarker.call(this, k);
    const sd = this.s.combat?.sides[k.owner];
    return sd && sd.realPosed < sd.max ? 3 : 0;
  };
  const fanboy = { ...PERSO_ACTIONS.FANBOY }, fanboyLocked = Game.prototype.fanboyLocked;
  if (OLD_FANBOY.has(name)) {
    const cands = (g, pid) => g.visibleArena(1 - pid).filter(x => !g.isInciblable(x, pid));
    PERSO_ACTIONS.FANBOY.blocked = (g, pid) => (g.targetCandidates(pid).length ? null : 'aucune cible adverse');
    PERSO_ACTIONS.FANBOY.run = async (g, pid, c) => g.activate(pid, c, 'La corde autour du cou', async () => {
      const t = await g.target(pid, cands(g, pid), 'Perso adverse à surveiller');
      if (t) {
        t.tmp.fanboyBy = pid;
        c.tmp.fanboyWatch = [...(c.tmp.fanboyWatch ?? []), t.uid];
        g.log(`${g.label(t)} ne peut plus se renvoyer, s’exiler ni se retourner par sa capacité.`, pid);
      }
    });
    Game.prototype.fanboyLocked = function (card) { return card.tmp.fanboyBy != null && fanboyLocked.call(this, card); };
  }
  try {
    const g = new Game({ ...reportConfig(rep), names: ['Joueur', 'Bot'], agents: [agent, agent] });
    await g.run();
    assert.deepEqual(g.s.result, rep.result, `${name}: replay diverged`);
    assert.deepEqual(g.s.log.map(l => `N${l.night} ${l.text}`), rep.log, `${name}: replay log diverged`);
    assert.deepEqual([...done].sort(), Object.keys(probes).sort(), `${name}: some probes did not run`);
  } finally { spec.can = can; Game.prototype.liveMarker = liveMarker; Object.assign(PERSO_ACTIONS.FANBOY, fanboy); Game.prototype.fanboyLocked = fanboyLocked; }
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
  const g = new Game({ ...reportConfig(REPORTS.P1), names: ['A', 'B'], agents: [null, null] });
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

/** Runs a search on the decision `req` being asked, exactly as the Expert would. */
const searchAt = (g, pid, req, opts = {}) => search({ cfg: g.config, answers: [...g.s.answers], pid, kind: req.kind, budgetMs: 60000, maxSims: 60, seed: 7, model: VALUE_MODEL, horizon: 1, ...opts });

/** A game left in its initial state, with helpers to put cards where a test needs them. */
function board(night = 3) {
  const g = new Game({ ...reportConfig(REPORTS.P1), names: ['A', 'B'], agents: [null, null] });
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

// ── A6: semantic edges in the Expert tree ────────────────────
TESTS['A6 P2 #15: two identical copies share one edge'] = () => replay('P2', {
  async 15(g, pid, req) {
    const { stats, sims } = await searchAt(g, pid, req);
    const deb = req.options.filter(o => o.card?.id === 'DEBOITAGE').map(o => o.id);
    assert.equal(deb.length, 2);
    assert.equal(stats.length, req.options.length - 1);
    const s = stats.filter(x => deb.includes(x.id));
    assert.equal(s.length, 1);
    assert.deepEqual(s[0].ids, deb);
    assert.equal(stats.reduce((a, x) => a + x.n, 0), sims, 'every simulation is counted once');
  },
});
TESTS['A6: an action keeps its key when its position changes'] = async () => {
  const { g, add } = board();
  const [a, b] = add(0, 'arena', 'SABBA', 'ISAAK1'), req = { kind: 'kickTurn', title: 't' };
  const key = o => optionKey(g, 0, req, o);
  assert.equal(key({ id: 'act:0', card: b, action: true }), key({ id: 'act:1', card: b, action: true }));
  assert.notEqual(key({ id: 'act:0', card: a, action: true }), key({ id: 'act:0', card: b, action: true }));
  assert.notEqual(key({ id: 'act:0', lieuIndex: 0 }), key({ id: 'act:0', lieuIndex: 1 }));
  assert.equal(key({ id: 'd:0', dmgId: 'PUNCH', card: { ...a, id: 'PUNCH' } }), key({ id: 'd:1', dmgId: 'PUNCH', card: { ...a, id: 'PUNCH' } }));
};
TESTS['A6: two different cards on the same uid have two keys'] = async () => {
  const { g, add } = board();
  const [c] = add(1, 'hand', 'PUNCH'), o = { id: `kick:${c.uid}`, card: c }, req = { kind: 'kickTurn', title: 't' };
  const before = optionKey(g, 1, req, o);
  c.id = 'BOULE_FEU';
  assert.notEqual(optionKey(g, 1, req, o), before);
};
TESTS['A6: player, decision and real state tell edges apart'] = async () => {
  const { g, add } = board();
  const pass = { id: 'pass' }, [x, y] = add(0, 'arena', 'SABBA', 'SABBA');
  const key = (who, kind, o) => optionKey(g, who, { kind, title: 't' }, o);
  assert.notEqual(key(0, 'kickTurn', pass), key(1, 'kickTurn', pass));
  assert.notEqual(key(0, 'kickTurn', pass), key(0, 'window:combat', pass));
  const kx = { id: x.uid, card: x }, ky = { id: y.uid, card: y };
  assert.equal(key(0, 'target', kx), key(0, 'target', ky));
  y.faceDown = true;
  assert.notEqual(key(0, 'target', kx), key(0, 'target', ky), 'face down');
  y.faceDown = false; y.markers.push({ v: 1, src: 0 });
  assert.notEqual(key(0, 'target', kx), key(0, 'target', ky), 'markers');
  assert.notEqual(key(0, 'x', { id: 'top', card: x }), key(0, 'x', { id: 'bottom', card: x }), 'two answers about one card');
  // A Kick taken back to the Hand keeps stale combat fields: it is still the same card
  const [p, q] = add(0, 'hand', 'PUNCH', 'PUNCH');
  Object.assign(q, { base: 0, rang: 'B', countered: true });
  assert.equal(key(0, 'kickTurn', { id: `kick:${p.uid}`, card: p }), key(0, 'kickTurn', { id: `kick:${q.uid}`, card: q }));
};
TESTS['A6 P2 #30: searching its own Songe, an option is the same card in every world'] = () => replay('P2', {
  async 30(g, pid, req) {
    assert.equal(req.kind, 'search');
    const ids = req.options.map(o => [o.id, o.card.id]);
    const order = new Set();
    for (let s = 0; s < 20; s++) {
      const w = { s: structuredClone({ ...g.s, trace: [], log: [] }), p: q => w.s.players[q], side: () => null };
      determinize(w, pid, mulberry32(s), null);
      const songe = w.p(pid).songe;
      order.add(songe.map(c => c.uid).join());
      assert.deepEqual(ids, ids.map(([uid]) => [uid, songe.find(c => c.uid === uid).id]));
    }
    assert.ok(order.size > 15, 'the order is still unknown');
  },
});
TESTS['A6: bestOf merges workers and returns the heuristic copy of the best edge'] = async () => {
  const st = (id, n, w, ids = [id]) => ({ id, n, w, ids });
  assert.equal(bestOf([st('kick:1', 5, 3, ['kick:1', 'kick:2']), st('pass', 6, 3), st('kick:1', 5, 3, ['kick:1', 'kick:2'])], 'kick:2'), 'kick:2');
  assert.equal(bestOf([st('kick:1', 5, 3, ['kick:1', 'kick:2']), st('pass', 3, 1)], 'pass'), 'kick:1');
  assert.equal(bestOf([], 'pass'), 'pass');
};

// ── A7: Isaak « Je reviens » ─────────────────────────────────
for (const n of [79, 82])
  TESTS[`A7 P2 #${n}: Isaak is not burnt while there are Kicks left to pose`] = () => replay('P2', {
    async [n](g, pid, req) { assert.doesNotMatch(labelOf(req, await new Bot().ask(g, pid, req)), /^Isaak/); },
  });
TESTS['A7 P2 #87: Isaak is used in the last window when one more Kick saves the fight'] = () => replay('P2', {
  async 87(g, pid, req) { assert.match(labelOf(req, await new Bot().ask(g, pid, req)), /^Isaak/); },
});

/** A fight in progress: Céleste (2) with Isaak against a 2-Aura Perso; every slot used unless `left`. */
function fight({ hand = [], mine = [], theirs = [], left = 0, theirLeft = 0, supports = [], opp = 'FRERES', me = 'CELESTE2' }) {
  const { g, add } = board(4);
  const [f, isaak] = add(0, 'arena', me, 'ISAAK1'), [t] = add(1, 'arena', opp);
  add(0, 'hand', ...hand);
  supports.forEach((id, i) => { add(0, 'supports', id)[0].slot = i; });
  const side = (pid, fighter, ids, free) => ({ pid, fighter: fighter.uid, max: ids.length + free, turns: ids.length, realPosed: ids.length, comboActive: false,
    comboBlocked: false, comboOverride: null, comboExtra: 0, comboZero: false, puissanceMod: 0, effects: [], extraKw: null, hidden: null,
    kicks: ids.map((id, i) => ({ uid: 2000 + 100 * pid + i, id, owner: pid, zone: 'kicks', faceDown: false, markers: [], tmp: {}, base: CARDS[id].force, rang: CARDS[id].rang,
      activated: true, countered: false, silenced: false, piege: 0, cap: null, shielded: false })) });
  g.s.combat = { attacker: 0, sides: { 0: side(0, f, mine, left), 1: side(1, t, theirs, theirLeft) }, restrict: {}, usedCombat: new Set() };
  const isaakOpt = { id: 'act:0', label: 'Isaak', card: isaak, action: true };
  return { g, isaak, add,
    window: () => new Bot().ask(g, 0, { kind: 'window:combat', title: '', min: 1, max: 1, options: [isaakOpt, { id: 'pass', label: 'Continuer' }] }),
    turn: () => new Bot().ask(g, 0, { kind: 'kickTurn', title: '', min: 1, max: 1, options: [
      ...g.p(0).hand.map(c => ({ id: `kick:${c.uid}`, label: c.id, card: c })), isaakOpt, { id: 'pass', label: 'Je passe' }] }) };
}
TESTS['A7: no activation without a spare Kick'] = async () => {
  assert.equal(await fight({ mine: ['DEBOITAGE', 'DEBOITAGE'], theirs: ['PUNCH', 'PUNCH'] }).window(), 'pass', 'window');
  assert.notEqual(await fight({ mine: ['DEBOITAGE'], theirs: ['PUNCH', 'PUNCH'], left: 1, hand: ['PUNCH'] }).turn(), 'act:0', 'turn');
};
TESTS['A7: activation when it wins or ties the fight'] = async () => {
  assert.equal(await fight({ mine: ['PUNCH', 'PUNCH'], theirs: ['PUNCH', 'PUNCH'], hand: ['PUNCH'] }).window(), 'act:0');
};
TESTS['A7: no activation when the extra Kick changes nothing'] = async () => {
  assert.equal(await fight({ mine: ['PUNCH', 'PUNCH'], theirs: ['DEBOITAGE'], hand: ['PUNCH'] }).window(), 'pass', 'already won');
  assert.equal(await fight({ mine: ['DEBOITAGE'], theirs: ['PUNCH', 'PUNCH', 'PUNCH', 'PUNCH'], hand: ['PUNCH'] }).window(), 'pass', 'lost anyway');
};
TESTS['A7: an extra Kick from Isaak does not turn Etale on again'] = async () => {
  // Étalé compares the posed Kicks to the fighter's Aura (Céleste: 2), not to the Kick limit that Isaak raises
  const s = fight({ me: 'CELESTE2', mine: ['ETALE', 'ETALE'], theirs: ['PUNCH', 'PUNCH', 'PUNCH'], hand: ['DEBOITAGE'] });
  const etale = s.g.ownKicks(0)[0];
  assert.equal(s.g.liveMarker(etale), 0, 'every slot of the Aura is used');
  s.g.side(0).max += 1;
  assert.equal(s.g.liveMarker(etale), 0, 'with the extra Kick of Isaak');
  const one = fight({ me: 'CELESTE2', mine: ['ETALE'], theirs: ['PUNCH'] });
  assert.equal(one.g.liveMarker(one.g.ownKicks(0)[0]), 3, 'one Kick under the Aura');
};
TESTS['A7: the threshold of 17 is worth a Kick with Puissance des Indomptables'] = async () => {
  const mine = Array(8).fill('PUNCH'), theirs = ['DEBOITAGE'], hand = ['PUNCH'];
  const p = fight({ mine, theirs, hand }).g.power(0);
  const indo = fight({ mine, theirs, hand, supports: ['INDOMPTABLES'] });
  indo.g.p(0).teams.add('INDOMPTABLES');
  assert.ok(indo.g.hasKw(indo.g.fighter(0), 'INDOMPTABLES'), 'setup: the fighter belongs to the Team');
  assert.ok(p < 17 && p + CARDS.PUNCH.force >= 17, `setup: ${p}`);
  assert.equal(await indo.window(), 'act:0');
  assert.equal(await fight({ mine, theirs, hand }).window(), 'pass', 'without the Soutien');
};
TESTS['A7: before the last Kick if Big Nova Bang may still block Isaak'] = async () => {
  const setup = { mine: ['DEBOITAGE'], theirs: ['PUNCH', 'PUNCH'], left: 1, theirLeft: 1, hand: ['PUNCH', 'PUNCH'] };
  assert.notEqual(await fight(setup).turn(), 'act:0', 'not a « Glace » fighter');
  const s = fight({ ...setup, opp: 'LOCKI' });
  assert.ok(s.g.hasKw(s.g.fighter(1), 'GLACE'), 'setup: « Glace » fighter');
  assert.equal(await s.turn(), 'act:0');
};

// ── A8: cards known at a given place of a pile ───────────────
TESTS['A8 P2 #82: the second Plus de violence ! is worth +0 on a known Soutien'] = () => replay('P2', {
  async 79(g, pid, req, bot) {
    const c = req.options.find(o => o.card?.id === 'VIOLENCE').card;
    assert.ok(bot.kickValue(g, pid, c, { marginOnly: true }) > 3, 'nothing is known yet');
  },
  async 82(g, pid, req, bot) {
    const c = req.options.find(o => o.card?.id === 'VIOLENCE').card;
    assert.equal(bot.kickValue(g, pid, c, { marginOnly: true }), 2);
    assert.doesNotMatch(labelOf(req, await bot.ask(g, pid, req)), /violence/);
  },
});
/** Ids at the top of both Songes over many worlds determinized for `pid`. */
const topsFor = (g, pid, owner, depth = 1, knowList = null) => {
  const out = new Set();
  for (let s = 0; s < 40; s++) {
    const w = { s: structuredClone({ ...g.s, trace: [], log: [] }), p: q => w.s.players[q], side: () => null };
    determinize(w, pid, mulberry32(s), knowList);
    out.add(w.p(owner).songe.at(-depth).id);
  }
  return out;
};
TESTS['A8 P2 #82: both players keep the revealed card on top, nothing else leaks'] = () => replay('P2', {
  async 82(g) {
    for (const know of [false, true]) for (const pid of [0, 1]) {
      assert.deepEqual([...topsFor(g, pid, 1, 1, know)], ['REJOINS'], `seen by ${pid}`);
      assert.ok(topsFor(g, pid, 1, 2, know).size > 3, `next card, seen by ${pid}`);
    }
  },
});
const seenGame = () => {
  const { g, add } = board();
  g.log = () => {};
  add(0, 'songe', 'PUNCH', 'DEBOITAGE', 'BOULE_FEU', 'ETALE', 'PIEGE', 'LIBERER', 'MUR_FORCE');
  add(1, 'songe', 'PUNCH', 'DEBOITAGE', 'BOULE_FEU', 'ETALE', 'PIEGE', 'LIBERER', 'MUR_FORCE');
  g.p(0).songe.at(-1).seenBy = [0, 1];
  return g;
};
TESTS['A8: the known card is forgotten when drawn, shuffled or moved'] = async () => {
  let g = seenGame();
  g.draw(0, 1);
  assert.ok(!g.p(0).hand[0].seenBy, 'drawn');
  g.put(g.p(0).hand[0], 'songe', { bottom: true });
  assert.ok(topsFor(g, 0, 0).size > 3 && !g.p(0).songe[0].seenBy, 'sent back');
  g = seenGame(); g.shuffle(g.p(0).songe);
  assert.ok(g.p(0).songe.every(c => !c.seenBy), 'shuffled');
  g = seenGame(); g.discard(g.p(0).songe.at(-1));
  assert.ok(!g.p(0).fosse[0].seenBy, 'moved');
};
TESTS['A8: cards looked at privately are only known to their owner'] = async () => {
  const g = seenGame();
  delete g.p(0).songe.at(-1).seenBy;
  g.agents = [{ ask: async (_, __, req) => (req.options[0].card.id === 'LIBERER' ? 'bottom' : 'top') }, null];
  g.p(0).lieuId = 'TEST';
  const look = Object.values(LIEU_ACTIONS).flat().find(s => /lookTop/.test(String(s.run)));
  await look.run(g, 0);
  assert.deepEqual([...topsFor(g, 0, 0)], ['MUR_FORCE'], 'kept on top');
  assert.equal(g.p(0).songe[0].id, 'LIBERER');
  assert.deepEqual(g.p(0).songe[0].seenBy, [0], 'put at the bottom: known too');
  assert.ok(topsFor(g, 1, 0, 1, true).size > 3, 'the opponent does not know');
};
TESTS['A8: the top of the Groupe looked at stays known to its owner'] = async () => {
  const { g, add } = board();
  g.log = () => {};
  add(0, 'groupe', 'TORO', 'LOCKI', 'HUAM', 'SABBA');
  g.agents = [{ ask: async () => 'top' }, null];
  await LIEU_ACTIONS.PLAINES[2].run(g, 0);
  assert.deepEqual(g.p(0).groupe.at(-1).seenBy, [0]);
};

// ── B1: search statistics in the diagnostic report ───────────
TESTS['B1 P2 #15: the trace gives tier, total and n, w/n per option, even when the heuristic is confirmed'] = () => replay('P2', {
  async 15(g, pid, req) {
    const ask = async (stats, traceOn) => {
      const lines = [];
      const spy = Object.assign(Object.create(g), { traceOn, trace: t => lines.push(t) });
      const pick = await new ExpertBot({ runner: async () => stats }).ask(spy, pid, req);
      return { pick, lines };
    };
    const heur = await new Bot().ask(g, pid, req), other = req.options.find(o => o.id === 'pass');
    const st = (id, n, w) => ({ id, ids: [id], n, w });
    const confirmed = await ask([st(heur, 6, 3), st('pass', 1, 1), st(heur, 3, 3)], true); // two workers
    const line = confirmed.lines.find(l => l.includes('sims'));
    assert.equal(confirmed.pick, heur);
    assert.ok(line.includes(`Expert kick, 10 sims : ${labelOf(req, heur)} n9 66.7 % | ${other.label} n1 100.0 %`), line);
    assert.ok(!confirmed.lines.some(l => l.includes('au lieu de')));
    const changed = await ask([st(heur, 1, 0), st('pass', 9, 9)], true);
    assert.ok(changed.lines.some(l => l.includes('au lieu de')) && changed.lines.some(l => l.includes('10 sims')));
    assert.ok((await ask([], true)).lines.some(l => l.includes('0 sims')), 'a failed search is visible');
    assert.deepEqual((await ask([st(heur, 6, 3)], false)).lines, []);
  },
});

// ── B4: moves the Expert does not search ─────────────────────
const kept = async (g, pid, req) => { const b = new Bot(), h = await b.ask(g, pid, req); return b.withoutWasted(g, pid, req, h).options; };
TESTS['B4 P1 #132: Sabba is not searched before the first Kick, except against « Glace »'] = () => replay('P1', {
  async 132(g, pid, req) {
    const sabba = o => o.card?.id === 'SABBA';
    assert.ok(req.options.some(sabba));
    assert.ok(!(await kept(g, pid, req)).some(sabba));
    const { stats } = await searchAt(g, pid, req);
    assert.ok(stats.length && !stats.some(s => s.id === req.options.find(sabba).id), 'not searched at the root');
    const op = g.fighter(1 - pid), id = op.id;
    op.id = 'LOCKI';
    assert.ok((await kept(g, pid, req)).some(sabba), 'Big Nova Bang may lock her');
    op.id = id;
    const sd = g.side(pid);
    sd.turns = sd.max - 1;
    assert.ok((await kept(g, pid, req)).some(sabba), 'last Kick: the card drawn first may be the one to play');
    sd.turns = 0;
  },
});
TESTS['B4: Sabba is not searched before the Dénouement without a posted Kick (report 657434491 #128)'] = async () => {
  const sabbaIn = async s => {
    const [sabba] = s.add(0, 'arena', 'SABBA'), isaak = s.isaak;
    const opt = { id: 'act:0', label: 'Sabba', card: sabba, action: true };
    const req = extra => ({ kind: 'window:combat', title: '', min: 1, max: 1, options: [opt, ...extra, { id: 'pass', label: 'Continuer' }] });
    return { none: (await kept(s.g, 0, req([]))).includes(opt), isaak: (await kept(s.g, 0, req([{ id: 'act:1', label: 'Isaak', card: isaak, action: true }]))).includes(opt) };
  };
  const empty = await sabbaIn(fight({ me: 'FANBOY', theirs: ['BOULE_FEU'] }));
  assert.ok(!empty.none, 'no Kick posted: the +1 has no target');
  assert.ok(empty.isaak, 'Isaak may still add a Kick');
  assert.ok((await sabbaIn(fight({ me: 'FANBOY', mine: ['PUNCH'], theirs: ['BOULE_FEU'] }))).none, 'a posted Kick may take the +1');
};
TESTS['B4 P1 #124: an entry that sends a better Perso away is not searched'] = () => replay('P1', {
  async 124(g, pid, req) {
    const opts = await kept(g, pid, req);
    assert.ok(!opts.some(o => o.card.id === 'MANIAC1') && opts.some(o => o.card.id === 'LOCKI'), opts.map(o => o.label).join());
  },
});
TESTS['B4: entering nobody is not searched, a useful entry still is'] = async () => {
  const { g, add } = board(5);
  add(0, 'arena', 'MANIAC4'); add(0, 'reserve', 'MANIAC1');
  const req = { kind: 'crepuscule', min: 1, max: 1, title: '', options: [{ id: 'enter', label: '' }, { id: 'support', label: '' }, { id: 'end', label: '' }] };
  assert.ok(!(await kept(g, 0, req)).some(o => o.id === 'enter'));
  add(0, 'reserve', 'LOCKI');
  assert.ok((await kept(g, 0, req)).some(o => o.id === 'enter'));
};
TESTS['B4: the answer of the heuristic is never dropped'] = async () => {
  const { g, add } = board(5);
  add(0, 'arena', 'MANIAC4');
  const [m] = add(0, 'reserve', 'MANIAC1');
  const req = { kind: 'teleport', min: 1, max: 1, title: '', options: [{ id: m.uid, label: '', card: m }] };
  assert.equal(new Bot().withoutWasted(g, 0, req, m.uid).options.length, 1);
};

// ── C1: the size of the opponent's Hand is public ────────────
TESTS['C1: the estimate of an unknown Hand is bounded by its size and the visible draws, never by its content'] = async () => {
  const { g, add } = board(5);
  const [f] = add(0, 'arena', 'MANIAC4'), [t] = add(1, 'arena', 'ASMODHEUS');
  const est = () => new Bot().estimatePower(g, 1, t, f, { known: false });
  g.p(1).lieuUsedNight = true;
  assert.equal(est(), 0, 'empty Hand');
  add(1, 'hand', 'PUNCH', 'PUNCH');
  const two = est();
  g.p(1).hand.forEach(c => { c.id = 'REJOINS'; });
  assert.equal(est(), two, 'same size, other cards');
  add(1, 'arena', 'SABBA');
  assert.ok(est() > two, 'Sabba may draw');
  add(1, 'hand', ...Array(6).fill('PUNCH'));
  assert.equal(est(), new Bot().blindPower(g, t), 'a full Hand changes nothing');
};

// ── C3: Fan Boy ──────────────────────────────────────────────
TESTS['C3: Fan Boy watches a Perso whose ability he blocks, and is kept for later without any'] = async () => {
  const { g, add } = board(5);
  g.agents = [];
  const [fan] = add(0, 'arena', 'FANBOY'), [big, locki, sabba] = add(1, 'arena', 'ASMODHEUS', 'LOCKI', 'SABBA');
  const target = { kind: 'target', min: 1, max: 1, title: 'Perso adverse à surveiller', options: [big, locki, sabba].map(c => ({ id: c.uid, label: c.id, card: c })) };
  assert.equal(await new Bot().ask(g, 0, target), locki.uid);
  assert.deepEqual((await kept(g, 0, target)).map(o => o.id), [locki.uid, sabba.uid], 'only useful targets are searched');
  const crep = { kind: 'crepuscule', min: 1, max: 1, title: '', options: [{ id: 'act:0', label: 'Fan Boy', card: fan }, { id: 'end', label: '' }] };
  assert.equal(await new Bot().ask(g, 0, crep), 'act:0');
  g.p(1).arena = [big];
  assert.equal(await new Bot().ask(g, 0, crep), 'end');
  assert.ok(!(await kept(g, 0, crep)).some(o => o.card), 'no thinking wasted on it');
};

// ── C3b: Sacha / Dolche ──────────────────────────────────────
TESTS['C3b: Malice brings Sacha in when Angélito follows, and Angélito picks the weakest opponent'] = async () => {
  const { g, add } = board(4);
  g.agents = [];
  const [dolche, sacha] = add(0, 'arena', 'DOLCHE', 'SACHA'), [toro, neil] = add(1, 'arena', 'TORO', 'NEIL1');
  const [malice] = add(0, 'supports', 'MALICE'), [ang] = add(0, 'supports', 'ANGELITO');
  ang.slot = 1;
  const side = (pid, f) => ({ pid, fighter: f.uid, max: g.aura(f), turns: 0, realPosed: 0, kicks: [], effects: [] });
  g.s.combat = { attacker: 1, sides: { 0: side(0, dolche), 1: side(1, toro) }, restrict: {}, usedCombat: new Set() };
  const start = () => new Bot().ask(g, 0, { kind: 'window:combatStart', title: '', min: 1, max: 1, options: [
    { id: 'act:0', label: 'Malice', card: malice, action: true }, { id: 'pass', label: 'Continuer' }] });
  assert.equal(await start(), 'act:0', 'Malice, with Angélito ready');
  const pick = { kind: 'malice', title: 'Votre nouveau combattant', min: 1, max: 1, options: [sacha].map(c => ({ id: c.uid, label: c.id, card: c })) };
  assert.equal(await new Bot().ask(g, 0, pick), sacha.uid);
  g.s.combat.sides[0].fighter = sacha.uid;
  const target = { kind: 'target', title: 'Nouveau combattant adverse (optionnel)', min: 0, max: 1, options: [neil].map(c => ({ id: c.uid, label: c.id, card: c })) };
  assert.equal(await new Bot().ask(g, 0, target), neil.uid, 'Neil (Aura 1) rather than Toro (Aura 3)');
  g.s.combat.sides[0].fighter = dolche.uid;
  g.p(0).supports = [malice];
  assert.notEqual(await start(), 'act:0', 'without Angélito, no swap for a weaker Sacha');
  // In attack the fighter and the target are already chosen: Malice and Angélito are kept for the defense
  g.p(0).supports = [malice, ang];
  g.s.combat.attacker = 0;
  assert.equal(await start(), 'pass', 'attacking: Malice kept');
  g.s.combat.sides[0].fighter = sacha.uid;
  const angStart = { kind: 'window:combatStart', title: '', min: 1, max: 1, options: [{ id: 'act:0', label: 'Angélito', card: ang, action: true }, { id: 'pass', label: 'Continuer' }] };
  assert.equal(await new Bot().ask(g, 0, angStart), 'pass', 'attacking: Angélito kept');
  g.s.combat.attacker = 1;
  assert.equal(await new Bot().ask(g, 0, angStart), 'act:0', 'defending: Angélito');
  // A second Malice or Angélito is stacked: one more night of defense
  const [m2] = add(0, 'hand', 'MALICE');
  assert.ok(new Bot().supportPick(g, 0).includes(m2), 'a second Malice is posed on the first');
};

// ── C4: Isaak's Téléportation at Crépuscule ──────────────────
TESTS['C4: Isaak teleports only for a positive net gain'] = async () => {
  const { g, add } = board(4);
  g.agents = [];
  const [isaak] = add(0, 'arena', 'ISAAK2');
  const crep = { kind: 'crepuscule', min: 1, max: 1, title: '', options: [{ id: 'act:0', label: 'Isaak', card: isaak }, { id: 'enter', label: '' }, { id: 'end', label: '' }] };
  const ask = () => new Bot().ask(g, 0, crep);
  add(0, 'groupe', 'LOCKI');
  assert.equal(await ask(), 'end', 'an Aura 2 for an Aura 2');
  g.p(0).teams.add('INDOMPTABLES');
  const [maniac] = add(0, 'groupe', 'MANIAC4');
  assert.equal(await ask(), 'act:0', 'Maniac 4 from the Groupe');
  g.p(0).groupe = []; g.p(0).reserve = [maniac];
  assert.equal(await ask(), 'enter', 'he can enter by himself');
  add(0, 'arena', 'MANIAC4'); g.p(0).reserve = []; g.p(0).groupe = [maniac];
  assert.equal(await ask(), 'end', 'same name already there');
  assert.ok(g.p(0).arena.includes(isaak) && g.p(0).arena.length === 2, 'the evaluation leaves the board untouched');
};

// ── C5: Kicks in a lost fight ────────────────────────────────
TESTS['C5 P2 #207: no Kick is spent in a fight lost 16-4'] = () => replay('P2', {
  async 207(g, pid, req, bot) {
    assert.equal(req.kind, 'kickTurn');
    assert.equal(await bot.ask(g, pid, req), 'pass');
    const k = req.options.find(o => o.card), id = k.card.id;
    k.card.id = 'PAS_VU_VENIR'; // costs Fame whatever the result
    assert.equal(await new Bot().ask(g, pid, req), k.id);
    k.card.id = id;
    const c = g.s.combat, kicks = c.sides[1 - pid].kicks;
    c.sides[1 - pid].kicks = [];
    assert.equal(await new Bot().ask(g, pid, req), k.id, 'still winnable');
    c.sides[1 - pid].kicks = kicks;
  },
});

// ── C6: Soutenir ─────────────────────────────────────────────
TESTS['C6 P2 #115: Soutenir is not searched with nothing to pose'] = () => replay('P2', {
  async 115(g, pid, req) {
    assert.ok(req.options.some(o => o.id === 'support') && !new Bot().supportPick(g, pid).length);
    assert.ok(!(await kept(g, pid, req)).some(o => o.id === 'support'));
  },
});
TESTS['C6: the Lieu searches a Soutien before Soutenir'] = async () => {
  const { g, add } = board(3);
  g.agents = [];
  g.s.active = 0;
  g.lieu = () => ({ effect: 'DEESSES' });
  add(0, 'hand', 'INDOMPTABLES');
  const search = { id: 'act:0', label: 'Métro', lieuIndex: 1 }, rest = [{ id: 'support', label: '' }, { id: 'enter', label: '' }, { id: 'end', label: '' }];
  const opts = async options => (await kept(g, 0, { kind: 'crepuscule', min: 1, max: 1, title: '', options })).map(o => o.id);
  assert.ok(!(await opts([search, ...rest])).includes('support'));
  assert.ok((await opts(rest)).includes('support'), 'search already used');
};

// ── E1: budget of the Crépuscule ─────────────────────────────
TESTS['E1: a Crépuscule decision gets the budget of a Kick'] = () => {
  const options = [{ id: 'enter', label: '' }, { id: 'end', label: '' }];
  assert.equal(searchTier({ kind: 'crepuscule', min: 1, max: 1, options }), 'kick');
  assert.equal(searchTier({ kind: 'window:combat', min: 1, max: 1, options }), 'mid');
};

// ── D1: Kicks in a fight already won ─────────────────────────
const kickIds = opts => opts.filter(o => o.id.startsWith('kick:')).map(o => o.card.id);
async function passes(g, pid, req, bot) {
  assert.equal(req.kind, 'kickTurn');
  assert.equal(await bot.ask(g, pid, req), 'pass');
  assert.equal(await new Bot().ask(g, pid, req), 'pass', 'fresh bot');
  assert.deepEqual(kickIds(await kept(g, pid, req)), [], 'the Expert searches no Kick');
  assert.ok(kickIds(req.options).length, 'a human keeps every choice');
  assert.equal(await new ExpertBot({ maxSims: { key: 40, kick: 40, mid: 40 } }).ask(g, pid, req), 'pass', 'Expert');
}
TESTS['D1 P3 #57: no Plus de violence ! on an unknown card in a fight already won'] = () => replay('P3', {
  async 57(g, pid, req, bot) {
    assert.equal(pid, BOT);
    assert.ok(!g.p(pid).songe.at(-1).seenBy?.includes(pid), 'top card unknown');
    await passes(g, pid, req, bot);
  },
});
TESTS['D1 P3 #64: no second Etale in a fight already won'] = () => replay('P3', { 64: passes });
TESTS['D1: a damage that is not available yet is still proposed, a copy of one is not'] = () => replay('P3', {
  async 64(g, pid, req) {
    const k = req.options.find(o => o.card), id = k.card.id, posed = g.ownKicks(pid)[0];
    k.card.id = 'PUNCH';
    assert.equal(await new Bot().ask(g, pid, req), k.id);
    assert.deepEqual(kickIds(await kept(g, pid, req)), ['PUNCH']);
    Object.assign(posed, { id: 'PUNCH', base: 5 });
    assert.deepEqual(kickIds(await kept(g, pid, req)), []);
    Object.assign(posed, { id: 'ETALE', base: 2 });
    k.card.id = id;
  },
});
TESTS['D1: a Kick whose effect outlives the fight is still proposed'] = () => replay('P3', {
  async 64(g, pid, req) {
    const k = req.options.find(o => o.card), id = k.card.id;
    k.card.id = 'PAS_VU_VENIR';
    assert.deepEqual(kickIds(await kept(g, pid, req)), ['PAS_VU_VENIR']);
    k.card.id = id;
  },
});
for (const [support, kw] of [['INDOMPTABLES', 'INDOMPTABLES'], ['BATTE', null]])
  TESTS[`D1: a Kick that may reach 17 with ${support} is still proposed`] = () => replay('P3', {
    async 64(g, pid, req) {
      const k = g.ownKicks(pid)[0], f = g.fighter(pid), sup = g.p(pid).supports, s = { ...sup[0], uid: 9999, id: support, owner: pid, zone: 'supports', faceDown: false, markers: [], tmp: {}, slot: 1 };
      sup.push(s);
      if (kw) f.tmp.nightKw = [kw];
      assert.deepEqual(kickIds(await kept(g, pid, req)), [], '17 is out of reach');
      k.markers.push({ v: 11, src: pid });
      assert.ok(kickIds(await kept(g, pid, req)).length, 'power 16');
      k.markers.pop();
      sup.pop();
      delete f.tmp.nightKw;
    },
  });
TESTS['D1: a Kick that brings a Combo closer is still proposed'] = () => replay('P3', {
  async 64(g, pid, req) {
    const f = g.fighter(pid), sd = g.side(pid);
    f.id = 'CELESTE3'; // Combo B M M
    sd.max = 3;
    const left = async () => kickIds(await kept(g, pid, req));
    assert.ok((await left()).includes('VIOLENCE'), 'M, then B');
    sd.max = 2;
    assert.ok(!(await left()).includes('VIOLENCE'), 'out of reach');
    f.id = 'CELESTE2';
  },
});
TESTS['D1: a Kick that takes the silence before another one is still proposed'] = () => replay('P3', {
  async 64(g, pid, req) {
    const sd = g.side(pid);
    sd.silenceNext = 1;
    assert.deepEqual(kickIds(await kept(g, pid, req)), [], 'last slot');
    sd.max++;
    assert.ok(kickIds(await kept(g, pid, req)).length);
    sd.max--;
    sd.silenceNext = 0;
  },
});
TESTS['D1: a fight the opponent may still tie is not won'] = () => replay('P3', {
  async 57(g, pid, req) {
    const arena = g.p(1 - pid).arena, perso = id => ({ ...arena[0], uid: 9999, id, tmp: {}, markers: [], faceDown: false });
    const opts = async id => { arena.push(perso(id)); const r = kickIds(await kept(g, pid, req)); arena.pop(); return r; };
    assert.equal(g.power(pid) - g.power(1 - pid), 5);
    assert.ok((await opts('KAIN2')).length, 'swap of 2 and 0, then +1 of Terrence: tie');
    assert.deepEqual(await opts('SABBA'), [], '+1 does not tie');
    const os = g.side(1 - pid);
    os.max++;
    assert.ok(kickIds(await kept(g, pid, req)).length, 'the opponent still has a slot');
    os.max--;
  },
});

TESTS['D1: a Dague de givre may feed a Piege incendiaire at the Denouement'] = () => replay('P3', {
  async 57(g, pid, req) {
    const [k] = g.ownKicks(1 - pid), before = { ...k }, sd = g.side(pid), tmp = [0, 1].map(q => g.fighter(q).tmp);
    Object.assign(k, { id: 'PIEGE', base: 2, rang: 'B' });
    tmp[1 - pid].nightKw = ['FEU'];
    tmp[pid].nightKw = ['GLACE'];
    assert.deepEqual(kickIds(await kept(g, pid, req)), [], '3 ahead, +1 at most from Terrence and +1 from Bague de feu');
    sd.kicks.push({ ...g.ownKicks(pid)[0], uid: 9999, id: 'DAGUE', base: 0, markers: [] });
    assert.ok(kickIds(await kept(g, pid, req)).length);
    sd.kicks.pop();
    tmp.forEach(t => { delete t.nightKw; });
    Object.assign(k, before);
  },
});

// Equal-time duel, 400 paired deals: one night ahead won 53.0 % ± 2.8 against two (search 1.9× faster, value less optimistic)
TESTS['A9: the Expert searches one night ahead by default'] = () => {
  assert.equal(new ExpertBot().horizon, 1);
};

// ── E2: target denial (Sonic, Alana's Boîte invisible) ───────
const boxReq = cards => ({ kind: 'protect', min: 1, max: 1, title: 'Perso qui devient inciblable cette nuit', options: cards.map(c => ({ id: c.uid, label: c.id, card: c })) });
TESTS['E2 P4 #5: night 1, Sonic enters alone while Alana may join him'] = () => replay('P4', {
  async 5(g, pid, req) {
    assert.equal(req.kind, 'enter');
    assert.deepEqual((await new Bot().ask(g, pid, req)).map(id => labelOf(req, id).split(' ')[0]), ['Sonic']);
  },
});
TESTS['E2 P4 #34: the Boîte invisible covers the exposed Perso of the Arena that is worth most, never the Réserve'] = () => replay('P4', {
  async 34(g, pid, req) {
    assert.equal(req.kind, 'protect');
    assert.match(labelOf(req, await new Bot().ask(g, pid, req)), /^Alana/);
    const opts = await kept(g, pid, req);
    assert.deepEqual(opts.map(o => o.label.split(' ')[0]).sort(), ['Alana', 'Neil'], 'Réserve not searched');
  },
});
TESTS['E2: an Arena that cannot be targeted stays so until a Perso is worth breaking it'] = async () => {
  const { g, add } = board(3);
  const [sonic] = add(0, 'arena', 'SONIC1', 'ALANA2');
  sonic.tmp.inciblable = true;
  add(0, 'reserve', 'LOCKI', 'NEIL1');
  add(0, 'groupe', 'ASMODHEUS', 'DEBORDMAN', 'KAIN0', 'TERRENCE1');
  assert.deepEqual(new Bot().enterPick(g, 0), []);
  const rejoins = add(0, 'supports', 'REJOINS')[0];
  assert.equal(await finNuit(g, rejoins), 'pass', 'Rejoins-nous ! would give a target');
  g.s.night = 5;
  const [asmo] = add(0, 'reserve', 'ASMODHEUS');
  assert.deepEqual(new Bot().enterPick(g, 0).map(c => c.id), ['ASMODHEUS']);
  // Alana acts before the entry: she covers the Perso about to enter
  g.s.crepDone = { enter: false, support: false };
  const alana = g.p(0).arena[1];
  assert.equal(await new Bot().ask(g, 0, boxReq([sonic, alana, asmo, ...g.p(0).reserve.filter(c => c !== asmo)])), asmo.uid);
};
TESTS['E2: a lone Sonic with no Alana to join him does not hold the Arena back'] = async () => {
  const { g, add } = board(3);
  const [sonic] = add(0, 'arena', 'SONIC1');
  sonic.tmp.inciblable = true;
  add(0, 'reserve', 'LOCKI');
  assert.deepEqual(new Bot().enterPick(g, 0).map(c => c.id), ['LOCKI']);
};

// Official text of Tempo Temperus: on the opposing Locki, he can no longer exile himself to counter the Boîte invisible
TESTS['E2: Tempo Temperus goes on the opposing Locki before Alana covers the Arena'] = async () => {
  const { g, add } = board(4);
  const [sonic, alana] = add(0, 'arena', 'SONIC1', 'ALANA2');
  sonic.tmp.inciblable = true;
  const [tempo] = add(0, 'supports', 'TEMPO');
  const [locki, freres] = add(1, 'arena', 'LOCKI', 'FRERES');
  g.s.active = 0;
  const crep = { kind: 'crepuscule', min: 1, max: 1, title: '', options: [
    { id: 'act:0', label: 'Alana', card: alana, action: true }, { id: 'act:1', label: 'Tempo', card: tempo, action: true }, { id: 'end', label: 'Fin' }] };
  assert.equal(await new Bot().ask(g, 0, crep), 'act:1');
  const protect = { kind: 'protect', min: 1, max: 1, title: "Tempo Temperus : Perso de l'Arène ciblé (le vôtre ou un adverse)", options: [sonic, alana, locki, freres].map(c => ({ id: c.uid, label: c.id, card: c })) };
  assert.equal(await new Bot().ask(g, 0, protect), locki.uid);
  // Locki protected by our Tempo, or already used tonight: Alana first, Tempo is kept
  locki.tmp.protected = 0;
  assert.equal(await new Bot().ask(g, 0, crep), 'act:0');
  delete locki.tmp.protected;
  g.p(1).nightUsed.add('Armure de glace');
  assert.equal(await new Bot().ask(g, 0, crep), 'act:0');
};

// ── E3: a recruiter with an empty Groupe (report 368330419, night 3) ──
TESTS['E3: Tornado Megapunch replaces a Sealvia with nothing left to recruit when the opposing Arena is small'] = async () => {
  const { g, add } = board(3);
  add(0, 'arena', 'SEALVIA1', 'ALANA2');
  add(0, 'reserve', 'SEALVIA3', 'LOCKI', 'DEBORDMAN');
  add(1, 'arena', 'JERZEY1', 'PAULY', 'RIBA', 'FRERES', 'LOCKI');
  assert.deepEqual(new Bot().enterPick(g, 0).map(c => c.id), ['SEALVIA3']);
  // Groupe still full: Je suis ton nouveau boss keeps recruiting, and nobody to hit yet
  add(0, 'groupe', 'ARKA', 'DOLCHE', 'LOCKI', 'ALANA2');
  g.p(1).arena = [];
  assert.deepEqual(new Bot().enterPick(g, 0).map(c => c.id), ['LOCKI']);
};

// The Expert compares entry sets: the multiple choice becomes a single choice among the best sets of the heuristic
TESTS['E3: the entry into the Arena is searched as a choice among the best sets'] = async () => {
  const { g, add } = board(2);
  const cands = add(0, 'reserve', 'LOCKI', 'DEBORDMAN', 'ALANA2', 'JERZEY1');
  const req = { kind: 'enter', min: 0, max: cands.length, title: 'Entrer', options: cands.map(c => ({ id: c.uid, label: c.id, card: c })) };
  const bot = new Bot(), heur = await bot.ask(g, 0, req);
  const { r, heur: h, answer } = searchable(bot, g, 0, req, heur);
  assert.equal(searchTier(r), 'kick');
  assert.ok(r.options.length >= 2 && r.options.length <= 4);
  assert.equal(r.options[0].id, h, 'the heuristic set comes first');
  assert.deepEqual(answer(h), heur);
  for (const o of r.options) assert.ok(o.cards.reduce((a, c) => a + g.aura(c), 0) <= 2);
  assert.deepEqual(answer(r.options[1].id), r.options[1].value);
  // Two copies of Locki are the same move
  const [l2] = add(0, 'reserve', 'LOCKI');
  const keys = [cands[0], l2].map(c => optionKey(g, 0, r, { id: `set:${c.uid}`, cards: [c] }));
  assert.equal(keys[0], keys[1]);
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
