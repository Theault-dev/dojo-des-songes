import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { validateDeck, sharesName, CARDS, DECK_RULES } from '../src/data.js';
import { LIEU_ACTIONS, PERSO_ACTIONS, SUPPORT_ACTIONS, actionsFor, stripGain, unactivated } from '../src/effects.js';
import * as FX from '../src/effects.js';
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

// Young Infinity, L'aîné Midas : « renvoyez dans la Réserve cette carte » est un renvoi. Ni sous Fan Boy (tant qu'il est
// visible) ni sous un Tempo Temperus adverse ; un Tempo de son propriétaire ne le bride pas
for (const [lock, offered] of [['none', true], ['fanboy', false], ['fanboyHidden', true], ['tempoOpp', false], ['tempoOwn', true]]) {
  let asked = false;
  const ag = { ask: async (game, pid, req) => { if (req.kind === 'youngInf') asked = true; return req.options.at(-1).id; } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  const put = (pid, id, extra = {}) => { const c = { uid: 900 + pid * 10 + t.p(pid).arena.length, id, owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {}, ...extra }; t.p(pid).arena.push(c); return c; };
  const yi = put(0, 'YOUNG_INF');
  if (lock.startsWith('fanboy')) { const fb = put(1, 'FANBOY', { faceDown: lock === 'fanboyHidden' }); yi.tmp.fanboyBy = 1; fb.tmp.fanboyWatch = [yi.uid]; }
  if (lock === 'tempoOpp') yi.tmp.protected = 1;
  if (lock === 'tempoOwn') yi.tmp.protected = 0;
  const r = await t.preAcceptRefuse(0, 'Négociation féroce');
  assert.equal(asked, offered, `Young Infinity proposé (${lock})`);
  assert.deepEqual(r, {});
}

// Roi Fury : « lui infliger le même dégât ». Un dégât qui ne touche pas le Perso (Déboîtage de mâchoire : cherchez
// une carte) s'applique une seconde fois : l'adversaire choisit un Perso non combattant d'Aura ≤ celle du combattant
{
  let searches = 0;
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') { game.side(0).roiFury = true; return req.options.find(o => o.card?.id === 'DEBOITAGE')?.id ?? 'pass'; }
    if (req.kind === 'damage') return req.options.find(o => o.dmgId === 'DEBOITAGE')?.id ?? 'none';
    if (req.kind === 'search') { searches++; return req.options[0].id; }
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  const put = (pid, zone, id) => { const c = { uid: 900 + pid * 10 + t.p(pid)[zone].length, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) t.p(pid).hand = [];
  put(0, 'hand', 'DEBOITAGE');
  const a = put(0, 'arena', 'ROI_FURY'), b = put(1, 'arena', 'HIKARI1'), riba = put(1, 'arena', 'RIBA');
  await t.runCombat(0, a, b);
  assert(t.s.log.some(l => /Roi Fury : Riba .* subit aussi le dégât/.test(l.text)), 'Roi Fury : Perso choisi');
  assert.equal(searches, 2, 'Déboîtage de mâchoire appliqué deux fois avec Roi Fury');
  assert.equal(riba.zone, 'arena');
}

// Roi Fury avec un dégât qui fait les deux : tout le dégât est rejoué. Méga mandale : deux cartes de la Réserve
// sous le Groupe ; Mandale titanesque : −4 de Contrôle
for (const id of ['MEGA_MANDALE', 'MANDALE_TITAN']) {
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') { game.side(0).roiFury = true; return req.options.find(o => o.card?.id === id)?.id ?? 'pass'; }
    if (req.kind === 'damage') return req.options.find(o => o.dmgId === id)?.id ?? 'none';
    if (['reserveToBottom', 'roiFury'].includes(req.kind)) return req.options[0].id;
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  let uid = 900;
  const put = (pid, zone, id) => { const c = { uid: uid++, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) { t.p(pid).hand = []; t.p(pid).reserve = []; }
  put(0, 'hand', id);
  const a = put(0, 'arena', 'ROI_FURY'), b = put(1, 'arena', 'HIKARI1'), riba = put(1, 'arena', 'RIBA');
  const res = [put(1, 'reserve', 'LOCKI'), put(1, 'reserve', 'HUAM'), put(1, 'reserve', 'FLAM2')];
  const ctrl = t.p(1).controlMod ?? 0;
  await t.runCombat(0, a, b);
  assert(t.s.log.some(l => /Roi Fury : Riba .* subit aussi le dégât/.test(l.text)), `${id} : Roi Fury`);
  if (id === 'MEGA_MANDALE') {
    assert(riba.faceDown, 'Méga mandale : second Perso retourné');
    assert.equal(res.filter(c => c.zone === 'groupe').length, 2, 'Méga mandale : deux cartes de la Réserve sous le Groupe');
  } else {
    assert.equal(riba.zone, 'reserve', 'Mandale titanesque : second Perso dans la Réserve');
    assert.equal(t.p(1).controlMod - ctrl, -4, 'Mandale titanesque : −4 de Contrôle');
  }
}

// Roi Fury, règle 17 : « Si l'un des dégâts est contré, l'autre ne l'est pas. » Mandale titanesque contrée sur le
// combattant (Riba s'exile) : le second Perso la subit quand même ; contrée sur le second, le combattant la subit
for (const counterFirst of [true, false]) {
  let counters = 0;
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') { game.side(0).roiFury = true; return req.options.find(o => o.card?.id === 'MANDALE_TITAN')?.id ?? 'pass'; }
    if (req.kind === 'damage') return req.options.find(o => o.dmgId === 'MANDALE_TITAN')?.id ?? 'none';
    if (req.kind === 'roiFury') return req.options.find(o => o.card?.id === 'FANBOY').id;
    if (req.kind === 'counter') {
      counters++;
      const riba = req.options.find(o => o.label.startsWith('Riba'));
      return riba && counters === (counterFirst ? 1 : 2) ? riba.id : 'no';
    }
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  let uid = 1100;
  const put = (pid, zone, id) => { const c = { uid: uid++, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) { t.p(pid).hand = []; t.p(pid).reserve = []; }
  put(0, 'hand', 'MANDALE_TITAN');
  const a = put(0, 'arena', 'ROI_FURY'), b = put(1, 'arena', 'HIKARI1'), fb = put(1, 'arena', 'FANBOY'), riba = put(1, 'arena', 'RIBA');
  await t.runCombat(0, a, b);
  assert.equal(riba.zone, 'exil', `Riba contre un des deux dégâts (${counterFirst ? 'le premier' : 'le second'})`);
  assert.equal(b.zone, counterFirst ? 'arena' : 'reserve', 'combattant');
  assert.equal(fb.zone, counterFirst ? 'reserve' : 'arena', 'second Perso de Roi Fury');
}

// Pose des Kicks : une fenêtre s'ouvre aux deux joueurs après chaque Kick posé et chaque passe, même à celui qui n'a plus
// de Kick à poser ; après le dernier tour de pose, seule reste « Avant le Dénouement ». Les rapports d'avant
// (kickWindows: false) n'en ont qu'une.
for (const kickWindows of [true, false]) {
  const seen = [];
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') return (pid === 0 && req.options.find(o => o.card?.id === 'PUNCH')?.id) || 'pass';
    if (req.kind === 'window:combat' && pid === 1) seen.push(req.title.split(' :')[0]);
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0, kickWindows });
  let uid = 1200;
  const put = (pid, zone, id) => { const c = { uid: uid++, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) t.p(pid).hand = [];
  put(0, 'hand', 'PUNCH'); put(0, 'hand', 'PUNCH');
  const a = put(0, 'arena', 'ROI_FURY'), b = put(1, 'arena', 'HIKARI1');
  put(1, 'arena', 'TERRENCE1');
  await t.runCombat(0, a, b);
  // A : Kick, (B passe), Kick, passe, passe (dernier tour) ; B : sa seule passe
  assert.deepEqual(seen, kickWindows ? ['Après le Kick', 'Après la passe', 'Après le Kick', 'Après la passe', 'Avant le Dénouement'] : ['Avant le Dénouement'],
    `fenêtres vues par B (kickWindows ${kickWindows})`);
}

// Je n'ai plus de Kick à poser, mon adversaire en pose 3 à la suite : j'active Hikari (Shooting star) dès son 1er Kick
{
  let at = null;
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') return req.options.find(o => o.card && !o.action)?.id ?? 'pass';
    if (req.kind === 'window:combat' && pid === 1) {
      const h = req.options.find(o => o.card?.id === 'HIKARI1' && !o.blocked);
      if (h) { at = game.ownKicks(0).length; return h.id; }
    }
    return req.options.at(-1).id;
  } };
  t.agents = [ag, ag];
  let uid = 1300;
  const put = (pid, zone, id) => { const c = { uid: uid++, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) t.p(pid).hand = [];
  put(1, 'hand', 'PREMIERE_FLAMME');
  for (let i = 0; i < 3; i++) put(0, 'hand', 'PUNCH');
  const hikari = put(1, 'arena', 'HIKARI1'), roi = put(0, 'arena', 'ROI_FURY');
  await t.runCombat(1, hikari, roi); // B attaque : il pose son seul Kick (★), puis A pose ses 3 Kicks à la suite
  assert.equal(t.s.log.filter(l => /^A pose Punch/.test(l.text)).length, 3, 'A pose ses 3 Kicks');
  assert.equal(at, 1, 'Hikari activée après le 1er Kick adverse');
}

// Debordman sous un Fan Boy adverse : il ne peut pas contrer le dégât en s'exilant (capacité qui l'exile)
for (const watched of [false, true]) {
  const ag = { ask: async (game, pid, req) => {
    if (req.kind === 'kickTurn') return (pid === 0 && req.options.find(o => o.card?.id === 'MANDALE_TITAN')?.id) || 'pass';
    if (req.kind === 'damage') return req.options.find(o => o.dmgId === 'MANDALE_TITAN')?.id ?? 'none';
    if (req.kind === 'counter') return 'no';
    return req.options.at(-1).id;
  } };
  const t = new Game({ decks, names: ['A', 'B'], agents: [ag, ag], seed: 1, first: 0 });
  let uid = 1400;
  const put = (pid, zone, id) => { const c = { uid: uid++, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  t.s.night = 6;
  for (const pid of [0, 1]) { t.p(pid).hand = []; t.p(pid).reserve = []; }
  put(0, 'hand', 'MANDALE_TITAN');
  const roi = put(0, 'arena', 'ROI_FURY'), fb = put(0, 'arena', 'FANBOY'), deb = put(1, 'arena', 'DEBORDMAN');
  if (watched) fb.tmp.fanboyWatch = [deb.uid];
  await t.runCombat(0, roi, deb);
  assert.equal(deb.zone, watched ? 'reserve' : 'exil', watched ? 'sous Fan Boy : Debordman subit le dégât' : 'sans Fan Boy : Debordman s’exile à la place');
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

// Fukmi : retire à la carte ciblée les marqueurs obtenus grâce aux capacités adverses, posés ou continus ([+X] du
// texte du Kick comme d'autres cartes : Étalé, Maniac 50 %), pour le reste du combat, même si X ou la condition
// change ; une source apparue ensuite donne son marqueur. Les marqueurs du joueur de Fukmi restent.
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid) => ({ uid, id, owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {} });
  const [prev, fukmi, maniac] = [card(0, 'PREVICE', 900), card(0, 'FUKMI', 901), card(1, 'MANIAC4', 902)];
  t.p(0).arena.push(prev, fukmi); t.p(1).arena.push(maniac);
  const kick = (pid, id, uid) => ({ uid, id, owner: pid, zone: 'kicks', faceDown: false, markers: [], tmp: {}, base: CARDS[id].force, rang: CARDS[id].rang,
    activated: true, countered: false, silenced: false, piege: 0, cap: null, shielded: false });
  const theirs = [kick(1, 'LIBERER', 910), kick(1, 'ETALE', 911), kick(1, 'ETALE', 912)], etale = theirs[2];
  etale.markers.push({ v: -1, src: 0 }); // posé par le joueur de Fukmi : il reste
  const side = (pid, f, kicks, effects = []) => ({ pid, fighter: f.uid, max: 4, turns: kicks.length, realPosed: kicks.length, comboActive: false,
    comboBlocked: false, comboOverride: null, comboExtra: 0, comboZero: false, puissanceMod: 0, effects, extraKw: null, hidden: null, kicks });
  t.s.combat = { attacker: 0, sides: { 0: side(0, prev, [kick(0, 'BLOCAGE', 920)]), 1: side(1, maniac, theirs, [{ kws: ['BRUTAL'], v: 2, label: 'Maniac 50 %' }]) },
    restrict: {}, usedCombat: new Set() };
  t.s.combat.sides[1].comboActive = true; // le Combo de Maniac s'est déjà activé
  t.agents[0] = { ask: async (g, pid, req) => req.options.find(o => o.card === etale)?.id ?? req.options.at(-1).id };
  t.agents[1] = { ask: async (g, pid, req) => req.options.at(-1).id };
  assert.equal(t.kickForce(etale), 2 + 3 + 2 - 1, 'Étalé : +3 de son texte, +2 de Maniac, −1 posé par A');
  assert.equal(PERSO_ACTIONS.FUKMI.blocked(t, 0), null, 'des marqueurs continus adverses suffisent');
  await PERSO_ACTIONS.FUKMI.run(t, 0, fukmi);
  assert.equal(t.kickForce(etale), 2 - 1, 'les marqueurs adverses sont retirés, celui de A reste');
  assert.equal(t.kickForce(theirs[0]), 2 + 3, 'les autres Kicks gardent les leurs');
  t.log('B pose un Kick.');
  assert.equal(t.kickForce(etale), 2 - 1, 'ils ne reviennent pas au recalcul suivant');
  t.s.combat.sides[1].realPosed = 2;
  assert.equal(t.kickForce(etale), 2 - 1, 'même si X change, le [+X] a sauté');
  t.s.combat.sides[1].effects.push({ rang: 'M', v: 1, label: 'Le numéro 2' });
  assert.equal(t.kickForce(etale), 2 - 1 + 1, 'un marqueur obtenu après Fukmi s\'applique');
  t.s.combat.sides[1].effects.pop();
  // Vu de B, l'adverse est A : le −1 posé sur Étalé et le +X continu de Blocage, pas les marqueurs de B
  assert.deepEqual([...t.s.combat.sides[0].kicks, ...theirs].map(k => stripGain(t, 1, k)), [2, 0, 0, 1]); // Blocage : +X, X = 2 Kicks de B
}

// « Pendant le Crépuscule de votre choix » (Violetta, Tempo, Austin…) : aussi pendant le Crépuscule adverse ;
// « Pendant votre Crépuscule » (Jerzey) : seulement pendant le sien. Debordman fait refaire Entrer / Soutenir tout de suite
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid, zone = 'arena') => ({ uid, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} });
  t.p(1).arena.push(card(1, 'VIOLETTA', 930), card(1, 'JERZEY1', 931), card(1, 'DEBORDMAN', 932));
  t.p(0).reserve.push(card(0, 'LOCKI', 933, 'reserve'));
  const ids = () => actionsFor(t, 1, 'crepuscule').filter(a => a.card).map(a => a.card.id).sort();
  t.s.active = 1;
  assert.deepEqual(ids(), ['DEBORDMAN', 'JERZEY1', 'VIOLETTA']);
  t.s.active = 0;
  assert.deepEqual(ids(), ['DEBORDMAN', 'VIOLETTA'], 'pendant le Crépuscule de A');
  t.p(1).reserve.push(card(1, 'LOCKI', 934, 'reserve'));
  t.s.night = 2;
  t.agents[1] = { ask: async (g, pid, req) => req.kind === 'enter' ? [934] : req.options.find(o => o.id === 'enter')?.id ?? req.options.at(-1).id };
  t.agents[0] = { ask: async (g, pid, req) => req.options.at(-1).id };
  await PERSO_ACTIONS.DEBORDMAN.run(t, 1, t.p(1).arena.find(c => c.id === 'DEBORDMAN'));
  assert.ok(t.p(1).arena.some(c => c.uid === 934), 'Locki de B entre pendant le Crépuscule de A');
  assert.ok(!t.p(1).arena.some(c => c.id === 'DEBORDMAN'), 'Debordman est exilé');
}

// R64: Plaines, ability 3 with an empty Groupe is an « impossible » option a player may still choose: no effect, no crash
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  t.p(0).groupe = [];
  await LIEU_ACTIONS.PLAINES[2].run(t, 0);
}

// Malice du corbeau : « Aura entre 2 et celle du combattant adverse » se lit dans les deux sens (face à Neil, Aura 1 : de 1 à 2)
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid) => { const c = { uid, id, owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {} }; t.p(pid).arena.push(c); return c; };
  const [dolche, sonic] = [card(0, 'DOLCHE', 940), card(0, 'SONIC1', 941)];
  card(0, 'SACHA', 942);
  const neil = card(1, 'NEIL1', 943);
  const side = (pid, f) => ({ pid, fighter: f.uid, kicks: [], max: 2, turns: 0, realPosed: 0, effects: [] });
  t.s.combat = { attacker: 0, sides: { 0: side(0, dolche), 1: side(1, neil) }, restrict: {}, usedCombat: new Set(), stage: 'Début du combat' };
  assert.equal(SUPPORT_ACTIONS.MALICE.blocked(t, 0), null, 'Sonic (Aura 1) est éligible face à une Aura 1');
  sonic.tmp.auraZero = true;
  assert.ok(SUPPORT_ACTIONS.MALICE.blocked(t, 0), 'Sacha (Aura 3) ne l’est pas face à une Aura 1');
}

// Fan Boy : le verrou tient tant que ce Fan Boy est visible, jusqu'au prochain Crépuscule de son joueur (il faut alors le relancer) :
// la cible reste verrouillée pendant le Crépuscule adverse qui précède
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid) => { const c = { uid, id, owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {} }; t.p(pid).arena.push(c); return c; };
  const [fb, locki] = [card(0, 'FANBOY', 950), card(1, 'LOCKI', 951)];
  const ag = { ask: async (g, pid, req) => (req.kind === 'target' ? locki.uid : req.options.at(-1).id) };
  t.agents = [ag, ag];
  await PERSO_ACTIONS.FANBOY.run(t, 0, fb);
  assert.ok(t.fanboyLocked(locki), 'Locki est surveillé');
  fb.faceDown = true;
  assert.ok(!t.fanboyLocked(locki), 'Fan Boy face cachée : pas de verrou');
  fb.faceDown = false;
  assert.ok(t.fanboyLocked(locki), 'Fan Boy de nouveau visible, même nuit : verrou');
  await t.endOfNight();
  assert.ok(t.fanboyLocked(locki), 'fin de la nuit : le verrou tient encore');
  t.s.night = 2;
  await t.crepuscule(1);
  assert.ok(t.fanboyLocked(locki), 'Crépuscule adverse joué avant : toujours surveillé');
  await t.crepuscule(0);
  assert.ok(!t.fanboyLocked(locki), 'prochain Crépuscule de Fan Boy : le verrou tombe');
  await PERSO_ACTIONS.FANBOY.run(t, 0, fb);
  assert.ok(t.fanboyLocked(locki), 'relancé au Crépuscule suivant : de nouveau surveillé');
  t.put(fb, 'groupe');
  t.put(fb, 'arena');
  assert.ok(!t.fanboyLocked(locki), 'Fan Boy revenu dans l’Arène : l’ancien verrou ne revient pas');
}

// Fan Boy cible aussi un Perso de la Réserve ; ce Perso peut toujours entrer dans l'Arène, et le verrou le suit
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid, zone) => { const c = { uid, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  const [fb, sacha] = [card(0, 'FANBOY', 970, 'arena'), card(1, 'SACHA', 971, 'reserve')];
  card(1, 'LOCKI', 972, 'arena');
  let offered = [];
  const ag = { ask: async (g, pid, req) => { if (req.kind === 'target') { offered = req.options.map(o => o.card?.uid); return sacha.uid; } return req.options.at(-1).id; } };
  t.agents = [ag, ag];
  assert.equal(PERSO_ACTIONS.FANBOY.blocked(t, 0), null, 'un Perso adverse dans la Réserve suffit');
  await PERSO_ACTIONS.FANBOY.run(t, 0, fb);
  assert.ok(offered.includes(sacha.uid), 'Sacha (Réserve) est proposé');
  assert.ok(t.fanboyLocked(sacha), 'Sacha est surveillé dans la Réserve');
  t.s.night = 3;
  await t.enterArena(1, [sacha]);
  assert.equal(sacha.zone, 'arena', 'il entre quand même dans l’Arène');
  assert.ok(t.fanboyLocked(sacha), 'le verrou le suit dans l’Arène');
  t.toReserve(sacha, 0);
  assert.ok(t.fanboyLocked(sacha), 'et de nouveau dans la Réserve');
  await t.endOfNight();
  assert.ok(t.fanboyLocked(sacha), 'fin de la nuit : le verrou tient jusqu’au prochain Crépuscule de Fan Boy');
}

// Fan Boy redirigé par Huam sur un Perso de son propre camp : le verrou tient aussi
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid) => { const c = { uid, id, owner: pid, zone: 'arena', faceDown: false, markers: [], tmp: {} }; t.p(pid).arena.push(c); return c; };
  const [fb, pauly] = [card(1, 'FANBOY', 975), card(1, 'PAULY', 976)];
  fb.tmp.fanboyWatch = [pauly.uid];
  assert.ok(t.fanboyLocked(pauly), 'Pauly, surveillé par le Fan Boy de son camp');
}

// L'art de la destruction : un Perso remplacé par un autre du même nom (R40) ne quitte pas vraiment l'Arène
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid, zone) => { const c = { uid, id, owner: pid, zone, faceDown: false, markers: [], tmp: {}, ...(zone === 'supports' ? { slot: 0 } : {}) }; t.p(pid)[zone].push(c); return c; };
  t.p(0).teams.add('ATTILA BAND');
  card(0, 'ART_DESTRUCTION', 980, 'supports');
  const [dj2, dj3] = [card(0, 'DJKILLA2', 981, 'arena'), card(0, 'DJKILLA3', 982, 'reserve')];
  card(1, 'LOCKI', 983, 'arena');
  const ag = { ask: async (g, pid, req) => (req.kind === 'keepSameName' ? dj3.uid : req.options[0].id) };
  t.agents = [ag, ag];
  assert.ok(t.hasKw(dj2, 'ATTILA BAND'));
  await t.enterArena(0, [dj3]);
  assert.equal(dj2.zone, 'reserve');
  const art = () => t.s.log.some(l => l.text.includes("L'art de la destruction"));
  assert.ok(!art(), 'remplacé par DJ Killa 3 : pas de déclenchement');
  t.toReserve(dj3, 1);
  await t.flush();
  assert.ok(art(), 'renvoyé par l’adversaire : déclenché');
}

// Règles officielles : un Soutien posé dans l'Arène par un effet de jeu ne s'active pas durant la nuit où il a été posé
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const card = (pid, id, uid, zone) => { const c = { uid, id, owner: pid, zone, faceDown: false, markers: [], tmp: {} }; t.p(pid)[zone].push(c); return c; };
  const [sacha, toro] = [card(0, 'SACHA', 990, 'arena'), card(1, 'TORO', 991, 'arena')];
  const [ang, indo] = [card(0, 'ANGELITO', 992, 'songe'), card(0, 'INDOMPTABLES', 993, 'songe')];
  const side = (pid, f) => ({ pid, fighter: f.uid, kicks: [], max: 3, turns: 0, realPosed: 0, effects: [] });
  const fight = () => { t.s.combat = { attacker: 1, sides: { 0: side(0, sacha), 1: side(1, toro) }, restrict: {}, usedCombat: new Set() }; };
  fight();
  await t.poseSupport(0, ang, { byEffect: true });
  await t.poseSupport(0, indo, { byEffect: true });
  assert.ok(!actionsFor(t, 0, 'combatStart').some(a => a.card === ang), 'Angélito posé par un effet : inactif cette nuit');
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), null, 'déclenchement de fin de combat : inactif aussi');
  await t.endOfNight();
  t.s.night++; // la nuit suivante commence
  fight();
  assert.ok(actionsFor(t, 0, 'combatStart').some(a => a.card === ang), 'nuit suivante : Angélito s’active');
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), indo, 'nuit suivante : Puissance des Indomptables s’active');
}

// Deux Soutiens du même nom ne s'activent pas pendant une même nuit (un même Soutien peut se réactiver si son texte le permet)
for (const id of ['MUR_FORCE', 'BATTE']) {
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const mk = (pid, cid, uid, zone, extra = {}) => { const c = { uid, id: cid, owner: pid, zone, faceDown: false, markers: [], tmp: {}, ...extra }; t.p(pid)[zone].push(c); return c; };
  const [roi, toro] = [mk(0, 'ROI_FURY', 960, 'arena'), mk(1, 'TORO', 961, 'arena')];
  const [s1, s2] = [mk(0, id, 962, 'supports', { slot: 0 }), mk(0, id, 963, 'supports', { slot: 1 })];
  const side = (pid, f) => ({ pid, fighter: f.uid, kicks: [], max: 2, turns: 0, realPosed: 0, effects: [] });
  const fight = () => { t.s.combat = { attacker: 0, sides: { 0: side(0, roi), 1: side(1, toro) }, restrict: {}, usedCombat: new Set(), stage: 'Fin du combat', final: { 0: 10, 1: 5 } }; };
  const ag = { ask: async (g, pid, req) => req.options.at(-1).id };
  t.agents = [ag, ag];
  fight();
  const offered = () => (id === 'MUR_FORCE' ? actionsFor(t, 0, 'finCombat').filter(a => a.card?.id === id) : FX.availableDamages(t, 0).filter(d => d.id === id));
  assert.equal(offered().length, 1, id);
  if (id === 'MUR_FORCE') await offered()[0].run();
  else { t.markSupport(s1); assert.equal(t.readySupport(0, id), s1, 'le Soutien déjà activé reste disponible'); t.discard(s1); }
  assert.equal(offered().length, 0, `second ${id} refusé la même nuit`);
  await t.endOfNight();
  fight();
  assert.equal(offered().length, 1, `nuit suivante : le second ${id} s’active`);
  assert.equal(offered()[0].card, s2);
}

// Soutiens identiques empilés : c'est l'activation qui retient le nom pour la nuit, pas la défausse (Discord, 2026-12-14).
// Défaussé par l'adversaire (Couper court) sans avoir servi, celui du dessous s'active ; activé puis défaussé, il est refusé.
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const mk = (pid, cid, uid, zone, extra = {}) => { const c = { uid, id: cid, owner: pid, zone, faceDown: false, markers: [], tmp: {}, ...extra }; t.p(pid)[zone].push(c); return c; };
  const [roi, toro] = [mk(0, 'ROI_FURY', 1000, 'arena'), mk(1, 'TORO', 1001, 'arena')];
  const [dessous, dessus] = [mk(0, 'MUR_FORCE', 1002, 'supports', { slot: 0 }), mk(0, 'MUR_FORCE', 1003, 'supports', { slot: 0 })];
  const side = (pid, f) => ({ pid, fighter: f.uid, kicks: [], max: 2, turns: 0, realPosed: 0, effects: [] });
  t.s.combat = { attacker: 0, sides: { 0: side(0, roi), 1: side(1, toro) }, restrict: {}, usedCombat: new Set(), stage: 'Fin du combat', final: { 0: 10, 1: 5 } };
  const ag = { ask: async (g, pid, req) => req.options.at(-1).id };
  t.agents = [ag, ag];
  const offered = () => actionsFor(t, 0, 'finCombat').filter(a => a.card?.id === 'MUR_FORCE');
  t.discard(dessus); // Couper court
  assert.deepEqual(offered().map(a => a.card), [dessous], 'Mur de force défaussé sans activation : celui du dessous s’active');
  await offered()[0].run();
  assert.equal(offered().length, 0, 'un seul Mur de force par nuit');

  const [bas, haut] = [mk(0, 'INDOMPTABLES', 1004, 'supports', { slot: 1 }), mk(0, 'INDOMPTABLES', 1005, 'supports', { slot: 1 })];
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), haut);
  t.markSupport(haut); // activée en fin de combat
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), haut, 'la même Puissance des Indomptables peut se réactiver');
  t.discard(haut);
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), null, 'activée puis défaussée : celle du dessous est refusée cette nuit');
  await t.endOfNight();
  assert.equal(t.readySupport(0, 'INDOMPTABLES'), bas, 'nuit suivante : celle du dessous s’active');
}

// Fiesta féline : une fois par phase ; défaussée après avoir pioché, la Fiesta du dessous ne pioche plus cette nuit
{
  const t = new Game({ decks, names: ['A', 'B'], agents: [null, null], seed: 1, first: 0 });
  const mk = uid => { const c = { uid, id: 'FIESTA', owner: 0, zone: 'supports', slot: 0, faceDown: false, markers: [], tmp: {} }; t.p(0).supports.push(c); return c; };
  const [dessous, dessus] = [mk(970), mk(971)];
  const draws = phase => { t.s.phase = phase; const h = t.p(0).hand.length; t.fiestaDraw(0); return t.p(0).hand.length - h; };
  t.s.night = 3;
  assert.equal(draws('Crépuscule — A'), 1, 'la Fiesta du dessus pioche');
  assert.equal(draws('Crépuscule — A'), 0, 'une fois par phase');
  assert.equal(draws('Crépuscule — B'), 1, 'phase suivante : elle pioche encore');
  t.discard(dessus);
  assert.deepEqual(t.visibleSupports(0), [dessous]);
  assert.equal(draws('Baston — A'), 0, 'la Fiesta du dessous ne pioche pas la même nuit');
  await t.endOfNight();
  t.s.night = 4;
  assert.equal(draws('Crépuscule — A'), 1, 'nuit suivante : la Fiesta du dessous pioche');
}

console.log('rules OK', log.map(l => `${l.pid}:${l.z}`).join(' '));
