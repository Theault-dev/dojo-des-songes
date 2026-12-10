// Analyse d'une partie en ligne : à chaque décision importante d'un joueur, la recherche de l'Expert, menée depuis
// sa place (sans la Main adverse ni la decklist), compare son choix au meilleur. Seuls les écarts stables d'une
// graine à l'autre sont gardés.
//   node tools/analyse-partie.mjs <partie.json> [--joueur 0|1|nom] [--noms "J1,J2"] [--sims 3000] [--graines 3]
//     [--seuil 5] [--workers N] [--commit <sha> | --src <dossier src>]
// partie.json : colonne `replay` de la table `games` ({ config, answers }). Le joueur 0 a créé le salon.
// --commit : moteur d'une autre version (celle déployée le jour de la partie), dans un worktree temporaire.
// Les chances sont celles qu'estime l'Expert : un repère, pas une vérité.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function load(src) {
  const f = n => pathToFileURL(path.join(src, n)).href;
  const [{ Game }, { Bot }, expert] = await Promise.all([import(f('engine.js')), import(f('bot.js')), import(f('expert.js'))]);
  return { Game, Bot, ...expert };
}

/** Rejoue la partie : journal, décisions du joueur `pid` que l'Expert sait chercher, et fidélité du rejeu. */
async function survey(src, rep, pid, names) {
  const { Game, Bot, searchable, searchTier } = await load(src);
  const decs = [];
  let i = 0, bad = null;
  const agent = { ask: async (g, who, req) => {
    if (i >= rep.answers.length) throw new Error('réponses épuisées : la partie ne se rejoue pas avec ce moteur (essayez --commit)');
    const idx = i, ans = rep.answers[i++];
    const ids = new Set(req.options.map(o => String(o.id)));
    if (![].concat(ans).every(x => ids.has(String(x)))) bad ??= idx;
    if (who === pid) {
      const bot = new Bot(), heur = await bot.ask(g, who, req);
      const { r, answer } = searchable(bot, g, who, req, heur);
      if (searchTier(r) && r.options.length > 1) {
        const key = a => JSON.stringify([].concat(a).map(String).sort());
        const mine = r.options.find(o => key(answer(o.id)) === key(ans))?.id ?? null;
        decs.push({ idx, night: g.s.night, phase: g.s.phase, kind: req.kind, title: req.title, mine, logAt: g.s.log.length,
          options: r.options.map(o => ({ id: String(o.id), label: o.label })) });
      }
    }
    return ans;
  } };
  const g = new Game({ ...rep.config, names, agents: [agent, agent] });
  try { await g.run(); } catch (e) {
    if (/réponses épuisées/.test(e.message)) throw e;
    throw new Error(`la partie ne se rejoue pas avec ce moteur (arrêt après la réponse #${i - 1} : ${e.message}). Relancez avec --commit <version déployée le jour de la partie>`);
  }
  if (bad != null) throw new Error(`réponse #${bad} hors des options : la partie ne se rejoue pas avec ce moteur (essayez --commit)`);
  return { decs, log: g.s.log.map(l => `N${l.night} ${l.text}`), scores: g.s.result?.scores, used: i };
}

// ── Worker : recherche sur une liste de décisions ──────────
if (!isMainThread) {
  const { src, rep, pid, jobs, sims } = workerData;
  const { search, VALUE_MODEL } = await load(src);
  for (const { d, seed } of jobs) {
    const res = await search({ cfg: rep.config, answers: rep.answers.slice(0, d.idx), pid, kind: d.kind, budgetMs: 1e9, maxSims: sims, knowList: false, model: VALUE_MODEL, horizon: 1, seed });
    parentPort.postMessage({ idx: d.idx, seed, error: res.error ?? null, stats: res.stats.filter(s => s.n > 0).map(s => ({ ids: s.ids.map(String), n: s.n, p: s.w / s.n })) });
  }
  process.exit(0);
}

// ── Programme principal ────────────────────────────────────
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i < 0 ? def : args[i + 1]; };
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!file) { console.error('usage : node tools/analyse-partie.mjs <partie.json> [--joueur 0|1|nom] [--noms "J1,J2"] [--sims 3000] [--graines 3] [--seuil 5] [--workers N] [--commit sha | --src dossier]'); process.exit(1); }
const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
const names = String(opt('noms', 'Joueur 1,Joueur 2')).split(',').map(s => s.trim());
const who = opt('joueur', '1'), pid = /^[01]$/.test(who) ? +who : names.indexOf(who);
if (pid < 0) { console.error(`joueur inconnu : ${who} (noms : ${names.join(', ')})`); process.exit(1); }
const SIMS = +opt('sims', 3000), SEEDS = Math.max(1, +opt('graines', 3)), SEUIL = +opt('seuil', 5) / 100;
const WORKERS = Math.max(1, +opt('workers', Math.max(1, os.cpus().length - 1)));

let src = path.resolve(opt('src', path.join(ROOT, 'src'))), tmp = null;
if (opt('commit')) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-analyse-'));
  execFileSync('git', ['-C', ROOT, 'worktree', 'add', '--detach', '-q', tmp, opt('commit')]);
  src = path.join(tmp, 'src');
}
const cleanup = () => { if (tmp) { try { execFileSync('git', ['-C', ROOT, 'worktree', 'remove', '--force', tmp]); } catch { /* déjà retiré */ } tmp = null; } };
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

/** Lance les recherches sur `WORKERS` fils d'exécution ; renvoie les résultats par décision puis par graine. */
async function runAll(jobs) {
  const out = new Map(), parts = Array.from({ length: Math.min(WORKERS, jobs.length) }, () => []);
  jobs.forEach((j, k) => parts[k % parts.length].push(j));
  let done = 0;
  await Promise.all(parts.map(part => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { src, rep, pid, jobs: part, sims: SIMS } });
    w.on('message', m => { (out.get(m.idx) ?? out.set(m.idx, []).get(m.idx)).push(m); process.stderr.write(`\r  ${++done}/${jobs.length} recherches`); });
    w.on('error', reject);
    w.on('exit', code => (code ? reject(new Error(`worker ${code}`)) : resolve()));
  })));
  process.stderr.write('\n');
  return out;
}

/** Écart entre l'option la plus visitée et celle jouée ; null si la recherche n'a pas exploré le choix joué. */
function verdict(d, r) {
  const st = [...r.stats].sort((a, b) => b.n - a.n), best = st[0], me = st.find(s => s.ids.includes(String(d.mine)));
  return { best, me, gap: best && me ? best.p - me.p : null, st };
}

const t0 = Date.now();
let s;
try { s = await survey(src, rep, pid, names); } catch (e) { console.error(`Erreur : ${e.message}`); process.exit(1); }
console.log(`Partie : ${names[0]} ${s.scores?.[0]} — ${s.scores?.[1]} ${names[1]} · rejeu fidèle (${s.used}/${rep.answers.length} réponses)`);
console.log(`Analyse de ${names[pid]} : ${s.decs.length} décisions, ${SIMS} simulations, ${SEEDS} graine(s), seuil ${SEUIL * 100} points, ${WORKERS} workers${opt('commit') ? `, moteur ${opt('commit')}` : ''}`);

// 1. Toutes les décisions avec la première graine, 2. les écarts relancés avec les autres
const first = await runAll(s.decs.map(d => ({ d, seed: 1 })));
const flagged = s.decs.filter(d => { const r = first.get(d.idx)?.[0]; if (!r || r.error) return false; const v = verdict(d, r); return !v.me || (v.best !== v.me && v.gap >= SEUIL); });
const more = SEEDS > 1 && flagged.length ? await runAll(flagged.flatMap(d => Array.from({ length: SEEDS - 1 }, (_, k) => ({ d, seed: k + 2 })))) : new Map();

const label = (d, id) => d.options.find(o => o.id === String(id))?.label ?? String(id);
const pct = p => `${Math.round(100 * p)} %`;
const rows = [];
for (const d of flagged) {
  const runs = [first.get(d.idx)[0], ...(more.get(d.idx) ?? [])].filter(r => !r.error).map(r => verdict(d, r));
  const bests = new Set(runs.map(v => v.best.ids[0]));
  if (bests.size > 1) continue; // le meilleur choix change d'une graine à l'autre : bruit
  if (runs.some(v => v.me && v.gap < SEUIL)) continue;
  const gaps = runs.filter(v => v.me).map(v => v.gap), gap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
  const avg = f => runs.reduce((a, v) => a + f(v), 0) / runs.length;
  rows.push({ d, gap, best: runs[0].best.ids[0], pBest: avg(v => v.best.p), pMe: gaps.length ? avg(v => v.me?.p ?? 0) : null, st: runs[0].st });
}

rows.sort((a, b) => a.d.idx - b.d.idx);
console.log(`\n${rows.length} écart(s) stable(s) sur ${s.decs.length} décisions (${flagged.length} relevé(s) à la première graine).`);
for (const r of rows) {
  const { d } = r;
  console.log(`\n── Nuit ${d.night} · ${d.phase} · ${d.title} [#${d.idx}]${r.gap != null ? ` · écart ${Math.round(100 * r.gap)} points` : ' · choix joué non exploré'}`);
  for (const l of s.log.slice(Math.max(0, d.logAt - 6), d.logAt)) console.log(`     ${l}`);
  console.log(`   ▶ Joué : ${label(d, d.mine)}${r.pMe != null ? ` (${pct(r.pMe)})` : ''}`);
  console.log(`   ★ Expert : ${label(d, r.best)} (${pct(r.pBest)})`);
  const others = r.st.filter(x => !x.ids.includes(r.best) && !x.ids.includes(String(d.mine))).slice(0, 3);
  if (others.length) console.log(`     Autres : ${others.map(x => `${label(d, x.ids[0])} (${pct(x.p)})`).join(' · ')}`);
  for (const l of s.log.slice(d.logAt, d.logAt + 4)) console.log(`     ${l}`);
}
console.log(`\nTerminé en ${Math.round((Date.now() - t0) / 1000)} s.`);
cleanup();
