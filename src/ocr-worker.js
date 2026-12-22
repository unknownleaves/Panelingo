// Reads text in comic images, entirely on this computer (PaddleOCR models on ONNX Runtime).
import * as ort from './ort/ort.wasm.min.mjs';
import { mapToBoxes, groupLines, tilesFor, scriptOf, joinLines, judge, pageOrder, isStamp } from './geometry.js';

const threads = n => (n > 4 ? Math.min(12, n >> 1) : Math.max(1, n - 1));
ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? threads(navigator.hardwareConcurrency || 2) : 1;

const MODELS = { main: ['rec-main.onnx', 'dict-main.txt'], ko: ['rec-ko.onnx', 'dict-ko.txt'], ru: ['rec-ru.onnx', 'dict-ru.txt'], th: ['rec-th.onnx', 'dict-th.txt'] };
const loaded = {};
const once = (k, f) => (loaded[k] = loaded[k] || f().catch(e => { delete loaded[k]; throw e; }));
const session = async f => {
  const r = await fetch(new URL('./models/' + f, import.meta.url));
  if (!r.ok) throw new Error('Missing model file ' + f);
  return ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
};
const detector = () => once('det', () => session('det.onnx'));
const reader = k => once(k, async () => {
  const dict = (await (await fetch(new URL('./models/' + MODELS[k][1], import.meta.url))).text()).replace(/\r/g, '').replace(/\n$/, '').split('\n');
  return { s: await session(MODELS[k][0]), dict: [...dict, ' '] };
});

// ---------- images ----------
const images = new Map(); // key -> Promise<ImageBitmap>, most recent last
function image(src, data) {
  let p = images.get(src);
  if (p) { images.delete(src); images.set(src, p); return p; }
  if (!data && !/^https?:|^data:/.test(src)) return Promise.reject(new Error('need-data'));
  p = (async () => {
    const r = await fetch(data || src, { credentials: 'include', cache: 'force-cache' });
    if (!r.ok) throw new Error('image ' + r.status);
    return createImageBitmap(await r.blob());
  })();
  p.catch(() => images.delete(src));
  images.set(src, p);
  while (images.size > 8) { const [k, old] = images.entries().next().value; images.delete(k); old.then(b => setTimeout(() => b.close(), 60000), () => {}); }
  return p;
}

const canvas = (w, h) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; return [c, g]; };

// ---------- find lines ----------
async function findLines(c) {
  const k = Math.min(1.5, 960 / Math.min(c.width, c.height), 1600 / Math.max(c.width, c.height));
  const fine = await scanAt(c, k), hit = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  // Huge brushed lettering is too big to be seen as text up close, so step back and look again.
  // And where the close-up only caught a fragment of a letter, the wider view's box replaces it.
  const area = b => b.w * b.h, far = [], lost = new Set();
  for (const b of await scanAt(c, k * 0.4)) {
    const over = fine.filter(f => hit(f, b) > 0.3 * Math.min(area(f), area(b))), bits = over.length > 0 && over.reduce((s, f) => s + area(f), 0) < 0.3 * area(b);
    if (bits) over.forEach(f => lost.add(f));
    if (bits || (!over.length && Math.min(b.w, b.h) > c.width * 0.09)) far.push(Object.assign(b, { big: !bits }));
  }
  return [...fine.filter(f => !lost.has(f)), ...far];
}
async function scanAt(c, k) {
  const W = c.width, H = c.height;
  const w = Math.max(32, Math.round(W * k / 32) * 32), h = Math.max(32, Math.round(H * k / 32) * 32);
  const [, g] = canvas(w, h);
  g.drawImage(c, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, n = w * h, x = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { // the model expects blue, green, red
    x[i] = (d[i * 4 + 2] / 255 - 0.485) / 0.229;
    x[n + i] = (d[i * 4 + 1] / 255 - 0.456) / 0.224;
    x[2 * n + i] = (d[i * 4] / 255 - 0.406) / 0.225;
  }
  const s = await detector();
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, h, w]) });
  const fx = W / w, fy = H / h;
  return mapToBoxes(out[s.outputNames[0]].data, w, h).map(b => ({ x: b.x * fx, y: b.y * fy, w: b.w * fx, h: b.h * fy, lean: b.lean && { ang: b.lean.ang, cx: b.lean.cx * fx, cy: b.lean.cy * fy, len: b.lean.len * fx, thick: b.lean.thick * fy } }));
}

// ---------- read lines ----------
async function readLines(k, c, lines) {
  const { s, dict } = await reader(k);
  const jobs = lines.map((l, i) => { const v = l.h > l.w * 1.5, t = l.lean || { ang: v ? Math.PI / 2 : 0, cx: l.x + l.w / 2, cy: l.y + l.h / 2, len: v ? l.h : l.w, thick: v ? l.w : l.h }; return { i, l, t, w: Math.max(32, Math.min(1600, Math.round(t.len / t.thick * 48))) }; }).sort((a, b) => a.w - b.w);
  const res = [];
  for (let at = 0; at < jobs.length;) {
    let end = at + 1;
    while (end < jobs.length && end - at < 6 && jobs[end].w < jobs[at].w * 1.35 + 24) end++;
    const part = jobs.slice(at, end); at = end;
    const w = Math.ceil(part[part.length - 1].w / 8) * 8, n = w * 48, x = new Float32Array(part.length * 3 * n);
    part.forEach((j, b) => {
      const [, g] = canvas(j.w, 48);
      // Turn the line level, pointing right. Columns are read turned 90 degrees left.
      g.translate(j.w / 2, 24); g.scale(j.w / j.t.len, 48 / j.t.thick); g.rotate(-j.t.ang); g.translate(-j.t.cx, -j.t.cy);
      const x0 = Math.max(0, Math.floor(j.l.x - 8)), y0 = Math.max(0, Math.floor(j.l.y - 8)), sw = Math.min(c.width - x0, Math.ceil(j.l.w + 16)), sh = Math.min(c.height - y0, Math.ceil(j.l.h + 16));
      g.drawImage(c, x0, y0, sw, sh, x0, y0, sw, sh);
      const d = g.getImageData(0, 0, j.w, 48).data;
      for (let y = 0; y < 48; y++) for (let X = 0; X < j.w; X++) for (let ch = 0; ch < 3; ch++)
        x[(b * 3 + ch) * n + y * w + X] = d[(y * j.w + X) * 4 + 2 - ch] / 127.5 - 1;
    });
    const t = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [part.length, 3, 48, w]) }))[s.outputNames[0]];
    const [, T, C] = t.dims, o = t.data;
    part.forEach((j, b) => {
      let text = '', sum = 0, cnt = 0, last = 0;
      for (let q = 0; q < T; q++) {
        const off = (b * T + q) * C;
        let best = 0, v = o[off];
        for (let z = 1; z < C; z++) if (o[off + z] > v) { v = o[off + z]; best = z; }
        if (best && best !== last) { text += dict[best] ?? ''; sum += v; cnt++; }
        last = best;
      }
      const solid = text.replace(/[\s　]/g, '').length;
      const conf = cnt ? sum / cnt : 0;
      // A wrong-language reader tends to skip letters, so a short result for a long line scores low.
      res[j.i] = { text: text.replace(/　/g, ' ').trim(), conf, score: conf * Math.min(1, solid / Math.max(1, j.w / 48 * 0.55)) };
    });
  }
  return res;
}

const GOOD = 0.88;
const READER = { ja: 'main', zh: 'main', es: 'main', pt: 'main', fr: 'main', it: 'main', de: 'main', ko: 'ko', ru: 'ru', th: 'th' };
// Does text in this script belong to that language? Latin text is reported as 'auto'.
const CYR = /[\u0400-\u04ff]/;
const fits = (lang, script, text) => ({ ko: script === 'ko', ja: script === 'ja' || script === 'han', zh: script === 'han', th: script === 'th', ru: CYR.test(text) }[lang] ?? (script === 'auto' && !CYR.test(text)));
const mem = {}; // page address -> { k: its language's reader, sure, kana: saw Japanese }
const avg = (r, f) => r.reduce((s, x) => s + x[f] * Math.max(1, x.text.length), 0) / r.reduce((s, x) => s + Math.max(1, x.text.length), 0);

// One page, one language: decide it from the longest lines, where a wrong reader can't look right by luck.
async function pickReader(c, blocks, site, lang) {
  // The language picked in the popup is only a starting point: a site often has comics in several languages.
  const hint = READER[lang];
  const m = mem[site] = mem[site] || { k: hint || 'main', sure: false };
  const long = blocks.flatMap(b => b.lines).map(l => ({ l, n: Math.max(l.w, l.h) / Math.min(l.w, l.h) })).sort((a, b) => b.n - a.n).slice(0, 4).map(x => x.l);
  if (!long.length) return m.k;
  let best = { k: m.k, score: avg(await readLines(m.k, c, long), 'score') };
  if (best.score > GOOD || (m.sure && best.score > 0.5)) { if (long.length > 2) m.sure = true; return m.k; }
  for (const k of Object.keys(MODELS)) {
    if (k === m.k) continue;
    const score = avg(await readLines(k, c, long), 'score');
    if (score > best.score) best = { k, score };
    if (score > 0.95) break;
  }
  if (best.score > 0.8) { m.k = best.k; m.sure = best.score > GOOD && long.length > 2; }
  return best.score > 0.6 ? best.k : m.k;
}
async function readBlock(c, b, k, inBubble) {
  const r = await readLines(k, c, b.lines), kept = r.filter(x => x.conf > 0.4 && x.text);
  const script = scriptOf(kept.map(x => x.text).join('')), text = joinLines(kept.map(x => x.text), script);
  const conf = avg(r, 'conf') || 0;
  return { text, script, conf, trust: judge(text, conf, inBubble) };
}
// A picture of one block for the second look, enlarged when the lettering is small.
async function cutOut(c, b) {
  const p = Math.round(Math.min(b.w, b.h) * 0.2) + 6, x = Math.max(0, b.x - p), y = Math.max(0, b.y - p), w = Math.min(c.width, b.x + b.w + p) - x, h = Math.min(c.height, b.y + b.h + p) - y;
  const k = Math.min(2, 700 / Math.max(w, h)), [o, g] = canvas(Math.max(32, Math.round(w * k)), Math.max(32, Math.round(h * k)));
  g.drawImage(c, x, y, w, h, 0, 0, o.width, o.height);
  return new FileReaderSync().readAsDataURL(await o.convertToBlob({ type: 'image/jpeg', quality: 0.88 })).split(',')[1];
}

// ---------- colours and free space around a block ----------
function scene(g, W, H) {
  const d = g.getImageData(0, 0, W, H).data;
  const px = (x, y) => { const i = ((y | 0) * W + (x | 0)) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const edge = (x, y, w, h) => { // pixels along the border of a box
    const out = [], x1 = Math.min(W - 1, x + w), y1 = Math.min(H - 1, y + h); x = Math.max(0, x); y = Math.max(0, y);
    for (let X = x; X <= x1; X += 2) out.push(px(X, y), px(X, y1));
    for (let Y = y; Y <= y1; Y += 2) out.push(px(x, Y), px(x1, Y));
    return out;
  };
  const paper = b => { // the commonest colour inside the box is what the text is printed on
    const bins = new Map(), x1 = Math.min(W - 1, b.x + b.w), y1 = Math.min(H - 1, b.y + b.h);
    const step = Math.max(1, Math.floor(Math.sqrt(b.w * b.h / 3000)));
    for (let y = Math.max(0, b.y); y <= y1; y += step) for (let x = Math.max(0, b.x); x <= x1; x += step) {
      const p = px(x, y), k = (p[0] >> 5) * 64 + (p[1] >> 5) * 8 + (p[2] >> 5), e = bins.get(k) || [0, 0, 0, 0];
      e[0]++; e[1] += p[0]; e[2] += p[1]; e[3] += p[2]; bins.set(k, e);
    }
    const e = [...bins.values()].reduce((m, v) => (v[0] > m[0] ? v : m), [0, 0, 0, 0]), c = [1, 2, 3].map(i => Math.round(e[i] / (e[0] || 1)));
    const ring = edge(b.x, b.y, b.w, b.h);
    return { c, flat: ring.filter(p => far(p, c) < 40).length / ring.length };
  };
  const blocked = (a, b, vertical) => { // a drawn outline running between two lines
    const A = a.paper = a.paper || paper(a), B = b.paper = b.paper || paper(b);
    if (A.flat < 0.6 || B.flat < 0.6) return false;
    if (far(A.c, B.c) > 60) return true;
    const [p, q] = vertical ? ['x', 'w'] : ['y', 'h'], [r, s] = vertical ? ['y', 'h'] : ['x', 'w'];
    const [f, l] = a[p] < b[p] ? [a, b] : [b, a];
    const from = f[p] + f[q] - 1, to = l[p] + 1, lo = Math.max(a[r], b[r]), hi = Math.min(a[r] + a[s], b[r] + b[s]);
    if (to - from < 3) return false;
    let hit = 0, n = 0;
    for (let i = lo; i < hi; i += 2) { n++; for (let j = from; j <= to; j++) if (far(vertical ? px(j, i) : px(i, j), A.c) > 90) { hit++; break; } }
    return n > 0 && hit / n > 0.85;
  };
  const room = (b, others) => { // largest plain rectangle around the text, i.e. the inside of the bubble
    const P = paper(b);
    const r = { x0: Math.max(0, b.x), y0: Math.max(0, b.y), x1: Math.min(W - 1, b.x + b.w), y1: Math.min(H - 1, b.y + b.h) };
    if (P.flat >= 0.65) {
      const gx = Math.max(b.w * 0.8, b.h * 0.45), gy = Math.max(b.h * 0.35, b.w * 0.2), step = 2;
      const lim = { x0: Math.max(0, b.x - gx), x1: Math.min(W - 1, b.x + b.w + gx), y0: Math.max(0, b.y - gy), y1: Math.min(H - 1, b.y + b.h + gy) };
      const clear = t => !others.some(o => o !== b && o.x < t.x1 + 6 && o.x + o.w > t.x0 - 6 && o.y < t.y1 + 6 && o.y + o.h > t.y0 - 6 && !(o.x < r.x1 && o.x + o.w > r.x0 && o.y < r.y1 && o.y + o.h > r.y0));
      const plain = (x0, y0, x1, y1) => { let n = 0, bad = 0; for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { n++; if (far(px(x, y), P.c) > 40) bad++; } return bad <= n * 0.02; };
      const open = { x0: 1, x1: 1, y0: 1, y1: 1 };
      while (open.x0 || open.x1 || open.y0 || open.y1) for (const s of ['x0', 'x1', 'y0', 'y1']) {
        if (!open[s]) continue;
        const t = { ...r, [s]: r[s] + (s[1] === '0' ? -step : step) };
        const ok = (s[1] === '0' ? t[s] >= lim[s] : t[s] <= lim[s]) && clear(t) && (s[0] === 'x' ? plain(t[s], r.y0, t[s], r.y1) : plain(r.x0, t[s], r.x1, t[s]));
        if (ok) r[s] = t[s]; else open[s] = 0;
      }
    }
    return { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0, bg: P.c, flat: P.flat >= 0.65 };
  };
  // A lone character is easily boxed too tightly. Widen the box when that reaches clean paper all round.
  const loosen = b => {
    if (b.lines.length > 1 || Math.max(b.w, b.h) > 2.2 * Math.min(b.w, b.h) || paper(b).flat > 0.9) return;
    for (const k of [0.2, 0.4, 0.6]) {
      const p = Math.max(b.w, b.h) * k, t = { x: Math.max(0, b.x - p), y: Math.max(0, b.y - p), w: b.w + 2 * p, h: b.h + 2 * p };
      if (paper(t).flat > 0.97) { Object.assign(b, t); return; }
    }
  };
  return { blocked, room, loosen };
}

// ---------- jobs ----------
async function open({ src, data }) {
  const b = await image(src, data);
  return { w: b.width, h: b.height, tiles: tilesFor(b.width, b.height) };
}
// A neighbouring image; placeholders and spacers don't count.
const piece = src => image(src).then(b => (b.width >= 300 ? b : null), () => null);
async function pieces(list) { return (await Promise.all((list || []).map(piece))).filter(Boolean); }
async function tile({ src, data, i, prev, next, site, lang }) {
  const im = await image(src, data), span = tilesFor(im.width, im.height)[i];
  const k = Math.min(1, 1600 / im.width), W = Math.round(im.width * k);
  const y0 = span[0] * k, y1 = span[1] * k, ext = Math.round(W * 0.35);
  const full = im.height * k;
  const before = i === 0 ? await pieces(prev) : [];
  const after = span[1] === im.height ? await pieces(next) : [];
  // The canvas covers this tile plus a margin on each side, so a bubble cut by a tile or image edge is read whole.
  const top = Math.round(y0 - (i || before.length ? ext : 0)), bottom = Math.round(y1 + (span[1] < im.height || after.length ? ext : 0));
  const [c, g] = canvas(W, bottom - top);
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, bottom - top);
  g.drawImage(im, 0, -top, W, full);
  // Nearest piece first, stacked outwards: some sites cut strips into slivers only a few pixels tall.
  let at = -top; for (const q of before) { const h = q.height * W / q.width; at -= h; g.drawImage(q, 0, at, W, h); }
  at = full - top; for (const q of after) { const h = q.height * W / q.width; g.drawImage(q, 0, at, W, h); at += h; }
  const sc = scene(g, W, bottom - top);
  const all = groupLines(await findLines(c), sc.blocked);
  // Blocks near a seam are reported by both tiles and the page script keeps one, so none falls between them.
  // Those running into the cut edge of this canvas are left to the tile that sees them whole.
  const H = bottom - top, slack = W * 0.12, openTop = top < y0, openBottom = bottom > y1;
  const mine = all.filter(b => {
    const m = b.y + b.h / 2 + top, own = m >= y0 && m < y1;
    const cut = (openTop && b.y < 4) || (openBottom && b.y + b.h > H - 4);
    return own || (!cut && m >= y0 - slack && m < y1 + slack);
  });
  const out = [];
  const k2 = mine.length ? await pickReader(c, mine, site, lang) : null;
  for (const b of mine) {
    sc.loosen(b);
    const f = sc.room(b, all), r = await readBlock(c, b, k2, f.flat);
    // On its own in a Korean bubble, the very common reply '응' (yeah) reads as a circle.
    const size = b.lines.map(l => (l.lean ? l.lean.thick : b.vertical ? l.w : l.h)).sort((x, y) => x - y)[b.lines.length >> 1];
    if (k2 === 'ko' && f.flat && r.conf > 0.7 && Math.min(f.w, f.h) > W * 0.035 && /^[O0o\u3147][.!?]?$/.test(r.text)) Object.assign(r, { text: r.text.replace(/^./, '응'), script: 'ko', trust: 'good' });
    if (k2 === 'ko' && f.flat && /^응[.!?…]*$/.test(r.text) && r.conf > 0.4) r.trust = 'good';
    // Lettering was found here, so drawing a blank means it's hard to read, not that nothing is there.
    if (r.trust === 'no' && (size > W * 0.07 || (!r.text && f.flat && size > W * 0.03))) r.trust = 'ask';
    if (r.trust === 'no' || isStamp(r.text)) continue;
    if (k2 !== 'main' && r.script === 'auto' && k2 !== 'ru' && r.conf < 0.93) r.trust = 'ask'; // Latin letters on a Korean or Thai page are usually a misreading
    if (r.trust === 'ask' && size < W * 0.02 && Math.min(f.w, f.h) < W * 0.035) continue; // specks and sparkles
    // Big brushed lettering that didn't read as words is most likely a drawn sound effect.
    const sfx = r.trust === 'ask' && size > W * 0.07, t = b.tilt && !sfx ? b.tilt : null;
    if (t) Object.assign(f, { x: t.cx - t.w / 2, y: t.cy - t.h / 2, w: t.w, h: t.h });
    if (sfx) Object.assign(f, { x: b.x, y: b.y, w: b.w, h: b.h }); // the lettering itself, not the space around it
    out.push({ sfx, ang: t ? t.ang : 0, text: r.text, script: r.script, conf: r.conf, trust: r.trust, crop: r.trust === 'good' ? null : await cutOut(c, b), x: f.x / W, y: (f.y + top) / full, w: f.w / W, h: f.h / full, size: size / W, bg: f.bg, flat: f.flat });
  }
  const want = lang && lang !== 'auto' ? lang : null, m = mem[site] = mem[site] || { k: 'main', sure: false };
  // Short kanji-only lines are Japanese if the page has kana; a long line without any kana is Chinese.
  if (out.some(b => b.script === 'ja')) m.kana = true; else if (out.some(b => b.script === 'han' && b.text.length >= 8)) m.kana = false;
  const usual = k2 === 'ko' ? 'ko' : k2 === 'th' ? 'th' : k2 === 'ru' ? 'ru' : m.kana ? 'ja' : 'auto';
  const google = l => (l === 'zh' ? 'zh-CN' : l), ours = want && out.filter(b => fits(want, b.script, b.text)).length * 2 >= out.length;
  for (const b of out) b.lang = want && fits(want, b.script, b.text) ? google(want) : (b.script === 'han' ? (m.kana && b.text.length < 8 ? 'ja' : 'zh-CN') : b.script);
  return { blocks: pageOrder(out, m.kana && k2 === 'main'), usual: ours ? google(want) : usual };
}

let chain = Promise.resolve();
onmessage = ({ data: { id, msg } }) => {
  chain = chain.then(() => (msg.t === 'open' ? open(msg) : tile(msg))).then(r => postMessage({ id, r }), e => postMessage({ id, r: { error: String((e && e.message) || e) } }));
};
