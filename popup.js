const STORE = 'fp_settings';
const $ = id => document.getElementById(id);

(async () => {
  const o = await chrome.storage.local.get(STORE);
  const s = o[STORE] || {};
  $('enabled').checked = s.enabled !== false;
  $('enabled').addEventListener('change', async e => {
    const cur = (await chrome.storage.local.get(STORE))[STORE] || {};
    cur.enabled = e.target.checked;
    await chrome.storage.local.set({ [STORE]: cur });
    $('status').textContent = 'Recharge la page pour appliquer.';
  });
  $('opts').addEventListener('click', () => chrome.runtime.openOptionsPage());
})();
