/**
 * FlipPulse — content script.
 * Analyse les annonces visibles sur les sites de vente et injecte
 * un verdict (achat rapide / bon achat / très bon achat / à éviter)
 * sous chaque annonce, plus un tableau de bord sur les pages produit.
 */
(function () {
  'use strict';

  const engine = window.FlipPulseEngine;
  if (!engine) return;

  const BADGE_FLAG = 'data-flippulse-done';
  const PANEL_ID = 'flippulse-detail-panel';

  const DEFAULT_SETTINGS = {
    enabled: true,
    feePct: 0,
    autoFee: true,
    shipping: 0,
    customs: 0,
    jpyToEur: 0.0061,
    minRoiGood: 20,
    minRoiVeryGood: 40,
    showOnAllSites: false,
    hideBadVerdicts: false,
    enabledSites: { ebay: true, vinted: true, leboncoin: true, catawiki: true, jauce: true, buyee: true },
    customSites: []
  };

  let settings = { ...DEFAULT_SETTINGS };

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => resolve({ ...DEFAULT_SETTINGS, ...items }));
      } catch (e) {
        resolve({ ...DEFAULT_SETTINGS });
      }
    });
  }

  function saveSettings(partial) {
    settings = { ...settings, ...partial };
    try { chrome.storage.sync.set(partial); } catch (e) { /* noop */ }
  }

  /* ---------------- Parsing helpers ---------------- */

  function parsePrice(text) {
    if (!text) return null;
    const clean = String(text).replace(/\u00a0/g, ' ').trim();
    const jpy = /(¥|jpy|円)/i.test(clean);
    const numMatch = clean.match(/([\d\s.,']+)/);
    if (!numMatch) return null;
    let raw = numMatch[1].trim();
    let value;
    if (/,\d{2}$/.test(raw) && !/\.\d{2}$/.test(raw)) {
      value = parseFloat(raw.replace(/[\s'.]/g, '').replace(',', '.'));
    } else {
      value = parseFloat(raw.replace(/[\s',]/g, '').replace(/,(\d{3})/g, '$1').replace(',', '.'));
    }
    if (!isFinite(value)) return null;
    if (jpy) value = value * Number(settings.jpyToEur || 0.0061);
    return Math.round(value * 100) / 100;
  }

  function siteKey() {
    const host = location.hostname.toLowerCase();
    for (const key of ['ebay', 'vinted', 'leboncoin', 'catawiki', 'jauce', 'buyee']) {
      if (host.includes(key)) return key;
    }
    return 'other';
  }

  function isSiteEnabled(key) {
    if (key === 'other') return Boolean(settings.showOnAllSites);
    if (settings.enabledSites && settings.enabledSites[key] === false) return false;
    return true;
  }

  function textOf(el, selectors) {
    for (const sel of selectors) {
      const node = el.querySelector(sel);
      if (node) {
        const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (t) return t;
      }
    }
    return '';
  }

  function firstPriceText(el, selectors) {
    for (const sel of selectors) {
      const nodes = el.querySelectorAll(sel);
      for (const node of nodes) {
        const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (t && /[\d]/.test(t)) return t;
      }
    }
    return '';
  }

  /* ---------------- Adapters par site ---------------- */

  const ADAPTERS = [
    {
      key: 'ebay',
      match: () => /(^|\.)ebay\./.test(location.hostname),
      isDetail: () => Boolean(document.querySelector('#itemTitle, .x-item-title__mainTitle, h1[itemprop="name"]')),
      listings() {
        const cards = document.querySelectorAll('li.s-item, div.s-item, .srp-results li, ul.srp-results li');
        return Array.from(cards)
          .filter(card => card.querySelector('.s-item__title, .s-item__price'))
          .map(card => ({
            node: card,
            data: {
              title: textOf(card, ['.s-item__title', 'h3', '.lvtitle']),
              priceText: firstPriceText(card, ['.s-item__price', '.s-item__price--shipping', '[class*="price"]']),
              desc: textOf(card, ['.s-item__subtitle', '.SECONDARY_INFO', '.s-item__location'])
            }
          }));
      },
      detail() {
        const title = textOf(document, ['#itemTitle', '.x-item-title__mainTitle', 'h1[itemprop="name"]'])
          .replace(/^.*?détails sur\s*/i, '').replace(/^Details about\s*/i, '');
        const priceText = firstPriceText(document, ['.x-price-primary', '#prcIsum', '.display-price']);
        const desc = textOf(document, ['#viTabs_0_is', '#desc_div', 'iframe#desc_ifr']);
        return { title, priceText, desc: String(desc).slice(0, 600) };
      }
    },
    {
      key: 'vinted',
      match: () => /(^|\.)vinted\./.test(location.hostname),
      isDetail: () => Boolean(document.querySelector('[data-testid="item-price"], .item-price, h1[data-testid*="item"]')),
      listings() {
        const cards = document.querySelectorAll('[data-testid="item-card"], [class*="feed-item"], .item-card');
        return Array.from(cards)
          .filter(card => card.querySelector('a[href*="/items/"], a[href*="/catalog/"]'))
          .map(card => ({
            node: card,
            data: {
              title: textOf(card, ['[data-testid$="--title-text"]', 'h3', 'h2', '[class*="title"]']),
              priceText: firstPriceText(card, ['[data-testid$="--price-text"]', '[class*="price"]']),
              desc: textOf(card, ['[data-testid$="--description-text"]', '[class*="subtitle"]', '[class*="status"]'])
            }
          }));
      },
      detail() {
        return {
          title: textOf(document, ['h1[data-testid="item-page-detail-plugin--name"]', 'h1', '[data-testid*="item--title"]']),
          priceText: firstPriceText(document, ['[data-testid="item-price"]', '[class*="price"]']),
          desc: textOf(document, ['[data-testid="item-page-description"] [itemprop="description"]', '[itemprop="description"]', '[data-testid*="description"]'])
        };
      }
    },
    {
      key: 'leboncoin',
      match: () => /(^|\.)leboncoin\./.test(location.hostname),
      isDetail: () => Boolean(document.querySelector('[data-qa-id="adview_description_container"], [data-test-id="price"] h1, h1[data-qa-id="adview_title"]')),
      listings() {
        const cards = document.querySelectorAll('[data-test-id="ad"], article[data-test-id="adcard"], [data-qa-id="adcard"]');
        return Array.from(cards).map(card => ({
          node: card,
          data: {
            title: textOf(card, ['p[data-test-id="adcard-title"]', '[data-qa-id="adcard_title"]', 'p[class*="title"]', 'h3']),
            priceText: firstPriceText(card, ['[data-test-id="price"]', '[data-qa-id="adcard_price"]', 'span[class*="price"]']),
            desc: textOf(card, ['p[data-test-id="adcard-description"]', '[class*="description"]', '[data-test-id="adcard-location"]'])
          }
        }));
      },
      detail() {
        return {
          title: textOf(document, ['h1[data-qa-id="adview_title"]', 'h1', '[data-test-id="subject"]']),
          priceText: firstPriceText(document, ['[data-test-id="price"]', '[data-qa-id="adview_price"]', 'section span[class*="Price"]']),
          desc: textOf(document, ['[data-qa-id="adview_description_container"]', '[data-test-id="description"]', '[itemprop="description"]'])
        };
      }
    },
    {
      key: 'catawiki',
      match: () => /(^|\.)catawiki\./.test(location.hostname),
      isDetail: () => Boolean(document.querySelector('[data-test="lot-title"], h1[data-test="lot-page-title"], .lot-page-title')),
      listings() {
        const cards = document.querySelectorAll('li[data-test="lot-card"], article[data-test="lot-card"], [class*="LotCard"]');
        return Array.from(cards).map(card => ({
          node: card,
          data: {
            title: textOf(card, ['h3', 'h2', '[data-test="lot-card-title"]', '[class*="title"]']),
            priceText: firstPriceText(card, ['[data-test="bid-price"]', '[class*="price"]']),
            desc: textOf(card, ['[data-test="lot-card-subtitle"]', '[class*="subtitle"]'])
          }
        }));
      },
      detail() {
        return {
          title: textOf(document, ['h1[data-test="lot-title"]', 'h1[data-test="lot-page-title"]', 'h1']),
          priceText: firstPriceText(document, ['[data-test="bid-price"]', '[class*="price"]']),
          desc: textOf(document, ['[data-test="lot-description"]', '[class*="description"]'])
        };
      }
    },
    {
      key: 'jauce',
      match: () => /(^|\.)jauce\.com/.test(location.hostname),
      isDetail: () => Boolean(document.querySelector('h1, .auc_title, h2.itemtitle') ) && /auction|item/i.test(location.href),
      listings() {
        const cards = document.querySelectorAll('table tr');
        const out = [];
        for (const row of cards) {
          const link = row.querySelector('a[href*="auction"]');
          if (!link) continue;
          const title = (link.textContent || '').replace(/\s+/g, ' ').trim();
          if (title.length < 8) continue;
          const priceText = firstPriceText(row, ['td', 'b', 'font']);
          if (!priceText || !/[\d]/.test(priceText)) continue;
          out.push({ node: row, data: { title, priceText, desc: '' } });
        }
        return out.slice(0, 80);
      },
      detail() {
        const main = document.querySelector('#maintable, table[width="750"], body');
        return {
          title: textOf(document, ['h1', '.auc_title', 'h2', 'title']),
          priceText: firstPriceText(document, ['b', 'td', 'font']),
          desc: main ? String((main.textContent || '').slice(0, 800)) : ''
        };
      }
    },
    {
      key: 'buyee',
      match: () => /(^|\.)buyee\.jp/.test(location.hostname),
      isDetail: () => /\/item\//.test(location.href),
      listings() {
        const cards = document.querySelectorAll('li[class*="itemCard"], li[class*="ItemCard"], .auctionCard, li[class*="list-item"]');
        return Array.from(cards).map(card => ({
          node: card,
          data: {
            title: textOf(card, ['h3', '[class*="productName"]', '[class*="title"]']),
            priceText: firstPriceText(card, ['[class*="price"]', 'li[class*="price"]']),
            desc: ''
          }
        }));
      },
      detail() {
        return {
          title: textOf(document, ['h1', '[class*="productName"]']),
          priceText: firstPriceText(document, ['[class*="price"]']),
          desc: textOf(document, ['[class*="description"]'])
        };
      }
    }
  ];

  /* ---------------- Adaptateur générique / personnalisé ---------------- */

  function applyCustomSite(custom, root) {
    const cards = root.querySelectorAll(custom.listingSelector);
    return Array.from(cards).map(card => ({
      node: card,
      data: {
        title: custom.titleSelector ? textOf(card, [custom.titleSelector]) : textOf(card, ['h1', 'h2', 'h3', 'a']),
        priceText: custom.priceSelector ? firstPriceText(card, [custom.priceSelector]) : firstPriceText(card, ['[class*="price"]', 'td', 'b']),
        desc: custom.descSelector ? textOf(card, [custom.descSelector]) : ''
      }
    })).filter(entry => entry.data.priceText);
  }

  function genericDetailFromMetadata() {
    let jsonLdProduct = null;
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const parsed = JSON.parse(script.textContent);
        const items = Array.isArray(parsed) ? parsed : [parsed, ...(parsed['@graph'] || [])];
        for (const item of items) {
          const types = [].concat(item && item['@type'] || []);
          if (types.some(t => /product/i.test(String(t)))) { jsonLdProduct = item; break; }
        }
      } catch (e) { /* JSON invalide : on ignore */ }
      if (jsonLdProduct) break;
    }
    const metaPrice = document.querySelector('meta[property="product:price:amount"], meta[property="og:price:amount"]');
    if (!jsonLdProduct && !metaPrice) return null;
    const offers = jsonLdProduct && jsonLdProduct.offers || {};
    const priceValue = jsonLdProduct ? (offers.price || offers.lowPrice) : metaPrice.content;
    const title = (jsonLdProduct && jsonLdProduct.name) || document.querySelector('h1, meta[property="og:title"]');
    const desc = (jsonLdProduct && jsonLdProduct.description) || document.querySelector('meta[name="description"]');
    const priceText = priceValue != null ? `${priceValue}` : '';
    return {
      title: typeof title === 'string' ? title : (title && (title.content || title.textContent)) || '',
      priceText,
      desc: typeof desc === 'string' ? desc : (desc && (desc.content || desc.textContent)) || ''
    };
  }

  function currentAdapter() {
    for (const adapter of ADAPTERS) {
      if (adapter.match()) return adapter;
    }
    return null;
  }

  /* ---------------- UI : badge sous annonce ---------------- */

  const VERDICT_STYLES = {
    very_good: { bg: '#059669', soft: '#ecfdf5', border: '#a7f3d0', text: '#064e3b' },
    buy: { bg: '#16a34a', soft: '#f0fdf4', border: '#bbf7d0', text: '#14532d' },
    negotiate: { bg: '#d97706', soft: '#fffbeb', border: '#fde68a', text: '#78350f' },
    avoid: { bg: '#e11d48', soft: '#fff1f2', border: '#fecdd3', text: '#881337' }
  };

  const SPEED_DOT = { green: '#10b981', yellow: '#f59e0b', red: '#ef4444' };

  function buildBadge(analysis) {
    const v = VERDICT_STYLES[analysis.verdictType] || VERDICT_STYLES.negotiate;
    const wrap = document.createElement('div');
    wrap.setAttribute('data-flippulse-badge', '1');
    wrap.style.cssText = [
      'margin:6px 0', 'padding:7px 10px', 'border-radius:10px',
      'background:' + v.soft, 'border:1px solid ' + v.border,
      'font-family:Inter,Arial,sans-serif', 'font-size:12px', 'line-height:1.45',
      'color:' + v.text, 'cursor:pointer', 'user-select:none', 'max-width:100%'
    ].join(';');

    const sign = analysis.netProfit >= 0 ? '+' : '';
    const marge = engine.formatEUR(analysis.netProfit);
    const roi = analysis.roiPct;

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:800';
    head.innerHTML =
      '<span style="background:' + v.bg + ';color:#fff;padding:2px 7px;border-radius:999px;font-size:10px;' +
      'letter-spacing:.5px;text-transform:uppercase">' + analysis.verdictShort + '</span>' +
      '<span style="font-weight:700">Marge ' + sign + marge + ' (' + roi + '%)</span>' +
      '<span style="display:inline-flex;align-items:center;gap:4px;font-weight:600">' +
      '<span style="width:8px;height:8px;border-radius:50%;background:' + SPEED_DOT[analysis.speedZone] + ';display:inline-block"></span>' +
      analysis.speedLabel + '</span>';
    wrap.appendChild(head);

    const detail = document.createElement('div');
    detail.style.cssText = 'display:none;margin-top:7px;padding-top:7px;border-top:1px dashed ' + v.border;
    detail.innerHTML = renderDetailHtml(analysis);
    wrap.appendChild(detail);

    wrap.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
    });

    return wrap;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderDetailHtml(a) {
    const platforms = a.platformEstimates.map(p =>
      '<div style="display:flex;justify-content:space-between;gap:8px">' +
      '<span>' + esc(p.platform) + '</span><strong>' + engine.formatEUR(p.price) + '</strong></div>').join('');
    const risks = a.risks.slice(0, 4).map(r => {
      const color = r.level === 'high' ? '#e11d48' : (r.level === 'warn' ? '#d97706' : '#059669');
      const icon = r.level === 'ok' ? '✓' : '⚠';
      return '<li style="color:' + color + '">' + icon + ' ' + esc(r.text) + '</li>';
    }).join('');
    return (
      '<div style="font-size:11.5px">' +
      '<div style="margin-bottom:4px"><strong>' + esc(a.verdictTitle) + '</strong></div>' +
      '<div>Coût total (annonce + port' + (a.customs ? ' + douane' : '') + ') : <strong>' + engine.formatEUR(a.totalCost) + '</strong></div>' +
      '<div>Revente estimée : <strong>' + engine.formatEUR(a.resaleLow) + ' – ' + engine.formatEUR(a.resaleHigh) + '</strong> (médiane ' + engine.formatEUR(a.resaleMid) + ')</div>' +
      '<div>Frais de vente (' + a.feePct + '%) : ' + engine.formatEUR(a.sellingFeesEur) + '</div>' +
      '<div>Prix d\'achat max conseillé (ROI ≥ ' + (a.minRoiGood || 20) + '%) : <strong>' + engine.formatEUR(a.maxBuyForGoodRoi) + '</strong></div>' +
      '<div style="margin:5px 0"><strong>Cotes par plateforme :</strong>' + platforms + '</div>' +
      '<div>Délai de vente estimé : ' + esc(a.speedDays) + '</div>' +
      (risks ? '<ul style="margin:5px 0 0 16px;padding:0">' + risks + '</ul>' : '') +
      '<div style="margin-top:6px">' +
      '<a href="https://www.ebay.fr/sch/i.html?_nkw=' + encodeURIComponent(a.searchQuery) + '&LH_Sold=1&LH_Complete=1" target="_blank" rel="noopener" ' +
      'style="color:#1d4ed8;text-decoration:underline">Ventes réussies eBay ↗</a></div>' +
      '</div>'
    );
  }

  function injectBadge(node, analysis) {
    if (node.querySelector(':scope > [data-flippulse-badge]')) return;
    const badge = buildBadge(analysis);
    node.setAttribute(BADGE_FLAG, '1');
    const position = getComputedStyle(node).position;
    if (position === 'static') node.style.position = 'relative';
    node.appendChild(badge);
  }

  /* ---------------- Panneau page produit ---------------- */

  function injectDetailPanel(analysis) {
    const existing = document.getElementById(PANEL_ID);
    if (existing) existing.remove();

    const v = VERDICT_STYLES[analysis.verdictType];
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.style.cssText = [
      'position:fixed', 'bottom:18px', 'right:18px', 'z-index:2147483647',
      'width:340px', 'max-width:calc(100vw - 24px)', 'max-height:80vh', 'overflow:auto',
      'background:#ffffff', 'border:1px solid ' + v.border, 'border-radius:16px',
      'box-shadow:0 12px 40px rgba(15,23,42,.25)', 'font-family:Inter,Arial,sans-serif',
      'font-size:13px', 'color:#0f172a', 'padding:16px'
    ].join(';');

    panel.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">' +
      '<strong style="font-size:14px">⚡ FlipPulse</strong>' +
      '<span id="fp-close" style="cursor:pointer;color:#64748b;font-weight:700">✕</span></div>' +
      '<div style="background:' + v.soft + ';border:1px solid ' + v.border + ';border-radius:12px;padding:12px;margin-bottom:12px">' +
      '<div style="font-weight:800;font-size:14px;color:' + v.text + '">' + esc(analysis.verdictTitle) + '</div>' +
      '<div style="margin-top:4px;font-weight:700">Marge nette : ' + (analysis.netProfit >= 0 ? '+' : '') + engine.formatEUR(analysis.netProfit) +
      ' (ROI ' + analysis.roiPct + '%)</div>' +
      '<div style="margin-top:2px">' + esc(analysis.verdictBadge) + ' • ' + esc(analysis.speedLabel) + ' (' + esc(analysis.speedDays) + ')</div>' +
      '</div>' +
      '<div id="fp-recalc">' + renderDetailHtml(analysis) + '</div>' +
      '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #e2e8f0">' +
      '<div style="font-weight:700;margin-bottom:6px">Ajuster les coûts :</div>' +
      '<label style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:4px">Frais de revente %' +
      '<input id="fp-fee" type="number" min="0" max="40" step="0.5" value="' + analysis.feePct + '" style="width:70px;border:1px solid #cbd5e1;border-radius:8px;padding:3px 6px"></label>' +
      '<label style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:4px">Livraison (€)' +
      '<input id="fp-ship" type="number" min="0" step="1" value="' + analysis.shipping + '" style="width:70px;border:1px solid #cbd5e1;border-radius:8px;padding:3px 6px"></label>' +
      '<label style="display:flex;justify-content:space-between;gap:8px;align-items:center">Douane (€)' +
      '<input id="fp-customs" type="number" min="0" step="1" value="' + analysis.customs + '" style="width:70px;border:1px solid #cbd5e1;border-radius:8px;padding:3px 6px"></label>' +
      '</div>';

    document.documentElement.appendChild(panel);
    panel.querySelector('#fp-close').addEventListener('click', () => panel.remove());

    const recalc = () => {
      const updated = engine.analyze({
        title: analysis.title,
        desc: analysis.desc,
        price: analysis.price,
        shipping: parseFloat(panel.querySelector('#fp-ship').value) || 0,
        customs: parseFloat(panel.querySelector('#fp-customs').value) || 0,
        siteKey: analysis.siteKey
      }, {
        feePct: parseFloat(panel.querySelector('#fp-fee').value) || 0,
        customs: parseFloat(panel.querySelector('#fp-customs').value) || 0,
        minRoiGood: settings.minRoiGood,
        minRoiVeryGood: settings.minRoiVeryGood
      });
      panel.querySelector('#fp-recalc').innerHTML = renderDetailHtml(updated);
      const vb = VERDICT_STYLES[updated.verdictType];
      const verdictBox = panel.querySelector('#fp-recalc').previousElementSibling;
      verdictBox.style.background = vb.soft;
      verdictBox.style.borderColor = vb.border;
    };
    ['#fp-fee', '#fp-ship', '#fp-customs'].forEach(sel => {
      panel.querySelector(sel).addEventListener('change', recalc);
    });
  }

  /* ---------------- Orchestration ---------------- */

  let scanning = false;

  function scan() {
    if (scanning || !settings.enabled) return;
    scanning = true;
    try {
      const key = siteKey();
      if (!isSiteEnabled(key)) return;
      const adapter = currentAdapter();
      let entries = [];

      if (settings.customSites && settings.customSites.length) {
        for (const custom of settings.customSites) {
          try {
            if (custom.pattern && new RegExp(custom.pattern, 'i').test(location.href)) {
              entries = entries.concat(applyCustomSite(custom, document));
            }
          } catch (e) { /* pattern invalide */ }
        }
      }

      if (!entries.length && adapter) {
        if (adapter.isDetail()) {
          const d = adapter.detail();
          if (d && d.title) {
            const price = parsePrice(d.priceText);
            if (price != null && price > 0) {
              injectDetailPanel(engine.analyze(
                { title: d.title, desc: d.desc, price, shipping: settings.shipping, customs: settings.customs, siteKey: key },
                settings
              ));
            }
          }
          return;
        }
        entries = adapter.listings();
      }

      for (const entry of entries) {
        if (!entry.node || entry.node.getAttribute(BADGE_FLAG)) continue;
        if (!entry.data.priceText) continue;
        const price = parsePrice(entry.data.priceText);
        if (price == null || price <= 0) continue;
        const analysis = engine.analyze(
          { title: entry.data.title, desc: entry.data.desc, price, shipping: settings.shipping, customs: settings.customs, siteKey: key },
          settings
        );
        if (settings.hideBadVerdicts && analysis.verdictType === 'avoid') {
          entry.node.setAttribute(BADGE_FLAG, '1');
          continue;
        }
        injectBadge(entry.node, analysis);
      }
    } finally {
      scanning = false;
    }
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 400);
  }

  const observer = new MutationObserver((mutations) => {
    if (mutations.some(m => m.addedNodes.length)) scheduleScan();
  });

  loadSettings().then((loaded) => {
    settings = loaded;
    if (!settings.enabled) return;
    if (!isSiteEnabled(siteKey())) return;
    scan();
    observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
    window.addEventListener('scroll', scheduleScan, { passive: true });
  });

  chrome.storage.onChanged.addListener((changes) => {
    let relevant = false;
    for (const key of Object.keys(changes)) {
      if (key in settings) { settings[key] = changes[key].newValue; relevant = true; }
    }
    if (relevant) {
      document.querySelectorAll('[data-flippulse-badge]').forEach(el => el.closest('[' + BADGE_FLAG + ']')?.removeAttribute(BADGE_FLAG));
      document.getElementById(PANEL_ID)?.remove();
      scheduleScan();
    }
  });
})();
