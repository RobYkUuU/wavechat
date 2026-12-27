import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { idle, makeVideo, open, tmp } from './helpers';

test('direct downloads: real progress, rejects web pages, retry works', async () => {
  const d = tmp(), f = path.join(d, 'v.mp4'); makeVideo(f, '360x640'); let fail = true;
  const srv = http.createServer((q, r) => {
    if (q.url === '/page') { r.setHeader('content-type', 'text/html'); return r.end('<html>'); }
    if (q.url === '/flaky.mp4' && fail) { fail = false; r.statusCode = 503; return r.end(); }
    if (q.url === '/cut.mp4') { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '9000000' }); r.write(Buffer.alloc(1000)); return setTimeout(() => r.destroy(), 50); }
    r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(fs.statSync(f).size) }); fs.createReadStream(f).pipe(r);
  }).listen(0, '127.0.0.1'); await new Promise((k) => srv.once('listening', k)); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const { e, h } = open(path.join(d, 'L')); h['settings.set']({ min_free_gb: 0, ocr: false }); const own = { permission: 'owned' } as const;
  assert.equal(h['import.urls']({ text: base + '/flaky.mp4', meta: { permission: 'unknown' } })[0].outcome, 'needs_rights');
  assert.deepEqual(h['import.urls']({ text: `${base}/flaky.mp4 ${base}/page\n${base}/cut.mp4 junk`, meta: own }).map((r) => r.outcome), ['queued', 'queued', 'queued', 'invalid']); await idle(e);
  const err = Object.fromEntries(h['jobs.list']().jobs.filter((j) => j.status === 'failed').map((j) => [new URL(j.label).pathname, j.error!])); assert.match(err['/flaky.mp4'], /503/); assert.match(err['/page'], /web page/); assert.ok(err['/cut.mp4']);
  h['jobs.retry']({}); await idle(e); const ok = h['videos.list']({ status: 'file' }); assert.equal(ok.length, 1); assert.equal(ok[0].status, 'ready'); assert.equal(ok[0].source_url, base + '/flaky.mp4');
  assert.equal(h['import.urls']({ text: base + '/flaky.mp4', meta: own })[0].outcome, 'duplicate'); assert.equal(h['import.urls']({ text: base + '/other.mp4', meta: own })[0].outcome, 'queued'); await idle(e);
  assert.equal(h['jobs.list']().counts.duplicate, 1, 'same bytes from another URL'); assert.ok(!h['videos.list']().some((v) => v.source_url?.endsWith('other.mp4')));
  assert.deepEqual(fs.readdirSync(e.lib.abs('Originals/.incoming')), []); await e.stop(); srv.close(); fs.rmSync(d, { recursive: true, force: true });
});
