import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { idle, makeVideo, open, tmp } from './helpers';

test('platform APIs: request shape, parsing, errors, manual attach', async () => {
  const d = tmp(), f = path.join(d, 'saved [abcdefghijk].mp4'); makeVideo(f, '360x640'); const real = globalThis.fetch, seen: string[] = [];
  const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (u: any, o: any) => {
    const url = String(u); seen.push(url);
    if (url.includes('youtube/v3/search')) return j({ items: [{ id: { videoId: 'abcdefghijk' } }, { id: { videoId: 'longlonglon' } }] });
    if (url.includes('youtube/v3/videos')) return j({ items: [{ id: 'abcdefghijk', snippet: { title: 'Walmart grocery haul', channelTitle: 'Jane', thumbnails: { medium: { url: 'https://i.ytimg.com/x.jpg' } } }, contentDetails: { duration: 'PT45S' }, status: { license: 'youtube' } }, { id: 'longlonglon', snippet: { title: 'x' }, contentDetails: { duration: 'PT1H2M3S' }, status: {} }] });
    if (url.includes('api.x.com')) return o.headers.Authorization === 'Bearer good' ? j({ data: [{ id: '5', text: 'costco run', author_id: 'u', attachments: { media_keys: ['m'] } }], includes: { users: [{ id: 'u', username: 'joe' }], media: [{ media_key: 'm', type: 'video', duration_ms: 9000, width: 720, height: 1280, variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' }, { content_type: 'video/mp4', bit_rate: 1, url: 'https://video.twimg.com/lo.mp4' }, { content_type: 'video/mp4', bit_rate: 9, url: 'https://video.twimg.com/hi.mp4' }] }] } }) : j({ title: 'Unauthorized' }, 401);
    if (url.includes('api.pexels.com')) return j({ videos: [{ id: 7, url: 'https://www.pexels.com/video/woman-shopping-7/', width: 1080, height: 1920, duration: 8, image: 'https://images.pexels.com/7.jpg', user: { name: 'P' }, video_files: [{ file_type: 'video/mp4', width: 2160, height: 3840, link: 'uhd' }, { file_type: 'video/mp4', width: 1080, height: 1920, link: 'https://videos.pexels.com/7.mp4' }] }] });
    if (url.includes('oembed')) return j({ title: 'From oEmbed', author_name: 'Creator' });
    throw new Error('unexpected ' + url);
  }) as any;
  try {
    const { e, h } = open(path.join(d, 'L')); h['settings.set']({ min_free_gb: 0, ocr: false }); const walmart = h['brands.list']()[0].id;
    const q = { queries: ['walmart haul'], brand_id: walmart, vertical: true, licensed: false }, none = await h['discover.search']({ ...q, platforms: ['youtube_shorts', 'tiktok', 'x'] }); assert.deepEqual([none.results.length, seen.length], [0, 0], 'no credentials: no request, no results');
    e.creds = { youtube: { key: 'k' }, x: { token: 'bad' }, pexels: { key: 'p' } }; const r = await h['discover.search']({ ...q, platforms: ['youtube_shorts', 'x', 'pexels'] });
    assert.deepEqual(r.results.map((x) => x.platform).sort(), ['pexels', 'youtube_shorts']); assert.equal(r.results.find((x) => x.platform === 'pexels')!.download_url, 'https://videos.pexels.com/7.mp4'); assert.match(r.errors[0].message, /401.*credentials/i); assert.ok(seen.some((u) => u.includes('regionCode=US')));
    e.creds.x.token = 'good'; const x = (await h['discover.search']({ ...q, platforms: ['x'] })).results[0]; assert.equal(x.download_url, 'https://video.twimg.com/hi.mp4'); assert.equal(x.creator, '@joe');
    // a YouTube result is saved as a link and waits for its file; a saved file with the ID in its name finds it
    h['discover.import']({ hits: r.results.filter((k) => k.platform === 'youtube_shorts'), meta: { permission: 'permission', brand_id: walmart } }); await idle(e); assert.equal(h['videos.list']({ status: 'needs_file' }).length, 1);
    assert.equal(h['import.urls']({ text: 'https://www.youtube.com/watch?v=abcdefghijk', meta: { permission: 'owned' } })[0].outcome, 'duplicate');
    h['import.urls']({ text: 'https://www.tiktok.com/@a/video/7301234567890123456', meta: { permission: 'permission' } }); await idle(e); assert.equal(h['videos.list']()[0].title, 'From oEmbed');
    assert.equal(h['import.files']({ paths: [f], meta: { permission: 'unknown' } }).matched, 1); await idle(e); const v = h['videos.list']().find((k) => k.external_id === 'abcdefghijk')!; assert.equal(v.status, 'ready'); assert.equal(v.permission, 'permission'); assert.equal(v.title, 'Walmart grocery haul');
    await e.stop();
  } finally { globalThis.fetch = real; fs.rmSync(d, { recursive: true, force: true }); }
});
