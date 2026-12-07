import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { validateDeck, sharesName, CARDS, DECK_RULES } from '../src/data.js';
import { LIEU_ACTIONS, SUPPORT_ACTIONS, unactivated } from '../src/effects.js';
import { randomDeck } from './decks.mjs';
import assert from 'node:assert/strict';

// R40 / R67 / R54
assert(sharesName(CARDS.HUAM, CARDS.ALANA_HUAM)); assert(!sharesName(CARDS.HUAM, CARDS.ALANA1)); assert(sharesName(CARDS.LION2, CARDS.LION4));
const base = randomDeck(5, 'FEU');
assert(!validateDeck({ ...base, groupe: ['HUAM', 'ALANA_HUAM'] }).errors.some(e => /exemplaires/.test(e)));
assert(!validateDeck({ ...base, groupe: ['HUAM', 'HUAM'] }).errors.some(e => /exemplaires/.test(e)));
assert(validateDeck({ ...base, groupe: Array(5).fill('HUAM') }).errors.some(e => /exemplaires/.test(e)));
assert(validateDeck({ ...base, groupe: [] }).ok);
assert(!('minPersos' in DECK_RULES));

// Se débarrasser des inutiles : X = vos Kicks posés dont la capacité n'a pas été activée ; un dégât (Punch) n'est pas une capacité
{
  const kick = (id, activated = false) => ({ id, activated });
  const fake = kicks => ({ ownKicks: pid => kicks[pid], def: c => CARDS[c.id], fighter: () => null, hasKw: () => true });
  const g1 = fake([[kick('PUNCH')], [kick('PUNCH')]]);
  assert.equal(unactivated(g1, 0), 0);
  assert.match(SUPPORT_ACTIONS.DEBARRASSER.blocked(g1, 0), /aucun/);
  const g2 = fake([[kick('PUNCH'), kick('BOULE_FEU'), kick('LIBERER', true)], [kick('PUNCH')]]);
  assert.equal(unactivated(g2, 0), 1);
  assert.equal(SUPPORT_ACTIONS.DEBARRASSER.blocked(g2, 0), null);
}

// R69/R70 : un seul mulligan (3 Persos + 7 cartes du Songe), premier joueur d'abord ; chaque carte retourne sous
// sa pile dans l'ordre où elle a été désignée parmi celles de cette pile
const log = [];
class Scripted extends Bot {
  async ask(g, pid, req) {
    if (req.kind === 'mulligan') {
      const P = req.options.filter(o => g.def(o.card).type === 'P'), S = req.options.filter(o => !P.includes(o));
      const pick = [S.at(-1), P.at(-1), S.at(-2), P[0], S.at(-3)]; // les deux piles mêlées
      log.push({ pid, z: req.ctx.zone, n: req.options.length, persos: P.length });
      this.last = pick.map(o => o.card);
      return pick.map(o => o.id);
    }
    return super.ask(g, pid, req);
  }
}
const decks = [randomDeck(11, 'FEU'), randomDeck(12, 'GLACE')];
const g = new Game({ decks, names: ['A', 'B'], agents: [new Scripted(), new Scripted()], seed: 3, first: 1 });
// on intercepte après chaque mulligan pour vérifier le fond des piles et la Main
const orig = g.jointMulligan.bind(g);
g.jointMulligan = async pid => {
  await orig(pid);
  const a = g.agents[pid].last;
  for (const persos of [false, true]) {
    const back = a.filter(c => (g.def(c).type === 'P') === persos), pile = g.p(pid)[persos ? 'groupe' : 'songe'];
    // première désignée posée en premier → la dernière est tout en bas (index 0)
    assert.deepEqual(pile.slice(0, back.length).map(c => c.uid), [...back].reverse().map(c => c.uid), `ordre sous la pile ${pid} ${persos}`);
  }
  assert.equal(g.p(pid).hand.filter(c => g.def(c).type === 'P').length, 3, 'Persos repiochés');
  assert.equal(g.p(pid).hand.length, 10, 'Main repiochée');
};
await g.run();
assert.deepEqual(log.map(l => `${l.pid}:${l.z}:${l.n}:${l.persos}`), ['1:both:10:3', '0:both:10:3']);

// Rules 3.2: on a tie every damage resolves, even if the first one flips or removes the other winner's fighter
for (const [first, moved] of [['COUP_BOULE', 'flipped'], ['PUNCH', 'under the Groupe']]) {
  const kick = { 0: first, 1: 'MANDALE_TITAN' }, dealt = [];
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') return req.options.find(o => o.card?.id === kick[pid])?.id ?? 'pass';
    if (req.kind === 'damage') { const o = req.options.find(x => x.dmgId); if (o) dealt.push(o.dmgId); return o?.id ?? 'none'; }
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  const put = (pid, zone, id) => { const c = { uid: 900 + pid * 10 + t.p(pid)[zone].length, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) { t.p(pid).hand = []; put(pid, 'hand', kick[pid]); }
  const [a, b] = [put(0, 'arena', 'SABBA'), put(1, 'arena', 'CELESTE2')];
  await t.runCombat(0, a, b);
  assert.deepEqual(dealt, [first, 'MANDALE_TITAN'], `damage after the fighter was ${moved}`);
  assert.equal(a.zone, 'reserve');
}

// Puzzle Village, ability 2: « aucun marqueur sur vos Kicks » counts the non-zero continuous markers too (R68)
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const f = [0, 1].map(pid => { const c = { uid: 900 + pid, id: 'MANIAC4', owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {} }; t.p(pid).arena.push(c); return c; });
  const can = (mine, theirs = [], mark = false) => {
    const side = (pid, ids, max) => ({ pid, fighter: f[pid].uid, max, turns: ids.length, realPosed: ids.length, effects: [],
      kicks: ids.map(id => ({ id, owner: pid, zone: 'kicks', markers: [], tmp: {}, base: CARDS[id].force, rang: CARDS[id].rang })) });
    t.s.combat = { attacker: 0, sides: { 0: side(0, mine, mine.length), 1: side(1, theirs, 3) }, restrict: {}, usedCombat: new Set() };
    if (mark) t.ownKicks(0)[0].markers.push({ v: 1, src: 0 });
    return LIEU_ACTIONS.CRANE[1].can(t, 0);
  };
  assert(can(['PUNCH', 'MANDALE_TITAN']), 'no marker');
  assert(!can(['PUNCH', 'MANDALE_TITAN'], [], true), 'posed marker');
  assert(!can(['LIBERER', 'LIBERER', 'LIBERER']), 'continuous markers');
  assert(can(['ETALE', 'PUNCH', 'PUNCH', 'PUNCH']), 'a continuous marker at 0 does not count'); // every slot of Maniac's Aura 4 is used
  assert(can(['PUNCH'], ['LIBERER']), 'the opponent\'s markers do not count');
}

// R64: Plaines, ability 3 with an empty Groupe is an « impossible » option a player may still choose: no effect, no crash
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  t.p(0).groupe = [];
  await LIEU_ACTIONS.PLAINES[2].run(t, 0);
}

console.log('rules OK', log.map(l => `${l.pid}:${l.z}`).join(' '));
