// Un combattant n'active pas une capacité qui lui fait quitter le combat ; un contre peut être contré (R1).
import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { actionsFor, availableDamages, counterOptions, onTargeted } from '../src/effects.js';
import { randomDeck } from './decks.mjs';
import assert from 'node:assert/strict';

/** Partie dont chaque joueur a ses Persos dans l'Arène ; `answers[pid]` : contre à jouer (id de carte), dans l'ordre. */
function setup(arenas, answers = [[], []], songe = [[], []]) {
  const asked = [];
  class Counter extends Bot {
    async ask(g, pid, req) {
      if (req.kind !== 'counter') return super.ask(g, pid, req);
      asked.push(`${pid}:${req.options.filter(o => o.card).map(o => o.card.id).join('+')}`);
      const want = answers[pid].shift();
      return req.options.find(o => o.card?.id === want)?.id ?? 'no';
    }
  }
  const decks = arenas.map((a, i) => { const d = randomDeck(i + 1, 'FEU'); return { ...d, groupe: a, songe: [...songe[i], ...d.songe] }; });
  const g = new Game({ decks, names: ['A', 'B'], agents: [new Counter(), new Counter()], seed: 1, first: 0 });
  for (const pid of [0, 1]) for (const c of g.p(pid).groupe.slice()) g.put(c, 'arena');
  g.s.night = 6;
  return { g, asked, card: (pid, id) => [...g.p(pid).arena, ...g.p(pid).exil].find(c => c.id === id) };
}
function fight(g, a, b) {
  const side = (pid, f) => ({ pid, fighter: f.uid, kicks: [], max: 2, turns: 0, realPosed: 0, effects: [] });
  g.s.combat = { attacker: 0, sides: { 0: side(0, a), 1: side(1, b) }, restrict: {}, usedCombat: new Set(), stage: 'Pose des Kicks' };
}
const ids = opts => opts.map(o => o.card.id);

// Combattants : aucun contre qui les exilerait ; les mêmes, non combattants, contrent
for (const [id, ev, target] of [['LOCKI', 'capacity'], ['NEIL2', 'combo'], ['RIBA', 'damage'], ['BIBI', 'damage', 'SAVANE2'], ['ALANA_HUAM', 'damage']]) {
  const { g, card } = setup([['FRERES'], [id, 'JERZEY1', ...(target ? [target] : [])]]);
  const me = card(1, id);
  const other = card(1, target ?? 'JERZEY1');
  if (id === 'ALANA_HUAM') g.p(1).teams.add('FANTASY STARS'), other.tmp.nightKw = ['FANTASY STARS'], me.tmp.nightKw = ['FANTASY STARS'];
  fight(g, card(0, 'FRERES'), me);
  assert(!ids(counterOptions(g, 1, { kind: ev, by: 0, label: 'x', target: other })).includes(id), `${id} combattant ne contre pas`);
  g.s.combat.sides[1].fighter = other.uid;
  assert(ids(counterOptions(g, 1, { kind: ev, by: 0, label: 'x', target: other })).includes(id), `${id} non combattant contre`);
}
// Le Locki adverse n'est même pas proposé pendant son combat, et reste dans l'Arène
{
  const { g, asked, card } = setup([['FRERES'], ['LOCKI']], [[], ['LOCKI']]);
  fight(g, card(0, 'FRERES'), card(1, 'LOCKI'));
  let done = false;
  assert.equal(await g.activate(0, card(0, 'FRERES'), 'Étalé', () => { done = true; }), true);
  assert(done); assert.deepEqual(asked, []); assert.equal(card(1, 'LOCKI').zone, 'arena');
}
// Moby Dick combattant ne peut pas s'exiler pour son dégât ; non combattant, si
{
  const { g, card } = setup([['MOBY', 'SAVANE2'], ['LOCKI']]);
  const moby = card(0, 'MOBY'), sav = card(0, 'SAVANE2');
  sav.tmp.nightKw = ['POISSON'];
  fight(g, moby, card(1, 'LOCKI'));
  assert(!availableDamages(g, 0).some(d => d.id === 'MOBY'));
  g.s.combat.sides[0].fighter = sav.uid;
  assert(availableDamages(g, 0).some(d => d.id === 'MOBY'));
}
// Pendant un combat, aucune action d'un combattant ne le fait partir aussitôt
for (const id of ['NEIL1', 'CHARLY1', 'PAULY', 'KAIN0', 'KAIN2', 'ISAAK1', 'FLAM2', 'MANIAC1']) {
  const { g, card } = setup([[id], ['LOCKI']]);
  fight(g, card(0, id), card(1, 'LOCKI'));
  assert(!actionsFor(g, 0, 'combat').some(a => a.card?.id === id), id);
}

// Contre contré : Locki contre Locki → la capacité de départ se résout, les deux coûts sont payés
{
  const { g, asked, card } = setup([['LOCKI', 'JERZEY1'], ['LOCKI']], [['LOCKI'], ['LOCKI']]);
  let done = false;
  assert.equal(await g.activate(0, card(0, 'JERZEY1'), 'Déplacement éclair', () => { done = true; }), true);
  assert(done);
  assert.deepEqual(asked, ['1:LOCKI', '0:LOCKI']);
  assert.equal(card(0, 'LOCKI').zone, 'exil'); assert.equal(card(1, 'LOCKI').zone, 'exil');
}
// Une fois par nuit : sans second Locki disponible, le contre passe
{
  const { g, asked, card } = setup([['LOCKI', 'JERZEY1'], ['LOCKI']], [['LOCKI'], ['LOCKI']]);
  g.markUsed(0, 'Armure de glace');
  assert.equal(await g.activate(0, card(0, 'JERZEY1'), 'Déplacement éclair', () => {}), false);
  assert.deepEqual(asked, ['1:LOCKI']);
}
// Locki contre Neil (le contre de Neil n'est pas un Combo), puis Locki adverse contre ce Locki
for (const replies of [false, true]) {
  const { g, card } = setup([['LOCKI', 'MANIAC4'], ['NEIL2', 'LOCKI']], [['LOCKI'], ['NEIL2', replies ? 'LOCKI' : 'non']]);
  assert.equal(await g.activate(0, card(0, 'MANIAC4'), 'Combo', () => {}, { isCombo: true }), !replies);
}
// Riba contrée : le joueur peut encore tenter un autre contre (Elvis), dont l'effet différé tient au contre réussi
{
  const { g, asked, card } = setup([['LOCKI'], ['RIBA', 'ELVIS', 'SAVANE2']], [['LOCKI'], ['RIBA', 'ELVIS']]);
  const t = card(1, 'SAVANE2');
  t.tmp.nightKw = ['FÉLIN'];
  assert.equal(await g.offerCounter(1, { kind: 'damage', by: 0, label: 'Punch', dmgId: 'PUNCH', target: t }), true);
  assert.deepEqual(asked, ['1:RIBA+ELVIS', '0:LOCKI', '1:ELVIS']);
  assert.equal(card(1, 'ELVIS').tmp.elvisDue, true);
}
{
  const { g, card } = setup([['LOCKI'], ['ELVIS', 'SAVANE2']], [['LOCKI'], ['ELVIS']]);
  const t = card(1, 'SAVANE2');
  t.tmp.nightKw = ['FÉLIN'];
  assert.equal(await g.offerCounter(1, { kind: 'damage', by: 0, label: 'Punch', dmgId: 'PUNCH', target: t }), false);
  assert(!card(1, 'ELVIS').tmp.elvisDue, 'contré : Elvis n’a pas contré le dégât, rien à payer');
}
// Debordman : son contre du dégât est contrable ; contré, il reste et subit le dégât
for (const counter of [false, true]) {
  const { g, asked, card } = setup([['LOCKI', 'FRERES'], ['DEBORDMAN']], [[counter ? 'LOCKI' : 'non'], []]);
  const deb = card(1, 'DEBORDMAN');
  fight(g, card(0, 'FRERES'), deb);
  const punch = g.p(0).songe[0];
  Object.assign(punch, { id: 'PUNCH', zone: 'kicks', base: 2, rang: 'B', markers: [] });
  g.side(0).kicks.push(punch);
  await g.damageStep(0, false);
  assert.deepEqual(asked, ['0:LOCKI']);
  assert.equal(deb.zone, counter ? 'groupe' : 'exil');
  assert.equal(g.usedTonight(1, 'Vous êtes pas prêts !'), true);
}
// Debordman : les Kicks contrent d'abord ; Sauvé de justesse joué, Debordman reste (face cachée) et ne s'exile pas
for (const sauve of [false, true]) {
  const { g, asked, card } = setup([['FRERES'], ['DEBORDMAN', 'JERZEY1']], [[], [sauve ? 'SAUVE' : 'non']]);
  const deb = card(1, 'DEBORDMAN');
  fight(g, card(0, 'FRERES'), deb);
  const punch = g.p(0).songe[0], sv = g.p(1).songe[0];
  Object.assign(punch, { id: 'PUNCH', zone: 'kicks', base: 2, rang: 'B', markers: [] });
  Object.assign(sv, { id: 'SAUVE', zone: 'kicks', base: 0, rang: '★', markers: [], armed: true });
  g.side(0).kicks.push(punch);
  g.side(1).kicks.push(sv);
  await g.damageStep(0, false);
  assert.equal(asked[0], '1:SAUVE');
  assert.equal(deb.zone, sauve ? 'arena' : 'exil');
  assert.equal(deb.faceDown, sauve);
  assert.equal(g.usedTonight(1, 'Vous êtes pas prêts !'), !sauve);
}
// Huam : sa redirection est contrable ; contrée, la cible reste la même
for (const counter of [false, true]) {
  const { g, asked, card } = setup([['LOCKI'], ['HUAM', 'JERZEY1']], [[counter ? 'LOCKI' : 'non'], []]);
  const [huam, jerzey] = [card(1, 'HUAM'), card(1, 'JERZEY1')];
  const ask = g.agents[1].ask.bind(g.agents[1]);
  g.agents[1].ask = (g2, pid, req) => (req.kind === 'huam' ? jerzey.uid : ask(g2, pid, req));
  const events = [];
  g.onEvent = (type, d) => type === 'redirect' && events.push(d);
  assert.equal(await onTargeted(g, 0, huam, [huam, jerzey]), counter ? huam : jerzey);
  // L'interface n'annonce la redirection que si elle a lieu
  assert.deepEqual(events, counter ? [] : [{ pid: 1, from: g.label(huam), to: g.label(jerzey) }]);
  assert.deepEqual(asked, ['0:LOCKI']);
}
// Le bot évalue un contre de contre à la valeur de ce qu'il sauve
{
  const { g, card } = setup([['LOCKI'], ['LOCKI']]);
  const bot = new Bot();
  const ev = source => ({ kind: 'capacity', by: 1, label: 'Locki', source: card(1, 'LOCKI'), counters: { kind: 'capacity', by: 0, label: 'x', source } });
  const ask = source => bot.counter(g, 0, { options: [{ id: 7, card: card(0, 'LOCKI'), ev: ev(source) }, { id: 'no' }] });
  assert.equal(ask({ id: 'ETALE' }), 7);
  assert.equal(ask({ id: 'JERZEY1' }), 'no');
}
// Tempo Temperus (texte officiel) : il cible un Perso de l'Arène, le sien ou un adverse
{
  const { g, asked, card } = setup([['FRERES', 'JERZEY1'], ['LOCKI', 'SONIC1']], [[], []], [['TEMPO'], []]);
  const tempo = g.p(0).songe.find(c => c.id === 'TEMPO'), locki = card(1, 'LOCKI'), sonic = card(1, 'SONIC1');
  g.put(tempo, 'supports');
  sonic.tmp.inciblable = true;
  g.s.active = 0;
  const act = actionsFor(g, 0, 'crepuscule').find(a => a.card === tempo);
  // Locki adverse proposé, pas Sonic (inciblable)
  const ask = g.agents[0].ask.bind(g.agents[0]);
  let offered;
  g.agents[0].ask = (g2, pid, req) => (req.kind === 'protect' ? (offered = req.options.filter(o => o.card).map(o => o.card.id), locki.uid) : ask(g2, pid, req));
  await act.run();
  assert.deepEqual(offered, ['FRERES', 'JERZEY1', 'LOCKI']);
  // Locki pouvait contrer Tempo lui-même ; il l'a laissé passer
  assert.equal(locki.tmp.protected, 0);
  assert.deepEqual(asked, ['1:LOCKI']);
}
{
  // Locki sous le Tempo adverse ne peut plus s'exiler pour contrer ; sous son propre Tempo, si
  const { g, card } = setup([['FRERES'], ['LOCKI', 'JERZEY1']]);
  const locki = card(1, 'LOCKI'), ev = { kind: 'capacity', by: 0, label: 'x' };
  locki.tmp.protected = 0;
  assert(!ids(counterOptions(g, 1, ev)).includes('LOCKI'));
  locki.tmp.protected = 1;
  assert(ids(counterOptions(g, 1, ev)).includes('LOCKI'));
  // Le Tempo adverse n'empêche que ses propres effets : un effet de celui qui l'a posé l'exile encore
  locki.tmp.protected = 0;
  assert.equal(g.exile(locki, 0), true);
}
{
  // Sous le Tempo adverse : plus de capacité qui exile ou renvoie son Perso, mais celles qui le retournent restent
  const { g, card } = setup([['NEIL1', 'CHARLY1', 'KAIN2', 'FRERES'], ['LOCKI']]);
  fight(g, card(0, 'FRERES'), card(1, 'LOCKI'));
  g.ownKicks(0).push(...g.p(0).songe.filter(c => g.def(c).type === 'K' && g.def(c).rang === 'B').slice(0, 1));
  const offered = () => actionsFor(g, 0, 'combat').map(a => a.card?.id);
  for (const id of ['NEIL1', 'CHARLY1', 'KAIN2']) card(0, id).tmp.protected = 1;
  const locked = offered();
  for (const id of ['NEIL1', 'CHARLY1', 'KAIN2']) card(0, id).tmp.protected = 0;
  const own = offered();
  assert(!locked.includes('NEIL1') && !locked.includes('KAIN2'), locked.join());
  assert(locked.includes('CHARLY1') && own.includes('CHARLY1'), locked.join());
  assert(own.includes('NEIL1'), own.join());
}
console.log('contres OK');
