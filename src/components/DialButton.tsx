import { useEffect, useRef, useState } from 'react';
import { Loader2, PhoneOutgoing } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { callFunction } from '@/lib/functions';
import { usePlanAccess } from '@/lib/plans';
import { CallOutcomeModal } from '@/components/CallOutcome';

/**
 * Click-to-call through the org's dialers (3CX, Voiso, Squaretalk, VICIdial, GoAutoDial):
 * the call starts on the agent's own extension. Hidden when no dialer can call or the
 * agent has no extension. The phone number never reaches the browser (resolved server side).
 */
interface Dialer { id: string; label: string; provider: string; my_extension: string | null }
let cache: { at: number; list: Dialer[] } | null = null;

export function DialButton({ contactId, leadId, hasPhone }: { contactId?: string; leadId?: string; hasPhone: boolean }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const { hasFeature } = usePlanAccess();
  const allowed = hasFeature('brokerage');
  const [dialers, setDialers] = useState<Dialer[]>(cache?.list ?? []);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [outcomeFor, setOutcomeFor] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!allowed || !hasPhone) return;
    if (cache && Date.now() - cache.at < 60_000) { setDialers(cache.list); return; }
    let alive = true;
    callFunction<{ dialers?: Dialer[] }>('telephony-connector', { action: 'list' }).then((r) => {
      const list = (r.ok ? r.dialers : []) || [];
      cache = { at: Date.now(), list };
      if (alive) setDialers(list);
    });
    return () => { alive = false; };
  }, [allowed, hasPhone]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const mine = dialers.filter((d) => d.my_extension);
  if (!allowed || !hasPhone || !mine.length) return null;
  async function dial(d: Dialer) {
    setOpen(false); setBusy(true); setMsg(null);
    const r = await callFunction<{ activity_id?: string | null }>('telephony-connector', { action: 'dial', connection_id: d.id, ...(leadId ? { lead_id: leadId } : { contact_id: contactId }) });
    setBusy(false);
    setMsg({ ok: r.ok, t: r.msg || (r.ok ? 'OK' : 'Erreur') });
    if (r.ok) window.dispatchEvent(new Event('atlas:activity-logged'));
    if (r.ok && r.activity_id) setOutcomeFor(r.activity_id);
    setTimeout(() => setMsg(null), 6000);
  }
  return (
    <div className="relative" ref={ref}>
      <button className="btn-primary btn-sm" disabled={busy} onClick={() => (mine.length === 1 ? dial(mine[0]) : setOpen((o) => !o))} aria-haspopup={mine.length > 1 ? 'menu' : undefined} aria-expanded={mine.length > 1 ? open : undefined}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : <PhoneOutgoing size={14} />} {fr ? 'Appeler' : 'Call'}
      </button>
      {open && (
        <div role="menu" className="absolute end-0 z-30 mt-1 w-56 rounded-lg border border-ink-100 bg-white p-1 shadow-pop">
          {mine.map((d) => <button key={d.id} role="menuitem" onClick={() => dial(d)} className="block w-full rounded-md px-3 py-2 text-start text-sm hover:bg-ink-50">{d.label} <span className="text-xs text-ink-400">· {fr ? 'poste' : 'ext.'} {d.my_extension}</span></button>)}
        </div>
      )}
      {outcomeFor && <CallOutcomeModal activityId={outcomeFor} onClose={() => setOutcomeFor(null)} />}
      {msg && <p role="status" className={`absolute end-0 z-30 mt-1 w-72 rounded-lg px-3 py-2 text-xs shadow-pop ${msg.ok ? 'bg-success-50 text-success-700' : 'bg-error-50 text-error-700'}`}>{msg.t}</p>}
    </div>
  );
}
