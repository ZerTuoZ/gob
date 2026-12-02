# ⚡ FlipPulse — Extension navigateur (Analyseur de Rentabilité Achat-Revente)

Transformé depuis l'analyseur web FlipPulse en **extension Chrome / Edge / Firefox (Manifest V3)**.

## Ce que fait l'extension

- **Sous chaque annonce** (résultats de recherche, listing) elle injecte un badge FlipPulse :
  - 🟢 **TRÈS BON ACHAT** / **BON ACHAT** / 🟠 **À NÉGOCIER** / 🔴 **À ÉVITER**
  - **Marge nette estimée** (+X € / ROI %) après frais de plateforme, livraison et douane
  - **Vitesse de revente** : « Se revend vite (~2-7 j) », « modérée (~10-21 j) », « lente (30-60+ j) »
  - Clic sur le badge → détails : estimation par plateforme (Catawiki, eBay, Vinted, Leboncoin),
    prix d'achat max conseillé, risques, lien vers les **ventes réussies eBay**.
- **Pages produit** : un panneau FlipPulse complet en bas à droite avec coûts ajustables
  (frais %, livraison, douane) recalculés en direct.
- Détection automatique : catégorie (montres, mode, tech, collection, maison), état
  (neuf → pour pièces), marque premium (Rolex, Chanel, Jordan, Lego…), boîte/papiers,
  **mots-clés à risque** (bloqué iCloud, HS, copie, pour pièces…).
- Conversion automatique des prix en **¥ (Jauce / Yahoo Auctions / Buyee)** vers l'€.

## Sites pris en charge

eBay (tous pays), Vinted, Leboncoin, Catawiki, Jauce, Buyee — plus :
- **« Autres sites »** (option) : analyse les pages produit de n'importe quel site via ses données structurées.
- **Sélecteurs personnalisés** (page Options) : ajoutez n'importe quel site (pattern URL + sélecteurs CSS)
  pour adapter l'extension à tout nouveau site sans toucher au code.

## Installation (Chrome / Edge / Brave)

1. Ouvrir `chrome://extensions`
2. Activer « Mode développeur » (coin haut droit)
3. « Charger l'extension non empaquetée » → sélectionner ce dossier `flippulse-extension`
4. Visiter eBay / Vinted / Leboncoin / Catawiki / Jauce : les badges apparaissent sous les annonces.

Firefox : `about:debugging` → « Ce Firefox » → « Charger un module complémentaire temporaire » → `manifest.json`.

## Réglages (popup de l'icône)

- Activer/désactiver l'extension, masquer les mauvais achats, analyser tous les sites
- Frais de revente (%), livraison type, douane type, taux ¥→€
- Seuils ROI pour « Bon achat » (défaut 20 %) et « Très bon achat » (défaut 40 %)

## Verdicts (logique FlipPulse portée dans `lib/analyzer.js`)

| Verdict | Condition |
|---|---|
| Très bon achat | ROI ≥ 40 %, risque faible, vente ≥ moyenne |
| Bon achat | ROI ≥ 20 % |
| À négocier | ROI entre 0 et 20 % |
| À éviter | Marge négative ou mots-clés critiques |

## Limites

Les estimations reposent sur des multiplicateurs de marché par catégorie/marque/état
(même logique que l'analyseur FlipPulse d'origine, sans appel réseau). Les badges sont une
**aide au sourcing** : vérifiez toujours les ventes réussies réelles via le lien eBay inclus.
