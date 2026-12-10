# Spectateur en partie PvP — conception

Date : 2026-12-10 · Branche : `feature/spectateur`

## Intention
Permettre à **un ami** de regarder en direct une partie PvP **amicale** (casu ou deck ouvert), sans y jouer. Pas de stream, pas de tournoi, pas de différé : on regarde par-dessus l'épaule, mais avec une vue **neutre** (aucune main visible).

## Objectifs
- Un joueur en partie peut partager un lien spectateur ; un ami connecté avec Discord l'ouvre et voit la partie en direct.
- Vue neutre : seules les informations publiques des deux camps.
- Les deux joueurs savent toujours qui regarde ; la liste (et le nombre) se met à jour **à chaque arrivée et à chaque départ** de spectateur.

## Non-objectifs
- Différé, mode tournoi, stream, spectateurs anonymes (sans compte).
- Chat ou réactions.
- Revoir une partie terminée (replay).
- Possibilité pour un joueur de refuser ou d'expulser un spectateur.

## Anti-objectifs (ce qui serait un échec même si « ça marche »)
- Une fuite d'information cachée vers le spectateur (main, carte cachée de combat, face cachée, Soutien recouvert, ligne de journal secrète, `uid`, graine, decklist hors deck ouvert, question posée à un joueur et ses options).
- Un spectateur capable d'influencer la partie (réponse, abandon, création de salon depuis la connexion spectateur, etc.).
- Un spectateur qui fait tomber la pendule, bloque la partie ou dégrade le serveur (Pi).

## Contraintes
- Serveur autoritaire sur le Pi ; Discord obligatoire (décision PvP existante) : le spectateur doit être connecté.
- Fichiers `server/`, `src/pvp/`, `src/netplay.js`, `docs/` en LF ; `src/ui.js` et `test/*.mjs` en CRLF (ne pas convertir).
- Pas de co-auteur Claude dans les commits.

## Approches envisagées
- **A. Par-dessus l'épaule** : le spectateur reçoit exactement les messages du joueur qui l'a invité (sa main comprise). Le moins de travail, mais l'adversaire subit un spectateur qui connaît une main.
- **B. Vue neutre** — **choisie par l'utilisateur** : vue sans propriétaire, aucune main visible. Équitable quel que soit l'ami, réutilisable plus tard pour un mode tournoi.
- (Écartée) Vue neutre différée : inutile pour un ami en partie amicale, et c'est la partie la plus lourde.

## Comportement décidé

### Lien spectateur
- Chaque siège a son **jeton spectateur** (128 bits, stocké haché comme l'invitation), créé au début de la partie : `watch[0]`, `watch[1]`. Un jeton par siège permet de savoir qui a invité, pour mettre son camp en bas *(mon choix)*.
- Les deux joueurs disposent, **pendant la partie**, d'un bouton « 👁 Inviter un spectateur » qui copie `…?watch=<jeton de son siège>`. Le jeton est envoyé au joueur dans `start` (y compris à la reprise).
- Le lien sert plusieurs fois, jusqu'à la fin de la partie. Après la fin : erreur « partie terminée ». Lien inconnu : même erreur générique que les invitations (rien à deviner).
- Pas de lien pendant l'attente d'adversaire (la partie n'existe pas encore).
- **Redémarrage du serveur** *(mon choix)* : les jetons `watch[0]` et `watch[1]` sont enregistrés en clair dans `Lobby.snapshot()` et relus par `restore()`. Les joueurs doivent pouvoir repartager leur lien après la reprise, et ce fichier (droits 600) contient déjà la graine serveur, qui est secrète. Les liens déjà partagés restent valables, et les clients spectateurs se reconnectent tout seuls. Un instantané ancien, sans ces jetons, en reçoit de nouveaux. Il faut adapter `test/lifecycle.mjs`.

### Regarder : par connexion, une seule fois par compte *(mon choix)*
- L'état « spectateur » est porté par la connexion. Le serveur tient aussi `this.watching : compte → { room, conn }` pour qu'un compte ne compte qu'une fois.
- Un deuxième onglet ordinaire (sans `?watch=`) du même compte ne ferme **pas** l'onglet spectateur.
- Un second `watch` du même compte, sur la même partie ou sur une autre, remplace l'ancienne connexion spectateur : elle reçoit `{ type: 'unwatched', reason: 'replaced' }`, puis la liste est mise à jour.
- Si le compte crée ou rejoint un salon depuis un autre onglet, il est **retiré** des spectateurs : son onglet spectateur reçoit `{ type: 'unwatched', reason: 'seated' }` et la liste est renvoyée à tous. Un compte assis ne regarde jamais.

### Arrivée d'un spectateur
- Message client `{ type: 'watch', token }`.
- Refusé si : compte non connecté (déjà impossible sur /ws), compte **assis** dans un salon (en attente ou en cours), compte qui est l'un des deux joueurs de cette partie, partie terminée, **5 spectateurs** déjà présents (`maxSpectators: 5` dans `DEFAULTS`).
- Un même compte ouvert dans deux onglets compte **une seule fois** ; la connexion la plus récente remplace l'ancienne (comme pour les joueurs).
- À l'arrivée : `{ type: 'spectate', names, mode, side, commit }` (`side` = siège de l'inviteur, affiché en bas), puis l'état courant, la pendule, et la liste des spectateurs.
- Une connexion spectateur n'accepte que `watch` (pour changer de partie) et `unwatch` ; tout autre message (`answer`, `concede`, `create`, `join`, `cancel`) → erreur `spectating`, sans effet. *(Créer ou rejoindre un salon exige d'abord de quitter la partie regardée.)*

### Vue neutre (serveur)
- `viewFor(g, viewer, …)` avec un `viewer` qui n'est aucun des deux joueurs (valeur `SPECTATOR = 2`) : `isVisible` renvoie déjà faux pour mains, cartes cachées, face cachée, Soutiens recouverts ; journal : les lignes avec `to` sont masquées.
- `HandleMap` : troisième table de poignées, partagée par **tous** les spectateurs de la partie (ils voient la même chose).
- Lieu : visible seulement si révélé (ou deck ouvert) ; decklists : seulement en deck ouvert.
- `combat.sides[pid].power` / `comboBonus` : calculés seulement à partir des Kicks face visible (`src/engine.js` 704-716). Ils ne révèlent rien et sont envoyés tels quels.
- Événements (`event`) : déjà publics, envoyés aussi aux spectateurs. Questions (`ask`) : **jamais**.
- Envoi : `flush` envoie la vue spectateur une seule fois par regroupement, puis la même chaîne à tous les spectateurs.
- Pendule (`clock`) et présence (`opponent` → pour les spectateurs : `player` avec `pid` et `connected`) envoyées aussi aux spectateurs.

### Départ d'un spectateur et mise à jour de la liste
- Un spectateur quitte en fermant l'onglet / perdant la connexion, ou via un bouton « Quitter » (`unwatch`).
- **À chaque arrivée et à chaque départ**, le serveur envoie à tous (deux joueurs + spectateurs) `{ type: 'spectators', list: [{ id, name }] }`. `id` est un identifiant opaque, propre à la partie et stable pour un compte : jamais l'identifiant interne ni celui de Discord. Le nombre affiché est `list.length`. Le client compare les `id` (pas les pseudos, qui peuvent être en double) pour savoir qui arrive et qui part *(mon choix)*.
- Toasts d'arrivée et de départ : si un même `id` part puis revient en moins de 5 s (simple reconnexion), aucun toast n'est affiché *(mon choix)*.
- Une perte de connexion d'un spectateur le retire **immédiatement** (pas de délai de grâce) ; s'il revient (reconnexion automatique du client), le client renvoie `watch` avec le jeton gardé en mémoire et il réapparaît.
- Quand un joueur se reconnecte (`resume`), il reçoit aussi la liste courante.

### Fin de partie
- Les spectateurs reçoivent `over` (sans `you`), avec le résultat et la graine révélée.
- Le salon terminé ne garde plus de spectateurs ; le jeton devient invalide.

### Interface spectateur (`src/ui.js`, `src/netplay.js`)
- `RemoteView` accepte `spectator: true` et `you = side` (camp de l'inviteur en bas). Main du bas : dos de cartes (la vue n'a pas de main, `hand: null` → dos), comme pour l'adversaire.
- Libellés : partout où il y a « Vous », « Votre camp », « Votre tapis », « À vous », « Votre temps », utiliser le pseudo du joueur du bas (`Camp de Toro`…).
- Bandeau : « 👁 Spectateur · Toro vs Kaiser », bouton « Quitter ».
- Zone de question : « Au tour de X… » (déterminé par la pendule `running`), ou « X a perdu la connexion… ».
- Aucune action de jeu : pas d'abandon, pas de conseils, pas de rapport de diagnostic (le journal reste consultable).
- Fin : « Toro gagne 23–16 » / « Match nul » / « Kaiser gagne par abandon / au temps / par forfait », pas de confettis « Victoire ».
- Page d'accueil avec `?watch=` : comme `?invite=` (conservé dans `sessionStorage` le temps de la connexion Discord), puis bouton « Regarder la partie ».

### Interface joueurs
- Bouton « 👁 Inviter un spectateur » dans la barre de la partie (copie le lien de son siège).
- Indicateur « 👁 2 » avec la liste des pseudos au survol / au toucher, mis à jour à chaque message `spectators` ; masqué quand il n'y a personne.
- Toast discret à chaque arrivée (« Léa regarde la partie ») et départ (« Léa a quitté »).

## Laissé au builder
- Emplacement exact des boutons et du compteur dans la barre de la partie (mobile compris).
- Structure interne des données spectateurs dans `Lobby` (par ex. `room.spectators: Map<userId, { conn, name, side }>`, `this.watching: Map<userId, room>`).
- Messages d'erreur en français dans `PVP_ERRORS`.
- Tests : ajouter dans `test/pvp.mjs` (vue neutre : aucune fuite) et `test/server.mjs` (arrivée, refus, limite de 5, départ → liste mise à jour, reconnexion, messages interdits, fin de partie). Test UI si `test/ui-pvp.mjs` s'y prête.
- Mise à jour de `docs/PVP.md` (section salons et liste des messages en tête de `server/lobby.mjs`).
