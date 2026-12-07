# Dojo des Songes — simulateur Dreamland TCG (FDS1, règles v1.1)

Site statique pour jouer à Dreamland TCG contre des bots (Débutant heuristique, Expert ISMCTS).

- **Page publiée** : https://claude.ai/artifact/AhQ78ZgPLhD2sZxCv7oT14 (artifact « Dojo des Songes », privé à Théault)
- Pour la modifier depuis une autre conversation : récupérer ces sources, modifier, rebâtir, puis publier avec l'outil Artifact en passant cette URL (`url`), après l'avoir lue (`action: read`). Capabilities (db, downloads, user) à conserver.

## Fichiers (ordre de build)
| Fichier | Rôle |
|---|---|
| `official.js` | Textes officiels des cartes (map num → [condition, texte]), tirés de l'API app.dreamlandtcg.com |
| `data.js` | Définition des 178 cartes (Persos, Kicks, Soutiens, Lieux) ; applique `official.js` ; validation de deck (4 exemplaires maximum par carte, Persos compris) |
| `effects.js` | Effets de cartes, déclencheurs de fin de combat, contres (`counterOptions`) |
| `engine.js` | Moteur asynchrone : nuits, Baston, combats, Combos, contres (`offerCounter`, R1), mulligans R69/R70, Soutiens en piles, `kickForce` / `liveMarker`, suivi de diagnostic (`trace`, `report`) |
| `bot.js` | Bot Débutant (heuristique) ; ignore les options `blocked` (`withoutBlocked`) |
| `expert.js` | Bot Expert **ISMCTS** (voir ci-dessous) + `VALUE_MODEL` logistique |
| `fx.js` | Hooks d'effets visuels |
| `deckio.js` | Import/export de decklists (format `1 039/FDS   # NOM`) |
| `store.js` | Préférences / sauvegarde locale |
| `art.js` | Images des cartes en IndexedDB (locales) |
| `ui.js` | Interface, journal, inspecteur, builder, workers Expert, bouton « Rapport » |
| `index.src.html` | Gabarit HTML + CSS (`/*BUNDLE*/`, `MAT_DATA_URI`) |
| `build.mjs` | Assemble tout en `dist/index.html` (site public) et `dist-artifact.html` (claude.ai) (modules → IIFE, worker Expert en blob) |
| `test/replay.mjs`, `test/decks.mjs` | Rejeu d'un rapport de diagnostic ; decks de test (dont J1) |
| `test/bot_regressions.mjs`, `test/fixtures/` | Régressions des bots sur quatre rapports réels (les trois premiers enregistrés avant la correction de Puzzle Village) |
| `tools/expert/probe.mjs` | Relance la recherche de l'Expert sur une décision d'un rapport (graines, budgets) |
| `tools/expert/paired.mjs` | Compare les options d'une décision sur des parties appariées (suite jouée par le bot ou par la recherche) |
| `tools/duel.mjs` | Ancien bot heuristique contre nouveau, donnes échangées, decks de `decks/ref/` ou deck d'un rapport |

`assets/mat.webp` (tapis, binaire) n'est pas stocké ici : sans lui, `build.mjs` utilise un aplat (`MAT_COLOR`, défaut `#1b2147`). La version publiée utilise le tapis (image fournie par Théault) ; pour rebâtir à l'identique il faut ce fichier.

## Bot Expert (ISMCTS, 24/11/2026)
Rejoue la partie jusqu'à la décision, détermine les infos cachées (decklist adverse inconnue : devinée à partir des cartes vues), puis construit un arbre d'information (UCB à comptage de disponibilité, bonus a priori du bot heuristique, rollouts heuristiques tronqués à l'horizon + `VALUE_MODEL`, coups adverses minimisés). Choix final = option la plus visitée ; les stats des workers sont fusionnées (`bestOf`) ; arrêt anticipé si > 85 % des visites (≥ 200 sims).

Mesures sous Node (parties automatiques, decks aléatoires d'archétypes, 120 sims/décision, mêmes decks échangés côté et premier joueur) :
- ISMCTS vs bot heuristique : 28–12 (70 % ± 14).
- ISMCTS vs ancien Monte-Carlo à plat : 33–27 sur 60 (55 % ± 12,6), Renommée moyenne 10,2 – 11,1. Avantage faible, non significatif à ce volume.

## Bot heuristique : mulligans, entrée dans l'Arène, Baston (24/11/2026)
- **Mulligans** (le choix multiple n'est pas cherché par l'Expert, c'est donc l'heuristique qui décide) : Persos par simulation du développement des 4 premières nuits sur 24 ordres de pile tirés au hasard ; Songe par valeur de carte rapportée au Groupe du deck (`MULL_MARGIN`).
- **Entrée dans l'Arène** : valeur = Aura + Combo + capacité utile (`ENTRY_ABILITY`) × nuits restantes. Jerzey entre en nuit 1 dans 100 % des parties (43 % avant).
- **Baston** : le risque d'un dégât adverse est chiffré sur toute l'Arène (Asmodheus renvoie le combattant et chaque Perso d'Aura ≤), via `damageValue(g, w, id, cible)`. La Main adverse n'est plus lue : a priori de 0,5 Kick de dégât. La Puissance d'un adversaire à Main inconnue est mise à l'échelle sur ce qu'il a réellement produit (`g.s.fights`, `scaleOf`, borné 0,8–2).
- Mesures : miroir J1 contre l'ancien bot ≈ 50 % (pas de gain mesurable bot contre bot, la correction vise les adversaires plus forts que le bot) ; scénario de la nuit 5 du rapport : face à un adversaire ayant déjà montré 23 à Aura 4, le bot passe sa Baston au lieu de combattre avec Asmodheus.

## Bots : corrections et mesures (30/11/2026)
- **Expert** : options cherchées par clé sémantique (exemplaires identiques fusionnés, cartes vues `seenBy` gardées à leur place). `withoutWasted` retire de la recherche des coups presque toujours perdus, jamais la réponse de l'heuristique ni les choix d'un humain : entrer sans personne à faire entrer, Perso qui partage son nom sans gain, Sabba avant le premier Kick (sauf contre « Glace »), Fan Boy sans cible utile, Soutenir sans Soutien ou avant la recherche du Lieu. Le rapport donne, pour chaque décision cherchée, le palier, les simulations, les visites et `w/n` par option.
- **Heuristique** : Puissance adverse bornée par la taille publique de la Main (`kickCards`), cible de Fan Boy, Téléportation d'Isaak si le gain net est positif (`isaakGain`), pas de Kick dans un combat perdu sauf effet durable (`hopeless`, `lastingKick`).
- **Mesures du bot simple** (`tools/duel.mjs`, avant ces changements → après) : 54,4 % ± 0,8 sur les decks de référence (4000 parties), 58,7 % ± 0,9 avec le deck Titan du rapport (5040 parties). Ces chiffres ne prouvent rien sur l'Expert. Expert contre Expert : 53,2 % ± 3,3 sur 476 parties à budget réduit (60/40/30 simulations), dans la marge : pas de gain démontré.
- **Écartés ou reportés** : pondération de `deckCardValue` par la probabilité de combattre et les Teams (49,2 % ± 0,9, aucun gain) ; garde-fou « ne quitter l'heuristique qu'avec une marge » (reporté, les mesures ne montrent pas de manque de simulations) ; préférer un Kick au dégât utilisable (parties appariées : aucun avantage mesuré).

## Refus de cible : Sonic et Alana (04/12/2026)
Rapport 148668291 (deck « Sonic / Puzzle Village », perdu 1-19 par l'Expert) : le bot faisait entrer Neil au lieu de Sonic en nuit 1 (même valeur, l'ordre de la Réserve décidait), Alana protégeait un Perso de la Réserve et des Persos exposés entraient en nuits 2 à 4. Le plan du deck : tant qu'aucun Perso de l'Arène n'est ciblable, l'adversaire ne peut pas combattre.
- **Heuristique** : `denialValue` vaut `DENIAL` (5) par nuit restante quand l'Arène est entièrement couverte (Sonic, plus un Perso couvert chaque nuit par la Boîte invisible). L'entrée (`enterPick`), Rejoins-nous ! (`finNuitGain`) et les téléportations comptent ce qu'elles font perdre ou gagner. Un Perso seul ne compte que si son partenaire (Alana pour Sonic, Sonic pour Alana) peut encore le rejoindre. La Boîte invisible couvre le Perso exposé de plus forte Aura, dans l'Arène ou sur le point d'y entrer (`boxCands`) ; l'Expert ne cherche plus les autres options.
- **Mesures** (adversaires joués par le bot simple d'avant, donnes appariées, deux premiers joueurs) : le deck du rapport passe de 28 % à 56 % de victoires contre les 10 decks de référence et le Feu Titan du rapport (+28,3 ± 2,4 pts, 2200 parties appariées ; `DENIAL` 4 : +20,7, 6 : +24,5, 8 et plus : 3 % de victoires car Asmodheus n'entre plus). Joué par l'Expert (60/40/30 simulations) contre le Feu Titan : 45,9 % → 73,5 % (+27,6 ± 4,9 pts, 300 donnes). Killer et Dolche (Sonic sans Alana) : inchangés à l'identique ; Kill Stars (Alana sans Sonic) : −0,3 ± 0,5 pt ; duel sur les decks de référence : 49,92 % ± 0,49.
- **Écartés** : bonus d'entrée propre à Sonic (Killer −2,7 ± 1,7) ; compter Puzzle Village +1 et Se débarrasser des inutiles −X dans `estimatePower` (deck du rapport −7,4 ± 2,1, Killer −2,4 ± 1,4 : le bot attaque trop) ; attaques forcées de Sonic et Alana (40 à 56 % contre 68 % sans) ; garder Asmodheus hors du recyclage de Puzzle Village (aucun effet). Non faits : chercher les entrées dans l'Expert (sans caractéristique de refus de cible dans `VALUE_MODEL`, la recherche défairait la règle) ; réentraîner `VALUE_MODEL`.
- **Tempo Temperus** (rapport 933282115, perdu 1-14 : en nuit 4, le Locki adverse contre la Boîte invisible, Alana exposée perd deux combats) : le moteur suit maintenant le texte de la carte, « ciblez dans l'Arène un Perso », le sien ou un adverse ciblable (Huam peut rediriger). `tmp.protected` retient le joueur qui l'a posée : seuls ses effets peuvent encore renvoyer, exiler ou échanger ce Perso. Sur un Perso adverse, son propriétaire ne peut donc plus le faire partir (`selfLocked`) : Locki, Neil, Riba ne s'exilent plus pour contrer, Debordman ne s'exile plus à la place du dégât ; les capacités qui ne font que retourner le Perso (Charly, Sabba, Fukmi, Flam, Geriko) restent possibles. Le bot pose Tempo sur le Locki adverse avant d'activer Alana (`boxCounter`), sinon sur son propre Perso de plus forte Aura, jamais sur un autre Perso adverse. Mesure (heuristique, même moteur, adversaires joués par le bot d'avant avec le seul filtre « ses Persos ») : Feu Titan du rapport +0,3 ± 0,2 pt par donne (2000 donnes), 10 decks de référence + Titan +0,17 ± 0,11 (300 donnes chacun ; seuls Glace et Titan, qui alignent Locki, bougent). Dans la partie 2 le bot avait renvoyé Tempo au mulligan et ne l'a repioché qu'en nuit 6. Non faits : valeur de Tempo au mulligan face à un Locki, Tempo sur Riba ou Debordman adverses avant un combat, coût de la sortie du refus de cible face à un Asmodheus adverse (nuit 5 de la partie 2).

## Entrées : Groupe vide et balayages (06/12/2026)
Rapport 368330419 (deck « La revanche des Sith », perdu 6-18 par l'Expert contre le Feu Titan) : Sealvia (Tornado Megapunch) n'est jamais entrée. En nuit 3, l'Arène adverse ne comptait que des Persos d'Aura < 3 (Jerzey, Pauly, Riba, Frères, Locki), mais l'entrée lui préférait Locki : la faire entrer renvoie Sealvia (Je suis ton nouveau boss) (R40), dont la capacité de recrutement restait comptée pour 4 nuits alors que le Groupe était vide.
- **Heuristique** : `liveEntryValue` (entrées, téléportations, Isaak) ne compte la capacité d'un recruteur du Groupe (`GROUPE_RECRUITERS`, Sealvia 1) que pour les nuits que le Groupe peut encore nourrir. Un Combo qui balaie l'Arène adverse (`ARENA_SWEEPS` : Asmodheus, Lion Aqua Testamento) ajoute `SWEEP_WEIGHT` (0,3) × son dégât au-dessus d'un dégât simple (`damageValue` sur la meilleure cible ciblable) par nuit restante. `entryValue` (mulligan, développement) ne change pas. Test E3 dans `test/bot_regressions.mjs`.
- **Mesures** (adversaires joués par le bot simple d'avant, donnes appariées, deux premiers joueurs, 1000 donnes par adversaire, 10 decks de référence + Feu Titan du rapport) : deck du rapport +11,8 ± 1,0 pts ; Kill Stars (Lion) +5,4 ± 0,7 ; Feu (Asmodheus) +0,3 ± 0,1 ; Dolche +0,4 ± 0,4 ; Killer 0,0 ± 0,2. Duel sur les decks de référence : 50,8 % ± 0,3 (8000 parties). Joué par l'Expert (60/40/30 simulations) contre le Feu Titan : 28,7 % → 52,3 % (+23,7 ± 6,4 pts, 300 donnes).
- **Écarté** : le même bonus pour tout Combo à dégât (Arka, Attila, Sacha…) : Dolche −3,0 ± 0,7 ; Tornado Megapunch dans `ARENA_SWEEPS` : Dolche −1,4, deck du rapport sans effet (le Groupe vide suffit à la faire entrer). Poids 0,15 / 0,3 / 0,5 indiscernables.
- **Recherche des entrées par l'Expert** : la question « enter » (choix multiple, jamais cherchée jusque-là) devient un choix unique parmi les 4 meilleurs ensembles de l'heuristique (`Bot.entryChoices`, `searchable` dans `expert.js`, budget « kick »), à la racine comme dans l'arbre ; deux exemplaires d'un même Perso sont le même coup (`optionKey`). Mesure (Expert 60/40/30 contre l'Expert sans cette recherche, adversaire joué par le bot simple, 600 donnes par série) : paires de decks au hasard (decks de référence, deck du rapport et Feu Titan) +4,8 ± 3,7 pts (73,8 % → 78,5 %) ; deck du rapport contre le Feu Titan −2,8 ± 4,5 (non significatif). Un filtre qui gardait le refus de cible de l'heuristique a été essayé puis retiré (sans effet sur la nuit 2 de la partie, non mesuré).
- **Rapport 985689245** (deck « La revanche des Sith » contre « Toro Asmodheus », perdu 5-23) : en nuit 4, l'heuristique faisait entrer Dolche (« Kaiser ») face à Toro Picana, dont le Combo passe alors à +10, au lieu d'Arka, à égalité de valeur (14,7) ; en nuit 2, l'Expert terminait le Crépuscule sans entrée parce que ses rollouts faisaient entrer Locki. Avec la recherche des entrées : Arka 33,3 % contre Dolche 15,8 % (4 × 4 × 900 sims), et une entrée en nuit 2 (Alana 53,1 %). Mesure face au deck Toro du rapport (Expert 60/40/30 avec et sans cette recherche, adversaire joué par le bot simple, 200 donnes × 4 parties) : Dolche +4,6 ± 1,9 pts, deck du rapport +0,3 ± 2,0, Attila Band −1,7 ± 1,5. Écarté : un malus d'entrée pour un Seigneur, Kaiser ou Duc face à un Toro visible (bot simple : Dolche +2,1, Attila −1,2 ; Expert avec la recherche, poids 2 : deck du rapport −5,2 ± 1,3, Attila −2,2 ± 1,0 ; poids 0,5 : neutre).
- **Passes de la nuit 4** (#134 et #136, Provoc' de Toro sur Alana) : pas une erreur. La recherche (4 graines × 3500 sims) choisit « Je passe » à chaque fois, et le rejeu apparié (`paired.mjs`, politique bot, 400 mondes) le place devant les Kicks posés par l'heuristique (+1,0 ± 0,7 pt, Renommée +0,75), Libérer son potentiel à peine mieux (+1,9 ± 0,8). Les deux méthodes divergent fortement sur la valeur de la position (58 % contre ~1 %).

## Rapport de diagnostic (24/11/2026)
Bouton **Rapport** dans le panneau Journal : copie (ou télécharge) un JSON `{ config, answers, result, trace, log }`. `trace` (hors journal de partie) contient chaque décision (`#n joueur type → choix`), les raisons du bot (`↳ paires`, `entrée`, `passe`, écarts de l'Expert) et l'état complet (Arène, Réserve, Main) au début de chaque nuit et de chaque combat. Rejeu : `node test/replay.mjs rapport.json` vérifie que `config + answers` reproduisent la partie à l'identique puis imprime le suivi. Le suivi n'est actif que dans la vraie partie (`trace: true`), pas dans les mondes simulés de l'Expert.

## Rebâtir et publier
```
mkdir dreamland && cd dreamland   # y mettre tous ces fichiers + package.json {"type":"module"}
node build.mjs                    # → dist/index.html (~1,06 Mo avec le tapis)
```
Puis publier `dist-artifact.html` avec l'outil Artifact : claude.ai ajoute lui-même doctype et viewport, `dist/index.html` les contient déjà pour le site public (URL ci-dessus).

## Points de règles tranchés (voir aussi exceptions-aux-regles.md)
- **R1** : un contre est une capacité activée, donc contrable à son tour (Locki), dans la limite de « une fois par nuit ». Contré, il n'annule rien mais son coût reste payé. Exception : Ne me déçois pas ! et Sauvé de justesse, déjà contrables à la pose du Kick.
- **R56** : la redirection de Huam et le contre de Debordman (obligatoire, une fois par nuit) sont des capacités activées, donc contrables.
- **Combattant** : il ne peut pas activer une capacité (contre compris) qui lui fait quitter le combat avant sa fin. Restent permis les textes qui déplacent « votre combattant » (Malice du corbeau, Sauvé de justesse…).
- **R69/R70** : deux mulligans (Songe 7 cartes, puis Persos 3), cartes remises sous leur pile dans l'ordre cliqué, premier joueur d'abord, Songe repioché avant le choix des Persos.
- **R68** : Envie de sang copie tout marqueur [+X] à sa valeur du moment (ordre Étalé/Envie choisi par le joueur si les listes diffèrent). Neil (Épée Diderot) ajoute la Force globale complète du Kick (marqueurs continus compris).
- **R64/R65** : options impossibles visibles, marquées « — impossible : raison » ; le joueur peut se tromper.
- Carte face cachée = carte vierge (ni nom, ni Aura, ni mot-clé). Malice du corbeau : une fois par nuit. Nathalie ne bloque que le texte du Combo, pas le bonus de Force. Fin de baston = fin de combat.
- Rafaelo : une fois par nuit, optionnel ; Fiesta Féline se déclenche aussi via Young Infinity.
- Soutiens : 2 zones, empilables, les couverts comptent comme face cachée ; mots-clés Team définitifs mais l'effet exige le Soutien visible.
- Rejoins-nous : Aura ≤ nuit ; Sauvé in extremis : Aura ≤ nuit + 1.
- Ouvert : Jung (copie de capacité de Lieu).
## Pages légales et déploiement (25/11/2026)
- `server/legal.mjs` : conditions d'utilisation et politique de confidentialité. `node build.mjs` les génère dans `dist/conditions/index.html` et `dist/confidentialite/index.html` (nginx les sert sur `/conditions` et `/confidentialite` sans configuration). Tant que le jeu en ligne n'est pas sur la branche, les textes l'annoncent « à venir », sans liens vers `/contact` ni `/compte`. Le nom du responsable vient de la variable GitHub `OPERATOR_NAME` (facultative).
- Déploiement : le workflow envoie une archive `.tar.gz` de `dist/` au compte `dojo-deploy` du Pi. Le script côté Pi est versionné dans `deploy/dojo-deploy` (accepte aussi l'ancien envoi d'un `index.html` seul ; refuse liens, chemins absolus ou `..`, archives de plus de 200 fichiers ou 60 Mo). À installer en root avant le premier déploiement : `install -o root -g root -m 755 deploy/dojo-deploy /usr/local/bin/dojo-deploy`.
