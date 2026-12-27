import { Check, Download, FolderOpen, Heart, RefreshCw, Scissors, Square, CheckSquare, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Clip, ExportOptions, Framing, Permission, Quality } from '../shared/types';
import { PERMISSION_LABEL, PLATFORM_LABEL } from '../shared/types';
import { call, fmtDate, fmtDur, sh } from './api';
import { Btn, Err, Field, Modal, PermBadge, Toggle, useApp } from './ui';

/** Plays only the clip's range. Approved clips use their own file; pending ones play that stretch of the original. */
export function ClipVideo({ clip, controls, muted, className }: { clip: Clip; controls?: boolean; muted?: boolean; className?: string }) {
  const own = clip.cut_state === 'ready' && !!clip.path, ref = useRef<HTMLVideoElement>(null), a = own ? 0 : clip.start, b = own ? Infinity : clip.end;
  return <video ref={ref} className={className} src={own ? `media://clip/${clip.id}?v=${encodeURIComponent(clip.path!)}` : `media://video/${clip.video_id}`} controls={controls} muted={muted} autoPlay loop={own} playsInline preload="auto"
    onLoadedMetadata={(e) => { if (!own) e.currentTarget.currentTime = a; }} onTimeUpdate={(e) => { const v = e.currentTarget; if (v.currentTime >= b || v.currentTime < a - 0.3) v.currentTime = a; }} />;
}
export function ClipCard({ clip, selected, onSelect, onOpen, brand, anySelected }: { clip: Clip; selected: boolean; onSelect: (shift: boolean) => void; onOpen: () => void; brand?: string; anySelected: boolean }) {
  const [hover, setHover] = useState(false), t = useRef<any>(null), { act } = useApp();
  useEffect(() => () => clearTimeout(t.current), []);
  return <article className={`clip ${selected ? 'sel' : ''} ${anySelected ? 'picking' : ''}`} onMouseEnter={() => { t.current = setTimeout(() => setHover(true), 180); }} onMouseLeave={() => { clearTimeout(t.current); setHover(false); }}>
    <button className="thumb" onClick={(e) => (anySelected || e.shiftKey || e.ctrlKey ? onSelect(e.shiftKey) : onOpen())} aria-label={`Open clip ${clip.id}`}>
      {clip.thumb ? <img src={`media://thumb/${clip.id}?v=${clip.start}-${clip.end}`} alt="" loading="lazy" /> : <span className="nothumb">Tagging…</span>}
      {hover && <ClipVideo clip={clip} muted />}<span className="len">{fmtDur(clip.duration)}</span>
    </button>
    <button className="pick" aria-label="Select" aria-pressed={selected} onClick={(e) => onSelect(e.shiftKey)}>{selected ? <CheckSquare size={17} /> : <Square size={17} />}</button>
    <button className={`fav ${clip.favorite ? 'on' : ''}`} aria-label="Favorite" aria-pressed={!!clip.favorite} onClick={() => act(() => call('clips.update', { ids: [clip.id], favorite: !clip.favorite }))}><Heart size={16} fill={clip.favorite ? 'currentColor' : 'none'} /></button>
    <div className="meta"><b>{brand ?? 'No brand'}</b><span className={`q ${clip.quality}`}>{clip.quality}</span>
      <p>{clip.categories.map((c) => c.name).join(', ') || 'Uncategorized'}</p>
      <p className="dim">{PLATFORM_LABEL[clip.platform]}{clip.creator ? ' · ' + clip.creator : ''}</p>
      {(clip.status !== 'approved' || clip.permission === 'unknown' || clip.cut_state === 'failed' || clip.cut_state === 'queued') && <p className="flags">{clip.status !== 'approved' && <span className={`st ${clip.status}`}>{clip.status === 'pending' ? 'Pending review' : 'Rejected'}</span>}{clip.cut_state === 'queued' && <span className="st pending">Cutting…</span>}{clip.cut_state === 'failed' && <span className="st rejected">Cut failed</span>}{clip.permission === 'unknown' && <span className="perm warn">Rights not confirmed</span>}</p>}
    </div>
  </article>;
}
/** Every generated value can be corrected here. */
export function ClipDetails({ clip }: { clip: Clip }) {
  const { brands, categories, act } = useApp(), [tag, setTag] = useState(''), [notes, setNotes] = useState(clip.notes ?? ''), [proof, setProof] = useState(clip.permission_note ?? '');
  useEffect(() => { setNotes(clip.notes ?? ''); setProof(clip.permission_note ?? ''); }, [clip.id, clip.permission_note]);
  const up = (p: Omit<Parameters<typeof call<'clips.update'>>[1] & object, 'ids'>) => act(() => call('clips.update', { ids: [clip.id], ...p }));
  const free = categories.filter((c) => !clip.categories.some((k) => k.id === c.id));
  return <div className="stack details">
    <div className="cols two">
      <Field label="Brand"><select value={clip.brand_id ?? ''} onChange={(e) => up({ brand_id: Number(e.target.value) || null })}><option value="">No brand</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Field label="Quality" hint={clip.quality_notes ?? undefined}><select value={clip.quality} onChange={(e) => up({ quality: e.target.value as Quality })}>{['Good', 'Fair', 'Poor'].map((q) => <option key={q}>{q}</option>)}</select></Field>
    </div>
    <div className="field"><span>Categories <em>click one to file the clip there</em></span><div className="chips">
      {clip.categories.map((c) => <span key={c.id} className={`chip on ${clip.primary_category_id === c.id ? 'main' : ''}`}><button onClick={() => up({ primary_category_id: c.id })} title="Use as folder">{c.name}</button><button aria-label={`Remove ${c.name}`} onClick={() => up({ category_ids: clip.categories.filter((k) => k.id !== c.id).map((k) => k.id) })}><X size={12} /></button></span>)}
      <select className="mini" value="" aria-label="Add category" onChange={(e) => e.target.value && up({ add_category: Number(e.target.value) })}><option value="">Add…</option>{free.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div></div>
    <div className="field"><span>Tags</span><div className="chips">
      {clip.tags.map((t) => <span key={t.name} className={`chip tag ${t.source}`} title={{ manual: 'Added by you', import: 'From import', text: 'From title or caption', ocr: 'Read in the picture', vision: `Seen by the vision model${t.confidence ? ` (${Math.round(t.confidence * 100)}%)` : ''}`, signal: 'Measured from the footage' }[t.source]}>{t.name}<button aria-label={`Remove ${t.name}`} onClick={() => up({ remove_tag: t.name })}><X size={12} /></button></span>)}
      <form onSubmit={(e) => { e.preventDefault(); if (tag.trim()) void up({ add_tags: tag.split(',') }).then(() => setTag('')); }}><input className="mini" placeholder="Add tag, Enter" aria-label="Add tag" value={tag} onChange={(e) => setTag(e.target.value)} /></form></div></div>
    <div className="cols two">
      <Field label="Usage rights" hint="Applies to every clip from this video"><select value={clip.permission} onChange={(e) => act(() => call('clips.permission', { ids: [clip.id], permission: e.target.value as Permission }))}>{(Object.keys(PERMISSION_LABEL) as Permission[]).map((k) => <option key={k} value={k}>{PERMISSION_LABEL[k]}</option>)}</select></Field>
      <Field label="Proof or license note"><input value={proof} onChange={(e) => setProof(e.target.value)} onBlur={() => proof !== (clip.permission_note ?? '') && act(() => call('clips.permission', { ids: [clip.id], permission: clip.permission, note: proof }))} /></Field>
    </div>
    <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (clip.notes ?? '') && up({ notes })} /></Field>
    <dl className="facts">
      <dt>Source</dt><dd>{PLATFORM_LABEL[clip.platform]}{clip.source_url && <> · <a href="#" onClick={(e) => { e.preventDefault(); void act(() => sh('openExternal', { url: clip.source_url })); }}>open original link</a></>}</dd>
      <dt>Creator</dt><dd>{clip.creator ?? 'Not provided'}</dd><dt>File</dt><dd>{clip.original_filename}</dd>
      <dt>Position</dt><dd>{clip.start.toFixed(2)}s to {clip.end.toFixed(2)}s ({fmtDur(clip.duration)}), {clip.orientation.toLowerCase()}</dd><dt>Imported</dt><dd>{fmtDate(clip.imported_at)}</dd>
      {clip.ocr_text && <><dt>On-screen text</dt><dd>{clip.ocr_text}</dd></>}{clip.path && <><dt>Saved in</dt><dd>{clip.path}</dd></>}
    </dl>
  </div>;
}
export function ClipModal({ clip, onClose, onExport }: { clip: Clip; onClose: () => void; onExport: (c: Clip[]) => void }) {
  const { act, go } = useApp();
  return <Modal wide title={clip.title ?? `Clip ${clip.id}`} onClose={onClose} foot={<>
    <Btn icon={<Scissors size={15} />} onClick={() => go('editor', { video: clip.video_id, clip: clip.id })}>Open in Scene Editor</Btn>
    {clip.path && <Btn icon={<FolderOpen size={15} />} onClick={() => act(() => sh('reveal', { kind: 'clip', id: clip.id }))}>Show file</Btn>}
    {clip.cut_state === 'failed' && <Btn icon={<RefreshCw size={15} />} onClick={() => act(() => call('clips.recut', { id: clip.id }))}>Cut again</Btn>}<span className="grow" />
    {clip.status !== 'rejected' && <Btn kind="danger" icon={<X size={15} />} onClick={() => act(() => call('clips.status', { ids: [clip.id], status: 'rejected' }))}>Reject</Btn>}
    {clip.status !== 'approved' ? <Btn kind="primary" icon={<Check size={15} />} onClick={() => act(() => call('clips.status', { ids: [clip.id], status: 'approved' }))}>Approve</Btn> : <Btn kind="primary" icon={<Download size={15} />} onClick={() => onExport([clip])}>Export</Btn>}
  </>}><div className="split"><div className="player"><ClipVideo key={clip.id + (clip.path ?? '')} clip={clip} controls /></div><ClipDetails clip={clip} /></div></Modal>;
}
const FRAMES: [Framing, string, string][] = [['original', 'Original frame', 'No crop, no second encode'], ['crop', '9:16 crop', 'Fills the frame, trims the sides'], ['blur', '9:16 blurred edges', 'Whole picture on a blurred copy'], ['bars', '9:16 black bars', 'Whole picture, black fill']];
export function ExportDialog({ items, defaultName, onClose }: { items: { clip: Clip; label?: string }[]; defaultName: string; onClose: () => void }) {
  const { act, go } = useApp(), [name, setName] = useState(defaultName), [o, setO] = useState<ExportOptions>({ framing: 'crop', height: 1920, mute: false }), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const un = items.filter((i) => i.clip.permission === 'unknown').length, pend = items.filter((i) => i.clip.status !== 'approved').length;
  const run = async () => { setBusy(true); setError(''); try { await call('exports.create', { name, options: o, items: items.map((i) => ({ clip_id: i.clip.id, label: i.label })) }); onClose(); go('exports'); } catch (e: any) { setError(e.message); setBusy(false); } };
  return <Modal title={`Export ${items.length} clip${items.length === 1 ? '' : 's'}`} onClose={onClose} foot={<><span className="grow" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!!un || !!pend || !name.trim()} onClick={run}>Export clips</Btn></>}>
    <div className="stack"><Err>{error}</Err>
      {!!pend && <div className="notice warn">{pend} of these clips still need approval. Approve them first.</div>}
      {!!un && <div className="notice warn">{un} of these clips come from videos without confirmed usage rights. Set the rights in the clip's details or with “Set rights” in the Clip Bank.</div>}
      <Field label="Folder name" hint="Created inside Clip_Bank/Exports, with a sources.csv listing every link, creator and license"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="field"><span>Framing</span><div className="opts">{FRAMES.map(([k, l, d]) => <button type="button" key={k} className={`opt ${o.framing === k ? 'on' : ''}`} aria-pressed={o.framing === k} onClick={() => setO({ ...o, framing: k })}><i className={`fr ${k}`}><u /></i><b>{l}</b><small>{d}</small></button>)}</div></div>
      <div className="row">{o.framing !== 'original' && <Field label="Size"><select value={o.height} onChange={(e) => setO({ ...o, height: Number(e.target.value) as 1920 | 1280 })}><option value={1920}>1080 × 1920</option><option value={1280}>720 × 1280</option></select></Field>}<Toggle on={o.mute} onChange={(v) => setO({ ...o, mute: v })} label="Remove sound" /></div>
    </div></Modal>;
}
