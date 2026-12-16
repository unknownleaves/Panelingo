import test from 'node:test'; import assert from 'node:assert/strict';
import { mapToBoxes, groupLines, tilesFor, scriptOf, joinLines, judge, pageOrder, slantOf, isStamp, alike } from '../src/geometry.js';
const map = (w, h, rects) => { const p = new Float32Array(w * h); for (const [x, y, a, b] of rects) for (let Y = y; Y < y + b; Y++) for (let X = x; X < x + a; X++) p[Y * w + X] = 0.9; return p; };
test('columns bridged by furigana are split', () => assert.equal(mapToBoxes(map(100, 100, [[20, 10, 8, 70], [40, 10, 8, 60], [28, 30, 12, 12]]), 100, 100).length, 2));
test('one solid line stays whole', () => assert.equal(mapToBoxes(map(100, 60, [[10, 20, 70, 10]]), 100, 60).length, 1));
test('faint noise is ignored', () => assert.equal(mapToBoxes(new Float32Array(400).fill(0.2), 20, 20).length, 0));
test('vertical columns read right to left', () => { const g = groupLines([{ x: 10, y: 0, w: 20, h: 100 }, { x: 60, y: 0, w: 20, h: 90 }, { x: 35, y: 0, w: 20, h: 80 }]); assert.equal(g.length, 1); assert.deepEqual(g[0].lines.map(l => l.x), [60, 35, 10]); });
test('rows read top to bottom; distant bubbles stay apart', () => { const g = groupLines([{ x: 0, y: 40, w: 200, h: 30 }, { x: 10, y: 0, w: 180, h: 30 }, { x: 0, y: 300, w: 200, h: 30 }]); assert.equal(g.length, 2); assert.deepEqual(g[0].lines.map(l => l.y), [0, 40]); });
test('an outline between lines keeps bubbles apart', () => assert.equal(groupLines([{ x: 0, y: 0, w: 200, h: 30 }, { x: 0, y: 40, w: 200, h: 30 }], () => true).length, 2));
test('tiles cover a long strip with no gaps', () => { const t = tilesFor(800, 12001); assert.equal(t[0][0], 0); assert.equal(t.at(-1)[1], 12001); t.slice(1).forEach((x, i) => assert.equal(x[0], t[i][1])); assert.equal(tilesFor(1000, 1500).length, 1); });
test('scripts and joining', () => { assert.equal(scriptOf('手紙だ'), 'ja'); assert.equal(scriptOf('快跑'), 'han'); assert.equal(scriptOf('가자'), 'ko'); assert.equal(joinLines(['手', '紙'], 'han'), '手紙'); assert.equal(joinLines(['some-', 'thing', 'else'], 'auto'), 'something else'); });
test('one-word replies are kept; numbers and stray marks are not', () => {
  assert.equal(judge('왜?', 0.97, true), 'good'); assert.equal(judge('は?', 0.81, true), 'doubt'); assert.equal(judge('え?', 0.95, true), 'good');
  assert.equal(judge('127', 1, true), 'no'); assert.equal(judge('…', 0.95, true), 'no'); assert.equal(judge('O', 0.84, true), 'ask'); assert.equal(judge('이슨되', 0.4, false), 'ask');
});
test('slanted lines are measured along their slant', () => {
  const t = 0.2, on = (x, y) => { const u = (x - 100) * Math.cos(t) + (y - 50) * Math.sin(t), v = (y - 50) * Math.cos(t) - (x - 100) * Math.sin(t); return Math.abs(u) < 70 && Math.abs(v) < 8; };
  const r = slantOf(on, { x: 0, y: 0, w: 200, h: 100 }, 0); assert.ok(Math.abs(r.ang - t) < 0.02); assert.ok(Math.abs(r.cx - 100) < 2);
  assert.equal(slantOf((x, y) => x < 90 && y < 12, { x: 0, y: 0, w: 100, h: 20 }, 0), null);
});
test('page order is right to left for Japanese', () => {
  const b = [{ x: 0, y: 0, w: 10, h: 50 }, { x: 80, y: 5, w: 10, h: 50 }, { x: 40, y: 200, w: 10, h: 50 }];
  assert.deepEqual(pageOrder(b, true).map(q => q.x), [80, 0, 40]); assert.deepEqual(pageOrder(b, false).map(q => q.x), [0, 80, 40]);
});
test('a slanted two-line shout is one block, not two overlapping ones', () => {
  const C = Math.cos(-0.3), S = Math.sin(-0.3), mk = (u, v, len, thick) => { const cx = 300 + u * C - v * S, cy = 300 + u * S + v * C, w = len * C + thick * -S, h = len * -S + thick * C; return { x: cx - w / 2, y: cy - h / 2, w, h, lean: { ang: -0.3, cx, cy, len, thick } }; };
  const g = groupLines([mk(0, 70, 380, 80), mk(-60, -20, 180, 80)], () => true);
  assert.equal(g.length, 1); assert.deepEqual(g[0].lines.map(l => l.lean.len), [180, 380]); assert.ok(Math.abs(g[0].tilt.ang + 0.3) < 1e-6);
});
test('site stamps are dropped, dialogue is not', () => {
  for (const t of ['TOON 뉴엑스트', '뉴엑스툰', 'newxtoon5.com', 'Read Comic 18+ Online For Free', '(뉴엑스트', '액스트']) assert.ok(isStamp(t), t);
  for (const t of ['새로운 뉴스 봤어?', '엑스트라 역할이야', '가자', 'OK!']) assert.ok(!isStamp(t), t);
});
test('the same words match despite a misread letter; different lines do not', () => { assert.ok(alike('어떡해! 누가 들으면', '어떡헤멧! 누가 들으면')); assert.ok(!alike('물이', '흘러 넘쳐요!')); });
test('separate drawn sounds are not lumped together', () => { const z = (x, y) => ({ x, y, w: 250, h: 250, big: true }); assert.equal(groupLines([z(0, 0), z(100, 350)]).length, 2); assert.equal(groupLines([z(0, 0), z(200, 100)]).length, 1); });
