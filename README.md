# ⚡ FlipPulse — Détecteur de bonnes affaires (extension navigateur)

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
