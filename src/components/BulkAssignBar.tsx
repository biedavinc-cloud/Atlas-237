import { useEffect, useMemo, useState } from 'react';
import { Loader2, Shuffle, UserCheck, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { usePlanAccess } from '@/lib/plans';

export type AssignTable = 'leads' | 'contacts' | 'deals' | 'traders_sales' | 'traders_retention';
interface Person { id: string; first_name: string | null; last_name: string | null; email: string | null; role: string | null }

let peopleCache: { org: string; list: Person[] } | null = null;
function useStaff(): Person[] {
  const { profile } = useAuth();
  const org = profile?.org_id || '';
  const [list, setList] = useState<Person[]>(peopleCache && peopleCache.org === org ? peopleCache.list : []);
  useEffect(() => {
    if (!org || (peopleCache && peopleCache.org === org)) return;
    supabase.from('profiles').select('id, first_name, last_name, email, role').eq('org_id', org).order('first_name').then(({ data }) => {
      const l = ((data || []) as Person[]).filter((p) => p.role !== 'inactive');
      peopleCache = { org, list: l };
      setList(l);
    });
  }, [org]);
  return list;
}
const nameOf = (p: Person) => [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || '—';

/** Who may assign in bulk (same rule as assign_records / distribute_records in SQL). */
export function useCanBulkAssign(table: AssignTable): boolean {
  const { profile } = useAuth();
  const { hasFeature } = usePlanAccess();
  const roleOk = ['owner', 'admin', 'manager'].includes(profile?.role || '');
  return roleOk && (table.startsWith('traders') ? hasFeature('brokerage') : hasFeature('workspaceControls'));
}

/**
 * Sticky bar shown when rows are selected: give them all to one person, or share them
 * out evenly (round robin) between several. Each assignee gets a notification.
 */
export function BulkAssignBar({ table, ids, onClear, onDone, tableChoice }: {
  table: AssignTable; ids: string[]; onClear: () => void; onDone: () => void;
  /** Traders: let the manager pick sales or retention agent. */
  tableChoice?: boolean;
}) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const staff = useStaff();
  const [target, setTarget] = useState<AssignTable>(table);
  const [mode, setMode] = useState<'one' | 'many'>('one');
  const [one, setOne] = useState('');
  const [many, setMany] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const sorted = useMemo(() => [...staff].sort((a, b) => nameOf(a).localeCompare(nameOf(b))), [staff]);
  if (!ids.length) return null;

  async function run() {
    setBusy(true); setMsg(null);
    const res = mode === 'one'
      ? await supabase.rpc('assign_records', { p_table: target, p_ids: ids, p_user: one === '__none' ? null : one })
      : await supabase.rpc('distribute_records', { p_table: target, p_ids: ids, p_users: Array.from(many) });
    setBusy(false);
    if (res.error) { setMsg({ ok: false, t: res.error.message }); return; }
    const n = Number(res.data) || 0;
    setMsg({ ok: true, t: fr ? `${n} fiche(s) attribuée(s).` : `${n} record(s) assigned.` });
    onDone();
    window.setTimeout(() => { setMsg(null); onClear(); }, 1800);
  }
  const ready = mode === 'one' ? Boolean(one) : many.size > 0;

  return (
    <div role="region" aria-label={fr ? 'Attribution groupée' : 'Bulk assignment'} className="sticky bottom-3 z-20 mt-3 rounded-xl border border-primary-200 bg-white p-3 shadow-pop">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-primary-50 px-2.5 py-1 text-xs font-semibold text-primary-700">{ids.length} {fr ? 'sélectionné(s)' : 'selected'}</span>
        {tableChoice && (
          <select className="input h-9 w-auto text-sm" value={target} onChange={(e) => setTarget(e.target.value as AssignTable)} aria-label={fr ? 'Rôle' : 'Role'}>
            <option value="traders_sales">{fr ? 'Agent de vente' : 'Sales agent'}</option>
            <option value="traders_retention">{fr ? 'Agent de rétention' : 'Retention agent'}</option>
          </select>
        )}
        <div className="inline-flex rounded-lg bg-ink-100 p-0.5" role="tablist">
          <button role="tab" aria-selected={mode === 'one'} onClick={() => setMode('one')} className={`rounded-md px-2.5 py-1 text-xs font-semibold ${mode === 'one' ? 'bg-white text-ink-900 shadow-card' : 'text-ink-600'}`}><UserCheck size={13} className="me-1 inline" />{fr ? 'À une personne' : 'To one person'}</button>
          <button role="tab" aria-selected={mode === 'many'} onClick={() => setMode('many')} className={`rounded-md px-2.5 py-1 text-xs font-semibold ${mode === 'many' ? 'bg-white text-ink-900 shadow-card' : 'text-ink-600'}`}><Shuffle size={13} className="me-1 inline" />{fr ? 'Répartir' : 'Share out'}</button>
        </div>
        {mode === 'one' && (
          <select className="input h-9 w-auto min-w-[12rem] text-sm" value={one} onChange={(e) => setOne(e.target.value)} aria-label={fr ? 'Attribuer à' : 'Assign to'}>
            <option value="">{fr ? 'Attribuer à…' : 'Assign to…'}</option>
            {sorted.map((p) => <option key={p.id} value={p.id}>{nameOf(p)}</option>)}
            <option value="__none">{fr ? '— Personne (retirer)' : '— Nobody (unassign)'}</option>
          </select>
        )}
        <button className="btn-primary btn-sm" disabled={busy || !ready} onClick={run}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Appliquer' : 'Apply'}</button>
        <button className="btn-icon ms-auto h-8 w-8" onClick={onClear} aria-label={fr ? 'Annuler la sélection' : 'Clear selection'}><X size={15} /></button>
      </div>
      {mode === 'many' && (
        <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {sorted.map((p) => {
            const on = many.has(p.id);
            return <button key={p.id} type="button" aria-pressed={on} onClick={() => setMany((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${on ? 'bg-primary-50 text-primary-700 ring-primary-200' : 'text-ink-600 ring-ink-200 hover:bg-ink-50'}`}>{nameOf(p)}</button>;
          })}
          <span className="self-center text-xs text-ink-500">{fr ? 'Les fiches sont réparties à tour de rôle.' : 'Records are shared out in turn.'}</span>
        </div>
      )}
      {msg && <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-success-700' : 'text-error-600'}`}>{msg.t}</p>}
    </div>
  );
}
