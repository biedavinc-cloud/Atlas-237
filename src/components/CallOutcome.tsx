import { useEffect, useState } from 'react';
import { ClipboardCheck, Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { Modal } from '@/components/Modal';
import { DEFAULT_DISPOSITIONS, suggestDispositions, type Disposition, type InteractionKind } from '@/lib/dispositionsData';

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

/** Workspace → "Statut obligatoire après chaque interaction" (on unless an admin turned it off). */
export function useRequireOutcome(): boolean {
  const { organization } = useAuth();
  const ws = (organization as unknown as { workspace_settings?: { require_outcome?: boolean } } | null)?.workspace_settings;
  return ws?.require_outcome !== false;
}

const KIND_TITLE: Record<InteractionKind, { fr: string; en: string }> = {
  call: { fr: 'Statut de l’appel', en: 'Call status' },
  email: { fr: 'Statut après l’e-mail', en: 'Status after the e-mail' },
  whatsapp: { fr: 'Statut après le WhatsApp', en: 'Status after the WhatsApp' },
  sms: { fr: 'Statut après le SMS', en: 'Status after the SMS' },
  telegram: { fr: 'Statut après le message Telegram', en: 'Status after the Telegram message' },
  meeting: { fr: 'Statut après le rendez-vous', en: 'Status after the meeting' },
  note: { fr: 'Statut du client', en: 'Client status' },
};

/**
 * Sets the status of an interaction (a call, an e-mail, a message, a meeting, a note): either the
 * interaction just recorded (activityId), or one made outside Atlas (contactId / leadId: a new
 * activity is created). The status becomes the client's current status. Server:
 * log_interaction_outcome() (log_call_outcome() for a call with a typed duration).
 * When the workspace requires it, the dialog can only be closed by choosing a status.
 */
export function OutcomeModal({ kind = 'call', activityId, contactId, leadId, onClose, onSaved, optional }: {
  kind?: InteractionKind; activityId?: string | null; contactId?: string; leadId?: string;
  onClose: () => void; onSaved?: () => void; optional?: boolean;
}) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const list = useDispositions();
  const required = useRequireOutcome() && !optional && Boolean(activityId);
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const [callback, setCallback] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [previous, setPrevious] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      let c = contactId || null, l = leadId || null;
      if (activityId && !c && !l) {
        const { data } = await supabase.from('activities').select('contact_id, lead_id').eq('id', activityId).maybeSingle();
        c = (data?.contact_id as string) || null; l = (data?.lead_id as string) || null;
      }
      const { data: rec } = c ? await supabase.from('contacts_v').select('last_outcome').eq('id', c).maybeSingle()
        : l ? await supabase.from('leads_v').select('last_outcome').eq('id', l).maybeSingle() : { data: null };
      if (alive) setPrevious(((rec as { last_outcome?: string } | null)?.last_outcome) || null);
    })();
    return () => { alive = false; };
  }, [activityId, contactId, leadId]);
  const { suggested, others } = suggestDispositions(list, kind, previous);
  const chosen = list.find((d) => d.key === key);
  const prevD = previous ? list.find((d) => d.key === previous) : undefined;
  function pick(d: Disposition) {
    setKey(d.key);
    if (d.callback && !callback) setCallback(tomorrowAt10());
  }
  async function save() {
    if (!chosen) { setErr(fr ? 'Choisissez un statut.' : 'Choose a status.'); return; }
    setBusy(true); setErr('');
    const common = { p_disposition: chosen.key, p_activity_id: activityId || null, p_contact_id: activityId ? null : contactId || null, p_lead_id: activityId ? null : leadId || null, p_note: note.trim() || null, p_callback_at: callback ? new Date(callback).toISOString() : null };
    const { error } = kind === 'call'
      ? await supabase.rpc('log_call_outcome', { ...common, p_duration_s: !activityId && Number(minutes) > 0 ? Math.round(Number(minutes) * 60) : null })
      : await supabase.rpc('log_interaction_outcome', { ...common, p_kind: kind });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    window.dispatchEvent(new Event('atlas:activity-logged'));
    window.dispatchEvent(new Event('atlas:outcome-saved'));
    onSaved?.();
    onClose();
  }
  const chip = (d: Disposition) => (
    <button key={d.key} type="button" aria-pressed={key === d.key} onClick={() => pick(d)}
      className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition ${key === d.key ? `${KIND_STYLE[d.kind]} ring-2` : 'bg-white text-ink-600 ring-ink-200 hover:bg-ink-50'}`}>
      {fr ? d.fr : d.en}
    </button>
  );
  const t = KIND_TITLE[kind];
  return (
    <Modal open onClose={required ? () => setErr(fr ? 'Choisissez un statut pour continuer.' : 'Choose a status to continue.') : onClose} title={fr ? t.fr : t.en}
      description={activityId ? (fr ? 'Indiquez où en est le client : ce statut devient son statut actuel et apparaît dans la chronologie.' : 'Say where the client stands: this becomes their current status and shows in the timeline.') : (fr ? 'Pour un échange fait hors d’Atlas (téléphone de bureau, mobile, rendez-vous).' : 'For an exchange made outside Atlas (desk phone, mobile, meeting).')}>
      {prevD && <p className="mb-3 text-xs text-ink-500">{fr ? 'Statut actuel' : 'Current status'} : <DispositionBadge value={prevD.key} fr={fr} /></p>}
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-700">{fr ? 'Suggestions' : 'Suggestions'}</legend>
        <div className="flex flex-wrap gap-2">{(suggested.length ? suggested : others).map(chip)}</div>
      </fieldset>
      {suggested.length > 0 && others.length > 0 && (
        <fieldset className="mt-3">
          <legend className="mb-2 text-sm font-medium text-ink-700">{fr ? 'Autres statuts' : 'Other statuses'}</legend>
          <div className="flex flex-wrap gap-2">{others.map(chip)}</div>
        </fieldset>
      )}
      {chosen?.dnc && <p className="mt-3 rounded-lg bg-warning-50 px-3 py-2 text-xs text-warning-800">{fr ? 'La fiche sera marquée « Ne plus contacter ».' : 'The record will be flagged “Do not contact”.'}</p>}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Relance (crée une tâche)' : 'Follow-up (creates a task)'}
          <input type="datetime-local" className="input mt-1" value={callback} onChange={(e) => setCallback(e.target.value)} />
        </label>
        {kind === 'call' && !activityId && (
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
        {!required && <button className="btn-secondary" onClick={onClose}>{activityId ? (fr ? 'Plus tard' : 'Later') : (fr ? 'Annuler' : 'Cancel')}</button>}
        <button className="btn-primary" disabled={busy || !key} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer le statut' : 'Save status'}</button>
      </div>
    </Modal>
  );
}

/** The call variant (click-to-call, "Log a call"). */
export function CallOutcomeModal(props: { activityId?: string | null; contactId?: string; leadId?: string; onClose: () => void; onSaved?: () => void }) {
  return <OutcomeModal kind="call" {...props} />;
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
