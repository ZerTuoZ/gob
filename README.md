# ⚡ FlipPulse — Détecteur de bonnes affaires (extension navigateur)

## v1.10.1 — correctif : les sources alternatives rejetaient tous les titres courts

- **Cause racine des estimations biaisées persistantes** : depuis l'enrichissement
  par la description (v1.10), le test de pertinence exigeait 60 % des tokens de la
  requête. Les titres courts des autres plateformes (« Omega constellation »,
  2-3 mots, sans « dial », « mens », « automatic »…) étaient tous rejetés →
  `n=0` sur Catawiki/Vinted/Leboncoin → repli systématique sur l'estimation
  ancrée sur le prix de l'annonce (signalée ⚠, mais souvent fausse).
- **Correctif** : correspondance floue (pluriels, références tronquées :
  « men » ≈ « mens », « 1502 » ≈ « 150230 ») et règle de secours
  « marque + un autre token du sujet suffisent » pour les titres courts.
- **Harnais de test** (`test/harness.js`, Node pur) : rejoue la vraie chaîne
  de marché (sources → computeMarket → evaluate) avec des réponses réseau
  simulées. Trois scénarios : `FP_MODE=catawiki-ok`, `FP_MODE=vinted-only`,
  `FP_MODE=all-fail` — tous vérifiés (médianes réalistes, verdicts cohérents,
  repli honnête et signalé quand tout échoue).

## v1.10 — enrichissement par la description de l'annonce

- Si le titre extrait est trop maigre (souvent réduit à la marque par les
  proxies japonais : « OMEGA »), l'extension va lire la **page de détail** de
  l'annonce (og:title, description, texte) et en extrait **marque + série de
  modèle + référence** (« OMEGA » + description → requête
  « omega constellation 1502 30 »).
- Requêtes bien plus précises sur WatchCharts / Catawiki / Vinted / Leboncoin,
  donc médianes fiables. Cache 6 h par page de détail.
- Planchers de marque appliqués après enrichissement.

## v1.9 — planchers de marque (montres) + outliers IQR

- **Plancher de valeur par marque** : une Omega portable ne se vend pas sous
  ~220 €, une Rolex sous ~1 500 €… Si une source produit une médiane en
  dessous du plancher, ses comparables sont des polluants (fausses, HS,
  bas de gamme) et la source est rejetée au profit de la suivante — c'est ce
  qui produisait des « Omega Constellation à revendre 57 € ».
- **Comparables « risqués » écartés** (« non testé », « sans garantie », copie…).
- **Outliers à la règle IQR** au lieu de [0,5–1,8 × médiane] : le filtre
  précédent vidait totalement le jeu quand les comparables étaient bimodaux
  (pollution bas de gamme + vraies ventes).

## v1.8 — eBay retiré comme source de données

- eBay bloquait trop souvent les requêtes (anti-bot) ⇒ source supprimée.
- Chaîne : **WatchCharts** (cote modèle, montres) → **Catawiki** (enchères
  expertes en cours) → **Vinted** → **Leboncoin** (prix demandés, −15 %) →
  estimation locale (dernier recours, signalée).
- eBay reste une **plateforme de revente** dans le tableau « Où revendre ? »
  et les badges s'affichent toujours sur les pages eBay.
- Autorisations réseau eBay retirées du manifest.

## v1.7.1 — correctif critique : les sources de secours s'exécutent quand eBay est bloqué

La v1.7 avait un retour anticipé : eBay bloqué (vérification anti-bot) ou
injoignable ⇒ estimation locale immédiate, sans jamais interroger
Catawiki/WatchCharts/Vinted/Leboncoin — précisément le cas où elles servent.
Corrigé : la chaîne de secours tourne dans tous les cas. Cache eBay
invalide (nouveau préfixe) pour éliminer les données polluées des versions
antérieures.

## v1.7 — sources de marché multiples (plus dépendant d'eBay)

Quand eBay vendu est trop maigre (< 4 ventes comparables), l'extension
interroge automatiquement, dans l'ordre :

1. **WatchCharts** (montres) : cote de marché réelle du modèle identifié.
2. **Catawiki** : enchères expertes en cours (plancher fiable pour montres
   et objets de collection).
3. **Vinted** : prix demandés, −15 % appliqués (demandé ≈ réalisé).
4. **Leboncoin** : prix demandés, −15 % appliqués.
5. **eBay actifs** : prix demandés, −20 % appliqués.
6. Estimation locale (dernier recours, signalée « ⚠ estimation »).

La source utilisée est affichée dans le badge (« 📊 Source : … »), avec mise
en cache 6 h par source et requête.

## v1.6 — titres Jauce japonais → vraies requêtes eBay

- **Récupération du vrai titre** : sur une page de détail sans titre lisible,
  l'extension lit `og:title` / `<title>` (suffixe « - Jauce » retiré).
- **Mots latins sauvés des titres japonais** : « OMEGA コンステレーション
  1502.30 自動巻き » donne la requête eBay « omega 1502 30 » (marque + réf)
  au lieu d'un repli sur estimation locale — c'est ce qui rendait les
  estimations Jauce non concluantes.
- **Lignes d'enchère ignorées** : les mots de « Bid: … Time left: … » ne
  polluent plus les requêtes.
- **Fiabilité réseau** : timeouts (20 s background, 25 s message, 60 s par
  analyse) — plus jamais de badge « Analyse en cours… » figé ; en cas de
  dépassement, verdict rendu sur estimation locale signalée.

## v1.5 — comparables watches dépollués (EN + composants)

- **Filtres bilingues FR/EN** : « for parts », « not working », « spares »,
  « defective », « junk », « donor »… écartés comme les équivalents français.
- **Pièces détachées de montres exclues** : un comparable qui parle d'un composant
  (dial, crown, movement, bezel, case back, link…) sans désigner une montre
  complète n'est plus compté — c'est ce qui écrasait la médiane d'une Omega
  Constellation à ~200 €.
- **Marchés distincts** : modèles femme et incompatibilités quartz/automatique
  écartés selon le sujet analysé.
- **Tokens de dimension ignorés** dans les requêtes eBay (« 35mm » faisait
  échouer le test de pertinence sur les vraies annonces).
- Les ventes écartées pour ces raisons sont comptées dans le badge
  (« X vente(s) écartée(s) : pièces détachées, HS… »).

## v1.3 — Jauce corrigé

- **Devise yen complète** : « 16,800 JPY », « 5,000 yen », « ¥5,000 » sont tous
  reconnus et convertis en euros (avant, le mot « yen » n'était pas détecté).
- **Adaptateur Jauce dédié** : le site étant en tableaux HTML, les lignes de
  tableau contenant un lien d'enchère + un prix sont ciblées directement
  (plus la détection automatique en secours), et le badge s'insère dans une
  cellule du tableau.
- **Titres japonais** : quand le titre ne permet pas de construire une requête
  eBay (caractères japonais), le badge s'affiche quand même avec une estimation
  locale au lieu de « Titre non exploitable ».

## v1.2 — prix de revente réalistes (fini les faux bénéfices)

Les comparables ne sont plus pollués par le neuf et les vieilles ventes :

- **Ventes d'occasion uniquement** : les ventes « neuf », « scellé »,
  « reconditionné », « avec étiquette » sont **exclues** du calcul (une occurrence
  de « comme neuf » reste acceptée, c'est de l'occasion).
- **Ventes récentes uniquement** : seules les ventes terminées des
  **60 derniers jours** (réglable) sont prises en compte ; la date de chaque vente
  (« Vendu le 12 déc. 2024 », « Sold 3 Dec 2024 », année implicite acceptée) est
  lue et filtrée.
- **Verdict basé sur le scénario prudent** : la marge affichée et le verdict sont
  calculés sur le **quartile bas** (25 % des ventes les moins chères), plus sur la
  médiane optimiste. « Prix d'achat max conseillé » aussi.
- **Valeurs aberrantes resserrées** : les ventes hors [0,5 × ; 1,8 ×] de la
  médiane sont ignorées.
- **Honnêteté avant tout** : s'il y a trop peu de ventes d'occasion récentes,
  le badge affiche « Données insuffisantes » plutôt qu'un bénéfice inventé.
- **Estimation locale recentrée** : quand eBay est injoignable, l'estimation
  suppose que l'article se revend **autour de son prix d'annonce** (0,92–1,07 ×),
  pas 30 % au-dessus comme avant.
- Le badge détaille combien de ventes ont été exclues (neuf / trop anciennes).

Affiche sous chaque annonce (Vinted, Leboncoin, eBay, Catawiki, Jauce…) un badge
FlipPulse : **marge nette de revente, verdict d'achat, vitesse de revente, et où
revendre au meilleur prix**.

## v1.1 — corrections

- **Fini « Impossible de joindre eBay » sans analyse** : si eBay est bloqué (403
  anti-robot) ou injoignable, l'extension bascule sur une **estimation locale**
  (catégorie, marque, état du titre) et affiche quand même un verdict, signalé
  comme estimation. Les requêtes eBay sont aussi passées sans cookies puis avec,
  avec en-têtes navigateur, pour réduire les blocages.
- **Où revendre ?** : le badge classe désormais **eBay, Vinted, Leboncoin et
  Catawiki** par **marge nette estimée** (frais de vente déduits) avec la vitesse
  de vente typique de chaque plateforme (⚡ rapide, ⏱ modérée, 🐌 lente). La
  meilleure option est marquée ★.
- **Sélecteurs mis à jour** (Vinted `item-card`, Leboncoin `adcard`, eBay
  `s-card`) + **détection automatique de secours** des cartes si le site change
  de HTML.
- ebay.com accepté en plus d'eBay.fr (utile pour les articles Jauce/internationaux).

## Comment ça marche

1. Chaque annonce visible est lue (titre, prix, port).
2. L'extension interroge les **ventes terminées d'eBay** (requêtes espacées via le
   service worker, cache 6 h) : prix médian, fourchette 25–75 %, rythme de vente
   mensuel, offres concurrentes en ligne.
3. Verdict : 🔥 Très bon achat, ✅ Bon achat, 🤝 À négocier, ⛔ À éviter,
   ⚠️ Prix suspect, 🔧 Pièces/HS — avec marge nette, scénario prudent (25 % bas),
   et **prix d'achat max conseillé**.
4. Si eBay ne répond pas : estimation locale affichée avec un avertissement clair.

## Installation (Chrome / Edge / Brave)

1. `chrome://extensions` → **Mode développeur**
2. **Charger l'extension non empaquetée** → dossier du dépôt
3. Va sur Vinted, Leboncoin, eBay, Catawiki ou Jauce.

Firefox : `about:debugging` → « Ce Firefox » → « Charger un module
complémentaire temporaire » → `manifest.json`.

## Réglages (popup → « Ouvrir les réglages »)

- Frais de revente (%), port par défaut, seuils ROI/marge, nombre mini de ventes
  comparables, taux de change (JPY/USD/GBP), activation par site, mode debug.
- **Sites personnalisés** : ajoute n'importe quel site (hôte + sélecteurs CSS)
  dans le champ JSON — l'extension demande l'autorisation d'accès et s'adapte.

## Limites

- eBay peut exiger une vérification : ouvre ebay.fr, valide, recharge la page.
  En attendant, l'analyse utilise l'estimation locale (moins précise).
- Les prix Catawiki/Jauce affichés sont des enchères en cours : le prix final
  peut être plus élevé.
- Estimations indicatives, pas une garantie de revente.
