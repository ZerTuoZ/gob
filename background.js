/* FlipPulse — service worker :
   1) relaie les requêtes vers eBay.fr / eBay.com (espacées, avec plusieurs
      tentatives pour contourner les blocages anti-robot) ;
   2) enregistre les scripts pour les sites personnalisés ajoutés dans les options. */

const GAP_MS = 800;       // délai minimal entre deux requêtes
const MAX_PARALLEL = 1;
/* Sources autorisées : eBay (vendus/actifs) + secours WatchCharts,
   Catawiki, Vinted (API), Leboncoin (recherche SSR). */
const ALLOWED = [
  /^https:\/\/www\.ebay\.(fr|com)\/sch\/i\.html\?/,
  /^https:\/\/watchcharts\.com\//,
  /^https:\/\/www\.catawiki\.com\/en\/s\?/,
  /^https:\/\/www\.vinted\.fr\/api\//,
  /^https:\/\/www\.leboncoin\.fr\/recherche/
];

let nextSlot = 0;
let running = 0;
const queue = [];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function enqueue(job) {
  return new Promise(resolve => { queue.push({ job, resolve }); pump(); });
}

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const { job, resolve } = queue.shift();
    running++;
    (async () => {
      const slot = Math.max(Date.now(), nextSlot);
      nextSlot = slot + GAP_MS;
      if (slot > Date.now()) await sleep(slot - Date.now());
      try { resolve(await job()); } catch (e) { resolve({ ok: false, error: String(e) }); }
      running--;
      pump();
    })();
  }
}

async function fetchAttempt(url, credentials) {
  const ctrl = new AbortController();
  const kill = setTimeout(() => ctrl.abort(), 20000);   // connexion pendante => on coupe
  const accept = /\/api\//.test(url)
    ? 'application/json, text/plain, */*'
    : 'text/html,application/xhtml+xml';
  try {
    const r = await fetch(url, {
      credentials,
      headers: { 'Accept': accept, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' },
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal
    });
    return { ok: r.ok, status: r.status, text: await r.text() };
  } finally { clearTimeout(kill); }
}

/* eBay renvoie souvent 403 aux requêtes sans cookies de session :
   on essaie sans cookies puis avec, et on distingue « bloqué » (403/429)
   d'une vraie erreur réseau. */
async function fetchEbay(url) {
  let last = { ok: false, status: 0, text: '' };
  for (const credentials of ['omit', 'include']) {
    try { last = await fetchAttempt(url, credentials); }
    catch (e) { return { ok: false, status: 0, error: String(e) }; }
    if (last.ok) return last;
    if (last.status === 403 || last.status === 429) return last;
  }
  return last;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'fetch') {
    if (!ALLOWED.some(re => re.test(msg.url))) { sendResponse({ ok: false, error: 'url-not-allowed' }); return false; }
    enqueue(async () => fetchEbay(msg.url)).then(sendResponse);
    return true; // réponse asynchrone
  }
  if (msg && msg.type === 'syncCustomSites') {
    syncCustomSites().then(() => sendResponse({ ok: true }), e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

/* ────────────── Sites personnalisés ────────────── */
async function syncCustomSites() {
  const o = await chrome.storage.local.get('fp_settings');
  const list = (o.fp_settings && o.fp_settings.customAdapters) || [];
  const hosts = list.map(c => String(c.host || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter(Boolean);

  const existing = await chrome.scripting.getRegisteredContentScripts();
  const old = existing.filter(s => s.id.startsWith('custom-')).map(s => s.id);
  if (old.length) await chrome.scripting.unregisterContentScripts({ ids: old });

  const scripts = [];
  for (const h of hosts) {
    const pattern = '*://*.' + h + '/*';
    const granted = await chrome.permissions.contains({ origins: [pattern] });
    if (!granted) continue;
    scripts.push({
      id: 'custom-' + h,
      matches: [pattern],
      js: ['src/lib.js', 'src/adapters.js', 'src/content.js'],
      runAt: 'document_idle'
    });
  }
  if (scripts.length) await chrome.scripting.registerContentScripts(scripts);
}

chrome.runtime.onInstalled.addListener(() => { syncCustomSites().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { syncCustomSites().catch(() => {}); pruneCache(); });

/* Nettoie les anciennes entrées du cache (> 24 h) */
async function pruneCache() {
  const all = await chrome.storage.local.get(null);
  const dead = Object.keys(all).filter(k => k.startsWith('fpc:') && Date.now() - all[k].t > 24 * 3600 * 1000);
  if (dead.length) await chrome.storage.local.remove(dead);
}
