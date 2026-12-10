# Spectateur PvP — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** un ami connecté avec Discord regarde en direct une partie PvP amicale, en vue neutre, et les joueurs voient la liste des spectateurs se mettre à jour à chaque arrivée et à chaque départ.

**Architecture:** le moteur tourne déjà sur le serveur. Une vue pour un « joueur » fictif `SPECTATOR = 2` ne contient que l'information publique. `createRemoteGame` envoie cette vue, calculée une seule fois, à un canal spectateurs fourni par le `Lobby`. Le `Lobby` gère les jetons spectateurs (un par siège), la liste des spectateurs, les refus et la persistance. Côté navigateur, `RemoteView` sait s'afficher en mode spectateur, et `ui.js` remplace « Vous » par les pseudos et retire toute action de jeu.

**Tech Stack:** Node 20 (ESM), `ws`, navigateur sans framework, tests en `node test/*.mjs` (assert), jsdom pour `test/ui-pvp.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-10-spectateur-pvp-design.md`

## Global Constraints
- Fins de ligne : `src/ui.js` est en **CRLF** (le modifier avec l'outil Edit, ou en Python avec `open(p, newline='')`). Tous les autres fichiers touchés sont en LF. Après chaque commit, `git diff --stat HEAD~1` ne doit pas montrer de réécriture complète d'un fichier.
- Commits **sans** ligne `Co-Authored-By`.
- Messages des commits en anglais, style `feat(pvp): …` (comme l'historique). Textes de l'interface et commentaires en français.
- `maxSpectators: 5` dans `DEFAULTS` (`server/lobby.mjs`).
- Jetons spectateurs : `token(16)` (128 bits), un par siège, valables jusqu'à la fin de la partie.
- L'identifiant d'un spectateur envoyé aux clients est un identifiant opaque **propre à la partie** (`token(6)`). Jamais `userId` ni l'identifiant Discord.
- Aucun envoi `ask` vers un spectateur. Une connexion spectateur ne peut ni répondre, ni abandonner, ni créer ou rejoindre un salon.
- Rebâtir le site avant le test UI : `node build.mjs`.

## Review Focus
1. **Un spectateur qui ferme l'onglet en plein combat** : il doit être retiré tout de suite, et les deux joueurs reçoivent `spectators` sans lui. Test : Tâche 2, « départ par fermeture ».
2. **Un même compte qui ouvre deux onglets spectateurs** : il ne compte qu'une fois. L'ancien onglet reçoit `unwatched` / `replaced`. Test : Tâche 2.
3. **Un spectateur qui arrive en cours de partie** : il reçoit l'état courant, la pendule et la liste, sans aucune information cachée. Test : Tâche 2 (arrivée après plusieurs réponses) et Tâche 1 (vue neutre à chaque état).
4. **Une partie qui se termine alors que des spectateurs regardent** : ils reçoivent `over`, puis le lien renvoie `watch-invalid`. Test : Tâche 2.
5. **Un redémarrage du serveur** : un lien déjà partagé reste valable et le joueur retrouve le même lien dans `start`. Test : Tâche 3.

---

### Task 1: vue neutre et canal spectateurs dans le moteur distant

**Files:**
- Modify: `src/pvp/view.js` (`HandleMap`, en-tête de fichier)
- Modify: `src/pvp/remote.js` (`createRemoteGame`)
- Test: `test/pvp.mjs`

**Interfaces:**
- Produces :
  - `export const SPECTATOR = 2` dans `src/pvp/view.js`.
  - `HandleMap.seen` a **3** tables (`[Map, Map, Map]`), l'index 2 étant celui des spectateurs.
  - `createRemoteGame({ …, spectators = null })`, avec `spectators` de la forme `{ has: () => boolean, send: msg => void }`. À chaque `flush`, si `spectators?.has()`, on envoie `send({ type: 'state', view: viewFor(game, SPECTATOR, handles, { openDecks }) })`, calculée une seule fois. Chaque `event` public est aussi envoyé à `spectators.send` (si `has()`). Rien n'est envoyé pendant le rejeu.
  - L'objet renvoyé gagne `spectatorView()`, qui renvoie la vue `SPECTATOR` courante (pour un spectateur qui arrive).

- [ ] **Step 1: Write the failing test** (dans `test/pvp.mjs`)
  - Généraliser `checkState(rg, viewer, view, openDecks)` : `const others = viewer === SPECTATOR ? [0, 1] : [1 - viewer]`. Pour chaque `o` de `others` : `assert.equal(view.players[o].hand, null)`, `assert.equal(view.players[o].counts.hand, g.p(o).hand.length)`, et Lieu `null` tant qu'il n'est pas révélé (hors deck ouvert). Les poignées viennent de `rg.agents[0].handles.seen[viewer]`. Journal : pour un spectateur, **toute** ligne avec `l.to != null` doit valoir `l.masked`.
  - Pour un spectateur : `assert.equal(view.players[o].decklist, openDecks ? <decklist triée> : undefined)` pour les deux joueurs.
  - Dans `playOne`, passer `spectators: { has: () => true, send: m => { if (m.type === 'state') { checkState(rg, SPECTATOR, m.view, openDecks); stats.spectatorStates++; } assert.notEqual(m.type, 'ask'); } }`.
  - Après la partie : `assert.deepEqual(rg.spectatorView(), rg.view(SPECTATOR))`.
  - Dans le résumé final : `assert.ok(stats.spectatorStates > 0)`.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/pvp.mjs 6`
  Expected : FAIL (`SPECTATOR` non exporté, ou `seen[2]` indéfini).

- [ ] **Step 3: Implement**
  `HandleMap` passe à trois tables. `createRemoteGame` reçoit `spectators`, l'utilise dans `flush` et `onEvent`, et renvoie `spectatorView`. Ajouter à l'en-tête de `view.js` une ligne sur la vue neutre : `viewer = SPECTATOR`, ni main ni carte cachée des deux camps.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `node test/pvp.mjs && node test/lifecycle.mjs`
  Expected : `OK` pour les deux, aucune assertion échouée.

- [ ] **Step 5: Commit**
  `git add src/pvp/view.js src/pvp/remote.js test/pvp.mjs && git commit -m "feat(pvp): neutral spectator view and spectator channel in remote games"`

---

### Task 2: spectateurs dans le Lobby

**Files:**
- Modify: `server/lobby.mjs` (en-tête des messages, `DEFAULTS`, constructeur, `onMessage`, `onClose`, `seatFor`, `start`, `launch`, `sendClock`, `finish`, `resume`, `drop`, nouvelles méthodes)
- Test: `test/server.mjs` (nouvelle section « Spectateurs », avant la section Discord)

**Interfaces:**
- Consumes : `createRemoteGame({ spectators })`, `rg.spectatorView()` (Tâche 1).
- Produces (protocole, utilisé par les Tâches 3 et 4) :
  - Client → serveur : `{ type: 'watch', token }`, `{ type: 'unwatch' }`.
  - `start` (y compris `resumed`) gagne `watch: <jeton du siège du destinataire>`.
  - Serveur → spectateur, dans l'ordre à l'arrivée : `{ type: 'spectate', names, mode, side, commit }` (`side` = siège dont le jeton a été utilisé), puis `{ type: 'state', view }`, puis `clock`, puis `spectators`. Ensuite : `state`, `event`, `clock`, `{ type: 'player', pid, connected }` (perte et retour d'un joueur), `spectators`, et en fin de partie `{ type: 'over', spectator: true, names, …over, …reveal }`.
  - Serveur → tous (joueurs et spectateurs), à chaque arrivée et à chaque départ : `{ type: 'spectators', list: [{ id, name }] }`, dans l'ordre d'arrivée.
  - Serveur → spectateur retiré par le serveur : `{ type: 'unwatched', reason }`, avec `reason` ∈ `'replaced' | 'seated'`. Après `unwatch` (demandé par le client) : `{ type: 'unwatched', reason: 'left' }`.
  - Erreurs : `watch-invalid` (jeton inconnu, ou partie qui n'est pas en cours), `watch-full`, `watch-own-game`, `already-in-game` (compte assis dans un salon), `spectating` (`create`, `join`, `cancel`, `concede` ou `answer` envoyé par une connexion spectateur).
- État interne (structure libre, sauf ces points) : `room.watch = [{ token, hash }, { token, hash }]` est créé dans `start()`. `this.watches: Map<hash, { room, side }>`. `room.spectators: Map<userId, { st, name, id, side }>`. `room.specIds: Map<userId, id>`, pour qu'un compte garde le même `id` pendant toute la partie. `this.watching: Map<userId, room>`. `st.watch = room | null`.

- [ ] **Step 1: Write the failing tests** (section « Spectateurs », avec `CARL` et deux nouveaux comptes `DANA`, `EVE`, plus 4 comptes `S1`…`S4` pour la limite)
  - Arrivée : `pair()`, puis on joue 6 réponses avec `pick`. Carl envoie `watch` avec `startA.watch`. Il reçoit `spectate` avec `side === 0`, puis `state` dont `view.players[0].hand === null && view.players[1].hand === null`, puis `clock`, puis `spectators`. Alice **et** Bob reçoivent `spectators` avec `list.length === 1` et `list[0].name === 'Carl'`. `list[0].id` est une chaîne qui n'est égale à aucun identifiant de compte.
  - Le jeton de Bob donne `side === 1`.
  - Pendant la partie, Carl reçoit des `state`, des `event` et des `clock`, et jamais d'`ask` : vérifier `!carl.msgs.some(m => m.type === 'ask')` après 10 réponses.
  - Interdits : Carl envoie `answer`, `concede` et `create`, et reçoit chaque fois `error` avec `error === 'spectating'`. La partie continue (Alice ou Bob reçoit encore un `ask`).
  - Refus : Alice envoie `watch` sur le jeton de Bob et reçoit `watch-own-game`. Un jeton bidon donne `watch-invalid`. Un compte assis dans un autre salon en attente donne `already-in-game`.
  - Limite : 5 spectateurs (Carl, Dana, Eve, S1, S2), le 6ᵉ (S3) reçoit `watch-full`.
  - **Départ par fermeture** : Dana ferme sa connexion (`close()`). Alice et Bob reçoivent `spectators` sans Dana (`list.length` diminue de 1).
  - Départ par `unwatch` : Eve reçoit `unwatched` avec `reason === 'left'`, et les joueurs reçoivent la liste mise à jour.
  - Deux onglets : Carl ouvre une 2ᵉ connexion et envoie `watch`. L'ancienne reçoit `unwatched` / `replaced`. Les joueurs reçoivent une liste où Carl apparaît une seule fois, avec le **même** `id` qu'avant.
  - Onglet ordinaire : une 3ᵉ connexion de Carl, sans `watch`, n'envoie rien à la connexion spectateur (pas d'`unwatched`).
  - Assis ailleurs : S1, qui regarde, crée un salon depuis une autre connexion. Sa connexion spectateur reçoit `unwatched` / `seated` et les joueurs reçoivent la liste sans S1. S1 annule ensuite son salon.
  - Reprise d'un joueur : Alice ouvre une nouvelle connexion. Elle reçoit `start` avec `watch === startA.watch`, puis `spectators` (la liste courante).
  - Joueur déconnecté : Bob ferme sa connexion, Carl reçoit `{ type: 'player', pid: 1, connected: false }`.
  - Fin : Alice abandonne. Carl reçoit `over` avec `spectator === true` et `you === undefined`. Ensuite, un nouveau `watch` sur le jeton donne `watch-invalid`.
  - Ajouter `done.push('spectateurs : arrivée en cours de partie, vue neutre, refus, limite de 5, départs (fermeture, quitter, second onglet, salon ailleurs) avec liste mise à jour, reprise, fin')`.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/server.mjs`
  Expected : FAIL dans la section Spectateurs (`start.watch` indéfini).

- [ ] **Step 3: Implement**
  - `start()` crée `room.watch` et l'enregistre dans `this.watches`. `start` et la reprise (`resume`) envoient `watch` au joueur concerné.
  - `launch()` passe à `createRemoteGame` le canal `spectators: { has: () => room.spectators?.size > 0, send: m => this.toSpectators(room, m) }`.
  - `toSpectators(room, msg)` envoie la même chaîne JSON à chaque spectateur (une seule sérialisation). `sendSpectators(room)` envoie `{ type: 'spectators', list }` aux deux sièges et à tous les spectateurs.
  - `watch(st, msg)` applique les refus **dans cet ordre** : connexion déjà spectatrice d'une **autre** partie, d'abord retirée (cas « change de partie ») ; jeton invalide ou partie qui n'est pas `playing` → `watch-invalid` ; compte joueur de cette partie → `watch-own-game` ; compte présent dans `byUser` → `already-in-game` ; `room.spectators.size >= maxSpectators` et compte absent de la liste → `watch-full`.
  - Si le même compte regarde déjà, l'ancienne connexion reçoit `unwatched` / `replaced` et la nouvelle prend sa place, avec le même `id`. Puis on envoie `spectate`, `state` (`rg.spectatorView()`), `clock` et la liste à tous.
  - `unwatch(st)` et `onClose(st)` retirent le spectateur s'il s'agit bien de sa connexion courante, puis envoient la liste. Retrait par `onClose` : rien n'est envoyé à la connexion fermée.
  - `seatFor()` : si `this.watching.has(user.id)`, retrait avec `unwatched` / `seated`.
  - `onMessage` : si `st.watch` est défini et que le type est `create`, `join`, `cancel`, `concede` ou `answer`, renvoyer l'erreur `spectating`.
  - `sendClock` inclut les spectateurs. Les messages `opponent` aux joueurs s'accompagnent d'un `player` envoyé aux spectateurs (dans `onClose` et `resume`).
  - `finish()` envoie `over` aux spectateurs, puis vide `room.spectators`, `this.watching` (pour ce salon), les `st.watch` et `this.watches` (pour les deux jetons). `drop()` nettoie aussi `this.watches`.
  - Mettre à jour la liste des messages en tête de `server/lobby.mjs`.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `node test/server.mjs && node test/lifecycle.mjs && node test/pvp.mjs 10`
  Expected : `OK serveur`, avec la ligne spectateurs, et les deux autres tests `OK`.

- [ ] **Step 5: Commit**
  `git add server/lobby.mjs test/server.mjs && git commit -m "feat(pvp): spectators in the lobby (watch links, live list, limits)"`

---

### Task 3: liens spectateurs après un redémarrage

**Files:**
- Modify: `server/lobby.mjs` (`snapshot`, `restore`)
- Test: `test/lifecycle.mjs` (section « Arrêt propre et reprise »)

**Interfaces:**
- Consumes : `room.watch`, `this.watches`, `start.watch` (Tâche 2).
- Produces : chaque partie de l'instantané porte `watch: [token0, token1]`. Un instantané sans ce champ reçoit de nouveaux jetons à la reprise.

- [ ] **Step 1: Write the failing test**
  - Avant `srv.shutdown()`, garder `const watch0 = (start reçu par Alice).watch`. Dans `pair()` de `lifecycle.mjs`, renvoyer aussi les messages `start` (ou les lire dans le test).
  - Après le redémarrage : `assert.equal(resumedStartOfAlice.watch, watch0)`. Un nouveau compte `Zoé` ouvre une connexion sur `B2`, envoie `{ type: 'watch', token: watch0 }` et reçoit `spectate` avec `side === 0`.
  - Instantané ancien : supprimer `watch` de chaque partie de `snapText`, écrire le résultat, redémarrer. Le joueur reçoit `start` avec un `watch` qui est une chaîne différente de `watch0`.
  - Compléter le `done.push` : « …, liens spectateurs conservés ».

- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/lifecycle.mjs`
  Expected : FAIL sur l'égalité des jetons.

- [ ] **Step 3: Implement**
  `snapshot()` ajoute `watch: r.watch.map(w => w.token)`. `restore()` reconstruit `room.watch` et `this.watches` à partir de `x.watch`, ou bien appelle la même fonction de création que `start()` si le champ manque.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `node test/lifecycle.mjs && node test/server.mjs`
  Expected : `OK` pour les deux.

- [ ] **Step 5: Commit**
  `git add server/lobby.mjs test/lifecycle.mjs && git commit -m "feat(pvp): spectator links survive a server restart"`

---

### Task 4: interface spectateur et compteur côté joueurs

**Files:**
- Modify: `src/netplay.js` (`RemoteView`)
- Modify: `src/ui.js` (**CRLF**) : initialisation (vers la ligne 161, `?invite`), `PVP_ERRORS` (ligne 97), `onClick` (vers la ligne 644), barre de partie (lignes 923 à 935), titres de camp et de tapis (lignes 959 et 1041), combat (ligne 1075), zone de question (ligne 1143), inspecteur (ligne 1385), `renderModal`, `pvpHTML`, `netConnect`, `onNet`, `startOnline`, `onlineOver`, `leaveOnline`, `clockHTML`, `renderEnd`
- Test: `test/ui-pvp.mjs`

**Interfaces:**
- Consumes : le protocole de la Tâche 2.
- Produces :
  - `new RemoteView({ names, you, mode, myDeck, spectator = false })` et la propriété `spectator`. Pour un spectateur, `you = side` (camp de l'inviteur, numéro local 0 en bas), `myDeck` est ignoré, et la couleur et le nom du deck des **deux** camps se déduisent comme aujourd'hui pour l'adversaire (`Deck de <pseudo>` ou `Deck ouvert`).
  - `UI.meName` (getter) : en spectateur, `this.game.pname(HUMAN)`, sinon `'Vous'`. `UI.spectating` (getter) : `this.online && this.game.spectator`.
  - État `this.pvp` : `watch` (jeton reçu par `?watch=` ou `sessionStorage['dojo-pvp-watch']`), `watching` (jeton de la partie regardée, renvoyé à chaque reconnexion), `myWatch` (jeton du siège, reçu dans `start`), `spectators` (liste `[{ id, name }]`).
  - Actions `data-act` : `pvp-watch` (envoie `watch`), `pvp-forget-watch`, `pvp-watch-link` (ouvre la fenêtre `watch` avec `<input id="watch-url" readonly>` et un bouton `pvp-copy-watch`), `pvp-unwatch` (envoie `unwatch`, puis `leaveOnline()`).

- [ ] **Step 1: Write the failing test** (dans `test/ui-pvp.mjs`, une fois la partie lancée entre Alice et Bob, avant de jouer jusqu'au bout)
  - Chez Alice : `click [data-act=pvp-watch-link]`, puis lire `#watch-url`. L'URL contient `?watch=`.
  - Carl ouvre `/?watch=<jeton>` (via `openPage` avec `login('Carl')` et un deck quelconque), et `click [data-act=pvp-watch]` une fois le bouton présent.
  - Chez Carl : `until(() => document.querySelector('.game'))`. Aucun `[data-act=forfeit]`, présence de `[data-act=pvp-unwatch]`. Le score du bas affiche `Alice` (`.score.me .who`). Aucune carte de main visible : `.hand [data-uid]` ne contient que des dos.
  - Chez Alice et Bob : `until(() => document.querySelector('.pvp-spec')?.textContent.includes('1'))`.
  - Carl clique `[data-act=pvp-unwatch]` : chez Alice, `until(() => !document.querySelector('.pvp-spec'))`, et l'écran de Carl revient à l'accueil.
  - Le reste du test (partie complète) est inchangé. `errors` reste vide.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node build.mjs && node test/ui-pvp.mjs`
  Expected : FAIL (`[data-act=pvp-watch-link]` introuvable).

- [ ] **Step 3: Implement `RemoteView` spectateur** (`src/netplay.js`)
  `emptyPlayer` et `load` traitent les deux camps comme l'adversaire quand `spectator` vaut vrai : main en dos de cartes (la vue a `hand: null`), deck déduit des cartes vues.

- [ ] **Step 4: Implement l'arrivée par lien** (`src/ui.js`)
  - `?watch=` est lu comme `?invite=` : `sessionStorage` `dojo-pvp-watch`, effacé de l'URL, enregistré par `saveInviteForLogin()` avant une connexion.
  - `pvpHTML` : connecté avec `v.watch`, afficher « Vous êtes invité à regarder une partie. », puis les boutons `pvp-watch` (« Regarder la partie ») et `pvp-forget-watch`. Aucun deck requis. Non connecté avec `v.watch` : « Vous avez reçu un lien pour regarder une partie : connectez-vous pour la suivre. »
  - `PVP_ERRORS` : `'watch-invalid': 'Ce lien de spectateur est inconnu ou la partie est terminée.'`, `'watch-full': 'Cette partie a déjà 5 spectateurs.'`, `'watch-own-game': 'C\'est votre propre partie.'`, `'spectating': 'Vous regardez une partie : quittez-la d\'abord.'`. Une erreur `watch-*` efface `v.watch`.

- [ ] **Step 5: Implement le mode spectateur** (`src/ui.js`)
  - `onNet` : `spectate` → `v.watching = v.watch; v.watch = null; startOnline({ ...m, you: m.side, spectator: true })`. `spectators` → mise à jour de `v.spectators`, toasts, rendu. `player` → toast « X a perdu la connexion » ou « X est de retour ». `unwatched` : `replaced` → notice « Partie ouverte dans un autre onglet. », `seated` → notice « Vous avez rejoint un salon : vous ne regardez plus la partie. ». Dans les deux cas `v.watching = null` et `leaveOnline()`. `left` → rien de plus.
  - `netConnect` : à chaque `onStatus('open')`, si `v.watching` est défini, renvoyer `watch` avec ce jeton.
  - Libellés : partout où `pid === HUMAN ? 'Vous'…`, utiliser `this.meName`. « Votre camp » devient `Camp de ${meName}` en spectateur, et de même pour « Votre tapis » et « À vous » dans l'inspecteur. `clockHTML` : en spectateur, les deux pendules portent le pseudo dans `title`, sans la classe `me` « votre temps ».
  - Barre de partie en spectateur : « 👁 Spectateur » à la place du bouton Abandonner, un bouton `pvp-unwatch` « Quitter », pas de `pvp-watch-link`. Le bouton « Decks » appelle aussi `pvp-unwatch`.
  - Zone de question (ligne 1143) en spectateur : « Au tour de <pseudo du joueur dont la pendule tourne>… ». La correspondance se fait par `g.P(clock.running)`. Sans pendule qui tourne : « La partie continue… ».
  - Fin de partie (`renderEnd`) en spectateur : titre « <pseudo> gagne » + raison (`au temps`, `par abandon`, `par forfait`), ou « Match nul » / « Partie annulée ». Score `<bas> N` et `N <haut>`, pas de confettis, boutons « Retour à l'accueil » et « Journal ». `onlineOver` gère `m.spectator` (même calcul avec `g.you = side`). `leaveOnline()` remet `v.watching` et `v.spectators` à zéro.

- [ ] **Step 6: Implement le compteur et le lien côté joueurs** (`src/ui.js`)
  - `startOnline` enregistre `m.watch` dans `v.myWatch` et vide `v.spectators`.
  - Barre de partie (joueur et spectateur) : `<span class="pvp-spec" title="<pseudos séparés par des virgules>">👁 N</span>` quand `v.spectators.length > 0`, et rien sinon.
  - Joueur, partie non terminée : bouton `pvp-watch-link` (« 👁 Inviter un spectateur ») qui ouvre la fenêtre `watch`. Le texte de la fenêtre dit que le spectateur ne voit aucune main, et le bouton `pvp-copy-watch` copie le lien.
  - Toasts par différence des `id` : arrivée → « <nom> regarde la partie ». Un départ est différé de 5 s (`setTimeout`). Si le même `id` revient avant la fin du délai, aucun des deux toasts n'est affiché. Sinon → « <nom> a quitté ». Le compteur, lui, se met à jour tout de suite.
  - Style : ajouter `.pvp-spec` à côté de `.pvp-off` dans `index.src.html` (**CRLF**) (petit badge, même hauteur que l'horloge).

- [ ] **Step 7: Run tests to verify they pass**
  Run: `node build.mjs && node test/ui-pvp.mjs && node test/ui-offline.mjs`
  Expected : les deux tests UI passent, sans erreur jsdom.

- [ ] **Step 8: Commit**
  `git add src/netplay.js src/ui.js test/ui-pvp.mjs index.src.html && git commit -m "feat(pvp): spectator screen, watch links and live spectator count"`
  Puis `git diff --stat HEAD~1 -- src/ui.js` : le nombre de lignes doit correspondre aux modifications réelles (pas tout le fichier).

---

### Task 5: documentation et vérification complète

**Files:**
- Modify: `docs/PVP.md` (section « Salons, liens et changement d'appareil », ligne « Lien spectateur (plus tard) »)

- [ ] **Step 1: Update `docs/PVP.md`**
  Remplacer la ligne « Lien spectateur (plus tard) » par le comportement réel : un lien par siège, vue neutre sans différé (réservée aux parties amicales), 5 spectateurs au plus, liste mise à jour à chaque arrivée et à chaque départ, jetons conservés au redémarrage. Ajouter une ligne : « Différé et masquage jusqu'à la fin : à faire avant tout mode classé ou tournoi. »

- [ ] **Step 2: Run the full suite**
  Run: `node test/pvp.mjs && node test/server.mjs && node test/lifecycle.mjs && node build.mjs && node test/ui-pvp.mjs && node test/ui-offline.mjs && node test/rules.mjs`
  Expected : tous les tests affichent `OK`, et aucun échec.

- [ ] **Step 3: Commit**
  `git add docs/PVP.md && git commit -m "docs(pvp): spectator mode"`
