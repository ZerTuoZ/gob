/* FlipPulse — logique partagée (extraction de prix, requêtes, stats marché, verdict).
   Chargé dans le content script ET testable sous Node. */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});

  /* ───────────── Réglages par défaut ───────────── */
  FP.DEFAULT_SETTINGS = {
    enabled: true,
    sellFeePct: 8,          // frais estimés à la revente (commission + paiement), en %
    defaultShipping: 6,     // frais de port à l'achat si non affichés, en €
    minRoiGood: 20,         // ROI mini (%) pour « Bon achat »
    minRoiGreat: 40,        // ROI mini (%) pour « Très bon achat »
    minProfitGood: 15,      // marge nette mini (€) pour « Bon achat »
    minComps: 4,            // nb mini de ventes comparables pour donner un verdict
    rates: { EUR: 1, JPY: 0.006, USD: 0.92, GBP: 1.17, CHF: 1.05 },
    sites: {},              // { vinted: false, ... } pour désactiver un site
    customAdapters: [],
    debug: false
  };

  FP.mergeSettings = function (saved) {
    const d = FP.DEFAULT_SETTINGS;
    const s = Object.assign({}, d, saved || {});
    s.rates = Object.assign({}, d.rates, (saved && saved.rates) || {});
    s.sites = Object.assign({}, (saved && saved.sites) || {});
    s.customAdapters = Array.isArray(saved && saved.customAdapters) ? saved.customAdapters : [];
    return s;
  };

  /* ───────────── Prix ───────────── */
  const CUR = '€|EUR|¥|円|JPY|\\$|USD|£|GBP|CHF';
  const NUM = '\\d{1,3}(?:[\\s\\u00a0\\u202f.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
  const CUR_MAP = { '€': 'EUR', eur: 'EUR', '¥': 'JPY', '円': 'JPY', jpy: 'JPY', $: 'USD', usd: 'USD', '£': 'GBP', gbp: 'GBP', chf: 'CHF' };

  function toNumber(str) {
    let s = str.replace(/[\s\u00a0\u202f]/g, '');
    const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
    if (lc > -1 && ld > -1) {
      const dec = Math.max(lc, ld);
      s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
    } else if (lc > -1 || ld > -1) {
      const idx = Math.max(lc, ld);
      const frac = s.slice(idx + 1);
      if (frac.length === 3) s = s.replace(/[.,]/g, '');
      else s = s.slice(0, idx).replace(/[.,]/g, '') + '.' + frac;
    }
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  /** Tous les prix « 12,50 € », « €12.50 », « ¥12,800 »… trouvés dans un texte. */
  FP.parsePrices = function (text) {
    const out = [];
    if (!text) return out;
    const re = new RegExp('(?:(' + CUR + ')\\s*)?(' + NUM + ')\\s*(' + CUR + ')?', 'gi');
    let m;
    while ((m = re.exec(String(text)))) {
      const cur = m[1] || m[3];
      if (!cur) continue;
      const value = toNumber(m[2]);
      if (value == null || value <= 0) continue;
      out.push({ value, currency: CUR_MAP[cur.toLowerCase()] || 'EUR' });
    }
    return out;
  };
  FP.parsePrice = function (text) { return FP.parsePrices(text)[0] || null; };

  FP.toEUR = function (value, currency, rates) {
    const r = (rates && rates[currency]) || (FP.DEFAULT_SETTINGS.rates[currency]) || 1;
    return value * r;
  };

  /** Frais de port affichés dans l'annonce : nombre, 0 (gratuit) ou null (inconnu). */
  FP.parseShipping = function (text) {
    if (!text) return null;
    if (/livraison\s+gratuite|port\s+gratuit|frais\s+de\s+port\s+offerts|free\s+(shipping|delivery)/i.test(text)) return 0;
    const m = String(text).match(/\+\s*([\d\s.,]+)\s*(?:€|EUR)\s*(?:de\s+)?(?:livraison|frais|port)/i);
    if (m) { const n = toNumber(m[1]); if (n != null) return n; }
    return null;
  };

  /* ───────────── Texte / requêtes ───────────── */
  FP.normalize = function (s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  };

  const STOP = new Set(('de du la le les des un une et en pour avec sans au aux the of and for with a ' +
    'vends vend vendu occasion etat bon tres neuf neuve comme parfait parfaite excellent excellente superbe ' +
    'magnifique belle beau urgent promo port offert gratuit envoi livraison rare collection taille size ' +
    'cm mm ref reference lot boite papiers garantie fonctionne fonctionnelle fonctionnel marche ' +
    'marque etat prix vente tbe').split(' '));

  FP.cleanTitle = function (t) {
    let s = String(t || '').replace(/\s+/g, ' ').trim();
    s = s.split(/,\s*(?:marque|brand|[eé]tat|taille|size|condition)\s*:/i)[0];
    s = s.replace(/\s*[-–,]?\s*\d[\d\s.,]*\s*(?:€|eur)\b.*$/i, '');
    return s.trim();
  };

  FP.tokens = function (s) {
    return FP.normalize(s).split(' ').filter(t => t && (t.length > 1 || /\d/.test(t)) && !STOP.has(t));
  };

  /** Requêtes eBay : une précise (≤ 6 mots) puis une plus large (3 mots) en secours. */
  FP.buildQueries = function (title) {
    const seen = new Set();
    const toks = FP.tokens(FP.cleanTitle(title)).filter(t => !/^\d{7,}$/.test(t) && !seen.has(t) && seen.add(t));
    if (!toks.length) return [];
    const full = toks.slice(0, 6);
    const out = [{ q: full.join(' '), tokens: full }];
    const core = toks.slice(0, 3);
    if (core.length >= 2 && core.length < full.length) out.push({ q: core.join(' '), tokens: core });
    return out;
  };

  FP.isRelevant = function (title, tokens) {
    if (!tokens || !tokens.length) return true;
    const n = FP.normalize(title);
    let hit = 0;
    for (const t of tokens) if (n.includes(t)) hit++;
    return hit >= Math.max(1, Math.ceil(tokens.length * 0.6));
  };

  // Annonces en panne / pour pièces (valeur non comparable à un article fonctionnel)
  const PARTS_RE = /pour pieces|pieces detachees|\bhs\b|defectueu|a reparer|reparer|ne fonctionne|en panne|epave|non fonctionn|hors service|ne demarre|\bcasse(e|es)?\b|bloque|icloud|bricoleur/;
  // Articles partiels qui polluent les comparables (boîte seule, bracelet seul…)
  const PARTIAL_RE = /boite seule|boite vide|bracelet seul|cadran seul|mouvement seul|couronne seule|verre seul|notice seule|etui seul|coffret vide|\blot de\b|accessoire|housse|maillon/;
  // Mots à risque (reprise de l'analyseur d'origine)
  const RISK_RE = /copie|replique|fake|contrefa|non teste|sans garantie|imitation|\baaa\b/;
  const BOXPAPERS_RE = /boite|papiers|facture|certificat|full set|scelle|warranty card|carte de garantie/;

  FP.flags = function (title) {
    const n = FP.normalize(title);
    return {
      parts: PARTS_RE.test(n),
      risky: RISK_RE.test(n),
      boxPapers: BOXPAPERS_RE.test(n)
    };
  };

  /* ───────────── Statistiques ───────────── */
  function sortedNums(a) { return a.slice().sort((x, y) => x - y); }
  FP.percentile = function (sorted, p) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  };
  FP.median = a => FP.percentile(sortedNums(a), 0.5);

  function dropOutliers(items) {
    if (items.length < 4) return items;
    const m = FP.median(items.map(i => i.price));
    return items.filter(i => i.price >= m * 0.4 && i.price <= m * 2.5);
  }

  /**
   * data.sold   = { items:[{title,price,soldAt}], total }  (ventes terminées eBay, plus récentes d'abord)
   * data.active = { items:[{title,price}], total }          (annonces en cours)
   */
  FP.computeMarket = function (data, tokens, now) {
    const soldAll = (data.sold && data.sold.items) || [];
    const rel = soldAll.filter(i => {
      const n = FP.normalize(i.title);
      return FP.isRelevant(i.title, tokens) && !PARTS_RE.test(n) && !PARTIAL_RE.test(n);
    });
    const items = dropOutliers(rel);
    const prices = sortedNums(items.map(i => i.price));
    const n = prices.length;

    // Rythme de vente mensuel
    const pageFull = soldAll.length >= 100;
    let spanDays = 90;
    if (pageFull) {
      const dates = soldAll.map(i => i.soldAt).filter(Boolean);
      if (dates.length > 10) spanDays = Math.min(90, Math.max(1, (now - Math.min.apply(null, dates)) / 864e5));
    }
    const monthly = n ? (n / spanDays) * 30 : 0;

    // Offre active estimée (annonces similaires en ligne)
    const actAll = (data.active && data.active.items) || [];
    const actRel = actAll.filter(i => FP.isRelevant(i.title, tokens) && !PARTS_RE.test(FP.normalize(i.title)));
    const ratio = actAll.length ? actRel.length / actAll.length : 0;
    const activeTotal = (data.active && data.active.total) || actAll.length;
    const activeEst = actAll.length ? Math.round(activeTotal * ratio) : 0;
    const activePrices = sortedNums(actRel.map(i => i.price));

    let estDays = null;
    if (monthly > 0) estDays = Math.max(2, Math.min(180, Math.round(30 * (activeEst + 1) / monthly)));

    return {
      n,
      median: FP.percentile(prices, 0.5),
      p25: FP.percentile(prices, 0.25),
      p75: FP.percentile(prices, 0.75),
      min: prices[0] || null,
      max: prices[n - 1] || null,
      monthly,
      pageFull,
      activeEst,
      activeMedian: FP.percentile(activePrices, 0.5),
      estDays,
      speed: speedLabel(estDays, monthly)
    };
  };

  function speedLabel(days, monthly) {
    if (days == null || monthly < 0.7) return { key: 'slow', text: 'Vente lente' };
    if (days <= 14) return { key: 'fast', text: 'Se revend vite' };
    if (days <= 45) return { key: 'mid', text: 'Vente modérée' };
    return { key: 'slow', text: 'Vente lente' };
  }

  /* ───────────── Verdict ───────────── */
  /* ────────── Catégorie + estimation locale de secours ────────── */
  const CATEGORIES = [
    { id: 'watches', re: /rolex|omega\b|seiko|grand seiko|citizen|casio|g-shock|gshock|tissot|cartier|montre|watch|longines|tag heuer|timex|swatch|orient\b|bulova|automatique|automatic|chronographe/i, base: 1.35 },
    { id: 'fashion', re: /nike|jordan|adidas|sneakers?|baskets?|air max|dunk|yeezy|new balance|salomon|sac\b|lunettes|vuitton|chanel|dior|gucci|prada|hermes|north face|carhartt|stone island|moncler|arc'?teryx|denim|jean|veste|manteau|pull|chaussures?/i, base: 1.25 },
    { id: 'tech', re: /iphone|ipad|macbook|airpods|samsung|galaxy|ps5|ps4|playstation|xbox|nintendo|switch\b|gopro|canon|nikon|sony|fujifilm|leica|appareil photo|objectif|casque|pc portable|rtx|drone|apple watch|montre connect/i, base: 0.85 },
    { id: 'collectibles', re: /pokemon|pok[eé]mon|carte\b|psa\b|one piece|dragon ball|funko|lego|vinyle|vinyl|disque|figurine|timbre|hot wheels|star wars|manga|bullion|pi[eè]ce de collection/i, base: 1.3 },
    { id: 'home', re: /meuble|table\b|chaise|canap[eé]|lampe|vase|fauteuil|mobilier|peinture|tableau|porcelaine|argenterie|sculpture/i, base: 1.0 }
  ];

  FP.category = function (title) {
    const n = FP.normalize(title);
    for (const c of CATEGORIES) if (c.re.test(n)) return { id: c.id, base: c.base };
    return { id: 'other', base: 1.1 };
  };

  FP.hash = function (s) {
    let h = 0;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) { h = ((h << 5) - h) + str.charCodeAt(i); h |= 0; }
    return Math.abs(h);
  };

  const BRAND_BONUS = [
    { re: /rolex|patek|audemars|vacheron|richard mille|hermes|patek philippe/i, add: 0.35 },
    { re: /omega\b|grand seiko|breitling|cartier|iwc|jaeger|leica|hasselblad|louis vuitton|chanel|dior|celine|loewe/i, add: 0.25 },
    { re: /seiko|tissot|longines|tag heuer|hamilton|jordan|yeezy|stone island|moncler|canada goose|g-shock|gshock/i, add: 0.15 }
  ];

  /**
   * Estimation locale utilisée quand eBay est injoignable ou bloqué :
   * jamais « pas d'analyse », mais une fourchette approximative ancrée
   * sur le prix de l'annonce, ajustée par catégorie / marque / état.
   * Renvoie un objet compatible avec computeMarket (flag estimated: true).
   */
  FP.guessMarket = function (title, listingPrice) {
    const fl = FP.flags(title);
    const cat = FP.category(title);
    let mult = cat.base;
    for (const b of BRAND_BONUS) if (b.re.test(FP.normalize(title))) { mult += b.add; break; }
    if (fl.boxPapers) mult += 0.12;
    if (/vintage|rare|edition limitee|collector|discontinu|nos\b/.test(FP.normalize(title))) mult += 0.15;
    if (fl.parts) mult *= 0.5;
    mult *= 1 + ((FP.hash(title) % 15) - 7) / 100;
    const median = Math.max(2, Math.round((listingPrice || 10) * mult));
    return {
      estimated: true,
      n: 0,
      median,
      p25: Math.round(median * 0.8),
      p75: Math.round(median * 1.22),
      min: Math.round(median * 0.7),
      max: Math.round(median * 1.3),
      monthly: 0,
      pageFull: false,
      activeEst: 0,
      estDays: null,
      speed: { key: 'mid', text: 'Vitesse inconnue (estimation)' },
      query: null
    };
  };

  /**
   * Où revendre ? Prix net estimé par plateforme à partir du prix médian du marché,
   * trié par marge nette, avec la vitesse de vente typique de chaque plateforme.
   */
  FP.resaleOutlets = function (median, cat, settings) {
    if (!median) return [];
    const defs = [
      { name: 'eBay', mult: 1.0, feePct: settings.sellFeePct,
        speed: cat.id === 'collectibles' ? '⏱' : '⚡', fit: true },
      { name: 'Vinted', mult: 0.92, feePct: 0,
        speed: (cat.id === 'fashion' || cat.id === 'tech') ? '⚡' : (cat.id === 'watches' ? '⏱' : '🐌'),
        fit: ['fashion', 'tech', 'watches'].indexOf(cat.id) !== -1 },
      { name: 'Leboncoin', mult: 0.85, feePct: 0,
        speed: (cat.id === 'home' || cat.id === 'tech' || cat.id === 'fashion') ? '⚡' : '⏱',
        fit: true },
      { name: 'Catawiki', mult: 1.1, feePct: 12.5,
        speed: (cat.id === 'collectibles' || cat.id === 'watches') ? '⏱' : '🐌',
        fit: ['collectibles', 'watches', 'fashion'].indexOf(cat.id) !== -1 }
    ];
    return defs
      .map(d => ({
        name: d.name,
        price: Math.round(median * d.mult),
        net: Math.round(median * d.mult * (1 - d.feePct / 100)),
        speed: d.speed,
        fit: d.fit
      }))
      .sort((a, b) => b.net - a.net);
  };

  /**
   * listing = { title, priceEUR, shipping (nombre|null), priceKind:'fixed'|'bid' }
   * site    = { extraCostPct, extraFixed, defaultShipping }
   */
  FP.evaluate = function (listing, market, settings, site) {
    site = site || {};
    const fl = FP.flags(listing.title);
    const ship = listing.shipping != null ? listing.shipping
      : (site.defaultShipping != null ? site.defaultShipping : settings.defaultShipping);
    const cost = listing.priceEUR * (1 + (site.extraCostPct || 0) / 100) + (site.extraFixed || 0) + ship;
    const out = { flags: fl, cost, ship, listingEUR: listing.priceEUR };

    if (!market || !market.median || (!market.estimated && market.n < settings.minComps)) {
      out.tier = 'na';
      out.label = 'Données insuffisantes';
      return out;
    }

    const fee = market.median * settings.sellFeePct / 100;
    const net = market.median - fee - cost;
    const netSafe = market.p25 - market.p25 * settings.sellFeePct / 100 - cost;
    const roi = cost > 0 ? (net / cost) * 100 : 0;
    Object.assign(out, { resale: market.median, fee, net, netSafe, roi });

    // Prix d'achat maximum pour atteindre le ROI « Bon achat »
    const maxCost = (market.median - fee) / (1 + settings.minRoiGood / 100);
    out.maxBuy = Math.max(0, (maxCost - (site.extraFixed || 0) - ship) / (1 + (site.extraCostPct || 0) / 100));

    if (fl.parts) { out.tier = 'parts'; out.label = 'Pièces / HS : non comparable'; return out; }
    if (listing.priceEUR < market.median * 0.35) {
      out.tier = 'suspect'; out.label = 'Prix suspect';
      return out;
    }

    let tier;
    if (roi >= settings.minRoiGreat && net >= settings.minProfitGood * 2 && netSafe > 0) tier = 'great';
    else if (roi >= settings.minRoiGood && net >= settings.minProfitGood) tier = 'good';
    else if (roi >= 5 && net > 0) tier = 'ok';
    else tier = 'bad';
    if (tier === 'great' && market.speed.key === 'slow') tier = 'good'; // belle marge mais écoulement lent
    if (fl.risky && (tier === 'great' || tier === 'good')) tier = 'ok';

    out.tier = tier;
    out.label = { great: 'Très bon achat', good: 'Bon achat', ok: 'À négocier', bad: 'À éviter' }[tier];
    return out;
  };

  /* ───────────── Adaptateurs : choix du site ───────────── */
  FP.pickAdapter = function (hostname, settings) {
    const all = (FP.ADAPTERS || []).concat((settings.customAdapters || []).map(FP.fromCustom));
    for (const a of all) {
      if (!a) continue;
      if (a.hostRe.test(hostname) && settings.sites[a.id] !== false) return a;
    }
    return null;
  };

  FP.fromCustom = function (c) {
    if (!c || !c.host) return null;
    const host = String(c.host).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const list = x => (x ? (Array.isArray(x) ? x : [x]) : []);
    return {
      id: 'custom:' + host,
      name: c.name || host,
      hostRe: new RegExp('(^|\\.)' + esc + '$', 'i'),
      currency: c.currency || 'EUR',
      extraCostPct: Number(c.extraCostPct) || 0,
      extraFixed: Number(c.extraFixed) || 0,
      defaultShipping: c.defaultShipping != null ? Number(c.defaultShipping) : null,
      priceKind: c.priceKind || 'fixed',
      targets: [{
        card: c.card || null,
        auto: !c.card,
        title: list(c.title),
        price: list(c.price),
        link: list(c.link),
        single: !!c.single
      }]
    };
  };

  /* ───────────── Détection automatique des cartes d'annonces ───────────── */
  FP.autoCards = function (doc) {
    const out = new Set();
    if (!doc.body) return [];
    const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
    let node;
    while ((node = walker.nextNode())) {
      const t = node.nodeValue;
      if (!t || t.length > 30 || !FP.parsePrice(t)) continue;
      const leaf = node.parentElement;
      if (!leaf || leaf.closest('[data-fp-host]') || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(leaf.tagName)) continue;
      let el = leaf, best = null;
      for (let i = 0; i < 8; i++) {
        el = el.parentElement;
        if (!el || el === doc.body) break;
        if ((el.textContent || '').length > 600) break;
        if (el.querySelectorAll('img').length > 1) break;
        const distinct = new Set(FP.parsePrices(el.textContent).map(p => p.value));
        if (distinct.size > 2) break;
        if ((el.tagName === 'A' || el.querySelector('a[href]')) && el.querySelector('img')) best = el;
      }
      if (best) out.add(best);
    }
    // on garde les cartes les plus externes (pas de doublons imbriqués)
    const arr = Array.from(out);
    return arr.filter(c => !arr.some(o => o !== c && o.contains(c)));
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FP;
})(typeof globalThis !== 'undefined' ? globalThis : this);
