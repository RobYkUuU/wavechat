import { FolderInput } from 'lucide-react';
import type { Platform, Video } from '../../shared/types';
import { PLATFORM_LABEL } from '../../shared/types';
import { fmtBytes, fmtDate, fmtDur, fmtLong, useData } from '../api';
import { Btn, Empty, Page, useApp } from '../ui';

/** One series, one color: length carries the value, the number is always printed. */
function Bars({ rows, onPick }: { rows: { label: string; n: number; key: any }[]; onPick: (k: any) => void }) {
  const max = Math.max(...rows.map((r) => r.n), 1), sum = rows.reduce((a, r) => a + r.n, 0);
  return <div className="bars">{rows.map((r) => <button key={r.label} onClick={() => onPick(r.key)} title={`${r.label}: ${r.n} of ${sum} approved clips (${Math.round((r.n / sum) * 100)}%)`}><span>{r.label}</span><i><u style={{ width: `${(r.n / max) * 100}%` }} /></i><b>{r.n}</b></button>)}</div>;
}
const status: Record<Video['status'], string> = { queued: 'Queued', needs_file: 'Needs file', downloading: 'Downloading', analyzing: 'Analyzing', ready: 'Ready', failed: 'Failed' };
export const VideoRow = ({ v, right, onClick }: { v: Video; right?: string; onClick: () => void }) => <button className="vrow" onClick={onClick}>{v.thumb ? <img src={`media://vthumb/${v.id}`} alt="" /> : <span className="ph" />}<div><b>{v.title ?? v.source_url}</b><small>{PLATFORM_LABEL[v.platform]} · {v.duration ? fmtDur(v.duration) : 'length unknown'} · {fmtDate(v.imported_at)}</small></div><span className={`st ${v.status}`}>{right ?? status[v.status]}</span></button>;

export function Overview() {
  const { data: s } = useData('stats', undefined, ['stats', 'videos', 'clips']), { data: st } = useData('storage', undefined, ['stats']), { go, brands } = useApp();
  if (!s) return null;
  if (!s.videos && !s.recent.length) return <Page title="Overview"><Empty title="Your library is empty" action={<div className="row"><Btn kind="primary" icon={<FolderInput size={15} />} onClick={() => go('queue')}>Import videos</Btn><Btn onClick={() => go('discover')}>Search sources</Btn></div>}>Drop videos anywhere in this window, or import a folder. Clip Bank finds the scenes, proposes short clips and tags them for your review.</Empty></Page>;
  const used = st?.reduce((a, x) => a + x.bytes, 0) ?? 0;
  return <Page title="Overview">
    <div className="tiles">
      <div><small>Imported videos</small><strong>{s.videos}</strong><span>{s.waiting ? `${s.waiting} more waiting for a file` : 'All files in place'}</span></div>
      <div><small>Approved clips</small><strong>{s.approved}</strong><span>{fmtLong(s.clip_seconds)} of clips</span></div>
      <div><small>Total footage</small><strong>{fmtLong(s.footage)}</strong><span>Across all originals</span></div>
      <button onClick={() => go('bank', { status: 'pending' })}><small>Pending review</small><strong>{s.pending}</strong><span>{s.pending ? 'Open to review' : 'Nothing to review'}</span></button>
    </div>
    <div className="grid2">
      <section className="panel"><h2>Approved clips by brand</h2>{s.by_brand.length ? <Bars rows={s.by_brand.map((r) => ({ ...r, key: brands.find((b) => b.name === r.label)?.id ?? 'none' }))} onPick={(k) => go('bank', { brand_id: k })} /> : <p className="dim">Approve clips to see them here.</p>}</section>
      <section className="panel"><h2>Approved clips by source</h2>{s.by_source.length ? <Bars rows={s.by_source.map((r) => ({ label: PLATFORM_LABEL[r.label as Platform], n: r.n, key: r.label }))} onPick={(k) => go('bank', { platform: k })} /> : <p className="dim">Approve clips to see them here.</p>}</section>
      <section className="panel"><h2>Pending review</h2>{s.review.length ? s.review.map((v) => <VideoRow key={v.id} v={v} right={`${v.pending_count} clips`} onClick={() => go('editor', { video: v.id })} />) : <p className="dim">Every proposed clip has been reviewed.</p>}</section>
      <section className="panel"><h2>Recent imports</h2>{s.recent.map((v) => <VideoRow key={v.id} v={v} onClick={() => (v.status === 'ready' ? go('editor', { video: v.id }) : go('queue'))} />)}</section>
      <section className="panel span"><h2>Storage</h2><p className="storage"><b>{fmtBytes(used)}</b> used by Clip Bank, <b>{fmtBytes(s.free)}</b> free of {fmtBytes(s.total)} on this drive</p>{st && <table className="plain"><tbody>{st.map((x) => <tr key={x.name}><td>{x.name}</td><td>{fmtBytes(x.bytes)}</td></tr>)}</tbody></table>}</section>
    </div></Page>;
}
