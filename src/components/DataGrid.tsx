import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Columns3, Download, Eye, EyeOff, Filter, GripVertical, Pin, PinOff, RotateCcw, Save, Search, Star, Trash2, ArrowDown, ArrowUp, Loader2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { Modal } from '@/components/Modal';
import { downloadCsv } from '@/lib/brokerage';

/**
 * Customizable table: show/hide, drag & drop reorder, resize, pin columns,
 * sort, per-column filters, global search, CSV export of the visible
 * columns, and saved views in `table_views` (migration 060):
 * personal (everyone), team and organization (owner/admin/manager — enforced
 * by RLS). The default view is the organization's `is_default` view if any,
 * otherwise the columns' own defaults ("Restore default").
 */

export interface GridColumn<T> {
  key: string;
  label: string;
  /** value used for sort, filter and CSV */
  value: (row: T) => string | number | null | undefined;
  render?: (row: T) => ReactNode;
  type?: 'text' | 'number' | 'date';
  width?: number;
  defaultHidden?: boolean;
  align?: 'start' | 'end';
}
interface ColState { key: string; visible: boolean; width: number; pinned: boolean }
export interface GridConfig { columns: ColState[]; sort: { key: string; dir: 'asc' | 'desc' } | null; filters: Record<string, string>; search: string }
interface SavedView { id: string; name: string; scope: 'personal' | 'team' | 'org'; owner_id: string; config: GridConfig; is_default: boolean; team_id: string | null }

export interface GridPreset { id: string; label: string; test: (row: unknown) => boolean }

const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function DataGrid<T extends { id?: string }>({
  tableKey, columns, rows, loading, onRowClick, exportName, canExport = true, presets = [], toolbar, empty, rowKey, selection,
}: {
  tableKey: string; columns: GridColumn<T>[]; rows: T[]; loading?: boolean; onRowClick?: (row: T) => void; exportName: string;
  canExport?: boolean; presets?: GridPreset[]; toolbar?: ReactNode; empty?: ReactNode; rowKey?: (row: T) => string;
  /** Row checkboxes (bulk actions). Applies to the rows the current filters show. */
  selection?: { selected: Set<string>; onChange: (next: Set<string>) => void };
}) {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const manager = ['owner', 'admin', 'manager'].includes(profile?.role || '');
  const defaults = useMemo<GridConfig>(() => ({
    columns: columns.map((c) => ({ key: c.key, visible: !c.defaultHidden, width: c.width || 160, pinned: false })),
    sort: null, filters: {}, search: '',
  }), [columns]);
  const [cfg, setCfg] = useState<GridConfig>(defaults);
  const [views, setViews] = useState<SavedView[]>([]);
  const [activeView, setActiveView] = useState<string | null>(null);
  const [preset, setPreset] = useState<string | null>(null);
  const [showCols, setShowCols] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveScope, setSaveScope] = useState<'personal' | 'team' | 'org'>('personal');
  const [saveDefault, setSaveDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [teamId, setTeamId] = useState('');
  const dragKey = useRef<string | null>(null);

  /** merge a stored config with today's columns (new columns appear, removed ones disappear) */
  const merge = useCallback((c: Partial<GridConfig> | null | undefined): GridConfig => {
    const stored = (c?.columns || []).filter((s) => columns.some((col) => col.key === s.key));
    const missing = defaults.columns.filter((d) => !stored.some((s) => s.key === d.key));
    return { columns: [...stored, ...missing], sort: c?.sort ?? null, filters: c?.filters ?? {}, search: c?.search ?? '' };
  }, [columns, defaults]);

  const loadViews = useCallback(async () => {
    const { data } = await supabase.from('table_views').select('id,name,scope,owner_id,config,is_default,team_id').eq('table_key', tableKey).order('name');
    const list = (data || []) as SavedView[];
    setViews(list);
    return list;
  }, [tableKey]);

  useEffect(() => {
    let alive = true;
    loadViews().then((list) => {
      if (!alive) return;
      const mine = list.find((v) => v.is_default && v.scope === 'personal' && v.owner_id === profile?.id);
      const org = list.find((v) => v.is_default && v.scope === 'org');
      const pick = mine || org;
      if (pick) { setCfg(merge(pick.config)); setActiveView(pick.id); }
    });
    supabase.from('teams').select('id,name').order('name').then(({ data }) => alive && setTeams((data || []) as typeof teams));
    return () => { alive = false; };
  }, [loadViews, merge, profile?.id]);

  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const ordered = useMemo(() => {
    const visible = cfg.columns.filter((c) => c.visible && byKey.has(c.key));
    return [...visible.filter((c) => c.pinned), ...visible.filter((c) => !c.pinned)];
  }, [cfg.columns, byKey]);

  const filtered = useMemo(() => {
    let out = rows;
    const p = presets.find((x) => x.id === preset);
    if (p) out = out.filter((r) => p.test(r));
    if (cfg.search.trim()) {
      const q = norm(cfg.search);
      out = out.filter((r) => ordered.some((c) => norm(byKey.get(c.key)!.value(r)).includes(q)));
    }
    for (const [k, f] of Object.entries(cfg.filters)) {
      if (!f.trim() || !byKey.has(k)) continue;
      const col = byKey.get(k)!;
      const m = /^([<>]=?)\s*(-?\d+(?:[.,]\d+)?)$/.exec(f.trim());
      if (m && col.type === 'number') {
        const n = Number(m[2].replace(',', '.'));
        out = out.filter((r) => { const v = Number(col.value(r)); if (!Number.isFinite(v)) return false; return m[1] === '>' ? v > n : m[1] === '>=' ? v >= n : m[1] === '<' ? v < n : v <= n; });
      } else {
        const q = norm(f);
        out = out.filter((r) => norm(col.value(r)).includes(q));
      }
    }
    if (cfg.sort && byKey.has(cfg.sort.key)) {
      const col = byKey.get(cfg.sort.key)!; const dir = cfg.sort.dir === 'asc' ? 1 : -1;
      out = [...out].sort((a, b) => {
        const va = col.value(a); const vb = col.value(b);
        if (va === null || va === undefined || va === '') return 1;
        if (vb === null || vb === undefined || vb === '') return -1;
        if (col.type === 'number') return (Number(va) - Number(vb)) * dir;
        if (col.type === 'date') return (Date.parse(String(va)) - Date.parse(String(vb))) * dir;
        return String(va).localeCompare(String(vb), fr ? 'fr' : 'en', { numeric: true }) * dir;
      });
    }
    return out;
  }, [rows, presets, preset, cfg, ordered, byKey, fr]);

  const setCol = (key: string, patch: Partial<ColState>) => { setCfg((c) => ({ ...c, columns: c.columns.map((x) => (x.key === key ? { ...x, ...patch } : x)) })); setActiveView(null); };
  const moveCol = (from: string, to: string) => {
    if (from === to) return;
    setCfg((c) => {
      const list = [...c.columns]; const i = list.findIndex((x) => x.key === from); const j = list.findIndex((x) => x.key === to);
      if (i < 0 || j < 0) return c;
      const [it] = list.splice(i, 1); list.splice(j, 0, it);
      return { ...c, columns: list };
    });
    setActiveView(null);
  };
  const toggleSort = (key: string) => setCfg((c) => ({ ...c, sort: !c.sort || c.sort.key !== key ? { key, dir: 'asc' } : c.sort.dir === 'asc' ? { key, dir: 'desc' } : null }));

  function startResize(key: string, e: React.PointerEvent) {
    e.preventDefault(); e.stopPropagation();
    const startX = e.clientX; const startW = cfg.columns.find((c) => c.key === key)?.width || 160;
    const rtl = document.documentElement.dir === 'rtl' || !!(e.target as HTMLElement).closest('[dir="rtl"]');
    const move = (ev: PointerEvent) => setCol(key, { width: Math.max(80, Math.min(600, startW + (rtl ? startX - ev.clientX : ev.clientX - startX))) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  async function saveView() {
    if (!saveName.trim() || !profile) return;
    setSaving(true); setMsg(null);
    if (saveDefault) {
      // only one default per scope for this table (own personal defaults, or the org one for managers)
      const q = supabase.from('table_views').update({ is_default: false }).eq('table_key', tableKey).eq('scope', saveScope).eq('is_default', true);
      await (saveScope === 'personal' ? q.eq('owner_id', profile.id) : q);
    }
    const { data, error } = await supabase.from('table_views').insert({
      org_id: profile.org_id, owner_id: profile.id, table_key: tableKey, name: saveName.trim().slice(0, 60), scope: saveScope,
      team_id: saveScope === 'team' ? teamId || null : null, config: cfg, is_default: saveDefault,
    }).select('id').single();
    setSaving(false);
    if (error) { setMsg(error.message); return; }
    setSaveOpen(false); setSaveName(''); setSaveDefault(false);
    await loadViews(); setActiveView(data.id);
  }
  async function deleteView(v: SavedView) {
    if (!confirm(fr ? `Supprimer la vue « ${v.name} » ?` : `Delete view “${v.name}”?`)) return;
    const { error } = await supabase.from('table_views').delete().eq('id', v.id);
    if (error) { setMsg(error.message); return; }
    if (activeView === v.id) setActiveView(null);
    loadViews();
  }

  const exportRows = () => downloadCsv(`${exportName}-${new Date().toISOString().slice(0, 10)}.csv`, ordered.map((c) => byKey.get(c.key)!.label), filtered.map((r) => ordered.map((c) => byKey.get(c.key)!.value(r) ?? '')));

  const SEL_W = selection ? 40 : 0;
  const leftOffsets = useMemo(() => { const o: Record<string, number> = {}; let x = SEL_W; for (const c of ordered) if (c.pinned) { o[c.key] = x; x += c.width; } return o; }, [ordered, SEL_W]);
  const scopeLabel = (s: string) => (s === 'personal' ? (fr ? 'Personnelle' : 'Personal') : s === 'team' ? (fr ? 'Équipe' : 'Team') : (fr ? 'Organisation' : 'Organization'));

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input className="input h-9 ps-8 text-sm" placeholder={fr ? 'Rechercher dans la table…' : 'Search this table…'} value={cfg.search} onChange={(e) => setCfg((c) => ({ ...c, search: e.target.value }))} aria-label={fr ? 'Rechercher' : 'Search'} />
        </div>
        <select className="input h-9 w-auto text-sm" value={activeView || ''} aria-label={fr ? 'Vue enregistrée' : 'Saved view'}
          onChange={(e) => { const v = views.find((x) => x.id === e.target.value); if (v) { setCfg(merge(v.config)); setActiveView(v.id); } else { setCfg(defaults); setActiveView(null); } }}>
          <option value="">{fr ? 'Vue par défaut' : 'Default view'}</option>
          {views.map((v) => <option key={v.id} value={v.id}>{v.name} · {scopeLabel(v.scope)}{v.is_default ? ' ★' : ''}</option>)}
        </select>
        <button className={`btn-secondary btn-sm ${showFilters ? 'ring-1 ring-primary-300' : ''}`} onClick={() => setShowFilters((s) => !s)}><Filter size={14} /> {fr ? 'Filtres' : 'Filters'}</button>
        <button className="btn-secondary btn-sm" onClick={() => setShowCols(true)}><Columns3 size={14} /> {fr ? 'Colonnes' : 'Columns'}</button>
        <button className="btn-secondary btn-sm" onClick={() => { setSaveScope('personal'); setSaveOpen(true); }}><Save size={14} /> {fr ? 'Enregistrer la vue' : 'Save view'}</button>
        <button className="btn-icon h-9 w-9" title={fr ? 'Revenir à la vue par défaut' : 'Restore default'} aria-label={fr ? 'Revenir à la vue par défaut' : 'Restore default'} onClick={() => { setCfg(defaults); setActiveView(null); setPreset(null); }}><RotateCcw size={14} /></button>
        {canExport && <button className="btn-icon h-9 w-9" title={fr ? 'Exporter en CSV (colonnes visibles)' : 'Export CSV (visible columns)'} aria-label="CSV" onClick={exportRows}><Download size={14} /></button>}
        {toolbar}
      </div>
      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-ink-100 px-3 py-2">
          <button onClick={() => setPreset(null)} className={`rounded-full px-3 py-1 text-xs font-semibold ${!preset ? 'bg-ink-900 text-white' : 'bg-ink-50 text-ink-600 hover:bg-ink-100'}`}>{fr ? 'Tous' : 'All'} · {rows.length}</button>
          {presets.map((p) => {
            const n = rows.filter((r) => p.test(r)).length;
            return <button key={p.id} onClick={() => setPreset(preset === p.id ? null : p.id)} className={`rounded-full px-3 py-1 text-xs font-semibold ${preset === p.id ? 'bg-primary-600 text-white' : 'bg-ink-50 text-ink-600 hover:bg-ink-100'}`}>{p.label} · {n}</button>;
          })}
        </div>
      )}
      {msg && <p className="border-b border-error-100 bg-error-50 px-4 py-2 text-sm text-error-700">{msg}</p>}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-sm" style={{ minWidth: ordered.reduce((n, c) => n + c.width, SEL_W) }}>
          <thead>
            <tr>
              {selection && (() => {
                const keyOf = (r: T, i: number) => (rowKey ? rowKey(r) : String(r.id ?? i));
                const all = filtered.length > 0 && filtered.every((r, i) => selection.selected.has(keyOf(r, i)));
                return (
                  <th className="th border-b border-ink-100 bg-ink-50/95" style={{ width: SEL_W, position: 'sticky', insetInlineStart: 0, zIndex: 3 }}>
                    <input type="checkbox" aria-label={fr ? 'Tout sélectionner (lignes filtrées)' : 'Select all (filtered rows)'} checked={all}
                      onChange={(e) => { const n = new Set(selection.selected); filtered.forEach((r, i) => { if (e.target.checked) n.add(keyOf(r, i)); else n.delete(keyOf(r, i)); }); selection.onChange(n); }} />
                  </th>
                );
              })()}
              {ordered.map((c) => {
                const col = byKey.get(c.key)!;
                const sorted = cfg.sort?.key === c.key ? cfg.sort.dir : null;
                return (
                  <th key={c.key} draggable onDragStart={() => { dragKey.current = c.key; }} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragKey.current) moveCol(dragKey.current, c.key); dragKey.current = null; }}
                    style={{ width: c.width, minWidth: c.width, ...(c.pinned ? { position: 'sticky', insetInlineStart: leftOffsets[c.key], zIndex: 2 } : {}) }}
                    className={`th group relative select-none border-b border-ink-100 bg-ink-50/95 ${col.align === 'end' ? 'text-end' : 'text-start'}`}
                    aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}>
                    <button className="inline-flex max-w-full items-center gap-1 truncate font-semibold" onClick={() => toggleSort(c.key)}>
                      <span className="truncate">{col.label}</span>
                      {sorted === 'asc' && <ArrowUp size={12} />}{sorted === 'desc' && <ArrowDown size={12} />}
                    </button>
                    <span role="separator" aria-orientation="vertical" onPointerDown={(e) => startResize(c.key, e)} className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize opacity-0 hover:bg-primary-300 group-hover:opacity-100" />
                  </th>
                );
              })}
            </tr>
            {showFilters && (
              <tr>
                {selection && <th className="border-b border-ink-100 bg-white" style={{ position: 'sticky', insetInlineStart: 0, zIndex: 2 }} />}
                {ordered.map((c) => (
                  <th key={c.key} className="border-b border-ink-100 bg-white p-1" style={c.pinned ? { position: 'sticky', insetInlineStart: leftOffsets[c.key], zIndex: 2 } : undefined}>
                    <input className="input h-8 text-xs" value={cfg.filters[c.key] || ''} aria-label={`${fr ? 'Filtrer' : 'Filter'} ${byKey.get(c.key)!.label}`}
                      placeholder={byKey.get(c.key)!.type === 'number' ? '> 100' : fr ? 'filtrer…' : 'filter…'}
                      onChange={(e) => setCfg((x) => ({ ...x, filters: { ...x.filters, [c.key]: e.target.value } }))} />
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {loading && <tr><td colSpan={ordered.length + (selection ? 1 : 0)} className="p-8 text-center text-ink-400"><Loader2 size={18} className="mx-auto animate-spin" /></td></tr>}
            {!loading && filtered.length === 0 && <tr><td colSpan={ordered.length + (selection ? 1 : 0)} className="p-8 text-center text-sm text-ink-500">{empty || (fr ? 'Aucune ligne ne correspond.' : 'No rows match.')}</td></tr>}
            {!loading && filtered.slice(0, 1000).map((r, i) => (
              <tr key={rowKey ? rowKey(r) : r.id || i} onClick={onRowClick ? (e) => { if ((e.target as HTMLElement).closest('input, button, a')) return; onRowClick(r); } : undefined} className={`${onRowClick ? 'cursor-pointer' : ''} hover:bg-primary-50/40`}>
                {selection && (() => {
                  const k = rowKey ? rowKey(r) : String(r.id ?? i);
                  return (
                    <td className="border-b border-ink-50 bg-white px-3" style={{ width: SEL_W, position: 'sticky', insetInlineStart: 0, zIndex: 1 }}>
                      <input type="checkbox" aria-label={fr ? 'Sélectionner' : 'Select'} checked={selection.selected.has(k)}
                        onChange={() => { const n = new Set(selection.selected); if (n.has(k)) n.delete(k); else n.add(k); selection.onChange(n); }} />
                    </td>
                  );
                })()}
                {ordered.map((c) => {
                  const col = byKey.get(c.key)!;
                  return (
                    <td key={c.key} style={{ maxWidth: c.width, ...(c.pinned ? { position: 'sticky', insetInlineStart: leftOffsets[c.key], zIndex: 1 } : {}) }}
                      className={`truncate border-b border-ink-50 bg-white px-3 py-2.5 ${col.align === 'end' ? 'text-end tabular' : ''}`}>
                      {col.render ? col.render(r) : String(col.value(r) ?? '—')}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-ink-100 px-4 py-2 text-xs text-ink-500">
        <span>{filtered.length} / {rows.length} {fr ? 'lignes' : 'rows'}{filtered.length > 1000 ? (fr ? ' (1 000 affichées, export complet)' : ' (1,000 shown, full export)') : ''}</span>
      </div>

      <Modal open={showCols} onClose={() => setShowCols(false)} title={fr ? 'Colonnes' : 'Columns'} description={fr ? 'Glissez pour réordonner, épinglez à gauche, masquez ce qui ne sert pas.' : 'Drag to reorder, pin to the start, hide what you don’t need.'}>
        <ul className="space-y-1">
          {cfg.columns.filter((c) => byKey.has(c.key)).map((c) => (
            <li key={c.key} draggable onDragStart={() => { dragKey.current = c.key; }} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragKey.current) moveCol(dragKey.current, c.key); dragKey.current = null; }}
              className="flex items-center gap-2 rounded-lg border border-ink-100 bg-white px-2 py-1.5">
              <GripVertical size={14} className="cursor-grab text-ink-300" aria-hidden />
              <span className={`flex-1 text-sm ${c.visible ? 'text-ink-800' : 'text-ink-400 line-through'}`}>{byKey.get(c.key)!.label}</span>
              <button className="btn-icon h-7 w-7" onClick={() => setCol(c.key, { pinned: !c.pinned })} aria-label={c.pinned ? (fr ? 'Désépingler' : 'Unpin') : (fr ? 'Épingler' : 'Pin')} title={c.pinned ? (fr ? 'Désépingler' : 'Unpin') : (fr ? 'Épingler' : 'Pin')}>{c.pinned ? <PinOff size={13} /> : <Pin size={13} />}</button>
              <button className="btn-icon h-7 w-7" onClick={() => setCol(c.key, { visible: !c.visible })} aria-label={c.visible ? (fr ? 'Masquer' : 'Hide') : (fr ? 'Afficher' : 'Show')}>{c.visible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
            </li>
          ))}
        </ul>
        {views.length > 0 && (
          <div className="mt-5">
            <p className="mb-2 text-xs font-semibold text-ink-500">{fr ? 'Vues enregistrées' : 'Saved views'}</p>
            <ul className="space-y-1">
              {views.map((v) => (
                <li key={v.id} className="flex items-center gap-2 text-sm">
                  {v.is_default && <Star size={12} className="text-warning-500" aria-label={fr ? 'Par défaut' : 'Default'} />}
                  <span className="flex-1">{v.name} <span className="text-xs text-ink-400">· {scopeLabel(v.scope)}</span></span>
                  {(v.owner_id === profile?.id || (v.scope !== 'personal' && ['owner', 'admin'].includes(profile?.role || ''))) && (
                    <button className="btn-icon h-7 w-7 hover:text-error-600" onClick={() => deleteView(v)} aria-label={fr ? 'Supprimer' : 'Delete'}><Trash2 size={13} /></button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>

      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title={fr ? 'Enregistrer la vue' : 'Save view'} description={fr ? 'Colonnes, ordre, largeurs, tri et filtres sont gardés.' : 'Columns, order, widths, sort and filters are kept.'}>
        <div className="space-y-3">
          <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom' : 'Name'}
            <input className="input mt-1" value={saveName} onChange={(e) => setSaveName(e.target.value)} maxLength={60} autoFocus />
          </label>
          <fieldset>
            <legend className="text-sm font-medium text-ink-700">{fr ? 'Visible par' : 'Visible to'}</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {(['personal', 'team', 'org'] as const).map((s) => (
                <label key={s} className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${s !== 'personal' && !manager ? 'opacity-50' : ''}`}>
                  <input type="radio" name="scope" checked={saveScope === s} disabled={s !== 'personal' && !manager} onChange={() => setSaveScope(s)} /> {scopeLabel(s)}
                </label>
              ))}
            </div>
            {!manager && <p className="mt-1 text-xs text-ink-500">{fr ? 'Les vues d’équipe et d’organisation sont réservées aux managers et administrateurs.' : 'Team and organization views are for managers and admins.'}</p>}
          </fieldset>
          {saveScope === 'team' && (
            <select className="input" value={teamId} onChange={(e) => setTeamId(e.target.value)} aria-label={fr ? 'Équipe' : 'Team'}>
              <option value="">{fr ? 'Choisir une équipe' : 'Pick a team'}</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={saveDefault} onChange={(e) => setSaveDefault(e.target.checked)} /> {saveScope === 'org' ? (fr ? 'Vue par défaut de l’organisation' : 'Organization default view') : (fr ? 'Ma vue par défaut' : 'My default view')}</label>
          {msg && <p className="text-sm text-error-600">{msg}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn-secondary btn-sm" onClick={() => setSaveOpen(false)}>{fr ? 'Annuler' : 'Cancel'}</button>
            <button className="btn-primary btn-sm" disabled={saving || !saveName.trim() || (saveScope === 'team' && !teamId)} onClick={saveView}>{saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {fr ? 'Enregistrer la vue' : 'Save view'}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
