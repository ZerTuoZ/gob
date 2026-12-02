/**
 * FlipPulse — moteur d'analyse de rentabilité achat-revente.
 * Porté depuis l'analyseur FlipPulse (verdict, marge nette, ROI,
 * vitesse de revente, risques, estimation par plateforme).
 * Expose la variable globale window.FlipPulseEngine.
 */
(function () {
  'use strict';

  const FEES_BY_SITE = {
    ebay: 12.5,
    vinted: 0,
    leboncoin: 0,
    catawiki: 12.5,
    jauce: 12.5,
    buyee: 12.5,
    default: 10
  };

  const CATEGORY_HINTS = {
    watches: /\b(rol|montre|watch|seiko|citizen|omega|rolex|casio|g-shock|gshock|tissot|cartier|longines|tag heuer|timex|swatch|orient|bulova|grand seiko|certina|hamilton|chrono|automatique|automatic|quartz)\b/i,
    fashion: /\b(nike|jordan|adidas|sneakers|baskets|air max|dunks|yeezy|new balance|salomon|vesace|versace|gucci|louis vuitton|lv|chanel|dior|prada|hermes|hermès|balenciaga|stone island|carhartt|north face|arcteryx|arctéryx|moncler|puffer|sac à main|handbag|lunettes|sunglasses|vintage|denim|jean)\b/i,
    tech: /\b(iphone|ipad|macbook|airpods|samsung|galaxy|ps5|ps4|playstation|xbox|nintendo|switch|console|go pro|gopro|canon|nikon|sony|fuji|fujifilm|leica|objectif|lens|pc portable|pc gamer|rtx|airpods|max|casque|headset|appareil photo|camera|drone|tablette)\b/i,
    collectibles: /\b(pokemon|pokémon|carte|card|psa|one piece|dragon ball|funko|lego|playmobil|vinyl|vinyle|disque|record|figurine|puzzle|timbre|stamp|piece|pièce|monnaie|coin|bullion|manga|bd|comic|star wars|hot wheels|muscle car|maquette)\b/i,
    home: /\b(meuble|table|chaise|canapé|sofa|lampe|vase|fauteuil|design|mobilier|art|peinture|tableau|sculpture|ceramique|céramique|porcelaine|argenterie|linge de maison)\b/i
  };

  const BRAND_PREMIUM = [
    { re: /\b(rolex|patek|ap|audemars|vacheron|richard mille)\b/i, bonus: 0.55 },
    { re: /\b(omega|cartier|grand seiko|breitling|iwc|panerai|jaeger)\b/i, bonus: 0.35 },
    { re: /\b(seiko|tissot|longines|tag heuer|hamilton|bulova|certina)\b/i, bonus: 0.2 },
    { re: /\b(g-shock|gshock|casio)\b/i, bonus: 0.12 },
    { re: /\b(chanel|hermes|hermès|louis vuitton|dior|gucci|prada|celine|fendi|loewe|balenciaga)\b/i, bonus: 0.4 },
    { re: /\b(jordan|yeezy|dunks|off-white|stone island|moncler|canada goose|arc'?teryx)\b/i, bonus: 0.25 },
    { re: /\b(nike|adidas|new balance|salomon|north face|carhartt)\b/i, bonus: 0.1 },
    { re: /\b(leica|hasselblad|rollei)\b/i, bonus: 0.35 },
    { re: /\b(sony|canon|nikon|fujifilm|apple|macbook|iphone|ipad)\b/i, bonus: 0.1 },
    { re: /\b(pokemon|pokémon|psa|bgs|cgc|one piece|hot wheels|lego)\b/i, bonus: 0.18 },
    { re: /\b(sterling|argent 925|massif|or 18|18k|750|or jaune)\b/i, bonus: 0.2 }
  ];

  const RED_FLAGS = /\b(bloqu[ée]|icloud|mi account|hs|hors service|cass[ée]|fissur[ée]|copie|r[ée]plique|fake|faux|contrefa[çc]on|non test[ée]|d[ée]faut|panne|ne fonctionne pas|broken|for parts|pour pi[èe]ces|saute|n'avance plus|rayures profondes|traces d'oxydation)\b/i;
  const BOX_PAPERS = /\b(bo[iî]te|box|papiers|papers|facture|certificat|full set|scell[ée]|neuf avec [ée]tiquette|nwt|emballage|notice|coffre)/i;
  const VINTAGE_RARE = /\b(vintage|rare|[ée]dition limit[ée]e|collector|collection|limited|anniversaire|nodiscontinued|discontinu[ée]|old stock|nOS|d'origine|original dial|cadran original)\b/i;
  const CONDITION_HINTS = {
    new: /\b(neuf|new|scell[ée]|sealed|nwt|avec [ée]tiquette|ds |deadstock|toujours sous blister)\b/i,
    mint: /\b(comme neuf|tr[èe]s bon [ée]tat|mint|excellent [ée]tat|immacul[ée]|port[ée] \d+ fois?\b|quasi neuf)\b/i,
    fair: /\b([ée]tat correct|usure visible|us[ée]|usures|traces d'usage|signes d'usure|worn)\b/i,
    parts: /\b(pour pi[èe]ces|parts|hs|hors service|[àa] r[ée]parer|[àa] r[ée]viser|bloqu[ée]|cass[ée]|non test[ée])\b/i
  };

  const SPEED_CATEGORY_BASE = {
    watches: 58,
    fashion: 68,
    tech: 66,
    collectibles: 50,
    home: 42,
    other: 55
  };

  const COND_MULTIPLIERS = { new: 1.32, mint: 1.18, good: 1.0, fair: 0.82, parts: 0.48 };

  function hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  function detectCategory(text) {
    for (const [cat, re] of Object.entries(CATEGORY_HINTS)) {
      if (re.test(text)) return cat;
    }
    return 'other';
  }

  function detectCondition(text) {
    for (const [cond, re] of Object.entries(CONDITION_HINTS)) {
      if (re.test(text)) return cond;
    }
    return 'good';
  }

  function guessFeePct(siteKey) {
    return FEES_BY_SITE[siteKey] != null ? FEES_BY_SITE[siteKey] : FEES_BY_SITE.default;
  }

  function formatEUR(val) {
    return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(val);
  }

  /**
   * Analyse une annonce.
   * @param {Object} listing {title, desc, price, currency, shipping, siteKey}
   * @param {Object} settings {feePct, shipping, customs, minRoiGood, minRoiVeryGood}
   */
  function analyze(listing, settings) {
    const title = (listing.title || '').trim();
    const desc = (listing.desc || '').trim();
    const price = Number(listing.price) || 0;
    const text = (title + ' ' + desc).toLowerCase();
    const seed = hashString(title.toLowerCase() + '|' + price);

    const category = detectCategory(text);
    const condition = detectCondition(text);
    const hasBoxPapers = BOX_PAPERS.test(text);
    const hasRedFlags = RED_FLAGS.test(text);
    const isVintageRare = VINTAGE_RARE.test(text);
    const brandBonus = BRAND_PREMIUM.reduce((acc, b) => (b.re.test(text) ? Math.max(acc, b.bonus) : acc), 0);

    const feePct = settings.feePct != null ? Number(settings.feePct) : guessFeePct(listing.siteKey);
    const shipping = listing.shipping != null ? Number(listing.shipping) : (settings.shipping != null ? Number(settings.shipping) : 0);
    const customs = settings.customs != null ? Number(settings.customs) : 0;
    const totalCost = price + shipping + customs;

    const categoryBase = { watches: 1.42, fashion: 1.3, tech: 0.88, collectibles: 1.36, home: 1.05, other: 1.2 }[category];
    const jitter = ((seed % 18) / 100) - 0.09;
    let marketMultiplier = categoryBase + jitter + brandBonus;
    if (isVintageRare) marketMultiplier += 0.22;
    if (hasBoxPapers) marketMultiplier += 0.14;
    if (hasRedFlags) marketMultiplier *= 0.52;

    const condMult = COND_MULTIPLIERS[condition] || 1.0;
    const baseAnchor = Math.max(price, 5);
    const resaleMid = Math.round(baseAnchor * marketMultiplier * condMult);
    const resaleLow = Math.round(resaleMid * 0.82);
    const resaleHigh = Math.round(resaleMid * 1.24);

    const sellingFeesEur = Math.round(resaleMid * (feePct / 100) * 100) / 100;
    const netProfit = Math.round((resaleMid - sellingFeesEur - totalCost) * 100) / 100;
    const roiPct = totalCost > 0 ? Math.round((netProfit / totalCost) * 100) : 0;

    let speedScore = SPEED_CATEGORY_BASE[category] + (seed % 14) - 7;
    if (brandBonus >= 0.2) speedScore += 8;
    if (hasBoxPapers) speedScore += 6;
    if (condition === 'new' || condition === 'mint') speedScore += 5;
    if (condition === 'parts' || hasRedFlags) speedScore -= 32;
    if (category === 'home') speedScore -= 6;
    speedScore = Math.max(8, Math.min(96, speedScore));

    let speedZone = 'yellow', speedLabel = 'Vente modérée', speedDays = '~ 10 à 21 jours';
    if (speedScore >= 68) {
      speedZone = 'green'; speedLabel = 'Se revend vite'; speedDays = '~ 2 à 7 jours';
    } else if (speedScore < 42) {
      speedZone = 'red'; speedLabel = 'Vente lente'; speedDays = '~ 30 à 60+ jours';
    }

    const risks = [];
    let riskPoints = 0;
    if (hasRedFlags || condition === 'parts') {
      riskPoints += 45;
      risks.push({ level: 'high', text: 'Mots-clés critiques (panne, blocage, pièces) : forte décote à la revente.' });
    }
    if (customs > 0) {
      riskPoints += 12;
      risks.push({ level: 'warn', text: `Douane/import de ${formatEUR(customs)} intégrée au calcul.` });
    }
    if (category === 'watches' || category === 'fashion') {
      riskPoints += 12;
      risks.push({ level: 'warn', text: 'Catégorie sensible aux contrefaçons : vérifiez photos, numéros de série, authentification.' });
    }
    if (price > 300) {
      riskPoints += 8;
      risks.push({ level: 'warn', text: 'Montant élevé : privilégiez un paiement protégé (pas de virement direct).' });
    }
    if (!desc || desc.length < 40) {
      riskPoints += 10;
      risks.push({ level: 'warn', text: 'Description pauvre : demandez des détails et photos supplémentaires avant achat.' });
    }
    if (hasBoxPapers) {
      riskPoints -= 10;
      risks.push({ level: 'ok', text: 'Boîte / papiers / facture mentionnés : rassure les acheteurs et accélère la vente.' });
    }
    if (netProfit > 0 && roiPct >= 25) {
      risks.push({ level: 'ok', text: `Marge confortable (${roiPct}% de ROI), absorbe une négociation de ~10 %.` });
    }
    if (riskPoints < 0) riskPoints = 0;

    let riskLevel = 'low', riskBadge = 'Risque faible';
    if (riskPoints >= 45) {
      riskLevel = 'high'; riskBadge = 'Risque élevé';
    } else if (riskPoints >= 22) {
      riskLevel = 'medium'; riskBadge = 'Risque modéré';
    }

    const minRoiVeryGood = settings.minRoiVeryGood != null ? Number(settings.minRoiVeryGood) : 40;
    const minRoiGood = settings.minRoiGood != null ? Number(settings.minRoiGood) : 20;

    let verdictType, verdictTitle, verdictBadge, verdictShort;
    if (netProfit <= 0 || riskLevel === 'high') {
      verdictType = 'avoid';
      verdictTitle = 'Passer son tour — achat déconseillé';
      verdictBadge = 'MAUVAIS ACHAT';
      verdictShort = 'À éviter';
    } else if (roiPct >= minRoiVeryGood && riskLevel === 'low' && speedScore >= 50) {
      verdictType = 'very_good';
      verdictTitle = 'Très bon achat — feu vert';
      verdictBadge = 'TRÈS BON ACHAT';
      verdictShort = 'Très bon achat';
    } else if (roiPct >= minRoiGood) {
      verdictType = 'buy';
      verdictTitle = 'Bon achat — marge correcte';
      verdictBadge = 'BON ACHAT';
      verdictShort = 'Bon achat';
    } else {
      verdictType = 'negotiate';
      verdictTitle = 'Marge serrée — à négocier';
      verdictBadge = 'À NÉGOCIER';
      verdictShort = 'À négocier';
    }

    const netResale = Math.round((resaleMid - sellingFeesEur) * 100) / 100;
    const maxBuyForGoodRoi = Math.max(0, Math.round((netResale / (1 + minRoiGood / 100)) - shipping - customs));

    const platformEstimates = [
      { platform: 'Catawiki', price: Math.round(resaleMid * 1.12), feePct: 12.5, cls: 'catawiki' },
      { platform: 'eBay', price: resaleMid, feePct: 12.5, cls: 'ebay' },
      { platform: 'Vinted', price: Math.round(resaleMid * 0.91), feePct: 0, cls: 'vinted' },
      { platform: 'Leboncoin', price: resaleLow, feePct: 0, cls: 'leboncoin' }
    ];

    const searchQuery = title
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 1 && !/^(taille|lot|ref|n°|eu|us|uk|\d+go|\d+mm)$/i.test(w))
      .slice(0, 6)
      .join(' ') || title;

    return {
      title, desc, price, shipping, customs, totalCost, feePct,
      category, condition, hasBoxPapers, hasRedFlags, isVintageRare, brandBonus,
      resaleLow, resaleMid, resaleHigh, sellingFeesEur, netProfit, roiPct,
      speedScore, speedZone, speedLabel, speedDays,
      riskLevel, riskBadge, risks,
      verdictType, verdictTitle, verdictBadge, verdictShort,
      minRoiGood, minRoiVeryGood,
      netResale, maxBuyForGoodRoi,
      platformEstimates, searchQuery
    };
  }

  const api = { analyze, detectCategory, detectCondition, guessFeePct, formatEUR, hashString };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.FlipPulseEngine = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.FlipPulseEngine = api;
  }
})();
