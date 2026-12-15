import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

export interface EmailSender { id: string; address: string; display_name: string | null; is_default: boolean; inbound_routed: boolean }

/** The workspace's own sending addresses (migration 078), default first. */
export function useEmailSenders(reloadKey = 0) {
  const [senders, setSenders] = useState<EmailSender[] | null>(null);
  useEffect(() => {
    let alive = true;
    supabase.from('email_senders').select('id, address, display_name, is_default, inbound_routed')
      .order('is_default', { ascending: false }).order('created_at')
      .then(({ data }) => { if (alive) setSenders((data || []) as EmailSender[]); });
    return () => { alive = false; };
  }, [reloadKey]);
  return senders;
}

export const senderLabel = (s: EmailSender) => (s.display_name ? `${s.display_name} <${s.address}>` : s.address);

/** "From" picker. Renders nothing when the workspace has fewer than two addresses. */
export function SenderSelect({ senders, value, onChange, fr, className = '' }: { senders: EmailSender[] | null; value: string; onChange: (id: string) => void; fr: boolean; className?: string }) {
  if (!senders || senders.length < 2) return null;
  return (
    <label className={`flex items-center gap-2 text-sm text-ink-600 ${className}`}>
      <span className="shrink-0">{fr ? 'De' : 'From'}</span>
      <select className="input h-9 text-sm" value={value || senders[0].id} onChange={(e) => onChange(e.target.value)} aria-label={fr ? 'Adresse d’envoi' : 'Sending address'}>
        {senders.map((s) => <option key={s.id} value={s.id}>{senderLabel(s)}</option>)}
      </select>
    </label>
  );
}
