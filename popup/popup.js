const FIELDS = ['enabled', 'showOnAllSites', 'hideBadVerdicts', 'feePct', 'shipping', 'customs', 'jpyToEur', 'minRoiGood', 'minRoiVeryGood'];

const DEFAULTS = {
  enabled: true,
  showOnAllSites: false,
  hideBadVerdicts: false,
  feePct: 0,
  shipping: 0,
  customs: 0,
  jpyToEur: 0.0061,
  minRoiGood: 20,
  minRoiVeryGood: 40
};

document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.sync.get(DEFAULTS, (items) => {
    for (const field of FIELDS) {
      const el = document.getElementById(field);
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = Boolean(items[field]);
      else el.value = items[field];
    }
  });

  for (const field of FIELDS) {
    const el = document.getElementById(field);
    if (!el) continue;
    el.addEventListener('change', () => {
      const value = el.type === 'checkbox' ? el.checked : parseFloat(el.value) || 0;
      chrome.storage.sync.set({ [field]: value });
    });
  }

  document.getElementById('open-options').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
});
