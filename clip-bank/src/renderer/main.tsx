import { Activity, Clapperboard, Compass, Download, FolderKanban, HardDrive, Inbox, LayoutGrid, Radio, Scissors, Settings as Cog } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { call, onChange, sh, useData } from './api';
import { Btn, Ctx, Err, Modal, type AppCtx } from './ui';
import { Overview } from './pages/Overview'; import { Discover } from './pages/Discover'; import { Sources } from './pages/Sources'; import { Queue } from './pages/Queue'; import { Bank } from './pages/Bank';
import { Editor } from './pages/Editor'; import { Collections } from './pages/Collections'; import { Exports } from './pages/Exports'; import { SettingsPage } from './pages/Settings';
import './styles.css';

const NAV = [['overview', 'Overview', LayoutGrid, Overview], ['discover', 'Discover', Compass, Discover], ['sources', 'Sources', Radio, Sources], ['queue', 'Import Queue', Inbox, Queue], ['bank', 'Clip Bank', Clapperboard, Bank], ['editor', 'Scene Editor', Scissors, Editor], ['collections', 'Collections', FolderKanban, Collections], ['exports', 'Exports', Download, Exports], ['settings', 'Settings', Cog, SettingsPage]] as const;
interface Boot { library: string | null; error: string | null; suggested: string; platform: string }

function Setup({ boot, done }: { boot: Boot; done: () => void }) {
  const [root, setRoot] = useState(boot.suggested), [busy, setBusy] = useState(false), [error, setError] = useState(boot.error ?? '');
  const open = async () => { setBusy(true); try { await sh('setLibrary', { root, copy: false }); done(); } catch (e: any) { setError(e.message); setBusy(false); } };
  return <div className="setup"><div className="card"><div className="mark"><Clapperboard size={22} /></div><h1>Where should your footage live?</h1><p>Clip Bank keeps originals, clips, exports and its database in one folder on this computer. Pick a drive with room for video.</p><Err>{error}</Err>
    <div className="path"><HardDrive size={16} /><span>{root}</span><Btn onClick={async () => { const p = await sh<string | null>('pickLibrary').catch((e) => { setError(e.message); return null; }); if (p) { setRoot(p); setError(''); } }}>Change</Btn></div><Btn kind="primary" busy={busy} onClick={open}>Use this folder</Btn></div></div>;
}
function App() {
  const [boot, setBoot] = useState<Boot | null>(null), load = useCallback(() => sh<Boot>('boot').then(setBoot), []);
  useEffect(() => { void load(); return onChange((t) => { if (t === '*') void load(); }); }, [load]);
  if (!boot) return null;
  return boot.library ? <Shell key={boot.library} /> : <Setup boot={boot} done={load} />;
}
function Shell() {
  const [page, setPage] = useState<{ id: string; arg?: any; n: number }>({ id: 'overview', n: 0 }), [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]), [ask, setAsk] = useState<{ title: string; body: string; yes: string; done: (b: boolean) => void } | null>(null), [drag, setDrag] = useState(false);
  const brands = useData('brands.list', undefined, ['taxonomy']), cats = useData('categories.list', undefined, ['taxonomy']), cols = useData('collections.list', undefined, ['collections']), settings = useData('settings.get', undefined, ['settings']), jobs = useData('jobs.list', undefined, ['jobs']), stats = useData('stats', undefined, ['stats', 'videos']);
  const n = useRef(0);
  const toast = useCallback((msg: string, kind: 'ok' | 'error' = 'ok') => { const id = ++n.current; setToasts((t) => [...t.slice(-3), { id, msg, kind }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 3500); }, []);
  const go = useCallback((id: string, arg?: any) => setPage((p) => ({ id, arg, n: p.n + 1 })), []);
  const ctx = useMemo<AppCtx>(() => ({ brands: brands.data ?? [], categories: cats.data ?? [], collections: cols.data ?? [], settings: settings.data, toast, go,
    act: async (f, ok) => { try { const r = await f(); if (ok) toast(typeof ok === 'string' ? ok : ok(r)); return r; } catch (e: any) { toast(e.message, 'error'); return undefined; } },
    confirm: (title, body, yes) => new Promise((done) => setAsk({ title, body, yes, done: (b) => { setAsk(null); done(b); } })) }), [brands.data, cats.data, cols.data, settings.data, toast, go]);
  useEffect(() => {
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setDrag(true); } }, leave = (e: DragEvent) => { if (!e.relatedTarget) setDrag(false); };
    const drop = (e: DragEvent) => { if (!e.dataTransfer?.files.length) return; e.preventDefault(); setDrag(false); go('queue', { files: [...e.dataTransfer.files].map((f) => window.clipbank.pathOf(f)).filter(Boolean) }); };
    window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop); return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, [go]);
  const c = jobs.data?.counts ?? {}, active = (c.running ?? 0) + (c.queued ?? 0), Cur = NAV.find((x) => x[0] === page.id)![3] as React.ComponentType<{ arg?: any }>;
  const now = jobs.data?.jobs.find((j) => j.status === 'running');
  return <Ctx.Provider value={ctx}><div className="app">
    <nav className="side"><div className="brand"><span className="mark"><Clapperboard size={17} /></span>Clip Bank</div>
      {NAV.map(([id, label, Icon]) => <button key={id} className={page.id === id ? 'on' : ''} aria-current={page.id === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={17} /><span>{label}</span>{id === 'queue' && (active > 0 ? <em>{active}</em> : (c.failed ?? 0) > 0 && <em className="bad">{c.failed}</em>)}{id === 'editor' && !!stats.data?.pending && <em className="quiet">{stats.data.pending}</em>}</button>)}
      <div className="now">{now ? <><Activity size={14} /><div><b>{now.label}</b><small>{now.stage ?? 'Starting'}</small></div></> : <small>No jobs running</small>}</div></nav>
    <main key={page.id + page.n}><Cur arg={page.arg} /></main>
    {drag && <div className="drop">Drop videos or folders to import</div>}
    <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>
    {ask && <Modal title={ask.title} onClose={() => ask.done(false)} foot={<><span className="grow" /><Btn onClick={() => ask.done(false)}>Cancel</Btn><Btn kind="danger" onClick={() => ask.done(true)}>{ask.yes}</Btn></>}><p>{ask.body}</p></Modal>}
  </div></Ctx.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
