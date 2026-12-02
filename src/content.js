/* FlipPulse — content script.
   Pour chaque annonce visible : lit titre + prix, interroge les ventes terminées d'eBay.fr,
   calcule marge / ROI / rapidité de revente, puis affiche un badge sous l'annonce. */
(function () {
  'use strict';
  const FP = globalThis.FP;
  if (!FP || window.__flippulseLoaded) return;
  window.__flippulseLoaded = true;

  const STORE = 'fp_settings';
  const CACHE_TTL = 6 * 3600 * 1000;
  let settings = null;
  let adapter = null;

  const log = (...a) => { if (settings && settings.debug) console.log('[FlipPulse]', ...a); };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = v => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(v);

  /* ───────────── Accès réseau (via le background) ───────────── */
  /* Les requêtes réseau peuvent rester sans réponse (service worker endormi,
     connexion pendante) : un timeout évite un badge « Analyse en cours… » figé
     et une file d'attente bloquée. */
  function withTimeout(p, ms) {
    return Promise.race([
      p,
      new Promise(res => setTimeout(() => res({ ok: false, error: 'timeout' }), ms))
    ]);
  }

  async function fetchText(url) {
    try {
      const r = await withTimeout(chrome.runtime.sendMessage({ type: 'fetch', url }), 25000);
      return r || { ok: false, error: 'no-response' };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  async function cacheGet(key) {
    try {
      const o = await chrome.storage.local.get(key);
      const v = o[key];
      return v && Date.now() - v.t < CACHE_TTL ? v.d : null;
    } catch (e) { return null; }
  }
  async function cacheSet(key, d) {
    try { await chrome.storage.local.set({ [key]: { t: Date.now(), d } }); } catch (e) { /* quota */ }
  }

  /* ───────────── Lecture des pages eBay.fr ───────────── */
  function ebayUrl(q, kind, host) {
    const base = 'https://' + (host || 'www.ebay.fr') + '/sch/i.html?_nkw=' + encodeURIComponent(q) + '&_ipg=120';
    return kind === 'sold' ? base + '&LH_Sold=1&LH_Complete=1&_sop=13' : base + '&_sop=12';
  }

  function parseEbayPage(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const hasResults = !!doc.querySelector('.srp-results, .srp-controls__count-heading');
    if (!hasResults && /captcha|splashui|v[eé]rification de s[eé]curit[eé]|Pardon Our Interruption/i.test(html)) {
      return { blocked: true, items: [], total: 0 };
    }
    let nodes = Array.from(doc.querySelectorAll('ul.srp-results > li'));
    if (!nodes.length) nodes = Array.from(doc.querySelectorAll('li.s-item, li.s-card, div.s-card'));
    const items = [];
    for (const li of nodes) {
      const tEl = li.querySelector('.s-item__title, .s-card__title, [role="heading"]');
      const pEl = li.querySelector('.s-item__price, .s-card__price');
      if (!tEl || !pEl) continue;
      const priceText = pEl.textContent || '';
      const prices = FP.parsePrices(priceText);
      if (prices.length !== 1) continue; // fourchettes « 10 € à 20 € » ignorées
      const title = (tEl.textContent || '').replace(/^\s*(Nouvelle annonce|Sponsoris[ée]e?)\s*/i, '').trim();
      if (!title || /^(shop on ebay|r[eé]sultats)/i.test(title)) continue;
      items.push({
        title,
        price: FP.toEUR(prices[0].value, prices[0].currency, settings.rates),
        soldAt: FP.parseSoldDate(li.textContent || '')
      });
    }
    let total = items.length;
    const head = doc.querySelector('.srp-controls__count-heading');
    if (head) {
      const m = (head.textContent || '').replace(/\u00a0|\u202f/g, ' ').match(/([\d][\d\s.]*)\s*r[eé]sultat/i);
      if (m) total = parseInt(m[1].replace(/[\s.]/g, ''), 10) || total;
    }
    return { items, total };
  }

  const inflight = new Map();
  const CPRE = 'fpc2:';   // préfixe v2 : invalide les caches des versions antérieures
  async function getEbayData(q) {
    const key = CPRE + q;
    const cached = await cacheGet(key);
    if (cached) return cached;
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      /* eBay.fr bloque parfois les requêtes automatisées : on retente sur
         eBay.com avant de déclarer forfait. */
      let lastErr = { error: 'network' };
      for (const host of ['www.ebay.fr', 'www.ebay.com']) {
        const [s, a] = await Promise.all([fetchText(ebayUrl(q, 'sold', host)), fetchText(ebayUrl(q, 'active', host))]);
        if (!s.ok) {
          lastErr = { error: (s.status === 403 || s.status === 429) ? 'blocked' : 'network' };
          continue;
        }
        const sold = parseEbayPage(s.text);
        if (sold.blocked) { lastErr = { error: 'blocked' }; continue; }
        const active = a.ok ? parseEbayPage(a.text) : { items: [], total: 0 };
        const data = { sold: { items: sold.items, total: sold.total }, active: { items: active.items, total: active.total } };
        if (sold.items.length) await cacheSet(key, data); // on ne garde pas les pages vides en cache
        return data;
      }
      return lastErr;
    })();
    inflight.set(key, p);
    try { return await p; } finally { inflight.delete(key); }
  }

  async function getMarket(title) {
    const queries = FP.buildQueries(title);
    if (!queries.length) return { error: 'title' };
    let last = null, lastData = null, ebayErr = null;
    for (let i = 0; i < queries.length; i++) {
      const data = await getEbayData(queries[i].q);
      /* eBay bloqué ou injoignable : on ne s'arrête PAS là — les sources
         de secours (Catawiki, Vinted, Leboncoin…) sont justement là pour ça. */
      if (data.error) { ebayErr = data.error; break; }
      const m = FP.computeMarket(data, queries[i].tokens, Date.now(), settings.maxAgeDays);
      m.query = queries[i].q;
      m.broadened = i > 0;
      last = m;
      lastData = data;
      if (m.n >= settings.minComps) return { market: m };
    }

    /* eBay vendu trop maigre : sources de secours (cote WatchCharts,
       Catawiki, prix demandés Vinted / Leboncoin / eBay actifs). */
    const alt = queries[1] || queries[0];
    const now = Date.now();
    const trySrc = (items, factor, note) => {
      if (!items || !items.length) return null;
      const m = FP.computeMarket({ sold: { items }, active: { items: [], total: 0 } }, alt.tokens, now, settings.maxAgeDays);
      if (!m || m.n < 3) return null;
      for (const k of ['median', 'p25', 'p75', 'min', 'max']) if (m[k] != null) m[k] = Math.round(m[k] * factor);
      m.srcNote = note + ' (' + m.n + ' annonce(s))';
      return m;
    };

    try {
      const wc = await getWatchCharts(alt.q);
      if (wc && wc.price) {
        const med = wc.price;
        return { market: {
          n: 1, median: med, p25: Math.round(med * 0.85), p75: Math.round(med * 1.15),
          min: Math.round(med * 0.8), max: Math.round(med * 1.2),
          monthly: 0, activeEst: 0, estDays: null, speed: 'moyen',
          srcNote: 'cote WatchCharts (modèle identifié)'
        } };
      }
      const cw = await getCatawiki(alt.q);
      const mCw = trySrc(cw, 1, 'Catawiki — enchères en cours');
      if (mCw) return { market: mCw };
      const vn = await getVinted(alt.q);
      const mVn = trySrc(vn, 0.85, 'Vinted — prix demandés, -15 % appliqués');
      if (mVn) return { market: mVn };
      const lb = await getLeboncoin(alt.q);
      const mLb = trySrc(lb, 0.85, 'Leboncoin — prix demandés, -15 % appliqués');
      if (mLb) return { market: mLb };
      if (lastData && lastData.active && lastData.active.items) {
        const mAct = trySrc(lastData.active.items, 0.8, 'eBay — prix demandés, -20 % appliqués');
        if (mAct) return { market: mAct };
      }
    } catch (e) { log('sources de secours :', e); }

    if (last) return { market: last };            // eBay maigre mais présent
    return { error: ebayErr || 'network' };       // rien du tout → estimation
  }

  /* eBay injoignable ou bloqué : on analyse quand même, avec une
     estimation locale (moins fiable, signalée comme telle). */
  function fallbackMarket(title, listingPrice, reason) {
    log('repli sur estimation locale (', reason, ') :', title);
    const market = FP.guessMarket(title, listingPrice);
    market.fallbackReason = reason;
    return { market, estimated: true };
  }

  /* ───────── Sources de secours (eBay vendu trop maigre) ───────── */
  async function cached(key, fn) {
    const c = await cacheGet(key);
    if (c) return c;
    try { const v = await fn(); if (v) await cacheSet(key, v); return v; }
    catch (e) { return null; }
  }

  /* WatchCharts : cote de marché réelle par modèle (montres uniquement). */
  async function getWatchCharts(q) {
    return cached('fps:wc:' + q, async () => {
      const r = await fetchText('https://watchcharts.com/search?q=' + encodeURIComponent(q));
      if (!r.ok) return null;
      const doc = new DOMParser().parseFromString(r.text, 'text/html');
      const link = doc.querySelector('a[href*="/watch_model/"]');
      if (!link) return null;
      const href = link.getAttribute('href');
      const d = await fetchText('https://watchcharts.com' + href);
      if (!d.ok) return null;
      const m = d.text.match(/\$([\d,]{3,9})\s*MKT/i) ||
                d.text.match(/market[^$€£]{0,30}\$\s?([\d,]{3,9})/i);
      if (!m) return null;
      const val = parseFloat(m[1].replace(/,/g, ''));
      if (!val || val < 20) return null;
      return { price: FP.toEUR(val, 'USD', settings.rates), url: 'https://watchcharts.com' + href };
    });
  }

  /* Catawiki : enchères expertes en cours (prix plancher fiable pour les
     montres et objets de collection). */
  async function getCatawiki(q) {
    return cached('fps:cw:' + q, async () => {
      const r = await fetchText('https://www.catawiki.com/en/s?q=' + encodeURIComponent(q));
      if (!r.ok) return null;
      const doc = new DOMParser().parseFromString(r.text, 'text/html');
      const txt = (doc.body.textContent || '').replace(/\u00a0/g, ' ');
      const re = /(?:current bid|starting bid|sold for|realized(?: price)?|ench[eè]re(?: actuelle)?|vendu pour)\s*[:\s]*[€$£]?\s*([\d][\d.,]*)/gi;
      const items = [];
      let m;
      while ((m = re.exec(txt)) && items.length < 60) {
        const p = FP.parsePrices(m[0]);
        if (p.length !== 1) continue;
        const title = txt.slice(Math.max(0, m.index - 140), m.index).replace(/\s+/g, ' ').trim().slice(-120);
        items.push({ title, price: FP.toEUR(p[0].value, p[0].currency, settings.rates) });
      }
      return items.length ? items : null;
    });
  }

  /* Vinted : API JSON publique, prix DEMANDÉS (pas des ventes). */
  async function getVinted(q) {
    return cached('fps:vn:' + q, async () => {
      const r = await fetchText('https://www.vinted.fr/api/v2/items?search_text=' + encodeURIComponent(q) + '&per_page=48&order=relevance');
      if (!r.ok) return null;
      let j; try { j = JSON.parse(r.text); } catch (e) { return null; }
      const items = (j.items || []).map(it => {
        const p = it.price || {};
        const v = parseFloat(p.total_amount || p.amount);
        return v ? { title: it.title || '', price: FP.toEUR(v, p.currency_code || 'EUR', settings.rates) } : null;
      }).filter(Boolean);
      return items.length ? items : null;
    });
  }

  /* Leboncoin : données SSR __NEXT_DATA__, prix demandés. */
  async function getLeboncoin(q) {
    return cached('fps:lb:' + q, async () => {
      const r = await fetchText('https://www.leboncoin.fr/recherche?text=' + encodeURIComponent(q));
      if (!r.ok) return null;
      const m = r.text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]+?)<\/script>/);
      if (!m) return null;
      let j; try { j = JSON.parse(m[1]); } catch (e) { return null; }
      const items = [];
      const walk = o => {
        if (!o || typeof o !== 'object' || items.length > 60) return;
        if (Array.isArray(o)) { o.forEach(walk); return; }
        const pv = Array.isArray(o.price) ? o.price[0] : o.price;
        const name = o.subject || o.title || o.name;
        if (typeof pv === 'number' && pv > 0 && typeof name === 'string' && name.length > 4) {
          items.push({ title: name, price: FP.toEUR(pv, 'EUR', settings.rates) });
          return;
        }
        for (const k in o) walk(o[k]);
      };
      walk(j);
      return items.length ? items : null;
    });
  }

  /* ───────────── Extraction d'une annonce ───────────── */
  function pick(root, specs) {
    for (const spec of specs || []) {
      const [sel, attr] = spec.split('@');
      let els;
      try { els = sel ? [root.querySelector(sel)] : [root]; } catch (e) { continue; }
      const el = els[0];
      if (!el) continue;
      const v = attr ? el.getAttribute(attr) : el.textContent;
      if (v && v.trim()) return v.trim();
    }
    return '';
  }

  /* Choix du titre : on parcourt les candidats et on ignore les textes qui
     ne sont pas des titres (lignes d'enchère « Bid: 2,420yen Time left… »,
     prix, frais de port…) signalés par target.titleReject. */
  function pickTitle(card, target) {
    const reject = target.titleReject || null;
    const lists = [target.title || [], ['a[title]@title', 'img[alt]@alt', 'h1', 'h2', 'h3', 'h4']];
    for (const list of lists) {
      for (const spec of list) {
        const v = pick(card, [spec]);
        if (!v) continue;
        if (reject && reject.test(v)) continue;
        return v;
      }
    }
    return '';
  }

  function extract(card, target) {
    if (target.require) {
      try { if (!card.querySelector(target.require)) return null; } catch (e) { /* sélecteur invalide */ }
    }
    let title = pickTitle(card, target);
    let priceText = pick(card, target.price);
    let link = pick(card, target.link);

    /* Mode lien : la carte EST le lien d'enchère ; le prix se lit dans le
       conteneur qui l'entoure (cellule de tableau, bloc, etc.). */
    if (target.linkCard) {
      const cell = card.closest('td, th, li') || card.parentElement;
      priceText = cell ? (cell.textContent || '') : '';
      link = card.getAttribute('href') || '';
    }

    if (!title) {
      const a = card.querySelector('a[href]');
      title = a ? (a.textContent || '').trim() : '';
    }

    /* Page de détail : si aucun titre lisible dans la carte (ou uniquement la
       ligne d'enchère), on récupère le vrai titre via og:title / <title>. */
    const pageTitle = target.single
      ? (((document.querySelector('meta[property="og:title"]') || {}).content) || document.title || '')
          .replace(/\s*[|\u2013-]\s*Jauce.*$/i, '').trim()
      : '';

    const rawTitle = title;
    title = FP.cleanTitle(title);
    if (!title && pageTitle) title = FP.cleanTitle(pageTitle);

    /* Titre japonais (proxy Jauce…) : la marque et la référence restent souvent
       en latin (« OMEGA 1502.30 ») — on garde ces mots-là seuls, c'est plus
       précis pour interroger eBay que le titre mixte complet. */
    const hasCJK = s => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
    const PROXY_WORD = /^(bid|bids|time|left|hour|hours|minute|minutes|min|yen|jpy|current|price|shipping|s)$/;
    const latinOf = s => {
      s = String(s || '').split(/\b(?:bid|bids|time left|current price|bid now|shipping)\s*:/i)[0];
      const words = (s.match(/[A-Za-z0-9][A-Za-z0-9.'-]*/g) || [])
        .filter(w => !PROXY_WORD.test(w.toLowerCase()));
      return words.length ? FP.cleanTitle(words.join(' ')) : '';
    };
    if ((hasCJK(rawTitle) || !title) && rawTitle) {
      title = latinOf(rawTitle) || title;
    }
    if (hasCJK(title) || !title) {
      title = latinOf(pageTitle) || title;
    }

    let price = priceText ? FP.parsePrice(priceText) : null;
    if (!price) price = FP.parsePrice(card.textContent || '');
    if (!price || !title) return null;

    const text = card.textContent || '';
    return {
      title,
      priceEUR: FP.toEUR(price.value, price.currency, settings.rates),
      rawPrice: price,
      shipping: FP.parseShipping(text),
      priceKind: adapter.bidRe && adapter.bidRe.test(text) ? 'bid' : adapter.priceKind,
      link
    };
  }

  /* ───────────── Badge ───────────── */
  const CSS = `
    :host{all:initial;display:block;margin:6px 0 2px;font:12px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a;position:relative;z-index:5}
    *{box-sizing:border-box}
    .b{--c:#475569;--bg:#f8fafc;border:1px solid var(--c);border-left-width:4px;background:var(--bg);border-radius:6px;cursor:pointer;overflow:hidden}
    .b.great{--c:#047857;--bg:#ecfdf5}.b.good{--c:#15803d;--bg:#f0fdf4}.b.ok{--c:#b45309;--bg:#fffbeb}
    .b.bad{--c:#b91c1c;--bg:#fef2f2}.b.suspect{--c:#6d28d9;--bg:#f5f3ff}.b.parts{--c:#9a3412;--bg:#fff7ed}.b.na,.b.load{--c:#64748b;--bg:#f8fafc}
    .top{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;padding:5px 8px}
    .v{font-weight:700;color:var(--c)}
    .m{font-weight:600}
    .s{color:#334155}
    .more{display:none;border-top:1px solid #e2e8f0;padding:6px 8px;background:#fff}
    .b.open .more{display:block}
    table{border-collapse:collapse;width:100%}
    td{padding:1px 0;vertical-align:top}td:last-child{text-align:right;font-weight:600;white-space:nowrap;padding-left:10px}
    .note{margin-top:5px;color:#64748b;font-size:11px}
    .warn{margin-top:4px;color:#b45309;font-size:11px}
    a{color:#2563eb;text-decoration:underline}
    .links{margin-top:5px;display:flex;gap:10px;flex-wrap:wrap}
  `;

  function mountBadge(card, target) {
    const host = document.createElement('div');
    host.setAttribute('data-fp-host', '1');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style><div class="b load"><div class="top"><span class="v">FlipPulse</span><span class="s">Analyse en cours…</span></div></div>';

    // Les clics sur le badge ne doivent pas ouvrir l'annonce
    ['click', 'mousedown', 'mouseup'].forEach(ev => host.addEventListener(ev, e => {
      if (e.target && e.target.closest && e.target.closest('a')) { e.stopPropagation(); return; }
      e.preventDefault(); e.stopPropagation();
    }));

    let anchor = null;
    if (target.linkCard) {
      /* Un seul badge par conteneur de listing (un listing peut avoir
         plusieurs liens : image, titre, enchère). */
      const cell = card.closest('td, th, li') || card.parentElement;
      if (cell && cell.querySelector('[data-fp-host]')) return null;
      card.insertAdjacentElement('afterend', host);
      return root;
    }
    if (target.mountAfter) { try { anchor = card.querySelector(target.mountAfter); } catch (e) { /* noop */ } }
    if (anchor) anchor.insertAdjacentElement('afterend', host);
    else if (target.single) { const h1 = card.querySelector('h1'); (h1 || card).insertAdjacentElement(h1 ? 'afterend' : 'afterbegin', host); }
    else if (card.tagName === 'TR') {
      const cell = card.querySelector('td:last-child') || card.querySelector('td, th');
      if (cell) cell.appendChild(host); else card.appendChild(host);
    }
    else card.appendChild(host);
    return root;
  }

  const SPEED_ICON = { fast: '⚡', mid: '⏱', slow: '🐌' };
  const TIER_ICON = { great: '🔥', good: '✅', ok: '🤝', bad: '⛔', na: '❔', suspect: '⚠️', parts: '🔧' };

  function setBadge(root, tier, topHtml, moreHtml) {
    const b = root.querySelector('.b');
    b.className = 'b ' + tier;
    b.innerHTML = '<div class="top">' + topHtml + '</div><div class="more">' + (moreHtml || '') + '</div>';
    if (!b.__fp) { b.__fp = true; b.addEventListener('click', () => b.classList.toggle('open')); }
  }

  function renderResult(root, listing, res, market, site) {
    const sign = v => (v >= 0 ? '+' : '−') + eur(Math.abs(v));
    const estimated = !!(market && market.estimated);
    const speed = market && market.speed;
    const speedTxt = speed && !estimated
      ? SPEED_ICON[speed.key] + ' ' + speed.text + (market.estDays ? ' (~' + market.estDays + ' j)' : '')
      : '';

    let top = '<span class="v">' + TIER_ICON[res.tier] + ' ' + res.label + '</span>';
    if (res.net != null && (res.tier !== 'parts' && res.tier !== 'suspect')) {
      const safeNet = res.netSafe != null ? res.netSafe : res.net;
      const safeRoi = res.roiSafe != null ? res.roiSafe : res.roi;
      top += '<span class="m">' + sign(safeNet) + ' (' + Math.round(safeRoi) + ' %)</span>';
    }
    if (res.resale) top += '<span class="s">revente ≈ ' + eur(res.resale) + '</span>';
    if (speedTxt && res.tier !== 'na') top += '<span class="s">' + speedTxt + '</span>';
    if (res.tier === 'na' && market && market.n) top += '<span class="s">(' + market.n + ' vente' + (market.n > 1 ? 's' : '') + ' trouvée' + (market.n > 1 ? 's' : '') + ')</span>';

    let more = '<table>';
    if (market && market.n) {
      more += '<tr><td>Prix médian des ventes d\'occasion récentes (' + market.n + ' ventes)</td><td>' + eur(market.median) + '</td></tr>';
      more += '<tr><td>Fourchette (25–75 %)</td><td>' + eur(market.p25) + ' – ' + eur(market.p75) + '</td></tr>';
    }
    more += '<tr><td>Coût total estimé' + (res.ship != null ? ' (port ' + eur(res.ship) + ')' : '') + '</td><td>' + eur(res.cost) + '</td></tr>';
    if (res.net != null) {
      more += '<tr><td>Frais de revente (' + settings.sellFeePct + ' %)</td><td>−' + eur(res.fee) + '</td></tr>';
      more += '<tr><td>Marge nette (scénario prudent)</td><td>' + sign(res.net) + ' (' + sign(res.netSafe) + ')</td></tr>';
      more += '<tr><td>Prix d’achat max conseillé</td><td>' + eur(res.maxBuy) + '</td></tr>';
    }
    if (market && market.n) {
      more += '<tr><td>Rythme de vente</td><td>~' + (market.monthly >= 10 ? Math.round(market.monthly) : market.monthly.toFixed(1)) + ' / mois</td></tr>';
      more += '<tr><td>Annonces similaires en ligne</td><td>~' + market.activeEst + '</td></tr>';
    }
    more += '</table>';

    if (listing.priceKind === 'bid') more += '<div class="warn">Prix = enchère en cours : le prix final peut être plus élevé. Le calcul suppose que l’enchère s’arrête là.</div>';
    if (site && (site.extraCostPct || site.extraFixed)) {
      more += '<div class="warn">Coût total incluant les frais d\'achat ' + esc(site.name || 'du site') + ' : +' + (site.extraCostPct || 0) + ' %' +
        (site.extraFixed ? ' + ' + eur(site.extraFixed) : '') + '.</div>';
    }
    if (res.tier === 'suspect') more += '<div class="warn">Prix très inférieur au marché : contrefaçon, arnaque, pièce défectueuse ou erreur de titre possibles.</div>';
    if (res.tier === 'parts') more += '<div class="warn">Annonce signalée en panne / pour pièces : les ventes trouvées concernent des articles fonctionnels.</div>';
    if (res.flags.risky) more += '<div class="warn">Mots à risque détectés dans le titre (copie, réplique, non testé…).</div>';
    if (res.flags.boxPapers) more += '<div class="note">Boîte / papiers mentionnés : rassure l’acheteur et accélère la revente.</div>';
    if (market && (market.droppedNew || market.droppedOld)) {
      more += '<div class="note">' + (market.droppedNew || 0) + ' vente(s) exclue(s) : neuf / reconditionné (prix trop élevés pour une occasion) ; ' +
        (market.droppedOld || 0) + ' vente(s) de plus de ' + settings.maxAgeDays + ' jours ignorée(s).</div>';
    }
    if (market && market.droppedJunk) {
      more += '<div class="note">' + market.droppedJunk + ' vente(s) écartée(s) : pièces détachées, HS / pour pièces, modèles femme ou mouvement incompatible (non comparables).</div>';
    }
    if (market && market.srcNote) {
      more += '<div class="note">📊 Source : ' + esc(market.srcNote) + '.</div>';
    }
    if (market && market.broadened) more += '<div class="note">Recherche élargie (« ' + esc(market.query) + ' ») faute de ventes sur le titre complet : modèle moins précis.</div>';
    if (market && market.pageFull) more += '<div class="note">Marché très actif : seules les 120 dernières ventes eBay sont analysées.</div>';

    if (market && market.query) {
      const q = encodeURIComponent(market.query);
      more += '<div class="links"><a target="_blank" rel="noopener" href="https://www.ebay.fr/sch/i.html?_nkw=' + q + '&LH_Sold=1&LH_Complete=1">Ventes eBay</a>' +
        '<a target="_blank" rel="noopener" href="https://www.vinted.fr/catalog?search_text=' + q + '">Vinted</a>' +
        '<a target="_blank" rel="noopener" href="https://www.leboncoin.fr/recherche?text=' + q + '">Leboncoin</a>' +
        '<a target="_blank" rel="noopener" href="https://www.catawiki.com/fr/s?q=' + q + '">Catawiki</a></div>';
    }

    /* Où revendre ? meilleure plateforme par marge nette estimée */
    if (res.resale && res.tier !== 'parts' && res.tier !== 'suspect') {
      const outlets = FP.resaleOutlets(res.resale, FP.category(listing.title), settings);
      if (outlets.length) {
        more += '<div class="note" style="margin-top:6px"><strong>Où revendre ? (net estimé, trié)</strong></div>';
        more += '<table>';
        outlets.forEach((o, i) => {
          const star = i === 0 ? ' ★' : '';
          more += '<tr><td>' + star + ' ' + o.name + (o.fit ? '' : ' (peu adapté)') + ' ' + o.speed + '</td><td>' +
            eur(o.net) + ' <span style="color:#64748b;font-weight:400">(prix ~' + eur(o.price) + ')</span></td></tr>';
        });
        more += '</table>';
      }
    }

    if (estimated) top += '<span class="s">⚠ estimation</span>';
    if (estimated) {
      const reasonTxt = market.fallbackReason === 'blocked'
        ? 'eBay demande une vérification : ouvre ebay.fr, valide-la, puis recharge — en attendant, verdict basé sur une estimation locale.'
        : 'eBay est injoignable : verdict basé sur une estimation locale (catégorie, marque, état), moins fiable que les ventes réelles.';
      more += '<div class="warn">⚠ ' + reasonTxt + '</div>';
    }

    more += '<div class="note">Estimation indicative basée sur les ventes d\'occasion récentes (≤ ' + settings.maxAgeDays + ' jours) sur eBay.fr — pas une garantie de revente.</div>';

    setBadge(root, res.tier, top, more);
  }

  function renderError(root, kind) {
    const msg = {
      blocked: 'eBay demande une vérification : ouvre ebay.fr, valide-la, puis recharge cette page.',
      network: 'Impossible de joindre eBay pour le moment.',
      title: 'Titre non exploitable (caractères non latins ou trop court).'
    }[kind] || 'Analyse impossible.';
    setBadge(root, 'na', '<span class="v">❔ Pas d’analyse</span><span class="s">' + esc(msg) + '</span>', '');
  }

  /* ───────────── Pipeline ───────────── */
  async function analyze(card, target) {
    const listing = extract(card, target);
    if (!listing) { log('annonce ignorée (titre ou prix introuvable)', card); return; }
    const root = mountBadge(card, target);
    if (!root) return; // badge déjà posé sur ce listing (lien dupliqué)
    /* Filet de sécurité : si l'analyse dépasse 60 s (réseau pendu), on rend
       quand même un verdict (estimation locale signalée). */
    let r = await withTimeout(getMarket(listing.title), 60000);
    if (!r || r.error) r = fallbackMarket(listing.title, listing.priceEUR, (r && r.error) || 'timeout');
    const res = FP.evaluate(listing, r.market, settings, adapter);
    log(listing.title, res.tier, res);
    renderResult(root, listing, res, r.market, adapter);
  }

  // File d'attente : 3 analyses en parallèle (le background espace les requêtes réseau)
  const queue = [];
  let running = 0;
  function enqueue(card, target) {
    queue.push({ card, target });
    pump();
  }
  function pump() {
    while (running < 3 && queue.length) {
      const { card, target } = queue.shift();
      running++;
      analyze(card, target).catch(e => log('erreur', e)).finally(() => { running--; pump(); });
    }
  }

  const seen = new WeakSet();
  let usedFallback = false;
  let io = null;

  function findCards() {
    const found = [];
    for (const target of adapter.targets) {
      if (target.path && !target.path.test(location.pathname)) continue;
      if (!target.path && adapter.targets.some(t => t.single && t.path && t.path.test(location.pathname))) continue;
      let cards = [];
      if (target.auto) cards = FP.autoCards(document);
      else {
        try { cards = Array.from(document.querySelectorAll(target.card)); } catch (e) { cards = []; }
        if (target.innermost) {
          // cartes imbriquées : on garde la plus INTERNE (cellule de listing,
          // pas la cellule de mise en page qui englobe plusieurs annonces)
          cards = cards.filter(c => !cards.some(o => o !== c && c.contains(o)));
        } else {
          // sinon : on garde la plus externe
          cards = cards.filter(c => !(c.parentElement && c.parentElement.closest(target.card)));
        }
      }
      if (target.single) cards = cards.slice(0, 1);
      for (const c of cards) if (!c.closest('[data-fp-host]')) found.push({ card: c, target });
    }
    return found;
  }

  function scan() {
    let found = findCards();
    if (!found.length && !usedFallback &&
        !adapter.targets.some(t => t.single && t.path && t.path.test(location.pathname))) {
      usedFallback = true;
      const autoCards = FP.autoCards(document);
      found = autoCards.map(c => ({ card: c, target: { card: null, auto: true, title: [], price: [], link: [] } }));
      log('sélecteurs du site sans résultat — repli sur détection automatique :', found.length, 'cartes');
    }
    for (const { card, target } of found) {
      if (seen.has(card)) continue;
      seen.add(card);
      io.observe(card);
      card.__fpTarget = target;
    }
  }

  function debounce(fn, ms) {
    let t;
    return () => { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  async function init() {
    try {
      const o = await chrome.storage.local.get(STORE);
      settings = FP.mergeSettings(o[STORE]);
    } catch (e) { settings = FP.mergeSettings(null); }
    if (!settings.enabled) return;

    adapter = FP.pickAdapter(location.hostname, settings);
    if (!adapter) return;
    if (adapter.skipUrl && adapter.skipUrl.test(location.href)) { log('page de références, pas d’annotation'); return; }
    log('site détecté :', adapter.name);

    io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        enqueue(e.target, e.target.__fpTarget);
      }
    }, { rootMargin: '400px' });

    scan();
    new MutationObserver(debounce(scan, 500)).observe(document.body, { childList: true, subtree: true });

    // Navigation interne (sites en SPA) : rescan régulier léger
    let lastUrl = location.href;
    setInterval(() => { if (location.href !== lastUrl) { lastUrl = location.href; scan(); } }, 1000);

    // Réglages modifiés : on recharge la page pour appliquer
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch[STORE]) settings = FP.mergeSettings(ch[STORE].newValue);
    });
  }

  init();
})();
