import { Check, Loader2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Brand, Category, Collection, ImportMeta, Permission, Settings } from '../shared/types';
import { PERMISSION_LABEL } from '../shared/types';

export interface AppCtx {
  brands: Brand[]; categories: Category[]; collections: Collection[]; settings: Settings | null;
  toast: (msg: string, kind?: 'ok' | 'error') => void; go: (page: string, arg?: any) => void;
  /** run an action, show its failure */ act: <T>(f: () => Promise<T>, ok?: string | ((r: T) => string)) => Promise<T | undefined>;
  confirm: (title: string, body: string, yes: string) => Promise<boolean>;
}
export const Ctx = createContext<AppCtx>(null as any);
export const useApp = () => useContext(Ctx);

export function Btn({ kind = 'ghost', busy, icon, children, className = '', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'ghost' | 'quiet' | 'danger'; busy?: boolean; icon?: ReactNode }) {
  return <button type="button" {...p} disabled={p.disabled || busy} className={`btn ${kind} ${children ? '' : 'icon'} ${className}`}>{busy ? <Loader2 size={15} className="spin" /> : icon}{children}</button>;
}
export function Modal({ title, onClose, children, foot, wide }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const prev = document.activeElement as HTMLElement | null; (box.current?.querySelector('input,select,textarea,.btn.primary') as HTMLElement | null)?.focus(); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', k, true); return () => { window.removeEventListener('keydown', k, true); prev?.focus?.(); }; }, []);
  return <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div ref={box} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
    <header><h2>{title}</h2><Btn kind="quiet" icon={<X size={16} />} aria-label="Close" onClick={onClose} /></header><div className="body">{children}</div>{foot && <footer>{foot}</footer>}</div></div>;
}
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => <div className="empty"><b>{title}</b>{children && <p>{children}</p>}{action}</div>;
export const Err = ({ children }: { children: ReactNode }) => (children ? <div className="notice bad" role="alert">{children}</div> : null);
export const Chip = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => <button type="button" className={`chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>{on && <Check size={12} />}{children}</button>;
export const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => <label className="toggle"><input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><i /><span>{label}</span></label>;
export const Bar = ({ value }: { value: number | null }) => <div className={`bar ${value === null ? 'indet' : ''}`} role="progressbar" aria-valuenow={value === null ? undefined : Math.round(value * 100)}><i style={{ width: value === null ? undefined : `${Math.max(0, Math.min(1, value)) * 100}%` }} /></div>;
export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <div className="page"><header className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><div className="row">{actions}</div></header>{children}</div>;
}
export function Pick<T extends string | number>({ value, onChange, any, options, label }: { value: T | undefined; onChange: (v: T | undefined) => void; any: string; options: [T, string][]; label: string }) {
  return <select className={value !== undefined ? 'set' : ''} aria-label={label} value={value ?? ''} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)?.[0])}><option value="">{any}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
}
export const PermBadge = ({ p }: { p: Permission }) => <span className={`perm ${p === 'unknown' ? 'warn' : 'good'}`}>{p === 'unknown' ? 'Rights not confirmed' : PERMISSION_LABEL[p]}</span>;

export const emptyMeta: ImportMeta = { permission: 'unknown', brand_id: null, category_ids: [], campaign_id: null };
/** Rights, brand, campaign and categories applied to everything in one import. */
export function MetaForm({ meta, set, compact }: { meta: ImportMeta; set: (m: ImportMeta) => void; compact?: boolean }) {
  const { brands, categories, collections } = useApp();
  return <div className="stack">
    <div className="cols">
      <Field label="Usage rights" hint={meta.permission === 'unknown' ? 'Without confirmed rights, links are not downloaded and clips cannot be exported.' : undefined}><select value={meta.permission} onChange={(e) => set({ ...meta, permission: e.target.value as Permission })}>{(Object.keys(PERMISSION_LABEL) as Permission[]).map((k) => <option key={k} value={k}>{PERMISSION_LABEL[k]}</option>)}</select></Field>
      {meta.permission !== 'unknown' && meta.permission !== 'owned' && <Field label="Proof or license note"><input value={meta.permission_note ?? ''} placeholder="e.g. DM from @creator, 12 Nov" onChange={(e) => set({ ...meta, permission_note: e.target.value })} /></Field>}
      <Field label="Brand"><select value={meta.brand_id ?? ''} onChange={(e) => set({ ...meta, brand_id: Number(e.target.value) || null })}><option value="">Detect automatically</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      {!compact && <Field label="Campaign"><select value={meta.campaign_id ?? ''} onChange={(e) => set({ ...meta, campaign_id: Number(e.target.value) || null })}><option value="">None</option>{collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
      {!compact && <Field label="Creator"><input value={meta.creator ?? ''} placeholder="@handle, optional" onChange={(e) => set({ ...meta, creator: e.target.value || undefined })} /></Field>}
    </div>
    {!compact && <div className="field"><span>Categories that apply to all of it</span><div className="chips">{categories.map((c) => { const on = !!meta.category_ids?.includes(c.id); return <Chip key={c.id} on={on} onClick={() => set({ ...meta, category_ids: on ? meta.category_ids!.filter((x) => x !== c.id) : [...(meta.category_ids ?? []), c.id] })}>{c.name}</Chip>; })}</div></div>}
  </div>;
}
export function useDebounced<T>(v: T, ms = 200) { const [d, s] = useState(v); useEffect(() => { const t = setTimeout(() => s(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }
