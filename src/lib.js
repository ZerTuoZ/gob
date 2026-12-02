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
    maxAgeDays: 60,         // age maxi des ventes comparables (jours)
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
  const CUR = '€|EUR|¥|円|JPY|yen|\\$|USD|£|GBP|CHF';
  const NUM = '\\d{1,3}(?:[\\s\\u00a0\\u202f.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
  const CUR_MAP = { '€': 'EUR', eur: 'EUR', '¥': 'JPY', '円': 'JPY', jpy: 'JPY', yen: 'JPY', $: 'USD', usd: 'USD', '£': 'GBP', gbp: 'GBP', chf: 'CHF' };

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
    // Lignes d'enchère proxy (Jauce…) : « Bid: 2,420yen Time left: 13minute(s) »
    s = s.split(/\b(?:bid|bids|time left|current price|bid now|shipping)\s*:/i)[0];
    s = s.replace(/\b\d[\d\s.,]*\s*(?:yen|jpy|円)\b.*$/i, '');
    s = s.replace(/\s*[-–,]?\s*\d[\d\s.,]*\s*(?:€|eur)\b.*$/i, '');
    return s.trim();
  };

  FP.tokens = function (s) {
    return FP.normalize(s).split(' ').filter(t => t && (t.length > 1 || /\d/.test(t)) && !STOP.has(t));
  };

  /** Requêtes eBay : une précise (≤ 6 mots) puis une plus large (3 mots) en secours.
   *  Les tokens de dimension (« 35mm », « 40cm ») sont ignorés : presque aucune
   *  annonce concurrente ne les contient, ils font échouer le test de pertinence. */
  FP.buildQueries = function (title) {
    const seen = new Set();
    const toks = FP.tokens(FP.cleanTitle(title)).filter(t => !/^\d{7,}$/.test(t) && !/^\d{1,4}(mm|cm)$/.test(t) && !seen.has(t) && seen.add(t));
    if (!toks.length) return [];
    const full = toks.slice(0, 6);
    const out = [{ q: full.join(' '), tokens: full }];
    const core = toks.slice(0, 3);
    if (core.length >= 2 && core.length < full.length) out.push({ q: core.join(' '), tokens: core });
    return out;
  };

  /* Marques reconnues (une ou deux mots) pour enrichir une requête trop
     maigre à partir de la description de l'annonce. */
  const BRAND_WORDS = ['rolex', 'omega', 'seiko', 'citizen', 'cartier', 'breitling',
    'tissot', 'longines', 'iwc', 'panerai', 'vacheron', 'audemars', 'hamilton',
    'orient', 'casio', 'bulova', 'doxa', 'jordan', 'nike', 'adidas', 'salomon',
    'moncler', 'burberry', 'gucci', 'prada', 'chanel', 'hermes', 'celine', 'loewe',
    'stone', 'carhartt', 'levis', 'asics', 'hoka', 'arc teryx', 'canada goose'];
  const MODEL_WORDS = ['constellation', 'seamaster', 'speedmaster', 'aquaterra',
    'deville', 'submariner', 'datejust', 'daytona', 'nautilus', 'santos',
    'professional', 'protrek', 'gshock', 'propex', 'presage', 'sarx', 'sarb'];

  /**
   * Enrichit un titre trop court (souvent réduit à la marque par les proxies
   * japonais) avec marque, série de modèle et référence trouvés dans la
   * description de l'annonce. Renvoie le titre d'origine s'il est suffisant.
   */
  FP.enrichQuery = function (title, blob) {
    const base = FP.tokens(FP.cleanTitle(title));
    if (base.length >= 3 || !blob) return FP.cleanTitle(title);
    const n = FP.normalize(blob);
    const out = base.slice();
    const add = w => { if (out.length < 6 && !out.includes(w)) out.push(w); };
    for (const b of BRAND_WORDS) if (n.includes(b)) { add(b); if (out.length >= 3) break; }
    for (const m of MODEL_WORDS) if (n.includes(m)) add(m);
    if (out.length < 4) {
      for (const ref of (n.match(/\b\d{3,4} \d{2,4}\b/g) || [])) {
        ref.split(' ').forEach(add);
        if (out.length >= 4) break;
      }
    }
    return out.join(' ');
  };

  FP.isRelevant = function (title, tokens) {
    if (!tokens || !tokens.length) return true;
    const n = FP.normalize(title);
    const words = n.split(' ').filter(Boolean);
    const hitw = [];
    for (const t of tokens) {
      if (n.includes(t)) { hitw.push(t); continue; }
      /* Correspondance floue pluriel/référence : « men » ≈ « mens »,
         « 1502 » ≈ « 150230 » — sinon les titres abrégés sont ignorés. */
      for (const w of words) {
        if (w.length >= 3 && t.length >= 3 && (w.startsWith(t) || t.startsWith(w))) { hitw.push(t); break; }
      }
    }
    if (hitw.length >= Math.max(2, Math.ceil(tokens.length * 0.6))) return true;
    /* Titres courts des autres plateformes (Vinted, Catawiki…) : la marque
       (ou le cœur du sujet) + un autre token du sujet suffisent. */
    return hitw.length >= 2 && tokens.slice(0, 2).some(t => hitw.includes(t));
  };

  // Annonces en panne / pour pièces (valeur non comparable à un article fonctionnel).
  // Bilingue FR/EN : les titres eBay (y compris ebay.fr) sont souvent en anglais.
  const PARTS_RE = /pour pieces|pieces detachees|\bhs\b|defectueu|a reparer|reparer|ne fonctionne|en panne|epave|non fonctionn|hors service|ne demarre|\bcasse(e|es)?\b|bloque|icloud|bricoleur|for parts|not working|not running|for repair|\bspares\b|\bparts\b|\bdonor\b|defective|\bjunk\b|project watch|needs? (a )?(service|repair)/;
  // Articles partiels qui polluent les comparables (boîte seule, bracelet seul…)
  const PARTIAL_RE = /boite seule|boite vide|bracelet seul|cadran seul|mouvement seul|couronne seule|verre seul|notice seule|etui seul|coffret vide|\blot de\b|accessoire|housse|maillon/;
  // Pièces détachées de montre (dials, couronnes, boîtiers nus…) : titres qui
  // parlent d'un composant sans jamais désigner une montre complète.
  const WATCH_COMP_RE = /\bdial\b|\bcadran\b|\bmouvement\b|\bmovement\b|\bcal\.? ?\d|\bbezel\b|\blunette\b|\bcrown\b|\bcouronne\b|\bcrystal\b|\bverre\b|\bhands\b|\baiguilles\b|\bcase ?back\b|\bfond de boite\b|\bmaillon\b|\blinks?\b|\bstem\b|\bcannon\b|\brotor\b|\bbalance\b|\bpusher\b|\bpoussoir\b/;
  const WATCH_KIND_RE = /\bwatch\b|\bmontre\b|\bwristwatch\b|\bautomatic\b|\bautomatique\b|\bchronometer\b|\bchronographe\b|\bchrono\b|\bquartz\b|\bmen\b|\bmens\b|\bhommes?\b|\bladies\b|\bfemme\b|\bdamen\b|\bdonna\b|\bgents\b/;
  // Modèles femme : marché distinct (plus petits, moins chers) pour les montres.
  const LADIES_RE = /\bladies\b|\blady\b|\bwomen\b|\bfemme\b|\bfeminin\b|\bdamen\b|\bdonna\b/;
  const QUARTZ_RE = /\bquartz\b/;
  const AUTO_RE = /\bautomatic\b|\bautomatique\b|\bchronometer\b/;
  // Mots à risque (reprise de l'analyseur d'origine)
  const RISK_RE = /copie|replique|fake|contrefa|non teste|sans garantie|imitation|\baaa\b/;
  const BOXPAPERS_RE = /boite|papiers|facture|certificat|full set|scelle|warranty card|carte de garantie/;
  // Annonces NEUVES : non comparables à une occasion (se vendent plus cher).
  // « comme neuf » reste accepté (c'est de l'occasion).
  const NEW_RE = /(?<!comme )\bneuf(s|ve|ves)?\b|\bnew\b(?!\by)|scelle|blister|sealed|reconditionn|refurbished|avec etiquette|nwt\b/;

  FP.flags = function (title) {
    const n = FP.normalize(title);
    return {
      parts: PARTS_RE.test(n),
      risky: RISK_RE.test(n),
      boxPapers: BOXPAPERS_RE.test(n),
      brandNew: NEW_RE.test(n)
    };
  };

  /** Titre non comparable (pièces, HS, composant seul…) — utilisé aussi par
   *  les sources de secours (Catawiki, Vinted, Leboncoin). */
  FP.isJunk = function (title) {
    const n = FP.normalize(title);
    return PARTS_RE.test(n) || PARTIAL_RE.test(n) ||
      (WATCH_COMP_RE.test(n) && !WATCH_KIND_RE.test(n));
  };

  /* ────────────── Dates des ventes terminées ────────────── */
  const MONTHS = { jan: 0, fev: 1, mar: 2, avr: 3, mai: 4, juin: 5, juil: 6, aou: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

  /** « Vendu le 12 déc. 2024 », « Sold 12 Dec 2024 », « Vendu 3 févr. » (année courante).
   *  Renvoie un timestamp, ou null si introuvable. */
  FP.parseSoldDate = function (text) {
    const t = FP.normalize(text);
    const m = t.match(/(?:vendu|sold|ended|termine)\s+(?:le\s+|on\s+)?(\d{1,2})\s+([a-z]+)\s*(\d{4})?/);
    if (!m) return null;
    const key = m[2].startsWith('juil') ? 'juil' : m[2].startsWith('juin') ? 'juin' : m[2].slice(0, 3);
    if (!(key in MONTHS)) return null;
    const now = Date.now();
    const year = m[3] ? +m[3] : new Date(now).getFullYear();
    let ts = new Date(year, MONTHS[key], +m[1]).getTime();
    if (!m[3] && ts > now + 864e5) ts = new Date(year - 1, MONTHS[key], +m[1]).getTime();
    return ts;
  };

  /* ───────────── Statistiques ───────────── */
  function sortedNums(a) { return a.slice().sort((x, y) => x - y); }
  FP.percentile = function (sorted, p) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  };
  FP.median = a => FP.percentile(sortedNums(a), 0.5);

  /* Outliers à la règle IQR (1,5 × écart interquartile) : robuste même quand
     les comparables sont bimodaux (pollution bas de gamme + vraies ventes).
     Si le filtre viderait le jeu, on garde tout (la source sera jugée
     ailleurs : plancher de marque, n minimum). */
  function dropOutliers(items) {
    if (items.length < 4) return items;
    const prices = sortedNums(items.map(i => i.price));
    const q1 = FP.percentile(prices, 0.25), q3 = FP.percentile(prices, 0.75);
    const iqr = q3 - q1;
    const lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
    const kept = items.filter(i => i.price >= lo && i.price <= hi);
    return kept.length >= Math.max(3, items.length * 0.4) ? kept : items;
  }

  /**
   * data.sold   = { items:[{title,price,soldAt}], total }  (ventes terminées eBay, plus récentes d'abord)
   * data.active = { items:[{title,price}], total }          (annonces en cours)
   * maxAgeDays  = age maxi des ventes prises en compte (occasion récente).
   * Ne sont comparables que les ventes D'OCCASION récentes : le neuf et
   * le reconditionné se vendent plus cher et faussent la médiane.
   */
  FP.computeMarket = function (data, tokens, now, maxAgeDays) {
    const ageMax = maxAgeDays > 0 ? maxAgeDays : 60;
    const soldAll = (data.sold && data.sold.items) || [];
    let droppedNew = 0, droppedOld = 0, droppedJunk = 0;
    const subj = (tokens || []).join(' ');
    const subjLadies = LADIES_RE.test(subj);
    const subjAuto = AUTO_RE.test(subj);
    const subjQuartz = QUARTZ_RE.test(subj);
    const rel = soldAll.filter(i => {
      const n = FP.normalize(i.title);
      if (!FP.isRelevant(i.title, tokens)) return false;
      if (PARTS_RE.test(n) || PARTIAL_RE.test(n) || RISK_RE.test(n) ||
          (WATCH_COMP_RE.test(n) && !WATCH_KIND_RE.test(n))) { droppedJunk++; return false; }
      // Modèles femme / quartz vs automatique : marchés distincts, médianes incomparables.
      if ((!subjLadies && LADIES_RE.test(n)) ||
          (subjAuto && QUARTZ_RE.test(n)) || (subjQuartz && AUTO_RE.test(n))) { droppedJunk++; return false; }
      if (NEW_RE.test(n)) { droppedNew++; return false; }
      if (i.soldAt && (now - i.soldAt) / 864e5 > ageMax) { droppedOld++; return false; }
      return true;
    });
    const items = dropOutliers(rel);
    const prices = sortedNums(items.map(i => i.price));
    const n = prices.length;

    // Rythme de vente mensuel (sur les ventes récentes retenues)
    const pageFull = soldAll.length >= 100;
    let spanDays = Math.min(ageMax, 90);
    if (pageFull) {
      const dates = items.map(i => i.soldAt).filter(Boolean);
      if (dates.length > 10) spanDays = Math.min(ageMax, Math.max(1, (now - Math.min.apply(null, dates)) / 864e5));
    }
    const monthly = n ? (n / spanDays) * 30 : 0;

    // Offre active estimée (annonces similaires en ligne)
    const actAll = (data.active && data.active.items) || [];
    const actRel = actAll.filter(i => {
      const n = FP.normalize(i.title);
      return FP.isRelevant(i.title, tokens) && !PARTS_RE.test(n) &&
        !(WATCH_COMP_RE.test(n) && !WATCH_KIND_RE.test(n));
    });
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
      droppedNew,
      droppedOld,
      droppedJunk,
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

  /* Plancher de valeur par marque (montres) : une montre de luxe PORTABLE
     ne se vend jamais sous ces niveaux — si une source produit une médiane
     en dessous, ses comparables sont des polluants (fausses, HS, bas de
     gamme) et la source doit être rejetée. */
  const WATCH_FLOORS = [
    { re: /\brolex\b|\bpatek\b|\baudemars\b|\bvacheron\b|\brichard ?mille\b/, floor: 1500 },
    { re: /\bomega\b|\bconstellation\b|\bseamaster\b|\bspeedmaster\b/, floor: 220 },
    { re: /\bcartier\b|\biwc\b|\bjaeger\b|\bbreitling\b|\bpanerai\b|\bjaeger.?lecoultre\b/, floor: 300 },
    { re: /\btag ?heuer\b|\blongines\b|\bgrand seiko\b|\boris\b/, floor: 150 },
    { re: /\bseiko\b|\bcitizen\b|\borient\b|\bcasio\b|\borient star\b/, floor: 40 }
  ];
  FP.watchFloor = function (title) {
    const n = FP.normalize(title);
    for (const f of WATCH_FLOORS) if (f.re.test(n)) return f.floor;
    return 0;
  };

  /**
   * Estimation locale utilisée quand eBay est injoignable ou bloqué.
   * Honnête par défaut : sans données de ventes réelles, le mieux que l'on
   * puisse supposer est que l'article se revend AUTOUR de son prix d'annonce
   * (le vendeur l'a fixé au niveau du marché). La fourchette reste volontairement
   * prudente pour ne pas fabriquer des bénéfices imaginaires.
   * Renvoie un objet compatible avec computeMarket (flag estimated: true).
   */
  FP.guessMarket = function (title, listingPrice) {
    const fl = FP.flags(title);
    const anchor = (listingPrice || 10);
    let mult = 0.92 + (FP.hash(title) % 16) / 100;   // 0,92 à 1,07 × le prix d'annonce
    if (fl.parts) mult *= 0.5;
    const median = Math.max(2, Math.round(anchor * mult));
    return {
      estimated: true,
      n: 0,
      median,
      p25: Math.round(median * 0.8),
      p75: Math.round(median * 1.1),
      min: Math.round(median * 0.7),
      max: Math.round(median * 1.2),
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
    const feeSafe = market.p25 * settings.sellFeePct / 100;
    const netSafe = market.p25 - feeSafe - cost;
    const roi = cost > 0 ? (net / cost) * 100 : 0;
    const roiSafe = cost > 0 ? (netSafe / cost) * 100 : 0;
    Object.assign(out, { resale: market.median, fee, net, netSafe, roi, roiSafe });

    // Prix d'achat maximum pour atteindre le ROI « Bon achat »,
    // calculé sur le scénario PRUDENT (quartile bas des ventes récentes).
    const maxCost = (market.p25 - feeSafe) / (1 + settings.minRoiGood / 100);
    out.maxBuy = Math.max(0, (maxCost - (site.extraFixed || 0) - ship) / (1 + (site.extraCostPct || 0) / 100));

    if (fl.parts) { out.tier = 'parts'; out.label = 'Pièces / HS : non comparable'; return out; }
    // Prix anormalement bas (< 25 % du marché) : probablement une arnaque,
    // une contrefaçon ou un lot incomplet. On ne crie pas « affaire en or »
    // sur une annonce douteuse.
    if (listing.priceEUR < market.median * 0.25) {
      out.tier = 'suspect'; out.label = 'Prix suspect — vérifiez';
      return out;
    }

    /* Verdict basé sur le SCÉNARIO PRUDENT (quartile bas des ventes
       d'occasion récentes) : un bénéfice n'est annoncé que s'il survit
       à une revente au prix bas du marché. */
    let tier;
    if (roiSafe >= settings.minRoiGreat && netSafe >= settings.minProfitGood * 2) tier = 'great';
    else if (roiSafe >= settings.minRoiGood && netSafe >= settings.minProfitGood) tier = 'good';
    else if (netSafe > 0) tier = 'ok';
    else if (net > 0) tier = 'ok';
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
