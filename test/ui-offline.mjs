// node test/ui-offline.mjs  (rebâtir le site avant : node build.mjs)
// Le vrai site sans serveur de jeu (fichier statique) : partie contre le bot, section PvP absente.
import { JSDOM, VirtualConsole } from 'jsdom';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
const P = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { J1 } = await import(`${P}/test/decks.mjs`);
const page = readFileSync(`${P}/dist/index.html`, 'utf8');
// Serveur statique : seulement la page, 404 ailleurs (comme l'artifact, sans /auth)
const srv = http.createServer((q, r) => { if (q.url === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(page); } else { r.writeHead(404, { 'Content-Type': 'text/html' }); r.end('<h1>404</h1>'); } });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000, what = '') => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`attente dépassée : ${what}`); await sleep(20); } };
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
const ctx2d = new Proxy({}, { get: (t, k) => (k === 'canvas' ? { width: 1, height: 1 } : () => ({ addColorStop() {} })), set: () => true });
for (const wide of [true, false]) {
  const dom = new JSDOM(page.replace('<script type="module">', '<script>"use strict";'), {
    url, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.localStorage.setItem('dojo-decks', JSON.stringify([{ ...J1, id: 'j1', updatedAt: 1 }]));
      w.localStorage.setItem('dojo-prefs', JSON.stringify({ speed: 'rapide', reveal: true }));
      w.HTMLCanvasElement.prototype.getContext = () => ctx2d;
      w.matchMedia = q => ({ matches: q.includes('min-width: 1100px') ? wide : false, addEventListener() {}, removeEventListener() {}, addListener() {} });
      Object.defineProperty(w, 'crypto', { value: webcrypto });
      w.fetch = (u, o) => fetch(new URL(u, url), o);
    },
  });
  const w = dom.window;
  await until(() => w.__dojo, 5000, 'ui');
  await sleep(500);
  assert.ok(!w.document.querySelector('.match.pvp'), 'section PvP affichée sans serveur');
  w.document.querySelector('[data-act=start]').click();
  const t0 = Date.now();
  let n = 0, picks = 0, forced = false;
  while (!w.__dojo.game?.s.over) {
    const ui = w.__dojo, p = ui.pending;
    if (n >= 6 && !forced && ui.pending) {
      // Question type Huam : 8 cartes, toutes dans l'Arène, donc non listées → la question dit où toucher
      forced = true;
      const g = ui.game, saved = { pending: ui.pending, arena: g.p(1).arena };
      const mk = (pid, zone, i) => ({ uid: 9000 + pid * 100 + i, id: 'RIBA', owner: pid, zone, faceDown: false, markers: [], tmp: {} });
      g.p(1).arena = Array.from({ length: 8 }, (_, i) => mk(1, 'arena', i));
      ui.pending = { req: { kind: 'target', title: 'Huam : rediriger ?', min: 1, max: 1, options: [...g.p(1).arena.map(c => ({ id: c.uid, label: 'x', card: c })), { id: 'none', label: 'Aucune' }] }, selected: new Set() };
      ui.render();
      assert.ok(!w.document.querySelector('#prompt .card[data-act=opt]'), 'cartes listées dans la question');
      assert.equal(w.document.querySelector('#prompt .hint.pick')?.textContent, "👆 Touchez une des cartes en surbrillance dans l'Arène (8 possibles).", 'indication où toucher');
      assert.equal(ui.pickWhere([{ card: mk(1, 'arena', 0) }, { card: mk(0, 'supports', 1) }, { card: mk(0, 'hand', 2) }]),
        "👆 Touchez une des cartes en surbrillance dans l'Arène, les Soutiens ou votre Main (3 possibles).");
      ui.pending = saved.pending; g.p(1).arena = saved.arena;
      ui.render();
    }
    if (p) {
      const req = p.req;
      // Une carte à choisir est toujours visible dans la question, ou la question dit où la toucher
      if (req.kind !== 'kickTurn' && req.options.some(o => o.card && !o.action && o.lieuIndex == null && (o.pick ?? o.id === o.card.uid))) {
        ui.render();
        const pr = w.document.querySelector('#prompt');
        if (!pr.querySelector('.card[data-act=opt]')) { assert.ok(pr.querySelector('.hint.pick'), `où toucher la carte (${req.kind})`); picks++; }
      }
      if (req.max > 1 || req.min === 0) ui.answer(req.options.filter(o => o.card).slice(0, req.min).map(o => o.id));
      else { const ok = req.options.filter(o => !o.blocked); ui.chooseOption((ok.length ? ok : req.options)[0].id); }
      n++;
    }
    if (n === 5) { ui.giveAdvice(); assert.ok(ui.advice || !ui.pending, 'conseil hors ligne'); }
    if (Date.now() - t0 > 180000) throw new Error('partie trop longue');
    await sleep(10);
  }
  assert.ok(forced, 'question type Huam vérifiée');
  await until(() => w.document.querySelector('.end h2'), 5000, 'écran de fin');
  w.document.querySelector('.end [data-act=full-log]').click();
  assert.equal(w.document.querySelector('#modal .log.full').children.length, w.__dojo.game.s.log.length, 'journal complet');
  w.document.querySelector('.end [data-act=report]')?.click();
  assert.ok(JSON.parse(w.document.querySelector('#modal #export-text')?.value ?? 'null'), 'rapport depuis l\'écran de fin');
  console.log(`${wide ? 'Grand écran' : 'Petit écran'} : ${n} décisions, « ${w.document.querySelector('.end h2').textContent} », Rapport : ${!!w.document.querySelector('[data-act=report]')}, ${picks} question(s) à toucher sur le plateau`);
  await sleep(50); // laisser passer le rendu différé avant de fermer la fenêtre
  dom.window.close();
}
assert.deepEqual(errors, []);
console.log('OK hors ligne : aucune erreur JavaScript, pas de section PvP');
srv.close();
process.exit(0);
