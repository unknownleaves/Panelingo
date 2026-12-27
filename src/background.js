// Panelingo background: per-site switch, translation requests, and the OCR page's lifetime.
const IDLE_CLOSE_MS = 5 * 60 * 1000;
let lastOcr = 0;
const seen = () => { lastOcr = Date.now(); chrome.storage.session.set({ lastSeen: lastOcr }).catch(() => {}); };

// ---------- comic sites where translation starts on by itself (the switch in the popup still wins) ----------
const COMIC_SITES = ['rawdex.net', 'manga18.club'];
const onByDefault = host => COMIC_SITES.some(d => host === d || host.endsWith('.' + d));

// ---------- per-site on/off (private windows are kept in memory only) ----------
const area = tab => (tab && tab.incognito ? chrome.storage.session : chrome.storage.local);
const hostOf = url => { try { const u = new URL(url); return /^https?:|^file:/.test(u.protocol) ? (u.hostname || 'local files') : ''; } catch { return ''; } };
async function siteState(tab) {
  const host = hostOf(tab && tab.url);
  const { sites = {} } = await area(tab).get('sites');
  const s = sites[host] || {};
  const { aiOff = false } = await chrome.storage.local.get('aiOff');
  return { host, on: s.on ?? onByDefault(host), lang: s.lang || 'auto', ai: !aiOff };
}
async function setSite(tab, patch) {
  const host = hostOf(tab.url);
  if (!host) return;
  const { sites = {} } = await area(tab).get('sites');
  sites[host] = { ...sites[host], ...patch };
  await area(tab).set({ sites });
  await announce(tab);
}
async function announce(tab) {
  const state = await siteState(tab);
  badge(tab.id, state.on);
  // Tabs that were open before the extension was installed don't have the page script yet.
  const alive = await chrome.tabs.sendMessage(tab.id, { t: 'state', state }).catch(() => null);
  if (!alive && state.on) await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
}
function badge(tabId, on) {
  chrome.action.setBadgeText({ tabId, text: on ? 'EN' : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#c8321f' }).catch(() => {});
}
chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd !== 'toggle') return;
  tab = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (tab) setSite(tab, { on: !(await siteState(tab)).on });
});

// ---------- OCR page ----------
let creating = null;
async function ensureOcr() {
  seen();
  if (await chrome.offscreen.hasDocument()) return;
  const { aiOff = false } = await chrome.storage.local.get('aiOff');
  // The local AI server turns away requests that carry an extension's address, so leave that header out.
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1], addRules: [{ id: 1, priority: 2,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
    condition: { initiatorDomains: [chrome.runtime.id], requestDomains: ['127.0.0.1'], resourceTypes: ['xmlhttprequest'] } }] }).catch(() => {});
  creating = creating || chrome.offscreen.createDocument({ url: 'offscreen.html' + (aiOff ? '' : '?ai'), reasons: ['WORKERS'], justification: 'Reads the text in comic images on this computer.' }).finally(() => { creating = null; });
  await creating;
}
// Many comic hosts only serve images when the request says it came from their own site.
const refDone = new Map();
async function allowImageHost(src, pageUrl) {
  if (!/^https?:/.test(src) || !/^https?:/.test(pageUrl)) return;
  const host = new URL(src).hostname, referer = new URL(pageUrl).origin + '/';
  if (refDone.get(host) === referer) return;
  let id = 7; for (const c of host) id = (id * 31 + c.charCodeAt(0)) % 2000000000;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id + 10],
    addRules: [{ id: id + 10, priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }, { header: 'origin', operation: 'remove' }] },
      condition: { initiatorDomains: [chrome.runtime.id], requestDomains: [host], resourceTypes: ['xmlhttprequest'] } }]
  }).catch(() => {});
  refDone.set(host, referer);
}
async function ocr(msg, sender) {
  for (const s of [msg.src, ...(msg.prev || []), ...(msg.next || [])]) if (s) await allowImageHost(s, sender.url || '');
  await ensureOcr();
  const r = await chrome.runtime.sendMessage({ ...msg, to: 'ocr', site: String((sender.tab && sender.tab.url) || sender.url).split('#')[0] });
  seen();
  return r || { error: 'The text reader did not answer.' };
}

// ---------- translation ----------
const memo = new Map(), pageLang = new Map(); // tab -> languages Google has found there
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function askGoogle(texts, sl) {
  const body = new URLSearchParams();
  texts.forEach(q => body.append('q', q));
  for (let i = 0; ; i++) {
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
      const r = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=${sl}&tl=en&format=text`, { method: 'POST', body, signal: ctl.signal, credentials: 'omit' }).finally(() => clearTimeout(timer));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const list = Array.isArray(j) ? j : [j];
      if (list.length !== texts.length) throw new Error('unexpected reply');
      return list.map(x => (Array.isArray(x) ? { text: String(x[0]), lang: x[1] } : { text: String(x), lang: sl }));
    } catch (e) {
      if (i >= 2) throw e;
      await sleep(700 * 2 ** i);
    }
  }
}
async function translate(items, tab) {
  const groups = {};
  for (const it of items) if (!memo.has(it.lang + it.text)) (groups[it.lang] = groups[it.lang] || new Set()).add(it.text);
  await Promise.all(Object.entries(groups).map(async ([lang, set]) => {
    const all = [...set];
    for (let i = 0; i < all.length; i += 40) {
      const part = all.slice(i, i + 40);
      (await askGoogle(part, lang)).forEach((r, k) => memo.set(lang + part[k], r));
    }
  }));
  // Google calls short lines like "¿EH?" English. When the rest of the page is Spanish (or similar), ask again in that language.
  const seen = pageLang.get(tab) || {};
  items.forEach(it => { const r = memo.get(it.lang + it.text); if (it.lang === 'auto' && r && r.lang && r.lang !== 'en' && /^[a-z]{2}$/.test(r.lang)) seen[r.lang] = (seen[r.lang] || 0) + 1; });
  pageLang.set(tab, seen);
  const top = Object.entries(seen).sort((a, b) => b[1] - a[1])[0];
  const again = top && top[1] >= 2 ? items.filter(it => it.lang === 'auto' && (memo.get(it.lang + it.text) || {}).lang === 'en' && !memo.has(top[0] + it.text)) : [];
  if (again.length) { const tx = [...new Set(again.map(it => it.text))]; (await askGoogle(tx, top[0]).catch(() => [])).forEach((r, k) => memo.set(top[0] + tx[k], r)); }
  const out = items.map(it => { const r = memo.get(it.lang + it.text), a = top && it.lang === 'auto' && r && r.lang === 'en' && memo.get(top[0] + it.text); return a && !a.text.toLowerCase().includes(it.text.toLowerCase()) ? { text: a.text, lang: top[0] } : r; });
  if (memo.size > 4000) memo.clear();
  return out;
}

// ---------- messages ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.to) return; // meant for the OCR page
  const go = p => { p.then(reply, e => reply({ error: String((e && e.message) || e) })); return true; };
  if (msg.t === 'hello') return go(siteState(sender.tab).then(s => { badge(sender.tab.id, s.on); return s; }));
  if (msg.t === 'open' || msg.t === 'tile') return go(ocr(msg, sender));
  if (msg.t === 'shot') return go((async () => { // a picture of what the tab is showing, for sites that lock their images
    const tab = await chrome.tabs.get(sender.tab.id);
    if (!tab.active) throw new Error('tab not in front');
    return { url: await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 92 }) };
  })());
  if (msg.t === 'translate') return go(translate(msg.items, sender.tab && sender.tab.id).then(out => ({ out })));
  if (msg.t === 'popup') return go(chrome.tabs.get(msg.tabId).then(siteState));
  if (msg.t === 'set') return go(chrome.tabs.get(msg.tabId).then(async tab => { if ('ai' in msg.patch) { await chrome.storage.local.set({ aiOff: !msg.patch.ai }); await announce(tab); } else await setSite(tab, msg.patch); }).then(() => ({ ok: true })));
});

// ---------- housekeeping: free memory when idle, pick up new files after an update ----------
chrome.alarms.create('tick', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async () => {
  const { lastSeen = 0 } = await chrome.storage.session.get('lastSeen');
  const last = Math.max(lastOcr, lastSeen);
  if (Date.now() - last > IDLE_CLOSE_MS && await chrome.offscreen.hasDocument()) chrome.offscreen.closeDocument().catch(() => {});
  const disk = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (disk && disk.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
});
chrome.tabs.onRemoved.addListener(id => pageLang.delete(id));
