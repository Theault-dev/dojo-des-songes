// Fits VALUE_MODEL (logistic regression, the format of `predict` in src/expert.js) on positions from value-data.mjs,
// and compares it with the current model on test positions: log loss, Brier score, calibration, by night.
//   node tools/expert/value-fit.mjs <train.jsonl> <test.jsonl> [--l2 1] [--expand none|night] [--out model.json]
// `--expand night` adds each feature times night/6 (`modelInput` in src/expert.js, applied by `predict`).
import fs from 'node:fs';
import { VALUE_MODEL, predict, modelInput } from '../../src/expert.js';

const args = process.argv.slice(2), opt = (n, d) => { const x = args.indexOf(`--${n}`); return x < 0 ? d : args[x + 1]; };
const [trainFile, testFile] = args, L2 = +opt('l2', 1), EXPAND = opt('expand', 'none'), OUT = opt('out', null);

const load = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const expand = (f, how) => modelInput({ expand: how }, f);

function fit(rows, how) {
  const X = rows.map(r => expand(r.f, how)), y = rows.map(r => r.y), m = X[0].length, n = X.length;
  const mu = new Float64Array(m), sd = new Float64Array(m);
  for (const x of X) for (let j = 0; j < m; j++) mu[j] += x[j] / n;
  for (const x of X) for (let j = 0; j < m; j++) sd[j] += (x[j] - mu[j]) ** 2 / n;
  for (let j = 0; j < m; j++) sd[j] = Math.sqrt(sd[j]);
  mu[0] = 0; sd[0] = 1; // intercept
  for (let j = 1; j < m; j++) if (sd[j] < 1e-9) { mu[j] = 0; sd[j] = 1; }
  const Z = X.map(x => Float64Array.from(x, (v, j) => (v - mu[j]) / sd[j]));
  const w = new Float64Array(m);
  for (let it = 0; it < 30; it++) {
    const g = new Float64Array(m), H = Array.from({ length: m }, () => new Float64Array(m));
    for (let i = 0; i < n; i++) {
      const z = Z[i]; let s = 0;
      for (let j = 0; j < m; j++) s += w[j] * z[j];
      const p = 1 / (1 + Math.exp(-s)), r = p - y[i], v = p * (1 - p);
      for (let j = 0; j < m; j++) { g[j] += r * z[j]; const vz = v * z[j]; if (vz) { const Hj = H[j]; for (let k = j; k < m; k++) Hj[k] += vz * z[k]; } }
    }
    for (let j = 1; j < m; j++) { g[j] += L2 * w[j]; H[j][j] += L2; }
    for (let j = 0; j < m; j++) for (let k = 0; k < j; k++) H[j][k] = H[k][j];
    const step = solve(H, g);
    let mx = 0;
    for (let j = 0; j < m; j++) { w[j] -= step[j]; mx = Math.max(mx, Math.abs(step[j])); }
    if (mx < 1e-7) break;
  }
  const r5 = a => [...a].map(v => Math.round(v * 1e5) / 1e5);
  return { w: r5(w), mu: r5(mu), sd: r5(sd), ...(how !== 'none' ? { expand: how } : {}) };
}

/** Gaussian elimination with partial pivoting (H is positive definite with the L2 term). */
function solve(H, g) {
  const m = g.length, A = H.map((row, i) => [...row, g[i]]);
  for (let c = 0; c < m; c++) {
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c] || 1e-12;
    for (let r = c + 1; r < m; r++) { const f = A[r][c] / d; if (f) for (let k = c; k <= m; k++) A[r][k] -= f * A[c][k]; }
  }
  const x = new Float64Array(m);
  for (let r = m - 1; r >= 0; r--) { let s = A[r][m]; for (let k = r + 1; k < m; k++) s -= A[r][k] * x[k]; x[r] = s / (A[r][r] || 1e-12); }
  return x;
}

const prob = (model, f) => predict(model, f);

function report(name, model, rows) {
  const by = new Map();
  const add = (k, p, y) => { const s = by.get(k) ?? { n: 0, ll: 0, br: 0, p: 0, y: 0 }; s.n++; s.ll -= y * Math.log(Math.max(p, 1e-9)) + (1 - y) * Math.log(Math.max(1 - p, 1e-9)); s.br += (p - y) ** 2; s.p += p; s.y += y; by.set(k, s); };
  const bins = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
  for (const r of rows) {
    const p = prob(model, r.f);
    add('all', p, r.y); add(`N${r.n}`, p, r.y);
    const b = bins[Math.min(9, Math.floor(p * 10))]; b.n++; b.p += p; b.y += r.y;
  }
  const line = (k, s) => `${k.padEnd(4)} n ${String(s.n).padStart(7)}  logloss ${(s.ll / s.n).toFixed(4)}  brier ${(s.br / s.n).toFixed(4)}  mean p ${(100 * s.p / s.n).toFixed(1)} %  won ${(100 * s.y / s.n).toFixed(1)} %`;
  console.log(`\n== ${name}`);
  for (const k of ['all', 'N2', 'N3', 'N4', 'N5', 'N6']) if (by.has(k)) console.log('  ' + line(k, by.get(k)));
  // Calibration: mean prediction against the frequency of wins in each tenth; ECE = weighted gap
  let ece = 0;
  console.log('  calibration ' + bins.map((b, i) => b.n ? `${i * 10}-${i * 10 + 10}: ${(100 * b.p / b.n).toFixed(0)}→${(100 * b.y / b.n).toFixed(0)}` : null).filter(Boolean).join(' | '));
  for (const b of bins) if (b.n) ece += Math.abs(b.p - b.y) / rows.length;
  console.log(`  ECE ${(100 * ece).toFixed(2)} pts`);
  return by.get('all').ll / by.get('all').n;
}

const train = load(trainFile), test = load(testFile);
console.log(`train ${train.length} positions, test ${test.length}`);
report('current VALUE_MODEL', VALUE_MODEL, test);
const model = fit(train, EXPAND);
report(`refit (expand ${EXPAND}, l2 ${L2}) — train`, model, train);
report(`refit (expand ${EXPAND}, l2 ${L2}) — test`, model, test);
// By deck pair, the two report decks: the matchup of the user's games
const mine = test.filter(r => r.d.some(d => d.includes(' ')));
if (mine.length) { report('current — games with a report deck', VALUE_MODEL, mine); report('refit — games with a report deck', model, mine); }
if (OUT) fs.writeFileSync(OUT, JSON.stringify(model));
