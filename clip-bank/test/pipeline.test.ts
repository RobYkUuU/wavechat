import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { idle, makeVideo, open, probeRaw, tmp } from './helpers';

const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('local import → scenes → clips → approve → organise → export', async () => {
  const d = tmp(), src = path.join(d, 'store visit 01.mp4'); makeVideo(src); const before = sha(src);
  const root = path.join(d, 'Clip_Bank'); let { e, h } = open(root);
  h['settings.set']({ min_free_gb: 0, max_clips: 20 });
  assert.equal(h['import.files']({ paths: [src], meta: { permission: 'unknown' } }).count, 1); await idle(e);
  assert.deepEqual(e.db.all("SELECT label,error FROM jobs WHERE status!='done'"), []);

  const v = h['videos.list']()[0]; assert.equal(v.status, 'ready'); assert.equal(v.width, 720);
  const { scenes } = h['videos.get']({ id: v.id });
  assert.equal(scenes.length, 3, 'three shots'); assert.ok(Math.abs(scenes[1].start - 2) < 0.05 && Math.abs(scenes[2].start - 5) < 0.05, JSON.stringify(scenes));
  assert.equal(sha(src), before, 'source file untouched'); assert.equal(sha(e.lib.abs(v.path!)), before, 'original stored bit for bit');
  assert.match(v.path!, /^Originals\/Walmart\//, 'brand read from the sign files the original');

  const { clips } = h['clips.list']({ video_id: v.id }); assert.ok(clips.length >= 4, `${clips.length} clips`);
  for (const c of clips) assert.ok(!scenes.slice(1).some((s) => s.start > c.start + 0.05 && s.start < c.end - 0.05), `clip ${c.start}-${c.end} crosses a cut`);
  const sign = clips.find((c) => c.start > 1.9 && c.start < 2.1)!; assert.match(sign.ocr_text ?? '', /WALMART/i); assert.ok(sign.categories.some((c) => c.name === 'Checkout')); assert.equal(sign.orientation, 'Vertical');

  // nothing leaves the library until rights are confirmed
  h['clips.status']({ ids: clips.map((c) => c.id), status: 'approved' }); await idle(e);
  const opt = { framing: 'original', height: 1920, mute: false } as const;
  assert.throws(() => h['exports.create']({ name: 'x', items: [{ clip_id: sign.id }], options: opt }), /usage rights/);
  h['clips.permission']({ ids: [sign.id], permission: 'owned', note: 'shot by me' });

  const cut = h['clips.get']({ id: sign.id }); assert.equal(cut.cut_state, 'ready'); assert.match(cut.path!, /^Clips\/Walmart\/Checkout\//);
  const p = probeRaw(e.lib.abs(cut.path!)), vs = p.streams.find((s: any) => s.codec_type === 'video');
  assert.ok(Math.abs(Number(vs.nb_read_frames) - cut.duration * 30) <= 1.5, `${vs.nb_read_frames} frames for ${cut.duration}s`); assert.equal(vs.width, 720); assert.ok(p.streams.some((s: any) => s.codec_type === 'audio'));

  // many categories, one file; a new primary category moves that one file
  const cats = h['categories.list'](), haul = cats.find((c) => c.name === 'Bulk shopping hauls')!;
  h['clips.update']({ ids: [sign.id], add_category: haul.id, primary_category_id: haul.id, add_tags: ['US', 'holiday'] });
  const moved = h['clips.get']({ id: sign.id }); assert.match(moved.path!, /^Clips\/Walmart\/Hauls\//); assert.ok(fs.existsSync(e.lib.abs(moved.path!)) && !fs.existsSync(e.lib.abs(cut.path!))); assert.ok(moved.categories.length >= 2);
  assert.equal(h['clips.list']({ q: 'holiday haul' }).total, 1); assert.equal(h['clips.list']({ brand_id: moved.brand_id!, category_id: haul.id, duration: '2.5-3.5', permission: 'owned', orientation: 'Vertical' }).total, 1);

  for (const framing of ['original', 'crop', 'blur', 'bars'] as const) h['exports.create']({ name: 'Camp ' + framing, items: [{ clip_id: sign.id, label: 'Checkout' }, { clip_id: clips[0].id }], options: { framing, height: 1280, mute: framing === 'bars' } });
  await idle(e);
  for (const x of h['exports.list']()) {
    assert.equal(x.status, 'done', x.error ?? ''); const f = fs.readdirSync(e.lib.abs(x.folder)); assert.equal(f.filter((n) => n.endsWith('.mp4')).length, 2); assert.ok(f.includes('sources.csv') && f.some((n) => n.startsWith('01_Checkout')));
    const s = probeRaw(e.lib.abs(x.folder + '/' + f.find((n) => n.startsWith('01'))!)).streams; assert.deepEqual([s[0].width, s[0].height], [720, 1280]); assert.equal(s.some((k: any) => k.codec_type === 'audio'), x.options.framing !== 'bars');
  }

  // trimming an approved clip re-cuts it; un-approving removes only the cut
  h['clips.trim']({ id: sign.id, start: 2.5, end: 4 }); await idle(e); assert.ok(Math.abs(Number(probeRaw(e.lib.abs(h['clips.get']({ id: sign.id }).path!)).format.duration) - 1.5) < 0.08);
  // re-analysis keeps decisions
  h['videos.reanalyze']({ id: v.id, durations: [1] }); await idle(e); assert.equal(h['clips.get']({ id: sign.id }).status, 'approved'); assert.ok(h['clips.get']({ id: sign.id }).tags.some((t) => t.name === 'holiday' && t.source === 'manual'));

  // exact duplicate
  const copy = path.join(d, 'renamed copy.mp4'); fs.copyFileSync(src, copy); h['import.files']({ paths: [copy], meta: { permission: 'owned' } }); await idle(e);
  assert.equal(h['jobs.list']().counts.duplicate, 1); assert.equal(h['videos.list']().length, 1);

  // campaign suggestions come from the library
  const col = h['collections.create']({ name: "Walmart $750", market: 'USA', format: 'TikTok', angle: 'Christmas hosting bulk haul', brand_id: null }), got = h['collections.get']({ id: col });
  assert.deepEqual(got.slots!.map((s) => s.label), ['Store entrance', 'Shopping cart', 'Bulk groceries', 'Holiday food', 'Product close-ups', 'Checkout']); assert.ok(got.slots!.some((s) => s.clip_id === sign.id)); assert.equal(got.brand_id, moved.brand_id);

  // survives a restart, including on another path (new drive letter)
  await e.stop(); const root2 = path.join(d, 'Moved'); fs.renameSync(root, root2); ({ e, h } = open(root2));
  const again = h['clips.get']({ id: sign.id }); assert.ok(fs.existsSync(e.lib.abs(again.path!)));
  h['videos.remove']({ id: v.id }); assert.equal(h['clips.list']({}).total, 0); assert.ok(!fs.existsSync(e.lib.abs(v.path!)));
  await e.stop(); fs.rmSync(d, { recursive: true, force: true });
});
