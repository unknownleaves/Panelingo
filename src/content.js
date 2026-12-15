// Panelingo page script: finds comic images, has the ones near the screen read and translated, draws English on top.
(() => {
  if (window.__panelingo) { if (window.__panelingo.alive()) return; window.__panelingo.stop(); }
  const AHEAD = 2.5, BEHIND = 0.7, PARALLEL = 2, MIN_W = 260, MIN_H = 180;
  let on = false, lang = 'auto', ai = true, aiBusy = false, aiUntil = 0, busy = 0, timer = 0, raf = 0, layer = null, pill = null, netDownUntil = 0, problem = '';
  const pages = new Map(); // element -> state

  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  const send = async m => { if (!alive()) { stop(); throw new Error('gone'); } const r = await chrome.runtime.sendMessage(m); if (!r) throw new Error('no answer'); if (r.error) throw new Error(r.error); return r; };

  // ---------- layer ----------
  const CSS = `
    :host{all:initial!important;position:absolute!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483000!important;pointer-events:none!important}
    .page{position:absolute;top:0;left:0;width:0;height:0}
    .b{position:absolute;display:flex;align-items:center;justify-content:center;text-align:center;box-sizing:border-box;overflow:visible;
       font-family:"Comic Sans MS","Comic Neue","Chalkboard SE",Arial,sans-serif;font-weight:600;line-height:1.16;letter-spacing:0;border-radius:6px}
    .b.art{border-radius:4px;padding:2px 4px}
    .b span{display:block;max-width:100%}
    .pill{position:fixed;left:12px;bottom:12px;max-width:320px;padding:7px 12px;border-radius:6px;background:#1c1a19;color:#fff;font:500 13px/1.35 system-ui,sans-serif;opacity:0;transition:opacity .2s}
    .pill.show{opacity:.94}
    @media (prefers-reduced-motion:reduce){.pill{transition:none}}`;
  function makeLayer() {
    const host = document.createElement('panelingo-layer');
    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet];
    pill = document.createElement('div'); pill.className = 'pill'; pill.setAttribute('role', 'status'); root.append(pill);
    layer = { host, root };
  }
  function mount() {
    const fs = document.fullscreenElement;
    const parent = fs && !/^(IMG|CANVAS|VIDEO|IFRAME)$/.test(fs.tagName) ? fs : document.documentElement;
    if (layer.host.parentNode !== parent) parent.append(layer.host);
  }

  // ---------- where the picture really sits inside its element ----------
  function pictureRect(el) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el), f = v => parseFloat(v) || 0;
    const kx = el.offsetWidth ? r.width / el.offsetWidth : 1, ky = el.offsetHeight ? r.height / el.offsetHeight : 1;
    let x = r.left + (f(cs.borderLeftWidth) + f(cs.paddingLeft)) * kx, y = r.top + (f(cs.borderTopWidth) + f(cs.paddingTop)) * ky;
    let w = r.width - (f(cs.borderLeftWidth) + f(cs.borderRightWidth) + f(cs.paddingLeft) + f(cs.paddingRight)) * kx;
    let h = r.height - (f(cs.borderTopWidth) + f(cs.borderBottomWidth) + f(cs.paddingTop) + f(cs.paddingBottom)) * ky;
    const nw = el.naturalWidth || el.width, nh = el.naturalHeight || el.height, fit = cs.objectFit;
    if (nw && nh && fit !== 'fill') {
      const k = fit === 'cover' ? Math.max(w / nw, h / nh) : fit === 'none' ? kx : fit === 'scale-down' ? Math.min(kx, w / nw, h / nh) : Math.min(w / nw, h / nh);
      const pos = (cs.objectPosition || '50% 50%').split(' ').map(p => (p.endsWith('%') ? parseFloat(p) / 100 : 0.5));
      x += (w - nw * k) * (pos[0] ?? 0.5); y += (h - nh * k) * (pos[1] ?? 0.5); w = nw * k; h = nh * k;
    }
    return { x, y, w, h };
  }
  const shown = el => (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true);

  // ---------- find comic images ----------
  const srcOf = el => (el.tagName === 'IMG' ? el.currentSrc || el.src : el.__pl_id || (el.__pl_id = 'canvas:' + Math.random()));
  function scan() {
    for (const [el, s] of pages) if (!el.isConnected || srcOf(el) !== s.src) drop(el, s);
    for (const el of document.querySelectorAll('img,canvas')) {
      if (pages.has(el)) continue;
      const img = el.tagName === 'IMG';
      if (img && (!el.complete || el.naturalWidth < 300 || el.naturalHeight < 200)) continue;
      if (!img && (el.width < 300 || el.height < 200)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < MIN_W || r.height < MIN_H) continue;
      pages.set(el, { el, src: srcOf(el), tiles: null, done: [], blocks: [], ai: [], box: null, tries: 0, width: 0 });
    }
    // Readers that draw on a canvas reuse it for the next page.
    for (const [el, s] of pages) if (el.tagName === 'CANVAS' && near(el) === 0 && !s.running) {
      const sig = signature(el);
      if (s.sig !== undefined && sig !== s.sig) { drop(el, s); el.__pl_id = 'canvas:' + Math.random(); } else s.sig = sig;
    }
  }
  const tiny = document.createElement('canvas'); tiny.width = tiny.height = 12;
  function signature(el) {
    try { const g = tiny.getContext('2d', { willReadFrequently: true }); g.clearRect(0, 0, 12, 12); g.drawImage(el, 0, 0, 12, 12); return g.getImageData(0, 0, 12, 12).data.join(); } catch { tiny.width = 12; return 'locked'; }
  }
  function drop(el, s) { if (s.box) s.box.remove(); s.gone = true; pages.delete(el); }

  // Distance from the screen in screen-heights: 0 = visible, negative = already scrolled past.
  function near(el, span) {
    const r = el.getBoundingClientRect(), H = innerHeight;
    const a = span ? r.top + r.height * span[0] : r.top, b = span ? r.top + r.height * span[1] : r.bottom;
    if (r.right < 0 || r.left > innerWidth) return a < H && b > 0 ? 1 + Math.abs(r.left) / innerWidth : 99;
    return b < 0 ? b / H : a > H ? (a - H) / H : 0;
  }

  // ---------- work queue: whatever is closest to the screen goes first ----------
  function pump() {
    if (!on || document.hidden) return;
    while (busy < PARALLEL && Date.now() > netDownUntil) {
      let best = null, bd = Infinity;
      for (const s of pages.values()) {
        if (s.failed || s.opening || Date.now() < (s.wait || 0)) continue;
        const list = s.tiles ? s.tiles.map((t, i) => [i, [t[0] / s.h, t[1] / s.h]]) : [[-1, null]];
        for (const [i, span] of list) {
          if (i >= 0 && s.done[i]) continue;
          const d = near(s.el, span);
          if (d > AHEAD || d < -BEHIND) continue;
          const cost = d < 0 ? 1 - d : d;
          if (cost < bd && shown(s.el)) { bd = cost; best = { s, i }; }
        }
      }
      if (!best) break;
      busy++;
      (best.i < 0 ? openPage(best.s) : readTile(best.s, best.i)).catch(() => {}).finally(() => { busy--; pump(); status(); });
    }
    status();
  }

  // The picture as data, for pages whose image address can't be fetched again (blob:, canvas, one-time links).
  async function pixels(el) {
    const c = document.createElement('canvas'); c.width = el.naturalWidth || el.width; c.height = el.naturalHeight || el.height;
    c.getContext('2d').drawImage(el, 0, 0);
    return c.toDataURL('image/jpeg', 0.93); // throws when the site locks the picture
  }
  async function job(s, m) {
    const ask = data => send({ ...m, src: s.src, data, lang });
    const web = /^https?:/.test(s.src);
    if (web && !s.useData) { try { return await ask(); } catch (e) { if (m.t !== 'open' || !/image|fetch|decode|source/i.test(e.message)) throw e; s.useData = true; } }
    // Already handed over once? The reader keeps recent pictures, so try without resending.
    if (s.sent) { try { return await ask(); } catch (e) { if (!/need-data|image|fetch/i.test(e.message)) throw e; } }
    const r = await ask(await pixels(s.el)); s.sent = true; return r;
  }
  async function openPage(s) {
    s.opening = true;
    try { const r = await job(s, { t: 'open' }); s.w = r.w; s.h = r.h; s.tiles = r.tiles; }
    catch (e) { retry(s, e); }
    finally { s.opening = false; }
  }
  function retry(s, e) {
    if (/taint|insecure|SecurityError/i.test(e.name + e.message)) { s.failed = true; problem = 'This site locks its images, so some pages can’t be read.'; return; }
    if (++s.tries > 3) { s.failed = true; problem = 'Couldn’t read a page: ' + e.message; } else s.wait = Date.now() + 1500 * s.tries;
  }

  // Long strips are often cut into many images, right through speech bubbles. Find the piece above/below.
  function neighbour(el, dir) {
    const r = el.getBoundingClientRect();
    for (const o of document.images) {
      if (o === el || !/^https?:/.test(o.currentSrc || o.src)) continue;
      const q = o.getBoundingClientRect();
      if (Math.abs(q.width - r.width) < 3 && Math.abs(q.left - r.left) < 3 && q.height > 20 && Math.abs(dir > 0 ? q.top - r.bottom : q.bottom - r.top) < 3) return o;
    }
    return null;
  }
  const neighbourSrc = (el, dir) => { const o = neighbour(el, dir); return o ? o.currentSrc || o.src : undefined; };

  async function readTile(s, i) {
    s.done[i] = 'busy'; s.running = (s.running || 0) + 1;
    const forLang = lang;
    try {
      const first = i === 0, last = i === s.tiles.length - 1;
      const prev = first ? neighbourSrc(s.el, -1) : undefined, next = last ? neighbourSrc(s.el, 1) : undefined;
      const r = await job(s, { t: 'tile', i, prev, next });
      const blocks = r.blocks.filter(b => !double(s, b));
      const items = blocks.filter(b => b.trust !== 'ask');
      let out = [];
      if (items.length) {
        try { out = (await send({ t: 'translate', items: items.map(b => ({ text: b.text, lang: b.lang })) })).out; problem = ''; }
        catch (e) { netDownUntil = Date.now() + 8000; problem = 'The translation service isn\u2019t answering. Trying again shortly.'; throw Object.assign(e, { net: true }); }
      }
      if (s.gone || forLang !== lang) { s.done[i] = null; return; }
      const fresh = blocks.filter(b => !double(s, b));
      items.forEach((b, k) => {
        const t = out[k];
        b.en = t && t.text ? t.text : '';
        if (t && (t.lang === 'en' || same(t.text, b.text))) b.skip = true; // already English
      });
      s.blocks.push(...fresh);
      const todo = fresh.filter(b => !b.skip);
      const span = [s.tiles[i][0] / s.h, s.tiles[i][1] / s.h], clear = todo.filter(b => b.trust !== 'ask'), hard = todo.filter(b => b.crop);
      // Words first; looking at pictures is slower, so it follows as a job of its own.
      if (clear.length) s.ai.push({ span, blocks: clear, usual: r.usual, tries: 0, look: false });
      if (hard.length) s.ai.push({ span, blocks: hard, usual: r.usual, tries: 0, look: true });
      s.done[i] = 'ok'; s.width = 0; // redraw
    } catch (e) { s.done[i] = null; if (!e.net) retry(s, e); }
    finally { s.running--; }
  }
  // Neighbouring tiles both report a bubble on their seam. Keep the first, unless the new one was read more fully.
  function double(s, b) {
    const R = s.el.getBoundingClientRect(), at = (r, q) => [r.left + q.x * r.width, r.top + q.y * r.height, r.left + (q.x + q.w) * r.width, r.top + (q.y + q.h) * r.height];
    const n = at(R, b);
    for (const o of pages.values()) {
      if (!o.blocks.length) continue;
      const r = o.el.getBoundingClientRect();
      if (r.bottom < R.top - 5 || r.top > R.bottom + 5) continue;
      for (const q of o.blocks) {
        if (q === b) continue;
        const m = at(r, q), w = Math.min(n[2], m[2]) - Math.max(n[0], m[0]), h = Math.min(n[3], m[3]) - Math.max(n[1], m[1]);
        if (w > 0 && h > 0 && w * h > 0.4 * Math.min((n[2] - n[0]) * (n[3] - n[1]), (m[2] - m[0]) * (m[3] - m[1]))) {
          if (b.text.length <= q.text.length * 1.2) return true;
          o.blocks.splice(o.blocks.indexOf(q), 1); q.gone = true; o.width = 0;
          return false;
        }
      }
    }
    return false;
  }

  // Second pass: the AI on this computer sees the whole conversation, and looks at lettering that was hard to read.
  function pumpAI() {
    if (!on || !ai || aiBusy || document.hidden || Date.now() < aiUntil) return;
    let best = null, bd = Infinity;
    for (const s of pages.values()) for (const j of s.ai) {
      const d = near(s.el, j.span), cost = (d < 0 ? 1 - d : d) + (j.look ? 0.6 : 0);
      if (d <= AHEAD && d >= -BEHIND && cost < bd) { bd = cost; best = { s, j }; }
    }
    if (!best) return;
    const { s, j } = best;
    s.ai.splice(s.ai.indexOf(j), 1);
    aiBusy = true;
    send({ to: 'ai', usual: j.usual, items: j.blocks.slice(0, j.look ? 8 : 99).map(b => ({ text: b.text, trust: b.trust, crop: j.look ? b.crop : null })) }).then(r => {
      if (r.off) { aiUntil = Date.now() + 60000; s.ai.push(j); return; }
      j.blocks.forEach((b, k) => { const t = r.out[k]; if (j.look) b.crop = null; if (t) { b.en = t.en; b.text = t.text; b.ai = true; } });
      s.width = 0;
    }).catch(() => { aiUntil = Date.now() + 5000; if (++j.tries < 3) s.ai.push(j); }).finally(() => { aiBusy = false; pumpAI(); });
  }
  const bare = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const same = (a, b) => bare(a) === bare(b);

  // ---------- draw ----------
  function draw(s, w, h) {
    if (!s.box) { s.box = document.createElement('div'); s.box.className = 'page'; layer.root.append(s.box); }
    s.box.textContent = '';
    for (const b of s.blocks) {
      if (b.skip || !b.en) continue;
      const d = document.createElement('div'), t = document.createElement('span');
      d.className = b.flat ? 'b' : 'b art'; t.textContent = b.en; d.title = b.text; d.append(t);
      const light = (b.bg[0] * 299 + b.bg[1] * 587 + b.bg[2] * 114) / 1000 > 140;
      d.style.background = `rgb(${b.bg.join()})`; d.style.color = light ? '#111' : '#fff';
      let bw = b.w * w, bh = b.h * h, bx = b.x * w, by = b.y * h;
      const least = Math.min(w * 0.5, Math.max(64, Math.sqrt(b.en.length) * 13)); // tall thin columns need width for English
      if (bw < least) { bx -= (least - bw) / 2; bw = least; }
      bx = Math.max(0, Math.min(w - bw, bx));
      d.style.left = bx + 'px'; d.style.width = bw + 'px'; d.style.top = by + 'px'; d.style.height = bh + 'px';
      s.box.append(d);
      // Largest lettering that fits, close to the size of the original.
      let lo = 9, hi = Math.max(12, Math.min(34, b.size * w * 1.05));
      const fits = z => { d.style.fontSize = z + 'px'; return t.scrollHeight <= Math.ceil(bh) && t.scrollWidth <= Math.ceil(bw); };
      t.style.width = 'min-content'; t.style.maxWidth = 'none';
      const wide = z => { d.style.fontSize = z + 'px'; return t.offsetWidth <= bw - 4; }; // longest word must fit unbroken
      const ok = z => { t.style.width = 'min-content'; const a = wide(z); t.style.width = 'auto'; t.style.maxWidth = '100%'; return a && fits(z); };
      if (!ok(hi)) { for (let n = 0; n < 7; n++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } hi = lo; }
      t.style.width = 'auto'; t.style.maxWidth = '100%';
      d.style.fontSize = hi + 'px';
      if (t.scrollHeight > Math.ceil(bh)) { const need = t.scrollHeight + 4; d.style.top = by - (need - bh) / 2 + 'px'; d.style.height = need + 'px'; }
      if (t.scrollWidth > bw + 1) t.style.overflowWrap = 'anywhere';
    }
  }
  function frame() {
    raf = 0;
    if (!on) return;
    mount();
    const o = layer.host.getBoundingClientRect();
    for (const s of pages.values()) {
      if (!s.blocks.length) continue;
      const r = s.el.getBoundingClientRect();
      const off = r.width < 20 || r.bottom < -innerHeight || r.top > 2 * innerHeight || r.right < 2 || r.left > innerWidth - 2 || !shown(s.el);
      if (off) { if (s.box) s.box.style.display = 'none'; continue; }
      const p = pictureRect(s.el);
      if (s.box) s.box.style.display = '';
      if (!s.box || Math.abs(p.w - s.width) > 1) { draw(s, p.w, p.h); s.width = p.w; }
      const at = `translate(${Math.round((p.x - o.left) * 10) / 10}px,${Math.round((p.y - o.top) * 10) / 10}px)`;
      if (s.at !== at) s.box.style.transform = s.at = at;
    }
    raf = requestAnimationFrame(frame);
  }
  function status() {
    if (!pill) return;
    let text = problem;
    if (!text) for (const s of pages.values()) {
      if (s.failed || near(s.el) !== 0 || !shown(s.el)) continue;
      if (!s.tiles || s.tiles.some((t, i) => s.done[i] !== 'ok' && near(s.el, [t[0] / s.h, t[1] / s.h]) === 0)) { text = 'Translating…'; break; }
    }
    if (text) pill.textContent = text;
    pill.classList.toggle('show', !!text);
  }

  // ---------- on / off ----------
  const tick = () => { if (!alive()) return stop(); scan(); pump(); pumpAI(); };
  let queued = 0;
  const onScroll = () => { if (!queued) queued = setTimeout(() => { queued = 0; pump(); }, 80); };
  function apply(state) {
    if (state.lang !== lang) { lang = state.lang; for (const [el, s] of [...pages]) drop(el, s); }
    ai = state.ai !== false;
    if (state.on === on) return;
    on = state.on;
    if (on) {
      if (!layer) makeLayer();
      mount();
      problem = '';
      for (const s of pages.values()) { s.failed = false; s.tries = 0; }
      addEventListener('scroll', onScroll, { passive: true, capture: true });
      timer = setInterval(tick, 350); tick(); raf = requestAnimationFrame(frame);
    } else off();
  }
  function off() {
    on = false; clearInterval(timer); cancelAnimationFrame(raf); removeEventListener('scroll', onScroll, { capture: true });
    if (layer) layer.host.remove();
  }
  function stop() { off(); if (layer) layer.host.remove(); pages.clear(); }
  chrome.runtime.onMessage.addListener((m, _s, reply) => { if (m.t === 'state') { apply(m.state); reply(true); } });
  window.__panelingo = { alive, stop };
  send({ t: 'hello' }).then(apply, () => {});
})();
