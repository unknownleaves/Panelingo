// Pure helpers: text-map -> boxes -> speech blocks. No browser APIs, so they can be unit tested.

// Connected regions of a probability map, grown back to full text size (DBNet "unclip").
export function mapToBoxes(p, w, h, { on = 0.3, keep = 0.55, grow = 1.5 } = {}) {
  const seen = new Int32Array(w * h), stack = new Int32Array(w * h), boxes = [];
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || p[s] <= on) continue;
    let sp = 0, n = 0, sum = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[sp++] = s; seen[s] = ++id;
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i / w) | 0;
      n++; sum += p[i];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, j = Y * w + X;
        if (X >= 0 && Y >= 0 && X < w && Y < h && !seen[j] && p[j] > on) { seen[j] = id; stack[sp++] = j; }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (n < 12 || Math.min(bw, bh) < 3 || sum / n < keep) continue;
    for (const q of splitRegion((x, y) => seen[y * w + x] === id, x0, y0, bw, bh)) {
      const d = q.w * q.h * grow / (2 * (q.w + q.h));
      const X0 = Math.max(0, q.x - d), Y0 = Math.max(0, q.y - d);
      const box = { x: X0, y: Y0, w: Math.min(w, q.x + q.w + d) - X0, h: Math.min(h, q.y + q.h + d) - Y0 };
      const lean = slantOf((x, y) => seen[y * w + x] === id, q, d);
      if (lean) box.lean = lean;
      boxes.push(box);
    }
  }
  return boxes;
}

// Slanted lettering: the true angle, length and thickness of a line, or null when it is level.
export function slantOf(inside, q, d) {
  let n = 0, sx = 0, sy = 0; const pts = [];
  for (let y = q.y; y < q.y + q.h; y++) for (let x = q.x; x < q.x + q.w; x++) if (inside(x, y)) { n++; sx += x; sy += y; pts.push(x, y); }
  if (n < 30) return null;
  const mx = sx / n, my = sy / n; let a = 0, b = 0, c = 0;
  for (let i = 0; i < pts.length; i += 2) { const X = pts[i] - mx, Y = pts[i + 1] - my; a += X * X; b += X * Y; c += Y * Y; }
  const gap = Math.hypot(a - c, 2 * b), t = (a + c + gap) / Math.max(1e-6, a + c - gap);
  if (t < 3) return null; // too stubby for its direction to mean anything
  let ang = Math.atan2(2 * b, a - c) / 2; // -90..90 degrees, 0 = level
  if (ang < -Math.PI * 0.35) ang += Math.PI; // columns always point down
  const off = Math.abs(ang) < Math.PI / 4 ? Math.abs(ang) : Math.abs(Math.abs(ang) - Math.PI / 2);
  if (off < 0.06 || off > 0.7) return null;
  const C = Math.cos(ang), S = Math.sin(ang); let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (let i = 0; i < pts.length; i += 2) { const X = pts[i] - mx, Y = pts[i + 1] - my, u = X * C + Y * S, v = Y * C - X * S; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const len = u1 - u0 + 1, thick = v1 - v0 + 1, e = len * thick * 1.5 / (2 * (len + thick)), mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
  return { ang, cx: mx + mu * C - mv * S, cy: my + mu * S + mv * C, len: len + 2 * e, thick: thick + 2 * e };
}

// Two lines can fuse into one region where small print (furigana) bridges them. Cut at the thin place between.
export function splitRegion(inside, x0, y0, bw, bh) {
  for (const across of [true, false]) { // true: side-by-side columns, false: stacked rows
    const n = across ? bw : bh, len = across ? bh : bw, cover = new Float32Array(n);
    for (let a = 0; a < n; a++) { let c = 0; for (let b = 0; b < len; b++) if (across ? inside(x0 + a, y0 + b) : inside(x0 + b, y0 + a)) c++; cover[a] = c / len; }
    const runs = [];
    for (let a = 0, from = -1; a <= n; a++) {
      const full = a < n && cover[a] >= 0.45;
      if (full && from < 0) from = a;
      if (!full && from >= 0) { if (a - from >= 3) runs.push([from, a]); from = -1; }
    }
    if (runs.length < 2 || runs.some(([p, q]) => len < (q - p) * 2)) continue;
    return runs.map(([p, q]) => {
      let lo = len, hi = 0;
      for (let b = 0; b < len; b++) { let c = 0; for (let a = p; a < q; a++) if (across ? inside(x0 + a, y0 + b) : inside(x0 + b, y0 + a)) c++; if (c * 2 >= q - p) { lo = Math.min(lo, b); hi = Math.max(hi, b); } }
      return across ? { x: x0 + p, y: y0 + lo, w: q - p, h: hi - lo + 1 } : { x: x0 + lo, y: y0 + p, w: hi - lo + 1, h: q - p };
    });
  }
  return [{ x: x0, y: y0, w: bw, h: bh }];
}

const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

// A line's box in a frame turned by `ang`, so slanted lines can be compared as if they were level.
export function level(l, ang) {
  const t = l.lean || { cx: l.x + l.w / 2, cy: l.y + l.h / 2, len: l.w, thick: l.h }, C = Math.cos(ang), S = Math.sin(ang);
  const cx = t.cx * C + t.cy * S, cy = t.cy * C - t.cx * S;
  return { x: cx - t.len / 2, y: cy - t.thick / 2, w: t.len, h: t.thick };
}
const tiltOf = l => (l.lean && Math.abs(l.lean.ang) < Math.PI / 4 ? l.lean.ang : 0);

// Do two lines belong to the same speech bubble? blocked(a, b, vertical) reports an outline between them.
export function sameBlock(a, b, blocked) {
  if (a.big || b.big) { // drawn sounds stand alone: join only pieces that touch
    if (!a.big || !b.big) return false;
    const near = Math.min(a.w, a.h, b.w, b.h) * 0.1;
    return overlap(a.x, a.x + a.w, b.x, b.x + b.w) > -near && overlap(a.y, a.y + a.h, b.y, b.y + b.h) > -near;
  }
  const ta = tiltOf(a), tb = tiltOf(b);
  if ((ta || tb) && Math.abs(ta - tb) < 0.16) return sameBlock({ ...level(a, (ta + tb) / 2) }, { ...level(b, (ta + tb) / 2) }, null);
  const va = a.h > a.w * 1.5, vb = b.h > b.w * 1.5;
  const squareA = !va && a.w < a.h * 1.5, squareB = !vb && b.w < b.h * 1.5;
  for (const vertical of [true, false]) {
    if (vertical ? !((va || squareA) && (vb || squareB) && (va || vb)) : ((va && !squareA) || (vb && !squareB))) continue;
    const [ta, tb] = vertical ? [a.w, b.w] : [a.h, b.h];
    const thin = Math.min(ta, tb), thick = Math.max(ta, tb);
    if (thick > thin * 2) continue;
    const gap = vertical ? -overlap(a.x, a.x + a.w, b.x, b.x + b.w) : -overlap(a.y, a.y + a.h, b.y, b.y + b.h);
    const along = vertical ? overlap(a.y, a.y + a.h, b.y, b.y + b.h) : overlap(a.x, a.x + a.w, b.x, b.x + b.w);
    const shorter = vertical ? Math.min(a.h, b.h) : Math.min(a.w, b.w);
    if (gap < thick * 0.75 && along > shorter * 0.35 && !(blocked && blocked(a, b, vertical))) return true;
    // Pieces of the same line, split by a wide space.
    const gap2 = -along, across = -gap;
    if (across > thin * 0.6 && gap2 > 0 && gap2 < thin * 0.5 && !(blocked && blocked(a, b, !vertical))) return true;
  }
  return false;
}

export function groupLines(lines, blocked) {
  const id = lines.map((_, i) => i);
  const root = i => (id[i] === i ? i : (id[i] = root(id[i])));
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++)
    if (root(i) !== root(j) && sameBlock(lines[i], lines[j], blocked)) id[root(i)] = root(j);
  const groups = new Map();
  lines.forEach((l, i) => { const r = root(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(l); });
  return [...groups.values()].map(ls => {
    const x = Math.min(...ls.map(l => l.x)), y = Math.min(...ls.map(l => l.y));
    const w = Math.max(...ls.map(l => l.x + l.w)) - x, h = Math.max(...ls.map(l => l.y + l.h)) - y;
    const vertical = ls.reduce((s, l) => s + (l.h > l.w * 1.5 ? 1 : l.w > l.h * 1.5 ? -1 : 0) * l.w * l.h, 0) > 0;
    const tilts = ls.map(tiltOf).filter(Boolean);
    if (!vertical && tilts.length * 2 > ls.length) { // a slanted block: keep its real outline as well as its upright box
      const ang = tilts.reduce((s, t) => s + t, 0) / tilts.length, bs = ls.map(l => Object.assign(level(l, ang), { l }));
      const X0 = Math.min(...bs.map(q => q.x)), X1 = Math.max(...bs.map(q => q.x + q.w)), Y0 = Math.min(...bs.map(q => q.y)), Y1 = Math.max(...bs.map(q => q.y + q.h));
      const mx = (X0 + X1) / 2, my = (Y0 + Y1) / 2, C = Math.cos(ang), S = Math.sin(ang);
      return { x, y, w, h, vertical, lines: order(bs, false).map(q => q.l), tilt: { ang, cx: mx * C - my * S, cy: mx * S + my * C, w: X1 - X0, h: Y1 - Y0 } };
    }
    return { x, y, w, h, vertical, lines: order(ls, vertical) };
  });
}

// Reading order: columns right-to-left, or rows top-to-bottom.
function order(ls, vertical) {
  const mid = l => (vertical ? -(l.x + l.w / 2) : l.y + l.h / 2), thick = l => (vertical ? l.w : l.h), start = l => (vertical ? l.y : l.x);
  const rows = [];
  for (const l of [...ls].sort((a, b) => mid(a) - mid(b))) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(mid(l) - r.mid) < Math.min(thick(l), r.thick) * 0.5) r.ls.push(l);
    else rows.push({ mid: mid(l), thick: thick(l), ls: [l] });
  }
  return rows.flatMap(r => r.ls.sort((a, b) => start(a) - start(b)));
}

// Split a page or long strip into tiles of natural-pixel rows.
export function tilesFor(w, h) {
  const n = h <= w * 2.2 ? 1 : Math.ceil(h / (w * 1.5));
  return Array.from({ length: n }, (_, i) => [Math.round(h * i / n), Math.round(h * (i + 1) / n)]);
}

const RE = { kana: /[ぁ-ヺヽ-ヿｦ-ﾝ]/, han: /[㐀-鿿豈-﫿]/, hangul: /[가-힣ㄱ-ㆎ]/, thai: /[ก-๛]/ };
export function scriptOf(t) { return RE.hangul.test(t) ? 'ko' : RE.kana.test(t) ? 'ja' : RE.han.test(t) ? 'han' : RE.thai.test(t) ? 'th' : 'auto'; }

export function joinLines(parts, script) {
  if (script === 'ja' || script === 'han') return parts.join('');
  return parts.reduce((a, b) => (!a ? b : /\p{Ll}-$/u.test(a) ? a.slice(0, -1) + b : a + ' ' + b), '').replace(/\s+/g, ' ').trim();
}

// How far to trust a reading: 'good' is shown as is, 'doubt' is shown but worth a second look,
// 'ask' is only shown if the second look confirms it, 'no' is art, a page number or a stray mark.
export function judge(text, conf, inBubble) {
  const letters = (text.match(/\p{L}/gu) || []).length;
  const latinOnly = letters > 0 && !/[^\p{Script=Latin}\P{L}]/u.test(text);
  if (!letters) return /^[\s\d.,:/-]*$/.test(text) || conf > 0.85 ? 'no' : 'ask'; // plain numbers and "..." need no translation
  if (letters === 1 && latinOnly) return 'ask'; // a lone "O" is usually a misread character
  if (conf >= 0.9) return 'good';
  if (conf >= (inBubble ? 0.55 : letters < 3 ? 0.8 : 0.65)) return 'doubt';
  return 'ask';
}

// Site stamps printed over the art, which repeat on every picture and aren't part of the story.
export const isStamp = t => /toon|comics?\b.*(free|online)|\.(com|net|club|org|io|me|xyz)\b|^\(?(뉴[엑역액]스.{0,2}|[엑액역]스.)\)?$/i.test(t.trim());

// Are two readings the same words? Used where neighbouring tiles both saw one bubble.
export function alike(a, b) {
  const clean = t => [...t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')], x = clean(a), y = clean(b);
  if (!x.length || !y.length) return x.length === y.length;
  const left = [...y]; let n = 0;
  for (const c of x) { const i = left.indexOf(c); if (i >= 0) { left.splice(i, 1); n++; } }
  return n >= Math.min(x.length, y.length) * 0.6;
}

// The order people read a page in: rows top to bottom, then right-to-left for Japanese.
export function pageOrder(blocks, rtl) {
  const rows = [];
  for (const b of [...blocks].sort((a, c) => a.y - c.y)) {
    const r = rows[rows.length - 1], m = b.y + b.h / 2;
    if (r && m < r.y1) { r.b.push(b); r.y1 = Math.min(r.y1, b.y + b.h); } else rows.push({ y1: b.y + b.h, b: [b] });
  }
  return rows.flatMap(r => r.b.sort((a, c) => (rtl ? c.x - a.x : a.x - c.x)));
}
