const SITES = [
  { key: 'ebay', label: 'eBay (tous pays)' },
  { key: 'vinted', label: 'Vinted' },
  { key: 'leboncoin', label: 'Leboncoin' },
  { key: 'catawiki', label: 'Catawiki' },
  { key: 'jauce', label: 'Jauce (Yahoo Auctions Japon)' },
  { key: 'buyee', label: 'Buyee' }
];

const DEFAULT_ENABLED = { ebay: true, vinted: true, leboncoin: true, catawiki: true, jauce: true, buyee: true };

const sitesEl = document.getElementById('sites');
const customEl = document.getElementById('customSites');
const msgEl = document.getElementById('msg');

function renderSites(enabledSites) {
  sitesEl.innerHTML = '';
  for (const site of SITES) {
    const row = document.createElement('div');
    row.className = 'site-row';
    row.innerHTML = '<span>' + site.label + '</span>' +
      '<span class="switch"><input type="checkbox" data-key="' + site.key + '"' +
      (enabledSites[site.key] === false ? '' : ' checked') + '><span class="slider"></span></span>';
    row.querySelector('input').addEventListener('change', (e) => {
      chrome.storage.sync.get({ enabledSites: DEFAULT_ENABLED }, (items) => {
        const updated = { ...DEFAULT_ENABLED, ...items.enabledSites, [site.key]: e.target.checked };
        chrome.storage.sync.set({ enabledSites: updated });
      });
    });
    sitesEl.appendChild(row);
  }
}

chrome.storage.sync.get({ enabledSites: DEFAULT_ENABLED, customSites: [] }, (items) => {
  renderSites({ ...DEFAULT_ENABLED, ...items.enabledSites });
  customEl.value = JSON.stringify(items.customSites || [], null, 2);
});

document.getElementById('save').addEventListener('click', () => {
  let parsed;
  try {
    parsed = JSON.parse(customEl.value || '[]');
    if (!Array.isArray(parsed)) throw new Error('La racine doit être un tableau JSON.');
    for (const entry of parsed) {
      if (!entry.pattern || !entry.listingSelector) throw new Error('Chaque site doit avoir "pattern" et "listingSelector".');
      new RegExp(entry.pattern);
    }
  } catch (e) {
    msgEl.textContent = '✕ Erreur : ' + e.message;
    msgEl.className = 'msg err';
    return;
  }
  chrome.storage.sync.set({ customSites: parsed }, () => {
    msgEl.textContent = '✓ Enregistré — ' + parsed.length + ' site(s) personnalisé(s).';
    msgEl.className = 'msg ok';
  });
});

document.getElementById('reset').addEventListener('click', () => {
  chrome.storage.sync.set({ customSites: [] }, () => {
    customEl.value = '[]';
    msgEl.textContent = '✓ Sites personnalisés réinitialisés.';
    msgEl.className = 'msg ok';
  });
});
