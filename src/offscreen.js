// Hosts the OCR worker and passes messages to it.
const worker = new Worker('ocr-worker.js', { type: 'module' });
const waiting = new Map();
let n = 0;
worker.onmessage = e => { const f = waiting.get(e.data.id); waiting.delete(e.data.id); if (f) f(e.data.r); };
worker.onerror = e => { for (const f of waiting.values()) f({ error: 'Text reader crashed: ' + (e.message || 'could not start') }); waiting.clear(); };
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg.to !== 'ocr') return;
  waiting.set(++n, reply);
  worker.postMessage({ id: n, msg });
  return true;
});
