import { isStamp } from './geometry.js';
// Hosts the OCR worker, and talks to the AI model on this computer (Ollama) when there is one.
const worker = new Worker('ocr-worker.js', { type: 'module' });
const waiting = new Map();
let n = 0;
worker.onmessage = e => { const f = waiting.get(e.data.id); waiting.delete(e.data.id); if (f) f(e.data.r); };
worker.onerror = e => { for (const f of waiting.values()) f({ error: 'Text reader crashed: ' + (e.message || 'could not start') }); waiting.clear(); };

// ---------- the AI ----------
const AI = 'http://127.0.0.1:11434';
const NAMES = { ja: 'Japanese', ko: 'Korean', 'zh-CN': 'Chinese', zh: 'Chinese', th: 'Thai', ru: 'Russian', es: 'Spanish', pt: 'Portuguese', fr: 'French', it: 'Italian', de: 'German', auto: 'the language of the page' };
const RULES = `You translate comics (manga, manhwa, manhua) into natural English. You get the speech bubbles of one page in reading order.
Rules:
- Translate every numbered line faithfully: same meaning, same tone, same strength of language. Add nothing, soften nothing, leave nothing out.
- Use the whole conversation to work out who is speaking, who is meant when the subject is missing, and what each pronoun refers to. If a person's gender isn't clear, don't guess it: use "they" or the name.
- Write what a person would really say in English. Keep names romanized and consistent.
- The text was read by a machine, so a character may be wrong. If a word makes no sense, translate what was clearly meant.
- Sound effects become short English sound effects.
Reply as JSON: {"t":["line 1","line 2"]} with exactly one entry per numbered line.`;
let model = null, checkedAt = 0;
async function pickModel() {
  if (Date.now() - checkedAt < 60000) return model;
  checkedAt = Date.now(); model = null;
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(AI + '/api/tags', { signal: ctl.signal }).finally(() => clearTimeout(t));
    const names = r.ok ? (await r.json()).models.map(m => m.name) : [];
    for (const want of [/^qwen3-vl.*instruct/, /^gemma4/, /^qwen3-vl/, /^qwen3\.\d/, /^gemma3(?!n|:270m|:1b)/]) if ((model = names.find(x => want.test(x) && !/cloud/.test(x)) || null)) break;
  } catch { /* not running: Google's version stays */ }
  return model;
}
async function chat(messages, schema, limit) {
  const body = { model, stream: false, keep_alive: '10m', format: schema, messages, options: { temperature: 0.1, num_ctx: 4096, num_predict: limit } };
  if (!/instruct/.test(model)) body.think = false;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 120000);
  try {
    const r = await fetch(AI + '/api/chat', { method: 'POST', body: JSON.stringify(body), signal: ctl.signal });
    if (!r.ok) throw new Error('AI ' + r.status);
    return JSON.parse((await r.json()).message.content);
  } finally { clearTimeout(t); }
}
const FOREIGN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3\u0e00-\u0e7f\u0400-\u04ff]/;
async function look(crop, usual) {
  const L = usual === 'auto' ? '' : NAMES[usual] + ' ';
  const r = await chat([{ role: 'user', content: `This is a small piece of a ${L}comic page. Copy the ${L}lettering in it exactly as written, in reading order. If there is no lettering, give an empty string. JSON: {"text":"..."}`, images: [crop] }],
    { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, 160);
  return String(r.text || '').replace(/\s+/g, ' ').trim();
}
// Drawn sound effects need their own question. It's good at reading them but will also invent one where
// there is only art, so it counts only when the plain reading above found lettering too.
const SFX = { ko: ['Korean webtoon', 'Hangul', ' Round shapes are the letter \u3147, not "O" or "0".', '쾅, 퍽, 두근, 움찔, 철썩, 덜컹, 하아, 흐윽, 으읏, 허억'], ja: ['Japanese manga', 'Japanese', '', 'ドカン, バン, ドキドキ, ビクッ, ガタン, はぁ, ううっ'], 'zh-CN': ['Chinese manhua', 'Chinese', '', '砰, 啪, 轰, 咚, 呼, 啊'] };
async function soundEffect(crop, usual) {
  const L = SFX[usual];
  if (!L) return null;
  const plain = await look(crop, usual);
  if (!FOREIGN.test(plain) || isStamp(plain)) return null;
  const r = await chat([{ role: 'user', content: `This is cut from a ${L[0]}. It probably shows a hand-drawn sound effect in ${L[1]}: brush letters that are tilted, stretched or overlapping, usually one to four syllables.${L[2]} Examples: ${L[3]}. Read the letters that are really drawn, then give it as a short English comic sound effect (like BAM, THUD, BA-DUMP, FLINCH, SMACK, HAAH, SOB, NGH, GASP). If no letters are drawn, use empty strings. JSON: {"written":"...","english":"..."}`, images: [crop] }],
    { type: 'object', properties: { written: { type: 'string' }, english: { type: 'string' } }, required: ['written', 'english'] }, 80);
  const en = String(r.english || '').trim();
  if (!FOREIGN.test(r.written || '') || isStamp(r.written) || !en || FOREIGN.test(en) || en.length > 40) return null;
  return { en, text: String(r.written).trim() };
}
const story = new Map(); // page address -> recent lines, so names and pronouns stay consistent while scrolling
async function refine({ items, usual, site }) {
  if (!await pickModel()) return { off: true };
  let looks = 0;
  for (const it of items) {
    if (it.sfx) { it.done = it.crop ? await soundEffect(it.crop, usual).catch(() => null) : null; it.text = ''; continue; }
    if (!it.crop || looks >= 8) continue;
    looks++;
    const seen = await look(it.crop, usual).catch(() => '');
    // A single character with nothing around it is too easy to get wrong.
    if (FOREIGN.test(seen) && !isStamp(seen) && seen.length < 200 && (seen.length > 1 || seen === it.text)) { it.text = seen; it.read = true; }
  }
  const use = items.filter(it => it.text && (it.trust !== 'ask' || it.read));
  if (!use.length) return { out: items.map(it => it.done || null) };
  const now = new Set(use.map(it => it.text)), past = (story.get(site) || []).filter(q => !now.has(q[0]));
  const lang = NAMES[usual] || 'the language of the page';
  const r = await chat([{ role: 'system', content: RULES }, { role: 'user', content:
    (past.length ? 'Earlier lines, already translated, for context only:\n' + past.map(p => `${p[0]} = ${p[1]}`).join('\n') + '\n\n' : '') +
    `Translate these lines from ${lang}:\n` + use.map((it, i) => `${i + 1}. ${it.text}`).join('\n') }],
    { type: 'object', properties: { t: { type: 'array', items: { type: 'string' }, minItems: use.length, maxItems: use.length } }, required: ['t'] },
    200 + use.reduce((s, it) => s + it.text.length * 3, 0));
  if (!Array.isArray(r.t) || r.t.length !== use.length) throw new Error('AI gave the wrong number of lines');
  const en = new Map(use.map((it, i) => [it, String(r.t[i]).trim()]));
  const REFUSAL = /\bI(?:'m| am) (?:sorry,? (?:but )?I )?(?:can(?:'|no)t|unable to) (?:help|assist|translate|provide|fulfill)|\bI can(?:'|no)t (?:assist|provide|fulfill|translate)/i;
  const ok = it => en.get(it) && !REFUSAL.test(en.get(it)) && !FOREIGN.test(en.get(it)) && en.get(it).length < 60 + it.text.length * 8;
  story.delete(site); story.set(site, [...past, ...use.filter(it => ok(it) && (it.trust === 'good' || it.read)).map(it => [it.text, en.get(it)])].slice(-12));
  while (story.size > 20) story.delete(story.keys().next().value);
  return { out: items.map(it => (it.done ? it.done : ok(it) ? { en: en.get(it), text: it.text } : null)) };
}
let line = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.to === 'ai') {
    const site = String((sender.tab && sender.tab.url) || sender.url).split('#')[0];
    line = line.then(() => refine({ ...msg, site })).then(reply, e => reply({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.to !== 'ocr') return;
  waiting.set(++n, reply);
  worker.postMessage({ id: n, msg });
  return true;
});

// Loading the model takes a while the first time, so start as soon as a comic is opened.
if (location.search.includes('ai')) pickModel().then(m => m && fetch(AI + '/api/generate', { method: 'POST', body: JSON.stringify({ model: m, keep_alive: '10m', options: { num_ctx: 4096 } }) })).catch(() => {});
