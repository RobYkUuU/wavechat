import { Check, Copy, Download, Heart, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Clip, ClipFilter, Permission, Platform } from '../../shared/types';
import { PERMISSION_LABEL, PLATFORM_LABEL } from '../../shared/types';
import { call, useData } from '../api';
import { ClipCard, ClipModal, ExportDialog } from '../clips';
import { Btn, Chip, Empty, Page, Pick, useApp, useDebounced } from '../ui';

export function Bank({ arg }: { arg?: ClipFilter }) {
  const { brands, categories, collections, act, go, confirm } = useApp(), [f, setF] = useState<ClipFilter>(arg ? { status: 'approved', ...arg } : { status: 'approved' }), [limit, setLimit] = useState(120), [sel, setSel] = useState<Map<number, Clip>>(new Map()), [open, setOpen] = useState<number | null>(null), [exp, setExp] = useState<Clip[] | null>(null), last = useRef<number | null>(null), more = useRef<HTMLDivElement>(null);
  const q = useDebounced(f.q), { data, error } = useData('clips.list', { ...f, q, limit }, ['clips', 'videos']), clips = data?.clips ?? [], cur = clips.find((c) => c.id === open), set = (p: Partial<ClipFilter>) => { setF({ ...f, ...p }); setLimit(120); };
  // selections follow refreshed data, so an approval shows up in the export dialog
  useEffect(() => { if (sel.size) setSel((s) => { const n = new Map(s); for (const c of clips) if (n.has(c.id)) n.set(c.id, c); return n; }); }, [data]);
  useEffect(() => { const o = new IntersectionObserver((e) => { if (e[0].isIntersecting && data && clips.length < data.total && !f.duplicates) setLimit((l) => l + 120); }); if (more.current) o.observe(more.current); return () => o.disconnect(); }, [data, f.duplicates]);
  const pick = (c: Clip, shift: boolean) => { const n = new Map(sel); if (shift && last.current !== null) { const a = clips.findIndex((x) => x.id === last.current), b = clips.indexOf(c); if (a >= 0) clips.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => n.set(x.id, x)); } else if (n.has(c.id)) n.delete(c.id); else n.set(c.id, c); last.current = c.id; setSel(n); };
  const ids = [...sel.keys()], up = (p: object, msg: string) => act(() => call('clips.update', { ids, ...p }), msg), active = Object.entries(f).filter(([k, v]) => v !== undefined && v !== '' && !['sort', 'status'].includes(k)).length;
  return <Page title="Clip Bank" sub={data ? `${data.total} clip${data.total === 1 ? '' : 's'}${f.duplicates ? ' that look alike' : ''}` : ' '}>
    <div className="filters">
      <label className="search"><Search size={15} /><input value={f.q ?? ''} placeholder="Search tags, titles, creators, on-screen text" aria-label="Search clips" onChange={(e) => set({ q: e.target.value })} /></label>
      <select aria-label="Review status" value={f.status ?? 'any'} onChange={(e) => set({ status: e.target.value as any })}><option value="approved">Approved</option><option value="pending">Pending review</option><option value="rejected">Rejected</option><option value="any">Any status</option></select>
      <Pick label="Brand" any="All brands" value={f.brand_id} onChange={(v) => set({ brand_id: v })} options={[...brands.map((b): [number | 'none', string] => [b.id, b.name]), ['none', 'No brand']]} />
      <Pick label="Category" any="All categories" value={f.category_id} onChange={(v) => set({ category_id: v })} options={[...categories.map((b): [number | 'none', string] => [b.id, b.name]), ['none', 'Uncategorized']]} />
      <Pick label="Platform" any="All platforms" value={f.platform} onChange={(v) => set({ platform: v })} options={Object.entries(PLATFORM_LABEL) as [Platform, string][]} />
      <Pick label="Duration" any="Any length" value={f.duration} onChange={(v) => set({ duration: v })} options={[['0-1.5', 'About 1s'], ['1.5-2.5', 'About 2s'], ['2.5-3.5', 'About 3s'], ['3.5-4.5', 'About 4s'], ['4.5-999', 'Longer']]} />
      <Pick label="Orientation" any="Any orientation" value={f.orientation} onChange={(v) => set({ orientation: v })} options={[['Vertical', 'Vertical'], ['Horizontal', 'Horizontal'], ['Square', 'Square']]} />
      <Pick label="Quality" any="Any quality" value={f.quality} onChange={(v) => set({ quality: v })} options={[['Good', 'Good'], ['Fair', 'Fair'], ['Poor', 'Poor']]} />
      <Pick label="Usage rights" any="Any rights" value={f.permission} onChange={(v) => set({ permission: v })} options={Object.entries(PERMISSION_LABEL) as [Permission, string][]} />
      <Chip on={!!f.favorite} onClick={() => set({ favorite: f.favorite ? undefined : true })}><Heart size={12} />Favorites</Chip><Chip on={!!f.duplicates} onClick={() => set({ duplicates: f.duplicates ? undefined : true })}><Copy size={12} />Duplicates</Chip>
      <select aria-label="Sort" value={f.sort ?? 'new'} onChange={(e) => set({ sort: e.target.value as any })}><option value="new">Newest first</option><option value="old">Oldest first</option><option value="short">Shortest first</option><option value="long">Longest first</option><option value="quality">Best quality first</option></select>
      {active > 0 && <Btn kind="quiet" onClick={() => setF({ status: f.status })}>Clear filters</Btn>}
    </div>
    {error && <div className="notice bad">{error}</div>}
    {data && !clips.length && (active ? <Empty title="No clips match" action={<Btn onClick={() => setF({ status: 'any' })}>Clear filters</Btn>} /> : f.status === 'approved' ? <Empty title="No approved clips yet" action={<Btn kind="primary" onClick={() => set({ status: 'pending' })}>Review pending clips</Btn>}>Clips appear here once you approve them.</Empty> : <Empty title="Nothing here" action={<Btn onClick={() => go('queue')}>Import videos</Btn>} />)}
    <div className={`clips ${sel.size ? 'has-sel' : ''}`}>{clips.map((c, i) => <div key={c.id} className={f.duplicates && i && clips[i - 1].dup_group !== c.dup_group ? 'newgroup' : ''}><ClipCard clip={c} brand={brands.find((b) => b.id === c.brand_id)?.name} selected={sel.has(c.id)} anySelected={sel.size > 0} onSelect={(s) => pick(c, s)} onOpen={() => setOpen(c.id)} /></div>)}</div><div ref={more} style={{ height: 1 }} />
    {sel.size > 0 && <div className="selbar" role="toolbar" aria-label="Selection"><b>{sel.size} selected</b><Btn kind="quiet" onClick={() => setSel(new Map(clips.map((c) => [c.id, c])))}>All shown</Btn><Btn kind="quiet" icon={<X size={14} />} aria-label="Clear selection" onClick={() => setSel(new Map())} /><i />
      <Btn icon={<Check size={14} />} onClick={() => act(() => call('clips.status', { ids, status: 'approved' }), `${ids.length} approved`).then(() => setSel(new Map()))}>Approve</Btn><Btn icon={<X size={14} />} onClick={async () => { const cut = [...sel.values()].filter((c) => c.path).length; if (!cut || (await confirm('Reject these clips?', `${cut} already cut file${cut === 1 ? '' : 's'} will be deleted. The original videos stay, so you can approve them again later.`, 'Reject'))) void act(() => call('clips.status', { ids, status: 'rejected' }), `${ids.length} rejected`).then(() => setSel(new Map())); }}>Reject</Btn>
      <select value="" aria-label="Set brand" onChange={(e) => up({ brand_id: Number(e.target.value) || null }, 'Brand updated')}><option value="" disabled>Set brand</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}<option value="0">No brand</option></select>
      <select value="" aria-label="Add category" onChange={(e) => up({ add_category: Number(e.target.value) }, 'Category added')}><option value="" disabled>Add category</option>{categories.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      <select value="" aria-label="Set rights" onChange={(e) => act(() => call('clips.permission', { ids, permission: e.target.value as Permission }), (r) => `Rights set on ${r.videos} source video${r.videos === 1 ? '' : 's'}`)}><option value="" disabled>Set rights</option>{(Object.entries(PERMISSION_LABEL)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <select value="" aria-label="Add to collection" disabled={!collections.length} onChange={(e) => act(async () => { for (const c of sel.values()) await call('slots.add', { collection_id: Number(e.target.value), label: c.scene_label ?? c.categories[0]?.name ?? 'Clip', clip_id: c.id }); }, 'Added to collection')}><option value="" disabled>Add to collection</option>{collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <Btn kind="primary" icon={<Download size={14} />} onClick={() => setExp([...sel.values()])}>Export</Btn></div>}
    {cur && !exp && <ClipModal clip={cur} onClose={() => setOpen(null)} onExport={setExp} />}
    {exp && <ExportDialog items={exp.map((c) => ({ clip: c }))} defaultName={`${brands.find((b) => b.id === f.brand_id)?.name ?? 'Clips'} ${new Date().toISOString().slice(0, 10)}`} onClose={() => setExp(null)} />}
  </Page>;
}
