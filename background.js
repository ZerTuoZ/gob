/**
 * FlipPulse — service worker : pose les réglages par défaut à l'installation.
 */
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

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
    chrome.storage.sync.set({ ...DEFAULT_SETTINGS, ...items });
  });
});
