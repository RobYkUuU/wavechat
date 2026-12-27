import assert from 'node:assert/strict';
import test from 'node:test';
import { linksFromCsv, toCsv } from '../src/engine/csv';
import { duplicateGroups } from '../src/engine/frames';
import { detectScenes, propose, type Scan } from '../src/engine/scan';
import { matchBrand, matchBrandOcr } from '../src/engine/tagging';
import { parseUrl } from '../src/engine/urls';
import { DEFAULT_BRANDS, buildQueries } from '../src/shared/defaults';

test('links are recognised and tracking parameters ignored', () => {
  const id = (u: string) => { const p = parseUrl(u); return p && `${p.platform}:${p.external_id}`; };
  assert.equal(id('https://www.tiktok.com/@jane.doe/video/7301234567890123456?is_from_webapp=1'), 'tiktok:7301234567890123456');
  assert.equal(id('https://youtube.com/shorts/abcdefghijk?feature=share'), 'youtube_shorts:abcdefghijk'); assert.equal(id('https://youtu.be/abcdefghijk?t=4'), 'youtube:abcdefghijk'); assert.equal(id('https://m.youtube.com/watch?app=x&v=abcdefghijk'), 'youtube:abcdefghijk');
  assert.equal(id('https://www.instagram.com/jane/reel/C0de_-1/?igsh=1'), 'instagram:C0de_-1'); assert.equal(id('https://www.facebook.com/reel/123456'), 'facebook:123456'); assert.equal(id('https://twitter.com/a/status/99?s=20'), 'x:99'); assert.equal(id('https://www.pinterest.co.uk/pin/some-title--555/'), 'pinterest:555');
  assert.equal(id('https://cdn.example.com/a.mp4#t=3'), 'direct:https://cdn.example.com/a.mp4'); assert.equal(id('file:///etc/passwd'), null); assert.equal(id('https://www.youtube.com/@channel'), null); assert.equal(id('nonsense'), null);
});
test('CSV import and export', () => {
  assert.deepEqual(linksFromCsv('\uFEFFTitle;Link;Permission\r\n"A; b";https://x.com/a/status/1;owned\r\n').map((r) => [r.url, r.title, r.permission]), [['https://x.com/a/status/1', 'A; b', 'owned']]);
  assert.equal(linksFromCsv('https://a.com/1.mp4\nhttps://a.com/2.mp4').length, 2); assert.match(toCsv([['=HYPERLINK("x")', -3]]), /"'=HYPERLINK\(""x""\)","-3"/);
});
test('brand matching', () => {
  const b = DEFAULT_BRANDS.map((x, id) => ({ ...x, id })); const m = (t: string) => matchBrand(t, b)?.name;
  assert.equal(m('Sams Club haul for target weight'), "Sam's Club"); assert.equal(m('SAM’S CLUB run'), "Sam's Club"); assert.equal(m('targeted ads'), undefined); assert.equal(matchBrandOcr('open WALMARI 24h', b)?.name, 'Walmart');
  assert.deepEqual(buildQueries("Sam's Club", [{ name: 'Checkout' }]), ["Sam's Club checkout vlog"]);
});
test('scene detector: cuts found, whip pans ignored', () => {
  const diff = Array(300).fill(2); diff[90] = 60; for (let i = 150; i < 170; i++) diff[i] = 30; diff[240] = 40;
  const s: Scan = { fps: 30, frames: 300, diff, luma: Array(300).fill(120), motion: [] }; assert.deepEqual(detectScenes(s, 10).map((x) => x.start), [0, 3, 8]);
});
test('long takes: divided at calm moments, extended while action continues', () => {
  const diff = Array(600).fill(8); for (let i = 160; i < 166; i++) diff[i] = 0.2; const s: Scan = { fps: 30, frames: 600, diff, luma: Array(600).fill(120), motion: [] };
  const p = propose(s, [{ start: 0, end: 20 }], [3], 99); assert.ok(Math.abs(p[0].end - 5.4) < 0.2, 'first clip runs to the pause at 5.4s: ' + JSON.stringify(p[0])); assert.ok(p.every((x) => x.end - x.start <= 6.1));
});
test('near-duplicate grouping', () => {
  const a = 'a5c3f00f5a3c96e1'.repeat(3), b = 'a5c3f00f5a3c96e0'.repeat(3), c = '5a3c0ff0a5c3691e'.repeat(3), z = '0'.repeat(48);
  const g = duplicateGroups([a, b, c, z, z].map((phash, id) => ({ id, phash, duration: 1 }))); assert.deepEqual([...g.keys()], [0, 1]);
});
