/* Harnais de test Node : exécute la vraie chaîne de marché de content.js
   (sources → computeMarket → evaluate) avec des réponses réseau simulées. */
'use strict';
globalThis.window = globalThis;
globalThis.FP = {};

globalThis.DOMParser = class {
  parseFromString(html) {
    const t = String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
    const text = t.replace(/<[^>]+>/g, '\n').replace(/&amp;/g, '&');
    return { body: { textContent: text }, querySelector: () => null };
  }
};

const mem = {};
const MODE = process.env.FP_MODE || 'catawiki-ok';
function responses(url) {
  if (/watchcharts/.test(url)) return { ok: false, status: 403 };
  if (/catawiki/.test(url)) return MODE === 'catawiki-ok' ? { ok: true, status: 200, text: CW_HTML } : { ok: false, status: 403 };
  if (/vinted/.test(url)) return MODE === 'all-fail' ? { ok: false, status: 401 } : { ok: true, status: 200, text: VINTED_JSON };
  if (/leboncoin/.test(url)) return { ok: false, status: 403 };
  return { ok: false, error: 'url-not-allowed' };
}

globalThis.chrome = {
  storage: { local: {
    get: async k => ({ [k]: mem[k] }),
    set: async o => Object.assign(mem, o)
  } },
  runtime: { getManifest: () => ({ version: 'test' }), sendMessage: async msg => responses(msg.url) }
};

require('../src/lib.js');
const content = require('../src/content.js');

const CW_HTML = '<body>' +
  '<div>Omega - Constellation - Men - 1960-1969</div><div>Current bid</div><div>€1,200</div>' +
  '<div>Omega - Constellation - 168.045 - Men - 1960-1969</div><div>Current bid</div><div>€750</div>' +
  '<div>Omega - Constellation Manhattan - No reserve price - Unisex - 1980-1989</div><div>Current bid</div><div>€460</div>' +
  '<div>Omega - Constellation Chronometer Automatic - 1502.30.00 - Men</div><div>Current bid</div><div>€1,035</div>' +
  '<div>Omega - Constellation - Men - 1970-1979</div><div>Current bid</div><div>€370</div>' +
  '<div>Omega - Constellation - 1512.30 - Unisex - 1990-1999</div><div>Starting bid</div><div>€1</div>' +
  '<div>Omega Constellation crown only</div><div>Current bid</div><div>€25</div>' +
  '</body>';
const VINTED_JSON = JSON.stringify({ items: [
  { title: 'Omega Constellation automatic 38mm', price: { total_amount: '520.00', currency_code: 'EUR' } },
  { title: 'Montre Omega Constellation vintage', price: { total_amount: '610.00', currency_code: 'EUR' } },
  { title: 'omega constellation chronometer', price: { total_amount: '575.00', currency_code: 'EUR' } },
  { title: 'Omega Constellation men watch', price: { total_amount: '640.00', currency_code: 'EUR' } }
] });

const S = FP.mergeSettings(null);
S.debug = true;
content._setSettings(S);

const TITLE = 'OMEGA Constellation Chronometer Automatic 1502.30 White Dial Mens Watch';
const now = Date.now();
(async () => {
  const r = await content._getMarket(TITLE);
  if (r.error) {
    console.log('MODE', MODE, '=> PAS DE DONNÉES |', r.error, '| sources :', JSON.stringify(r.sourceReport || []));
    const f = FP.guessMarket(TITLE, 180);
    console.log('  repli estimation : médiane', f.median, '€ (ancrée sur le prix — signalée ⚠ dans le badge)');
    return;
  }
  const m = r.market;
  console.log('MODE', MODE, '=> source :', m.srcNote, '| médiane', m.median, '€ | p25', m.p25, '€ | n', m.n);
  for (const bid of [180, 300]) {
    const res = FP.evaluate({ title: TITLE, priceEUR: bid, shippingEUR: 25, extraCostPct: 20, currency: 'EUR', flags: {} }, m, S);
    console.log('  enchère ' + bid + ' € =>', res.tier, '| coût', Math.round(res.cost) + '€', '| marge prudente', Math.round(res.netSafe) + '€', '| achat max', res.maxBuy && Math.round(res.maxBuy) + '€');
  }
})().catch(e => { console.error('HARNESS FAIL', e); process.exit(1); });
