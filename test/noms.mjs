// R40 : deux Persos qui partagent un nom ne sont jamais ensemble, visibles, dans l'Arène ; R67 annulée.
import { Game } from '../src/engine.js';
import { Bot } from '../src/bot.js';
import { CARDS, sharesName, validateDeck } from '../src/data.js';
import { parseDecks, formatDeck } from '../src/deckio.js';
import { randomDeck, J1 } from './decks.mjs';
import assert from 'node:assert/strict';

/** Partie à la mise en place, dont l'agent 0 garde toujours le Perso `keep` en cas de nom en double. */
function setup(groupe, keep) {
  const asked = [];
  class Keeper extends Bot {
    async ask(g, pid, req) {
      if (req.kind !== 'keepSameName') return super.ask(g, pid, req);
      asked.push(req.options.map(o => o.card.id).sort());
      const o = req.options.find(x => x.card.id === keep) ?? req.options[0];
      return req.multi || req.max > 1 ? [o.id] : o.id;
    }
  }
  const g = new Game({ decks: [{ ...randomDeck(1, 'FEU'), groupe }, randomDeck(2, 'GLACE')], names: ['A', 'B'], agents: [new Keeper(), new Bot()], seed: 1, first: 0 });
  const cards = g.p(0).groupe.slice();
  for (const c of cards) g.put(c, 'reserve');
  g.s.night = 3;
  return { g, asked, card: id => cards.filter(c => c.id === id) };
}
const arena = g => g.visibleArena(0).map(c => c.id).sort();
const conflict = g => g.visibleArena(0).some((a, i, l) => l.some((b, j) => i < j && sharesName(g.def(a), g.def(b))));

// Deux exemplaires du même Perso : un seul reste
{
  const { g, asked, card } = setup(['HUAM', 'HUAM'], 'HUAM');
  const [a, b] = card('HUAM');
  await g.enterArena(0, [a]);
  await g.enterArena(0, [b]);
  assert.deepEqual(arena(g), ['HUAM']);
  assert.equal(asked.length, 1);
}
// Garder Alana renvoie « Alana & Huam », pas Huam ; garder « Alana & Huam » renvoie les deux
for (const [keep, left] of [['ALANA1', ['ALANA1', 'HUAM']], ['ALANA_HUAM', ['ALANA_HUAM']]]) {
  const { g, card } = setup(['ALANA1', 'HUAM', 'ALANA_HUAM'], keep);
  await g.enterArena(0, [...card('ALANA1'), ...card('HUAM')]);
  await g.enterArena(0, card('ALANA_HUAM'));
  assert.deepEqual(arena(g), left, `garder ${keep}`);
}
// Un Perso face cachée n'a pas de nom ; retourné au Crépuscule, il n'en reste qu'un
{
  const { g, asked, card } = setup(['HUAM', 'HUAM'], 'HUAM');
  const [a, b] = card('HUAM');
  await g.enterArena(0, [a]);
  a.faceDown = true;
  await g.enterArena(0, [b]);
  assert.equal(asked.length, 0);
  let seen = 0;
  const choose = g.agents[0].ask.bind(g.agents[0]);
  g.agents[0].ask = async (...args) => { if (args[2].kind !== 'keepSameName') { seen++; assert(!conflict(g)); } return choose(...args); };
  await g.crepuscule(0);
  assert.equal(asked.length >= 1, true, 'le propriétaire choisit');
  assert(seen > 0 && !conflict(g));
}
// Import : quatre exemplaires passent, cinq non (les Auras restent limitées à 20)
{
  const low = Object.values(CARDS).filter(c => c.type === 'P').sort((a, b) => a.aura - b.aura)[0];
  const deck = n => ({ ...J1, groupe: Array(n).fill(low.id) });
  for (const [n, ok] of [[4, true], [5, false]]) {
    const { decks } = parseDecks(formatDeck(deck(n)), 'import');
    assert.equal(decks[0].groupe.length, n);
    assert.equal(validateDeck(decks[0]).ok, ok, `${n} exemplaires`);
  }
}
console.log('noms OK');
