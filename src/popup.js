const $ = id => document.getElementById(id);
// The same list, in the same order, as offscreen.js uses.
const WANT = [/^qwen3-vl.*instruct/, /^gemma4/, /^qwen3-vl/, /^qwen3\.\d/, /^gemma3(?!n|:270m|:1b)/];
async function findAI() {
  try {
    const r = await fetch('http://127.0.0.1:11434/api/tags');
    if (!r.ok) return 'Ollama refused the connection (' + r.status + ')';
    const names = (await r.json()).models.map(m => m.name);
    for (const w of WANT) { const f = names.find(x => w.test(x) && !/cloud/.test(x)); if (f) return 'Ready: ' + f.split(':')[0]; }
    return 'Ollama has no suitable model';
  } catch { return 'Ollama isn\u2019t running, so using Google only'; }
}
findAI().then(t => { $('aistate').textContent = t; });
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await chrome.runtime.sendMessage({ t: 'popup', tabId: tab.id });
  $('ai').checked = s.ai;
  $('ai').onchange = e => chrome.runtime.sendMessage({ t: 'set', tabId: tab.id, patch: { ai: e.target.checked } });
  const label = on => { $('state').textContent = on ? 'Translating as you scroll' : 'Off on this site'; };
  if (!s.host) { $('host').textContent = 'This page'; $('state').textContent = 'Can’t be translated'; $('on').disabled = $('lang').disabled = true; return; }
  $('host').textContent = s.host; $('on').checked = s.on; $('lang').value = s.lang; label(s.on);
  const set = patch => chrome.runtime.sendMessage({ t: 'set', tabId: tab.id, patch });
  $('on').onchange = e => { label(e.target.checked); set({ on: e.target.checked }); };
  $('lang').onchange = e => set({ lang: e.target.value });
})();
