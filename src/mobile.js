// ─────────────────────────────────────────────────────────────
// Mobile : un appui long sur une carte l'affiche en grand ; elle reste
// ouverte jusqu'à un tap. Aucun import : s'appuie sur window.__dojo (ui.js),
// donc le contenu est exactement celui de l'inspecteur du plateau.
// ─────────────────────────────────────────────────────────────
const LONG_MS = 400;   // durée d'appui
const MOVE_TOL = 10;   // au-delà (px), c'est un défilement et non un appui long
const TARGETS = '[data-uid], [data-insp], [data-def]';
const HUMAN = 0;

let timer = 0, from = { x: 0, y: 0 }, zoom = null, justOpened = false, swallowUntil = 0;

/** HTML de la grande carte pour l'élément pressé ('' s'il n'y a rien à montrer). */
function bigCardHTML(el) {
  const ui = window.__dojo;
  if (!ui) return '';
  const uid = el.dataset.uid ?? el.dataset.insp;
  if (uid != null) {
    const c = ui.game?.find(+uid);
    if (!c) return '';
    // Une carte adverse face cachée reste secrète
    if (c.faceDown && c.owner !== HUMAN) return '<article class="bigcard down"><h3>Carte face cachée</h3><p class="bc-sub">Ni nom, ni Aura, ni mot-clé.</p></article>';
    const keep = ui.inspect;
    ui.inspect = c;
    try { return ui.inspectorHTML(); } finally { ui.inspect = keep; }
  }
  // Éditeur de deck : même aperçu que le survol sur ordinateur
  if (el.dataset.def && ui.screen === 'builder') {
    ui.previewDef(el.dataset.def);
    return document.querySelector('#bd-insp article')?.outerHTML ?? '';
  }
  return '';
}

function open(html) {
  close();
  zoom = document.createElement('div');
  zoom.className = 'zoom';
  zoom.setAttribute('role', 'dialog');
  zoom.setAttribute('aria-label', 'Carte en grand');
  zoom.innerHTML = `<div class="zoom-card">${html}<p class="zoom-hint">Touchez pour fermer</p></div>`;
  document.body.appendChild(zoom);
  justOpened = true;
  try { navigator.vibrate?.(12); } catch { /* sans vibreur */ }
}

function close() {
  zoom?.remove();
  zoom = null;
  justOpened = false;
}

const cancel = () => { clearTimeout(timer); timer = 0; };

document.addEventListener('pointerdown', e => {
  cancel();
  if (e.pointerType === 'mouse' || !e.isPrimary || zoom) return;
  const el = e.target.closest?.(TARGETS);
  if (!el) return;
  from = { x: e.clientX, y: e.clientY };
  timer = setTimeout(() => { timer = 0; const html = bigCardHTML(el); if (html) open(html); }, LONG_MS);
}, { passive: true });

document.addEventListener('pointermove', e => {
  if (timer && Math.hypot(e.clientX - from.x, e.clientY - from.y) > MOVE_TOL) cancel();
}, { passive: true });

// Le relâchement qui suit l'ouverture ne doit ni fermer l'aperçu ni déclencher l'action de la carte
const release = () => {
  cancel();
  if (justOpened) { justOpened = false; swallowUntil = Date.now() + 450; }
};
document.addEventListener('pointerup', release);
document.addEventListener('pointercancel', release);
document.addEventListener('scroll', cancel, { capture: true, passive: true });

// Sans ça, Android ouvre son menu contextuel et iOS sa loupe pendant l'appui long
document.addEventListener('contextmenu', e => {
  if (matchMedia('(pointer: coarse)').matches && e.target.closest?.(TARGETS)) e.preventDefault();
});

// Phase de capture : passe avant le gestionnaire de clics de l'interface
document.addEventListener('click', e => {
  if (Date.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); return; }
  if (zoom) { e.stopPropagation(); e.preventDefault(); close(); }
}, true);

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && zoom) { e.stopImmediatePropagation(); close(); }
}, true);

// ─────────────────────────────────────────────────────────────
// Plateau compact : retouches du DOM après chaque rendu (avant l'affichage).
// ─────────────────────────────────────────────────────────────
function sync() {
  const ui = window.__dojo;
  if (!ui?.game) return;
  // Bouton ☰ : ouvre le Journal (volet), qui ne tient plus dans la page
  const tools = document.querySelector('.topbar .tools');
  if (tools && !tools.querySelector('[data-act="toggle-log"]'))
    tools.insertAdjacentHTML('afterbegin', '<button class="icon-btn" data-act="toggle-log" title="Journal" aria-label="Journal">☰</button>');
  // La liste de cartes de la barre de décision fait doublon quand toutes ces cartes sont déjà touchables sur le plateau
  for (const row of document.querySelectorAll('#prompt .row.opts')) {
    const ids = [...row.querySelectorAll('[data-insp]')].map(c => c.dataset.insp);
    row.classList.toggle('dup', ids.length > 0 && ids.every(id => document.querySelector(`#board [data-uid="${id}"]`)));
  }
  // Mulligan : le titre long double l'aide juste dessous, on le raccourcit pour gagner de la place
  const req = ui.pending?.req;
  const title = document.querySelector('#prompt .prompt-title');
  const short = { groupe: 'Mulligan des Persos', songe: 'Mulligan du Songe' }[req?.ctx?.zone] ?? 'Mulligan';
  if (title && req?.kind === 'mulligan' && title.textContent !== short) title.textContent = short; // sans effet si déjà fait : évite de relancer l'observateur
  // Mulligan : l'ordre de sélection compte pile par pile, on le numérote sur les cartes de la Main
  const mull = ui.pending?.req.kind === 'mulligan';
  document.querySelectorAll('#hand [data-uid]').forEach(el => {
    const r = mull ? ui.mulliganRank(ui.pending.req, +el.dataset.uid) : null;
    if (r) el.dataset.order = r.n; else delete el.dataset.order;
  });
  // Plateau trop haut pour l'écran : la Main et la barre de décision restent collées en bas (mobile.css), le reste défile.
  // Un nouveau plateau s'ouvre en bas (votre camp) ; ensuite il ne reste en bas que si vous y étiez : si vous
  // êtes remonté voir l'adversaire, une nouvelle question ne vous y ramène plus de force.
  // (scrollTop et les variables CSS de <html> n'écrivent pas dans #app : pas de boucle de l'observateur)
  const board = document.getElementById('board'), prompt = document.getElementById('prompt');
  promptHeight(prompt);
  if (board !== shownBoard) { shownBoard = board; atBottom = true; }
  if (board && atBottom && matchMedia(PHONE).matches && board.scrollHeight > board.clientHeight) board.scrollTop = board.scrollHeight;
}
const PHONE = '(max-width: 700px), (orientation: landscape) and (max-height: 500px)'; // même condition que mobile.css
let shownBoard = null, atBottom = true;
// Hauteur de la barre de décision : la Main collée en bas se place juste au-dessus. Mesurée à chaque rendu
// et quand l'écran change de taille (rotation, barre d'adresse)
function promptHeight(prompt = document.getElementById('prompt')) {
  const h = `${prompt?.offsetHeight ?? 0}px`;
  if (document.documentElement.style.getPropertyValue('--prompt-h') !== h) document.documentElement.style.setProperty('--prompt-h', h);
}
addEventListener('resize', () => promptHeight());
// Le joueur fait défiler le plateau : on retient s'il est resté en bas
document.addEventListener('scroll', e => {
  if (e.target?.id === 'board') atBottom = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 8;
}, { capture: true, passive: true });
const app = document.getElementById('app');
if (app) new MutationObserver(() => queueMicrotask(sync)).observe(app, { childList: true, subtree: true });