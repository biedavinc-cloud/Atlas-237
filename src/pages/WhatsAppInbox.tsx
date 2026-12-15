import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, CheckCheck, Clock, Loader2, MessageCircle, Search, Send, UserPlus, XCircle, AlertCircle, FileText, RotateCcw, Mail, Link2 } from 'lucide-react';
import { useEmailSenders, SenderSelect } from '@/components/EmailSenders';
import { TemplatePicker, fillTemplate, useTemplateVars } from '@/components/EmailTemplates';
import { OutcomeModal } from '@/components/CallOutcome';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { callFunction } from '@/lib/functions';
import { Modal } from '@/components/Modal';
import { Avatar } from '@/components/Avatar';
import { BrokerageGate, useTeamPeople, personName } from '@/pages/BrokeragePages';
import { ago } from '@/lib/brokerage';

/**
 * Unified inbox (067 + 076): WhatsApp (official Cloud API), Telegram (workspace bot) and e-mail
 * (workspace inbound address) in one list. Conversations are visible
 * through RLS (managers: all; agents: theirs + unassigned of their team).
 * Free text is only allowed within 24 h of the client's last message; outside,
 * WhatsApp requires an approved template, picked from the WABA's list.
 */
type Channel = 'whatsapp' | 'telegram' | 'email';
interface Conv { id: string; channel: Channel; channel_id: string | null; subject: string | null; number_id: string | null; wa_id: string; contact_id: string | null; profile_name: string | null; assigned_to: string | null; status: string; last_inbound_at: string | null; last_message_at: string | null; last_preview: string | null; unread: number }
interface Msg { id: string; direction: string; type: string; body: string | null; media: Record<string, unknown> | null; template: string | null; status: string; error: string | null; sent_by: string | null; created_at: string }
interface Tpl { name: string; language: string; category: string; text: string; params: number }

const WINDOW = 24 * 3600_000;
export const CHANNEL_META: Record<Channel, { fr: string; en: string; color: string; dot: string }> = {
  whatsapp: { fr: 'WhatsApp', en: 'WhatsApp', color: 'bg-success-600', dot: 'bg-success-500' },
  telegram: { fr: 'Telegram', en: 'Telegram', color: 'bg-sky-500', dot: 'bg-sky-500' },
  email: { fr: 'E-mail', en: 'E-mail', color: 'bg-primary-600', dot: 'bg-primary-500' },
};
const remote = (c: Conv) => (c.channel === 'whatsapp' ? `+${c.wa_id}` : c.channel === 'telegram' ? `Telegram ${c.wa_id}` : c.wa_id);

export function WhatsAppInboxPage() {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const people = useTeamPeople();
  const [params, setParams] = useSearchParams();
  const [convs, setConvs] = useState<Conv[]>([]);
  const [numbers, setNumbers] = useState<{ id: string; label: string; display_number: string | null }[]>([]);
  const [channels, setChannels] = useState<{ id: string; kind: string; label: string }[]>([]);
  const [chan, setChan] = useState<'' | Channel>('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'mine' | 'unassigned' | 'all' | 'closed'>('all');
  const [q, setQ] = useState('');
  const active = params.get('c');
  const lead = ['owner', 'admin', 'manager', 'qc'].includes(profile?.role || '');

  const load = useCallback(async () => {
    const [{ data }, { data: nums }, { data: chs }] = await Promise.all([
      supabase.from('wa_conversations').select('id,channel,channel_id,subject,number_id,wa_id,contact_id,profile_name,assigned_to,status,last_inbound_at,last_message_at,last_preview,unread').order('last_message_at', { ascending: false, nullsFirst: false }).limit(500),
      supabase.from('whatsapp_numbers').select('id,label,display_number'),
      supabase.from('messaging_channels').select('id,kind,label'),
    ]);
    setConvs(((data || []) as Conv[]).map((c) => ({ ...c, channel: c.channel || 'whatsapp' })));
    setNumbers((nums || []) as typeof numbers); setChannels((chs || []) as typeof channels); setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const ch = supabase.channel('wa-inbox').on('postgres_changes', { event: '*', schema: 'public', table: 'wa_conversations' }, () => { clearTimeout(t); t = setTimeout(load, 400); }).subscribe();
    return () => { clearTimeout(t); supabase.removeChannel?.(ch); };
  }, [load]);

  const shown = useMemo(() => convs.filter((c) => {
    if (filter === 'closed' ? c.status !== 'closed' : c.status === 'closed') return false;
    if (filter === 'mine' && c.assigned_to !== profile?.id) return false;
    if (filter === 'unassigned' && c.assigned_to) return false;
    if (chan && c.channel !== chan) return false;
    if (q.trim()) { const s = q.toLowerCase(); return (c.profile_name || '').toLowerCase().includes(s) || c.wa_id.toLowerCase().includes(s) || (c.subject || '').toLowerCase().includes(s) || (c.last_preview || '').toLowerCase().includes(s); }
    return true;
  }), [convs, filter, q, profile?.id, chan]);
  const conv = convs.find((c) => c.id === active) || null;
  const counts = { mine: convs.filter((c) => c.status !== 'closed' && c.assigned_to === profile?.id).length, unassigned: convs.filter((c) => c.status !== 'closed' && !c.assigned_to).length };

  return (
    <BrokerageGate>
      <div className="animate-fade-in">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold text-ink-900">{fr ? 'Boîte de réception' : 'Inbox'}</h1>
            <p className="text-sm text-ink-500">{fr ? 'WhatsApp, Telegram et e-mail au même endroit. Sur WhatsApp, réponse libre pendant 24 h après le dernier message du client, modèle approuvé ensuite.' : 'WhatsApp, Telegram and e-mail in one place. On WhatsApp, free replies within 24 h of the client’s last message, approved template after that.'}</p>
          </div>
          {lead && <Link to="/app/whatsapp-numbers" className="btn-secondary btn-sm">{fr ? 'Canaux' : 'Channels'}</Link>}
        </div>
        {!loading && numbers.length === 0 && channels.length === 0 && convs.length === 0 ? (
          <div className="card p-8 text-center text-sm text-ink-600"><MessageCircle size={24} className="mx-auto mb-2 text-ink-300" />{fr ? 'Aucun canal connecté. Un administrateur ajoute un numéro WhatsApp ou un bot Telegram dans Canaux. Les e-mails envoyés à l’adresse de réception de l’espace (Workspace) arrivent ici aussi.' : 'No channel connected. An admin adds a WhatsApp number or a Telegram bot in Channels. E-mails sent to the workspace inbound address (Workspace) land here too.'}</div>
        ) : (
          <div className="card grid h-[calc(100vh-13rem)] min-h-[480px] overflow-hidden md:grid-cols-[320px_1fr]">
            <aside className={`flex min-h-0 flex-col border-e border-ink-100 ${conv ? 'hidden md:flex' : 'flex'}`}>
              <div className="space-y-2 border-b border-ink-100 p-3">
                <div className="relative"><Search size={14} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-400" /><input className="input h-9 ps-8 text-sm" placeholder={fr ? 'Nom, numéro, message…' : 'Name, number, message…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label={fr ? 'Rechercher' : 'Search'} /></div>
                <div className="flex gap-1 overflow-x-auto text-xs" role="group" aria-label={fr ? 'Canal' : 'Channel'}>
                  {(['', 'whatsapp', 'telegram', 'email'] as const).map((k) => (
                    <button key={k || 'all'} aria-pressed={chan === k} onClick={() => setChan(k)} className={`whitespace-nowrap rounded-md px-2 py-0.5 font-semibold ring-1 ring-inset ${chan === k ? 'bg-primary-50 text-primary-700 ring-primary-200' : 'text-ink-600 ring-ink-200 hover:bg-ink-50'}`}>{k ? CHANNEL_META[k][fr ? 'fr' : 'en'] : (fr ? 'Tous les canaux' : 'All channels')}</button>
                  ))}
                </div>
                <div className="flex gap-1 overflow-x-auto text-xs" role="tablist">
                  {([['all', fr ? 'Ouvertes' : 'Open'], ['mine', `${fr ? 'Les miennes' : 'Mine'} ${counts.mine ? `· ${counts.mine}` : ''}`], ['unassigned', `${fr ? 'Non assignées' : 'Unassigned'} ${counts.unassigned ? `· ${counts.unassigned}` : ''}`], ['closed', fr ? 'Fermées' : 'Closed']] as const).map(([k, l]) => (
                    <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} className={`whitespace-nowrap rounded-full px-3 py-1 font-semibold ${filter === k ? 'bg-ink-900 text-white' : 'bg-ink-50 text-ink-600 hover:bg-ink-100'}`}>{l}</button>
                  ))}
                </div>
              </div>
              <ul className="min-h-0 flex-1 divide-y divide-ink-50 overflow-y-auto">
                {loading && <li className="p-6 text-center"><Loader2 size={18} className="mx-auto animate-spin text-ink-400" /></li>}
                {!loading && shown.length === 0 && <li className="p-6 text-center text-sm text-ink-500">{fr ? 'Aucune conversation.' : 'No conversation.'}</li>}
                {shown.map((c) => {
                  const open = c.channel !== 'whatsapp' || (c.last_inbound_at && Date.now() - Date.parse(c.last_inbound_at) < WINDOW);
                  return (
                    <li key={c.id}>
                      <button onClick={() => setParams({ c: c.id })} className={`flex w-full gap-3 px-3 py-3 text-start hover:bg-ink-50 ${active === c.id ? 'bg-primary-50/60' : ''}`}>
                        <Avatar name={c.profile_name || c.wa_id} size={36} className={CHANNEL_META[c.channel].color} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className={`truncate text-sm ${c.unread ? 'font-bold text-ink-900' : 'font-semibold text-ink-800'}`}>{c.profile_name || remote(c)}</span>
                            <span className="flex-none text-[11px] text-ink-400">{c.last_message_at ? ago(c.last_message_at, fr) : ''}</span>
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5">
                            <span className={`truncate text-xs ${c.unread ? 'text-ink-800' : 'text-ink-500'}`}>{c.last_preview || '—'}</span>
                            {c.unread > 0 && <span className="ms-auto flex-none rounded-full bg-success-600 px-1.5 text-[10px] font-bold leading-4 text-white">{c.unread}</span>}
                          </span>
                          <span className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-400">
                            <span className={`h-1.5 w-1.5 rounded-full ${CHANNEL_META[c.channel].dot}`} aria-hidden />{CHANNEL_META[c.channel][fr ? 'fr' : 'en']}{c.channel === 'whatsapp' && !open ? <span>· {fr ? 'modèle requis' : 'template required'}</span> : null}
                            {c.assigned_to ? <span className="truncate">· {personName(people.find((p) => p.id === c.assigned_to))}</span> : <span>· {fr ? 'non assignée' : 'unassigned'}</span>}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>
            <section className={`min-h-0 ${conv ? 'flex' : 'hidden md:flex'} flex-col`}>
              {conv ? <Thread key={conv.id} conv={conv} people={people} lead={lead} onBack={() => setParams({})} onChanged={load} numberLabel={(conv.channel === 'whatsapp' ? numbers.find((n) => n.id === conv.number_id)?.label : channels.find((x) => x.id === conv.channel_id)?.label) || ''} /> : (
                <div className="m-auto p-8 text-center text-sm text-ink-500"><MessageCircle size={28} className="mx-auto mb-2 text-ink-300" />{fr ? 'Choisissez une conversation.' : 'Pick a conversation.'}</div>
              )}
            </section>
          </div>
        )}
      </div>
    </BrokerageGate>
  );
}

function Thread({ conv, people, lead, onBack, onChanged, numberLabel }: { conv: Conv; people: ReturnType<typeof useTeamPeople>; lead: boolean; onBack: () => void; onChanged: () => void; numberLabel: string }) {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tplOpen, setTplOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const wa = conv.channel === 'whatsapp';
  const windowOpen = !wa || Boolean(conv.last_inbound_at && Date.now() - Date.parse(conv.last_inbound_at) < WINDOW);
  const [subject, setSubject] = useState('');
  const senders = useEmailSenders();
  const [senderId, setSenderId] = useState('');
  const [outcomeFor, setOutcomeFor] = useState<string | null>(null);
  const vars = useTemplateVars({ name: conv.profile_name });
  const [linking, setLinking] = useState(false);
  const left = conv.last_inbound_at ? WINDOW - (Date.now() - Date.parse(conv.last_inbound_at)) : 0;

  const load = useCallback(async () => {
    const { data } = await supabase.from('wa_messages').select('id,direction,type,body,media,template,status,error,sent_by,created_at').eq('conversation_id', conv.id).order('created_at').limit(500);
    setMsgs((data || []) as Msg[]);
    setTimeout(() => bottom.current?.scrollIntoView({ block: 'end' }), 30);
  }, [conv.id]);
  useEffect(() => { load(); if (conv.unread) callFunction('telephony-connector', { action: 'wa_read', conversation_id: conv.id }).then(onChanged); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ch = supabase.channel(`wa-thread-${conv.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'wa_messages', filter: `conversation_id=eq.${conv.id}` }, () => load()).subscribe();
    return () => { supabase.removeChannel?.(ch); };
  }, [conv.id, load]);

  async function send() {
    if (!text.trim()) return;
    setBusy(true); setErr(null);
    const r = await callFunction<{ window_closed?: boolean; activity_id?: string | null }>('telephony-connector', { action: 'wa_send', conversation_id: conv.id, text, ...(conv.channel === 'email' && subject.trim() ? { subject: subject.trim() } : {}), ...(conv.channel === 'email' && senderId ? { sender_id: senderId } : {}) });
    setBusy(false);
    if (!r.ok) { setErr(r.msg || 'Erreur'); if (r.window_closed) setTplOpen(true); return; }
    setText(''); setSubject(''); load(); onChanged();
    if (r.activity_id) setOutcomeFor(r.activity_id);
  }
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setErr(null);
    const r = await callFunction('telephony-connector', { action, conversation_id: conv.id, ...extra });
    if (!r.ok) setErr(r.msg || 'Erreur'); else onChanged();
  }

  return (
    <>
      <header className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
        <button className="btn-icon md:hidden" onClick={onBack} aria-label={fr ? 'Retour' : 'Back'}><ArrowLeft size={16} /></button>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-ink-900">{conv.profile_name || remote(conv)}</p>
          <p className="truncate text-xs text-ink-500">{CHANNEL_META[conv.channel][fr ? 'fr' : 'en']} · {remote(conv)} · {numberLabel}{conv.contact_id
            ? <> · <Link to={`/app/contacts/${conv.contact_id}`} className="font-semibold text-primary-700 hover:underline">{fr ? 'fiche' : 'record'}</Link></>
            : <> · <button className="font-semibold text-primary-700 hover:underline" onClick={() => setLinking(true)}><Link2 size={11} className="inline" /> {fr ? 'lier à une fiche' : 'link to a record'}</button></>}</p>
          {conv.channel === 'email' && conv.subject && <p className="truncate text-xs font-medium text-ink-700">{conv.subject}</p>}
        </div>
        {lead ? (
          <select className="input h-8 w-auto text-xs" value={conv.assigned_to || ''} onChange={(e) => act('wa_assign', { user_id: e.target.value || null })} aria-label={fr ? 'Assigner' : 'Assign'}>
            <option value="">{fr ? 'Non assignée' : 'Unassigned'}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}
          </select>
        ) : !conv.assigned_to ? (
          <button className="btn-secondary btn-sm" onClick={() => act('wa_assign', { user_id: profile?.id })}><UserPlus size={13} /> {fr ? 'Prendre' : 'Take'}</button>
        ) : null}
        <button className="btn-secondary btn-sm" onClick={() => act('wa_status', { status: conv.status === 'closed' ? 'open' : 'closed' })}>{conv.status === 'closed' ? <><RotateCcw size={13} /> {fr ? 'Rouvrir' : 'Reopen'}</> : <><XCircle size={13} /> {fr ? 'Fermer' : 'Close'}</>}</button>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-ink-50/50 p-4">
        {msgs.length === 0 && <p className="py-8 text-center text-sm text-ink-500">{fr ? 'Pas encore de message.' : 'No message yet.'}</p>}
        {msgs.map((m) => {
          const out = m.direction === 'outbound';
          return (
            <div key={m.id} className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-card ${out ? 'rounded-ee-sm bg-success-50 text-ink-900' : 'rounded-es-sm bg-white text-ink-900'}`}>
                {m.template && <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold text-success-700"><FileText size={11} /> {m.template}</p>}
                {m.type === 'email' && m.media?.subject ? <p className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-primary-700"><Mail size={11} /> {String(m.media.subject)}</p> : null}
                {m.body ? <p className="whitespace-pre-wrap break-words">{m.body}</p> : <p className="italic text-ink-500">[{m.type}]</p>}
                {Array.isArray(m.media?.attachments) && (m.media!.attachments as string[]).length > 0 && <p className="mt-1 text-[11px] text-ink-500">📎 {(m.media!.attachments as string[]).join(', ')}</p>}
                <p className="mt-1 flex items-center justify-end gap-1 text-[10px] text-ink-400">
                  {out && m.sent_by ? <span>{personName(people.find((p) => p.id === m.sent_by))} ·</span> : null}
                  {new Date(m.created_at).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })}
                  {out && (m.status === 'read' ? <CheckCheck size={12} className="text-primary-600" aria-label={fr ? 'Lu' : 'Read'} /> : m.status === 'delivered' ? <CheckCheck size={12} aria-label={fr ? 'Distribué' : 'Delivered'} /> : m.status === 'sent' ? <Check size={12} aria-label={fr ? 'Envoyé' : 'Sent'} /> : m.status === 'failed' ? <AlertCircle size={12} className="text-error-600" aria-label={fr ? 'Échec' : 'Failed'} /> : <Clock size={12} />)}
                </p>
                {m.status === 'failed' && m.error && <p className="mt-0.5 text-[11px] text-error-600">{m.error}</p>}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      <footer className="border-t border-ink-100 p-3">
        {wa && <p className={`mb-2 flex items-center gap-1.5 text-xs ${windowOpen ? 'text-success-700' : 'text-warning-700'}`}><Clock size={12} />{windowOpen ? (fr ? `Fenêtre de 24 h ouverte encore ${Math.max(1, Math.floor(left / 3600_000))} h` : `24 h window open for ${Math.max(1, Math.floor(left / 3600_000))} more h`) : (fr ? 'Fenêtre de 24 h fermée : seul un modèle approuvé peut être envoyé.' : '24 h window closed: only an approved template can be sent.')}</p>}
        {conv.channel === 'email' && <div className="mb-2 flex flex-wrap gap-2"><SenderSelect senders={senders} value={senderId} onChange={setSenderId} fr={fr} /><TemplatePicker fr={fr} onPick={(t) => { if (t.subject) setSubject(fillTemplate(t.subject, vars)); setText(fillTemplate(t.body, vars)); }} /></div>}
        {conv.channel === 'email' && <input className="input mb-2 h-9 text-sm" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} placeholder={conv.subject ? `${fr ? 'Objet' : 'Subject'} : ${/^re:/i.test(conv.subject) ? conv.subject : `Re: ${conv.subject}`}` : (fr ? 'Objet' : 'Subject')} aria-label={fr ? 'Objet' : 'Subject'} />}
        {err && <p className="mb-2 rounded-lg bg-error-50 px-3 py-2 text-xs text-error-700">{err}</p>}
        <div className="flex items-end gap-2">
          {wa && <button className="btn-secondary btn-sm" onClick={() => setTplOpen(true)} title={fr ? 'Envoyer un modèle' : 'Send a template'}><FileText size={14} /> <span className="hidden sm:inline">{fr ? 'Modèle' : 'Template'}</span></button>}
          <textarea className={`input flex-1 resize-none text-sm ${conv.channel === 'email' ? 'min-h-[96px]' : 'min-h-[42px]'}`} rows={conv.channel === 'email' ? 4 : 1} disabled={!windowOpen} value={text} maxLength={conv.channel === 'email' ? 20000 : 4096}
            placeholder={windowOpen ? (fr ? 'Votre réponse… (Entrée pour envoyer, Maj+Entrée pour une ligne)' : 'Your reply… (Enter to send, Shift+Enter for a new line)') : (fr ? 'Utilisez un modèle' : 'Use a template')}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && conv.channel !== 'email') { e.preventDefault(); send(); } }} aria-label={fr ? 'Message' : 'Message'} />
          <button className="btn-primary btn-sm" disabled={busy || !windowOpen || !text.trim()} onClick={send} aria-label={fr ? 'Envoyer' : 'Send'}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}</button>
        </div>
      </footer>
      {linking && <LinkContactModal onClose={() => setLinking(false)} onPick={async (id) => { setLinking(false); await act('wa_link_contact', { contact_id: id }); }} />}
      {tplOpen && <TemplateModal conv={conv} onClose={() => setTplOpen(false)} onSent={(id) => { setTplOpen(false); load(); onChanged(); if (id) setOutcomeFor(id); }} />}
      {outcomeFor && <OutcomeModal kind={conv.channel} activityId={outcomeFor} onClose={() => setOutcomeFor(null)} />}
    </>
  );
}

function TemplateModal({ conv, onClose, onSent }: { conv: Conv; onClose: () => void; onSent: (activityId?: string | null) => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [tpls, setTpls] = useState<Tpl[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pick, setPick] = useState<Tpl | null>(null);
  const [vals, setVals] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    callFunction<{ templates: Tpl[] }>('telephony-connector', { action: 'wa_templates', number_id: conv.number_id }).then((r) => { setTpls(r.templates || []); if (!r.ok) setMsg(r.msg || null); });
  }, [conv.number_id]);
  const previewText = pick ? pick.text.replace(/\{\{(\d+)\}\}/g, (_, i) => vals[Number(i) - 1] || `{{${i}}}`) : '';
  async function send() {
    if (!pick) return;
    setBusy(true); setMsg(null);
    const r = await callFunction<{ activity_id?: string | null }>('telephony-connector', { action: 'wa_send_template', conversation_id: conv.id, template: pick.name, language: pick.language, params: vals.slice(0, pick.params), preview: previewText });
    setBusy(false);
    if (!r.ok) { setMsg(r.msg || 'Erreur'); return; }
    onSent(r.activity_id);
  }
  return (
    <Modal open onClose={onClose} title={fr ? 'Envoyer un modèle approuvé' : 'Send an approved template'} description={fr ? 'Modèles approuvés par Meta pour ce compte WhatsApp Business.' : 'Templates approved by Meta for this WhatsApp Business account.'}>
      {tpls === null ? <Loader2 size={18} className="mx-auto animate-spin text-ink-400" /> : (
        <div className="space-y-3">
          {tpls.length === 0 && <p className="text-sm text-ink-500">{msg || (fr ? 'Aucun modèle approuvé : créez-en un dans le gestionnaire WhatsApp de Meta.' : 'No approved template: create one in Meta’s WhatsApp Manager.')}</p>}
          {tpls.length > 0 && (
            <select className="input" value={pick ? `${pick.name}|${pick.language}` : ''} onChange={(e) => { const t = tpls.find((x) => `${x.name}|${x.language}` === e.target.value) || null; setPick(t); setVals(Array.from({ length: t?.params || 0 }, () => '')); }} aria-label={fr ? 'Modèle' : 'Template'}>
              <option value="">{fr ? 'Choisir un modèle' : 'Pick a template'}</option>
              {tpls.map((t) => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} · {t.language} · {t.category}</option>)}
            </select>
          )}
          {pick && (
            <>
              {Array.from({ length: pick.params }, (_, i) => (
                <label key={i} className="block text-sm font-medium text-ink-700">{`{{${i + 1}}}`}<input className="input mt-1" value={vals[i] || ''} onChange={(e) => setVals((v) => { const n = [...v]; n[i] = e.target.value; return n; })} /></label>
              ))}
              <p className="whitespace-pre-wrap rounded-lg bg-success-50 p-3 text-sm text-ink-800">{previewText}</p>
            </>
          )}
          {msg && tpls.length > 0 && <p className="text-sm text-error-600">{msg}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
            <button className="btn-primary btn-sm" disabled={!pick || busy || vals.slice(0, pick.params).some((v) => !v.trim())} onClick={send}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Envoyer le modèle' : 'Send template'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Link a conversation (Telegram, unknown sender) to a contact the agent can see. */
function LinkContactModal({ onClose, onPick }: { onClose: () => void; onPick: (contactId: string) => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<{ id: string; first_name: string | null; last_name: string | null; email: string | null }[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      const term = q.trim().replace(/[%_,()]/g, ' ');
      let query = supabase.from('contacts_v').select('id,first_name,last_name,email').is('deleted_at', null).order('updated_at', { ascending: false }).limit(20);
      if (term) query = query.or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%`);
      query.then(({ data }) => setRows((data || []) as typeof rows));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <Modal open onClose={onClose} title={fr ? 'Lier à une fiche' : 'Link to a record'} description={fr ? 'Les prochains messages iront aussi sur la chronologie de cette fiche.' : 'Next messages will also go to this record’s timeline.'}>
      <input className="input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={fr ? 'Nom ou e-mail' : 'Name or e-mail'} aria-label={fr ? 'Rechercher un contact' : 'Search a contact'} />
      <ul className="mt-3 max-h-72 divide-y divide-ink-100 overflow-y-auto">
        {rows.map((r) => (
          <li key={r.id}><button className="flex w-full items-center justify-between gap-2 px-2 py-2 text-start text-sm hover:bg-ink-50" onClick={() => onPick(r.id)}>
            <span className="font-semibold text-ink-800">{[r.first_name, r.last_name].filter(Boolean).join(' ') || '—'}</span><span className="truncate text-xs text-ink-500">{r.email || ''}</span>
          </button></li>
        ))}
        {rows.length === 0 && <li className="px-2 py-4 text-center text-sm text-ink-500">{fr ? 'Aucune fiche.' : 'No record.'}</li>}
      </ul>
    </Modal>
  );
}
