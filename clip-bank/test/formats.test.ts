import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ff, idle, makeVideo, open, probeRaw, tmp } from './helpers';

test('horizontal, rotated and non-H.264 footage; corrupt files fail cleanly', async () => {
  const d = tmp(), { e, h } = open(path.join(d, 'L')); h['settings.set']({ min_free_gb: 0, ocr: false, max_jobs: 4 });
  const wide = path.join(d, 'wide.mov'), rot = path.join(d, 'rot.mp4'), hevc = path.join(d, 'clip.mkv'), bad = path.join(d, 'bad.mp4');
  makeVideo(wide, '1280x720', 'TARGET', ['-metadata:s:v', 'title=x']); ff('-display_rotation', '90', '-i', wide, '-c', 'copy', '-t', '4', rot); ff('-i', wide, '-t', '3', '-c:v', 'mpeg4', '-c:a', 'copy', hevc); fs.writeFileSync(bad, 'not a video');
  h['import.files']({ paths: [d], meta: { permission: 'owned' } }); await idle(e);
  const j = h['jobs.list'](); assert.equal(j.counts.failed, 1); assert.match(j.jobs.find((x) => x.status === 'failed')!.error!, /not a readable video/);
  const v = Object.fromEntries(h['videos.list']().map((x) => [x.original_filename, x])); assert.deepEqual([v['rot.mp4'].width, v['rot.mp4'].height], [720, 1280]); assert.ok(v['clip.mkv'].proxy_path, 'preview copy for a format Chromium cannot play'); assert.equal(v['wide.mov'].proxy_path, null);
  const c = h['clips.list']({ video_id: v['wide.mov'].id }).clips[1]; h['clips.status']({ ids: [c.id], status: 'approved' }); h['exports.create']({ name: 'w', items: [{ clip_id: c.id }], options: { framing: 'crop', height: 1920, mute: false } }); await idle(e);
  const x = h['exports.list']()[0], f = fs.readdirSync(e.lib.abs(x.folder)).find((n) => n.endsWith('.mp4'))!, s = probeRaw(e.lib.abs(x.folder + '/' + f)).streams[0]; assert.deepEqual([s.width, s.height, s.sample_aspect_ratio], [1080, 1920, '1:1']);
  await e.stop(); fs.rmSync(d, { recursive: true, force: true });
});
