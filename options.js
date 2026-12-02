const STORE = 'fp_settings';
const $ = id => document.getElementById(id);
const NUM_FIELDS = ['sellFeePct', 'defaultShipping', 'minRoiGood', 'minRoiGreat', 'minProfitGood', 'minComps', 'maxAgeDays'];
const RATES = ['JPY', 'USD', 'GBP'];
const EXAMPLE = [
  {
    host: 'exemple.com',
    name: 'Exemple',
    card: '.annonce',
    title: '.annonce-titre',
    price: '.annonce-prix',
    link: 'a@href',
    currency: 'EUR'
  }
];

function say(text, err) {
  const m = $('msg');
  m.textContent = text;
  m.className = err ? 'err' : '';
  if (!err) setTimeout(() => { if (m.textContent === text) m.textContent = ''; }, 3500);
}

async function load() {
  const saved = (await chrome.storage.local.get(STORE))[STORE];
  const s = FP.mergeSettings(saved);
  NUM_FIELDS.forEach(k => { $(k).value = s[k]; });
  RATES.forEach(c => { $('rate_' + c).value = s.rates[c]; });
  $('debug').checked = !!s.debug;
  $('custom').value = JSON.stringify(s.customAdapters.length ? s.customAdapters : EXAMPLE, null, 2);

  const box = $('sites');
  box.innerHTML = '';
  FP.ADAPTERS.forEach(a => {
    const l = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.site = a.id;
    cb.checked = s.sites[a.id] !== false;
    l.append(cb, document.createTextNode(a.name));
    box.append(l);
  });
}

async function save() {
  const saved = (await chrome.storage.local.get(STORE))[STORE] || {};
  const s = FP.mergeSettings(saved);

  for (const k of NUM_FIELDS) {
    const v = parseFloat($(k).value);
    if (isNaN(v) || v < 0) return say('Valeur invalide : ' + k, true);
    s[k] = v;
  }
  for (const c of RATES) {
    const v = parseFloat($('rate_' + c).value);
    if (isNaN(v) || v <= 0) return say('Taux invalide : ' + c, true);
    s.rates[c] = v;
  }
  s.debug = $('debug').checked;
  s.sites = {};
  document.querySelectorAll('#sites input').forEach(cb => { if (!cb.checked) s.sites[cb.dataset.site] = false; });

  let custom;
  try {
    custom = JSON.parse($('custom').value || '[]');
    if (!Array.isArray(custom)) throw new Error('Une liste [ ... ] est attendue.');
  } catch (e) {
    return say('JSON des sites invalide : ' + e.message, true);
  }
  custom = custom.filter(c => c && c.host && c.host !== 'exemple.com');

  // Autorisation d'accès aux sites ajoutés (doit suivre directement le clic)
  const hosts = custom.map(c => String(c.host).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''));
  if (hosts.length) {
    const ok = await chrome.permissions.request({ origins: hosts.map(h => '*://*.' + h + '/*') });
    if (!ok) return say('Autorisation refusée : les sites ajoutés ne seront pas actifs.', true);
  }
  s.customAdapters = custom;

  await chrome.storage.local.set({ [STORE]: s });
  await chrome.runtime.sendMessage({ type: 'syncCustomSites' });
  say('Enregistré. Recharge les pages ouvertes pour appliquer.');
}

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(k => k.startsWith('fpc:'));
  if (keys.length) await chrome.storage.local.remove(keys);
  say(keys.length + ' entrée(s) supprimée(s).');
}

$('save').addEventListener('click', save);
$('clear').addEventListener('click', clearCache);
load();
