# Dojo des Songes : version mobile (25/11/2026)

Ajout sans toucher à `ui.js` ni à `index.src.html` :

- `mobile.css` : mise en page téléphone (`@media (max-width: 700px)`, portrait) + style de l'aperçu en grand. `build.mjs` l'ajoute à la fin de la feuille de style (il gagne à spécificité égale).
- `mobile.js` : dernier module du build. Appui long (400 ms) sur une carte (`[data-uid]`, `[data-insp]`, `[data-def]` dans l'éditeur) = carte en grand, qui reste ouverte jusqu'à un tap. Il s'appuie sur `window.__dojo` (`inspectorHTML()` / `previewDef()`), donc le contenu est celui de l'inspecteur. Une carte adverse face cachée ne révèle rien. Souris ignorée (l'inspecteur au survol reste pour l'ordinateur).
- `build.mjs` : `mobile` ajouté à `ORDER`, injection de `mobile.css`.

Disposition mobile : **tout tient sur un écran, sans défilement** en temps normal (`.game` = 100dvh, cartes miniatures dont la taille suit `--ch` = 6,8 % de la hauteur d'écran). En-tête sur 2 lignes (Decks · nuits · outils / Vous · phase · Bot), camp adverse en miroir (son Arène touche le combat), zones étiquetées en vertical, Lieu réduit à son nom, Main en bas, barre de décision compacte. Inspecteur masqué (remplacé par l'appui long) ; Journal = volet qui s'ouvre avec le bouton ☰ (ajouté par `mobile.js`).

`mobile.js` retouche aussi le DOM après chaque rendu (MutationObserver) : cache la liste de cartes de la barre de décision quand ces cartes sont déjà touchables sur le plateau, raccourcit le titre du mulligan, numérote sur la Main l'ordre de sélection du mulligan. Attention : ne jamais écrire dans le DOM sans test d'égalité (sinon boucle infinie de l'observateur).

Plateau trop haut (06/12/2026, capture d'un téléphone de 719 px utiles en pleine Baston : deux rangées de Kicks, aide « impossible » et bouton sur deux lignes) : `.board` coupait le bas (`overflow: hidden`) et la barre de décision était inaccessible. `.board` défile désormais verticalement (`overflow: hidden auto`), et `mobile.js` le fait descendre jusqu'en bas à chaque nouvelle question (`shownReq`), pour que les boutons soient visibles ; on remonte au doigt. Vérifié sous Chromium headless (413 × 719, tactile) : barre entière visible, aucun changement quand tout tient.

Publication : la page a été modifiée directement par `edit_version` (CSS ajouté avant `</style>`, code de `mobile.js` inséré dans des blocs `{ }` après `window.__dojo = ui;`). L'ancien bloc CSS mobile y reste neutralisé (`max-width: 0px`) : un `node build.mjs` suivi d'une republication le fera disparaître. Un `node build.mjs` donne le même comportement.

Vérifié sur maquette (Chrome tactile, 360 à 412 px de large, 640 à 820 px de haut : pas de défilement, sauf 1 à 10 px sur écrans de 640 px en plein combat) : appui long ouvre l'aperçu, le relâchement ne déclenche pas l'action de la carte, un tap ferme, un tap court agit normalement, un glissé n'ouvre rien. Non testé sur un vrai iPhone.

Toutes tailles de téléphone (10/12/2026, signalement « je ne peux pas défiler » sur le site du Pi) :
- La Main et la barre de décision sont collées en bas du plateau (`position: sticky`) ; seul le reste (camps, combat) défile derrière. `mobile.js` mesure la hauteur de la barre à chaque rendu et à chaque redimensionnement (`--prompt-h`), et la Main se pose juste au-dessus.
- Le plateau s'ouvre en bas, puis n'y reste que si le joueur y était : remonter voir l'adversaire n'est plus annulé par chaque nouvelle question (avant, chaque Kick ramenait de force en bas).
- La mise en page téléphone s'applique aussi en paysage (`(orientation: landscape) and (max-height: 500px)`), avant c'était la mise en page ordinateur, haute de 2 200 px : en-tête sur une ligne, intitulé de la Main au-dessus des cartes, boutons de décision sur deux colonnes.
- En-tête resserré sous 380 px et 340 px de large (« Decks » chevauchait les lunes).
- Barre de décision : jusqu'à 46 % de la hauteur (50 % en paysage), boutons plus serrés ; au-delà, elle défile elle-même au doigt.
Vérifié sous Chromium headless tactile, en jouant une partie entière à chaque taille : portrait 320×568, 360×640, 375×667, 360×740, 390×664, 393×700, 412×732, 414×736, 390×844, 412×915, 430×932, 600×960 ; paysage 568×320, 640×360, 667×375, 740×360, 844×390, 915×412, 932×430. Partout : glissé du doigt qui fait défiler, aucun débordement horizontal, page elle-même immobile, Main visible, en-tête sans chevauchement. Seule limite : en 568×320 (iPhone SE en paysage), les 5 boutons du Crépuscule ne tiennent pas d'un coup et la barre défile pour atteindre le dernier. Non testé sur un vrai Safari iOS.

Jeu coupé en bas sur Android (10/12/2026, capture d'un téléphone en Chrome, barre d'adresse masquée) : le jeu s'arrêtait ~100 px au-dessus du bas de l'écran, ciel étoilé visible dessous, barre de décision tronquée et rien à faire défiler. Cause : `body:has(.game)` avait `height: 100%` + `overflow: hidden` ; sous Chrome Android, 100 % reste la hauteur avec la barre d'adresse alors que `.game` fait 100dvh (hauteur réelle), donc le body coupait le bas du jeu. `html` et `body` prennent maintenant 100dvh. Reproduit sous Chromium headless en forçant `html` à 686 px pour un écran de 787 px (body coupé à 686, dernier bouton intouchable), corrigé (body 787, bouton touchable).
