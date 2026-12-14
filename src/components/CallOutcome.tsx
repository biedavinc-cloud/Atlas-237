import { useEffect, useState } from 'react';
import { ClipboardCheck, Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { Modal } from '@/components/Modal';
import { DEFAULT_DISPOSITIONS, type Disposition } from '@/lib/dispositionsData';

/** The workspace's call results (Workspace → "Résultats d'appel"), cached for a minute. */
let cache: { org: string; at: number; list: Disposition[] } | null = null;
export function useDispositions(): Disposition[] {
  const { organization } = useAuth();
  const org = organization?.id || '';
  const [list, setList] = useState<Disposition[]>(cache && cache.org === org ? cache.list : DEFAULT_DISPOSITIONS);
  useEffect(() => {
    if (!org) return;
    if (cache && cache.org === org && Date.now() - cache.at < 60_000) { setList(cache.list); return; }
    let alive = true;
    supabase.rpc('org_call_dispositions', { p_org: org }).then(({ data }) => {
      const l = Array.isArray(data) && data.length ? (data as Disposition[]) : DEFAULT_DISPOSITIONS;
      cache = { org, at: Date.now(), list: l };
      if (alive) setList(l);
    });
    return () => { alive = false; };
  }, [org]);
  return list;
}
export const resetDispositionsCache = () => { cache = null; };

export const KIND_STYLE: Record<string, string> = {
  positive: 'bg-success-50 text-success-700 ring-success-200',
  neutral: 'bg-ink-50 text-ink-700 ring-ink-200',
  negative: 'bg-error-50 text-error-700 ring-error-200',
};

export function DispositionBadge({ value, fr }: { value: unknown; fr: boolean }) {
  const list = useDispositions();
  if (!value) return null;
  const d = list.find((x) => x.key === value) || DEFAULT_DISPOSITIONS.find((x) => x.key === value);
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${KIND_STYLE[d?.kind || 'neutral']}`}>{d ? (fr ? d.fr : d.en) : String(value)}</span>;
}

function tomorrowAt10(): string {
  const d = new Date(Date.now() + 86_400_000); d.setHours(10, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Records the result of a call: either the call Atlas just placed (activityId), or a call made
 * outside Atlas (contactId / leadId: a new call activity is created). Server: log_call_outcome().
 */
export function CallOutcomeModal({ activityId, contactId, leadId, onClose, onSaved }: { activityId?: string | null; contactId?: string; leadId?: string; onClose: () => void; onSaved?: () => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const list = useDispositions();
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const [callback, setCallback] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const chosen = list.find((d) => d.key === key);
  function pick(d: Disposition) {
    setKey(d.key);
    if (d.callback && !callback) setCallback(tomorrowAt10());
  }
  async function save() {
    if (!chosen) { setErr(fr ? 'Choisissez un résultat.' : 'Choose a result.'); return; }
    setBusy(true); setErr('');
    const { error } = await supabase.rpc('log_call_outcome', {
      p_disposition: chosen.key, p_activity_id: activityId || null,
      p_contact_id: activityId ? null : contactId || null, p_lead_id: activityId ? null : leadId || null,
      p_note: note.trim() || null, p_callback_at: callback ? new Date(callback).toISOString() : null,
      p_duration_s: !activityId && Number(minutes) > 0 ? Math.round(Number(minutes) * 60) : null,
    });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    window.dispatchEvent(new Event('atlas:activity-logged'));
    onSaved?.();
    onClose();
  }
  return (
    <Modal open onClose={onClose} title={fr ? 'Résultat de l’appel' : 'Call result'} description={activityId ? (fr ? 'L’appel est lancé. Notez son résultat quand il se termine : il apparaît dans la chronologie et le centre de contact.' : 'The call has started. Record its result when it ends: it shows in the timeline and the contact center.') : (fr ? 'Pour un appel passé hors d’Atlas (téléphone de bureau, mobile).' : 'For a call made outside Atlas (desk phone, mobile).')}>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-700">{fr ? 'Résultat' : 'Result'}</legend>
        <div className="flex flex-wrap gap-2">
          {list.map((d) => (
            <button key={d.key} type="button" aria-pressed={key === d.key} onClick={() => pick(d)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition ${key === d.key ? `${KIND_STYLE[d.kind]} ring-2` : 'bg-white text-ink-600 ring-ink-200 hover:bg-ink-50'}`}>
              {fr ? d.fr : d.en}
            </button>
          ))}
        </div>
      </fieldset>
      {chosen?.dnc && <p className="mt-3 rounded-lg bg-warning-50 px-3 py-2 text-xs text-warning-800">{fr ? 'La fiche sera marquée « Ne plus appeler ».' : 'The record will be flagged “Do not call”.'}</p>}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Rappel (crée une tâche)' : 'Call-back (creates a task)'}
          <input type="datetime-local" className="input mt-1" value={callback} onChange={(e) => setCallback(e.target.value)} />
        </label>
        {!activityId && (
          <label className="block text-sm font-medium text-ink-700">{fr ? 'Durée (minutes)' : 'Duration (minutes)'}
            <input type="number" min="0" step="0.5" inputMode="decimal" className="input mt-1" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </label>
        )}
      </div>
      <label className="mt-3 block text-sm font-medium text-ink-700">{fr ? 'Note' : 'Note'}
        <textarea className="input mt-1 min-h-[80px]" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={fr ? 'Ce qui a été dit, prochaine étape…' : 'What was said, next step…'} />
      </label>
      {err && <p role="alert" className="mt-3 text-sm text-error-700">{err}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-secondary" onClick={onClose}>{activityId ? (fr ? 'Plus tard' : 'Later') : (fr ? 'Annuler' : 'Cancel')}</button>
        <button className="btn-primary" disabled={busy || !key} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer le résultat' : 'Save result'}</button>
      </div>
    </Modal>
  );
}

/** "Log a call" for calls made outside Atlas. */
export function LogCallButton({ contactId, leadId }: { contactId?: string; leadId?: string }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn-secondary btn-sm" onClick={() => setOpen(true)}><ClipboardCheck size={14} /> {fr ? 'Noter un appel' : 'Log a call'}</button>
      {open && <CallOutcomeModal contactId={contactId} leadId={leadId} onClose={() => setOpen(false)} />}
    </>
  );
}
