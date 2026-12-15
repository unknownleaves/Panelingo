const $ = id => document.getElementById(id);
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await chrome.runtime.sendMessage({ t: 'popup', tabId: tab.id });
  const label = on => { $('state').textContent = on ? 'Translating as you scroll' : 'Off on this site'; };
  if (!s.host) { $('host').textContent = 'This page'; $('state').textContent = 'Can’t be translated'; $('on').disabled = $('lang').disabled = true; return; }
  $('host').textContent = s.host; $('on').checked = s.on; $('lang').value = s.lang; label(s.on);
  const set = patch => chrome.runtime.sendMessage({ t: 'set', tabId: tab.id, patch });
  $('on').onchange = e => { label(e.target.checked); set({ on: e.target.checked }); };
  $('lang').onchange = e => set({ lang: e.target.value });
})();
