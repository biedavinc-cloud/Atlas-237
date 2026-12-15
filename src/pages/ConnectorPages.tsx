import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus, Loader2, RefreshCw, Plug, KeyRound, Trash2, CheckCircle2, AlertCircle, ExternalLink, Copy, Check, PhoneCall, MessageCircle,
  Headset, Users, ArrowDownLeft, CircleDot, Info, Settings2, Webhook,
} from 'lucide-react';
import { useEmailSenders, senderLabel } from '@/components/EmailSenders';
import { useEmailTemplates, resetEmailTemplatesCache, TEMPLATE_VARIABLES, type EmailTemplate } from '@/components/EmailTemplates';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { PageHeader, Badge, StatCard } from '@/components/ui';
import { Modal } from '@/components/Modal';
import { Loading } from '@/components/Loading';
import { callFunction } from '@/lib/functions';
import {
  PLATFORMS, DIALERS, SIP_PROVIDERS, CONN_STATUS, AGENT_STATUS, money, ago, tr, type PlatformDef, type ProviderDef, type FieldDef,
} from '@/lib/brokerage';
import { BrokerageGate, useTeamPeople, personName } from '@/pages/BrokeragePages';
import { useDispositions, KIND_STYLE } from '@/components/CallOutcome';

type Row = Record<string, unknown>;
type Caps = { test: boolean; syncAccounts: boolean; syncTransactions: boolean; syncPositions: boolean; createAccount: boolean; presence: boolean };

function StatusBadge({ s, fr }: { s: string; fr: boolean }) {
  const d = CONN_STATUS[s] || CONN_STATUS.not_connected;
  return <Badge variant={d.variant}>{tr(d, fr)}</Badge>;
}
function Result({ r }: { r: { ok: boolean; msg: string } | null }) {
  if (!r) return null;
  return <p className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${r.ok ? 'bg-success-50 text-success-700' : 'bg-error-50 text-error-700'}`}>{r.ok ? <CheckCircle2 size={15} className="mt-0.5 flex-none" /> : <AlertCircle size={15} className="mt-0.5 flex-none" />}<span className="break-words">{r.msg}</span></p>;
}
function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return <button type="button" className="btn-icon h-8 w-8" aria-label="Copy" onClick={() => { navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1500); }}>{ok ? <Check size={14} /> : <Copy size={14} />}</button>;
}

/** Fintex shows several secrets that look alike: say right away when one is pasted in the wrong field. */
function keyMismatch(key: string, value: string, fr: boolean): string | null {
  const v = value.trim();
  if (!v) return null;
  if (key === 'api_key' && v.startsWith('whsec_')) return fr ? 'Ceci est le secret de signature du webhook (whsec_) : il sera rangé dans le bon champ. La clé API commence par fxc_.' : 'This is the webhook signing secret (whsec_): it will be stored in the right field. The API key starts with fxc_.';
  if (v.startsWith('whin_')) return fr ? 'Le secret whin_ n’est pas utile à Atlas (commandes signées vers Fintex) : il sera ignoré.' : 'The whin_ secret is not used by Atlas (signed commands to Fintex): it will be ignored.';
  if (key === 'signing_secret' && v.startsWith('fxc_')) return fr ? 'Ceci est la clé API (fxc_) : elle sera rangée dans le champ Clé API.' : 'This is the API key (fxc_): it will be stored in the API key field.';
  return null;
}

function FieldInputs({ fields, values, set, secretsSet, fr }: { fields: FieldDef[]; values: Record<string, string>; set: (k: string, v: string) => void; secretsSet: string[]; fr: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((f) => (
        <label key={f.key} className="block text-sm font-medium text-ink-700">{tr(f.label, fr)}
          <input className="input mt-1" type={f.secret ? 'password' : 'text'} autoComplete="off" value={values[f.key] || ''} onChange={(e) => set(f.key, e.target.value)}
            placeholder={f.secret && secretsSet.includes(f.key) ? (fr ? '•••• enregistré (laisser vide pour garder)' : '•••• saved (leave blank to keep)') : f.placeholder || ''} />
          {f.help && <span className="mt-0.5 block text-xs text-ink-500">{tr(f.help, fr)}</span>}
          {keyMismatch(f.key, values[f.key] || '', fr) && <span className="mt-0.5 block text-xs font-medium text-amber-700">{keyMismatch(f.key, values[f.key] || '', fr)}</span>}
        </label>
      ))}
    </div>
  );
}

/* ═════════════════════ Trading platforms ═════════════════════ */

export function TradingPlatformsPage() {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [data, setData] = useState<{ connections: Row[]; runs: Row[]; capabilities: Record<string, Caps>; secrets_set: Record<string, string[]>; signing_fingerprints?: Record<string, string[]>; can_manage: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ platform: PlatformDef; conn?: Row } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [webhook, setWebhook] = useState<{ key: string; endpoint: string; platform: string } | null>(null);

  const load = useCallback(async () => {
    const r = await callFunction<NonNullable<typeof data>>('trading-connector', { action: 'list' });
    if (!r.ok) { setErr(r.msg || (fr ? 'Connexions illisibles.' : 'Could not load connections.')); return; }
    setErr(null); setData(r as NonNullable<typeof data>);
  }, [fr]);
  useEffect(() => { load(); }, [load]);

  async function act(conn: Row, action: 'test' | 'sync' | 'webhook_key' | 'delete') {
    if (action === 'delete' && !confirm(fr ? `Supprimer la connexion « ${conn.label} » ? Les comptes et opérations déjà synchronisés restent dans Atlas.` : `Delete connection “${conn.label}”? Accounts and transactions already synced stay in Atlas.`)) return;
    if (action === 'webhook_key' && conn.event_source_id && !confirm(fr ? 'Générer une nouvelle clé ? L’ancienne cessera de fonctionner.' : 'Generate a new key? The old one will stop working.')) return;
    setBusy(`${conn.id}:${action}`);
    const r = await callFunction<{ key?: string; endpoint?: string; stats?: Row }>('trading-connector', { action, id: conn.id });
    setBusy(null);
    if (action === 'webhook_key' && r.ok && r.key) setWebhook({ key: r.key, endpoint: r.endpoint || '', platform: String(conn.platform) });
    const stats = r.stats as Row | undefined;
    const msg = action === 'sync' && r.ok && stats ? (fr ? `Synchronisé : ${stats.accounts} compte(s), ${stats.transactions} opération(s), ${stats.positions} position(s).${(stats.notes as string[])?.length ? ` ${(stats.notes as string[]).join(' ')}` : ''}` : `Synced: ${stats.accounts} account(s), ${stats.transactions} transaction(s), ${stats.positions} position(s).${(stats.notes as string[])?.length ? ` ${(stats.notes as string[]).join(' ')}` : ''}`) : r.msg || (r.ok ? 'OK' : 'Erreur');
    setResult((x) => ({ ...x, [String(conn.id)]: { ok: r.ok, msg } }));
    load();
  }

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Plateformes de trading' : 'Trading platforms'}
          subtitle={fr ? 'Chaque connexion n’utilise que ce que l’API de la plateforme permet réellement. Les identifiants sont chiffrés côté serveur et ne reviennent jamais dans le navigateur. Synchronisation automatique toutes les 10 minutes.' : 'Each connection only uses what the platform’s API really allows. Credentials are encrypted server-side and never come back to the browser. Automatic sync every 10 minutes.'} />
        {err && <Result r={{ ok: false, msg: err }} />}
        {!data && !err ? <Loading /> : data && (
          <>
            {data.connections.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-ink-700">{fr ? 'Vos connexions' : 'Your connections'}</h2>
                {data.connections.map((c) => {
                  const p = PLATFORMS.find((x) => x.id === c.platform)!;
                  const caps = data.capabilities[String(c.platform)];
                  const id = String(c.id);
                  return (
                    <div key={id} className="card p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-ink-900">{String(c.label)} <span className="font-normal text-ink-500">· {p?.name} · {String(c.environment)}</span></p>
                          <p className="mt-0.5 text-xs text-ink-500">
                            {c.mode === 'api' ? `${fr ? 'API' : 'API'} · ${String(c.base_url || (fr ? 'adresse manquante' : 'address missing'))}` : (fr ? 'Flux d’événements signé (webhook / pont)' : 'Signed event feed (webhook / bridge)')}
                            {' · '}{fr ? 'Dernière synchro' : 'Last sync'} : {ago(c.last_sync_at as string, fr)}{c.last_success_at ? ` · ${fr ? 'dernier succès' : 'last success'} ${ago(c.last_success_at as string, fr)}` : ''}
                          </p>
                          {c.event_source_id ? <p className="mt-0.5 text-xs text-ink-500">{fr ? 'Dernier événement reçu' : 'Last event received'} : {ago(c.last_event_at as string, fr)}{c.event_key_prefix ? ` · ${fr ? 'clé' : 'key'} ${String(c.event_key_prefix)}…` : ''}</p> : null}
                          {c.last_error ? <p className="mt-1 text-xs text-error-600">{String(c.last_error)}</p> : null}
                        </div>
                        <StatusBadge s={String(c.status)} fr={fr} />
                      </div>
                      {caps && (
                        <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                          {([['syncAccounts', fr ? 'Comptes' : 'Accounts'], ['syncTransactions', fr ? 'Dépôts/retraits par API' : 'Deposits/withdrawals via API'], ['syncPositions', 'Positions'], ['createAccount', fr ? 'Ouverture de compte' : 'Account opening'], ['presence', fr ? 'Présence (événements)' : 'Presence (events)']] as const).map(([k, l]) => (
                            <span key={k} className={`rounded-full px-2 py-0.5 font-semibold ${caps[k] ? 'bg-success-50 text-success-700' : 'bg-ink-50 text-ink-400 line-through'}`}>{l}</span>
                          ))}
                        </div>
                      )}
                      {data.can_manage && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {c.mode === 'api' && <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => act(c, 'test')}>{busy === `${id}:test` ? <Loader2 size={14} className="animate-spin" /> : <Plug size={14} />} {fr ? 'Tester' : 'Test'}</button>}
                          {c.mode === 'api' && <button className="btn-secondary btn-sm" disabled={!!busy || c.status !== 'connected'} onClick={() => act(c, 'sync')}>{busy === `${id}:sync` ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {fr ? 'Synchroniser maintenant' : 'Sync now'}</button>}
                          <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => act(c, 'webhook_key')}><KeyRound size={14} /> {c.event_source_id ? (fr ? 'Nouvelle clé d’événements' : 'New event key') : (fr ? 'Clé d’événements' : 'Event key')}</button>
                          <button className="btn-secondary btn-sm" onClick={() => setEditing({ platform: p, conn: c })}><Settings2 size={14} /> {fr ? 'Réglages' : 'Settings'}</button>
                          <button className="btn-icon hover:text-error-600" aria-label={fr ? 'Supprimer' : 'Delete'} onClick={() => act(c, 'delete')}><Trash2 size={14} /></button>
                        </div>
                      )}
                      {result[id] && <div className="mt-3"><Result r={result[id]} /></div>}
                      {c.platform === 'fintex' && <FintexGuide fr={fr} conn={c} secretsSet={data.secrets_set[id] || []} fingerprints={data.signing_fingerprints?.[id] || []} />}
                    </div>
                  );
                })}
              </section>
            )}
            <section>
              <h2 className="mb-3 text-sm font-semibold text-ink-700">{fr ? 'Ajouter une plateforme' : 'Add a platform'}</h2>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {PLATFORMS.map((p) => {
                  const caps = data.capabilities[p.id];
                  return (
                    <div key={p.id} className="card flex flex-col p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div><p className="font-semibold text-ink-900">{p.name}</p><p className="text-xs text-ink-500">{p.vendor}</p></div>
                        <Badge variant={caps?.test ? 'primary' : 'neutral'}>{caps?.test ? 'API' : (fr ? 'Événements' : 'Events')}</Badge>
                      </div>
                      <p className="mt-2 flex-1 text-sm text-ink-600">{tr(p.how, fr)}</p>
                      <div className="mt-3 flex items-center justify-between gap-2">
                        {p.docs ? <a href={p.docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-primary-700 hover:underline">{fr ? 'Documentation' : 'Docs'} <ExternalLink size={11} /></a> : <span />}
                        {data.can_manage && <button className="btn-primary btn-sm" onClick={() => setEditing({ platform: p })}><Plus size={14} /> {fr ? 'Connecter' : 'Connect'}</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            <EventFormat fr={fr} />
            {data.runs.length > 0 && (
              <section className="card overflow-hidden">
                <div className="card-header"><h2 className="card-title">{fr ? 'Historique de synchronisation' : 'Sync history'}</h2></div>
                <div className="overflow-x-auto"><table className="w-full text-sm">
                  <thead><tr className="bg-ink-50/60"><th className="th text-start">{fr ? 'Quand' : 'When'}</th><th className="th text-start">{fr ? 'Connexion' : 'Connection'}</th><th className="th text-start">Action</th><th className="th text-start">{fr ? 'Résultat' : 'Result'}</th><th className="th text-start">{fr ? 'Détail' : 'Detail'}</th></tr></thead>
                  <tbody>{data.runs.map((r) => {
                    const st = (r.stats || {}) as Row;
                    const c = data.connections.find((x) => x.id === r.connection_id);
                    return (
                      <tr key={String(r.id)} className="border-t border-ink-50">
                        <td className="px-3 py-2 text-ink-600">{new Date(String(r.started_at)).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })}</td>
                        <td className="px-3 py-2">{c ? String(c.label) : '—'}</td>
                        <td className="px-3 py-2">{String(r.action)}</td>
                        <td className="px-3 py-2"><Badge variant={r.status === 'success' ? 'success' : r.status === 'error' ? 'error' : r.status === 'running' ? 'primary' : 'warning'}>{String(r.status)}</Badge></td>
                        <td className="max-w-md truncate px-3 py-2 text-xs text-ink-500" title={String(r.error || '')}>{r.error ? String(r.error) : st.accounts !== undefined ? `${st.accounts} ${fr ? 'comptes' : 'accounts'} · ${st.transactions} ${fr ? 'opérations' : 'transactions'} · ${st.positions} positions · ${Math.round(Number(st.ms || 0) / 100) / 10} s` : st.login ? `login ${String(st.login)}` : ''}</td>
                      </tr>
                    );
                  })}</tbody>
                </table></div>
              </section>
            )}
          </>
        )}
        {editing && <PlatformModal def={editing.platform} conn={editing.conn} secretsSet={editing.conn ? data?.secrets_set[String(editing.conn.id)] || [] : []} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); load().then(() => { if (editing.platform.baseUrl) act({ id, label: '' }, 'test'); }); }} />}
        <Modal open={!!webhook} onClose={() => setWebhook(null)} title={fr ? 'Clé d’événements' : 'Event key'} description={fr ? 'Copiez-la maintenant : seule son empreinte est gardée, elle ne sera plus affichée.' : 'Copy it now: only its fingerprint is kept, it will not be shown again.'}>
          {webhook && (
            <div className="space-y-3 text-sm">
              <div><p className="text-xs font-semibold text-ink-500">{fr ? 'Adresse' : 'Endpoint'}</p><div className="flex items-center gap-2"><code className="flex-1 break-all rounded bg-ink-50 p-2 text-xs">{webhook.endpoint}</code><CopyBtn text={webhook.endpoint} /></div></div>
              <div><p className="text-xs font-semibold text-ink-500">Authorization: Bearer</p><div className="flex items-center gap-2"><code className="flex-1 break-all rounded bg-ink-50 p-2 text-xs">{webhook.key}</code><CopyBtn text={webhook.key} /></div></div>
              <p className="text-xs text-ink-500">{fr ? 'À coller dans votre pont MT4/MT5, votre back-office ou la configuration webhook de la plateforme.' : 'Paste it in your MT4/MT5 bridge, your back office or the platform’s webhook settings.'}</p>
            </div>
          )}
        </Modal>
      </div>
    </BrokerageGate>
  );
}

const INGEST_URL = `${import.meta.env.VITE_SUPABASE_URL || 'https://wmajotxkrbriudqrkuxr.supabase.co'}/functions/v1/events-ingest?platform=fintex`;

/** Where each Fintex value goes, checked against what is already saved. */
function FintexGuide({ fr, conn, secretsSet, fingerprints }: { fr: boolean; conn: Row; secretsSet: string[]; fingerprints: string[] }) {
  const step = (done: boolean, text: ReactNode) => (
    <li className="flex items-start gap-2"><span className={`mt-0.5 flex h-4 w-4 flex-none items-center justify-center rounded-full text-[10px] font-bold ${done ? 'bg-success-500 text-white' : 'bg-ink-200 text-ink-600'}`}>{done ? '✓' : ''}</span><span>{text}</span></li>
  );
  return (
    <div className="mt-4 rounded-lg border border-ink-100 bg-ink-50/60 p-3 text-xs text-ink-700">
      <FintexRejections fr={fr} conn={conn} fingerprints={fingerprints} />
      <p className="mb-2 font-semibold text-ink-900">{fr ? 'Relier Fintex et Atlas' : 'Link Fintex and Atlas'}</p>
      <p className="mb-1 font-semibold">{fr ? 'Dans Fintex (CRM connectors > Edit) :' : 'In Fintex (CRM connectors > Edit):'}</p>
      <ol className="mb-3 space-y-1">
        {step(Boolean(conn.event_source_id), <>{fr ? 'URL du webhook :' : 'Webhook URL:'} <code className="break-all rounded bg-white px-1">{INGEST_URL}</code> <CopyBtn text={INGEST_URL} /></>)}
        {step(Boolean(conn.event_source_id), fr ? 'Authentification « Bearer », jeton = la clé d’événements Atlas (atlas_ek_…, bouton « Clé d’événements » ci-dessus, affichée une seule fois).' : 'Authentication “Bearer”, token = the Atlas event key (atlas_ek_…, “Event key” button above, shown once).')}
        {step(Boolean(conn.last_event_at), fr ? 'Cliquez « TEST » dans Fintex : « Dernier événement reçu » doit passer à « à l’instant ».' : 'Click “TEST” in Fintex: “Last event received” should change to “just now”.')}
      </ol>
      <p className="mb-1 font-semibold">{fr ? 'Dans Atlas (bouton « Réglages ») :' : 'In Atlas (“Settings” button):'}</p>
      <ol className="space-y-1">
        {step(secretsSet.includes('signing_secret'), <>{fr ? 'Collez le « Webhook signing secret » de Fintex (whsec_…) : Atlas refusera tout événement mal signé. Si plusieurs connexions Fintex envoient vers Atlas, collez leurs secrets séparés par un espace.' : 'Paste Fintex’s “Webhook signing secret” (whsec_…): Atlas will refuse any badly signed event. If several Fintex connections send to Atlas, paste their secrets separated by a space.'}{fingerprints.length > 0 && <span className="ms-1 text-ink-500">{fr ? 'Enregistré :' : 'Saved:'} {fingerprints.map((f) => <code key={f} className="ms-1 rounded bg-white px-1">{f}</code>)}</span>}</>)}
        {step(secretsSet.includes('api_key'), fr ? 'Créez dans Fintex une clé API (rôle Manager conseillé) et collez-la (fxc_…), puis « Tester » et « Synchroniser maintenant ».' : 'Create an API key in Fintex (Manager role recommended), paste it (fxc_…), then “Test” and “Sync now”.')}
      </ol>
      <p className="mt-2 text-ink-500">{fr ? 'Le « Signed commands secret » (whin_…) n’est pas nécessaire : Atlas agit avec la clé API.' : 'The “Signed commands secret” (whin_…) is not needed: Atlas acts with the API key.'}</p>
    </div>
  );
}

const REJECT_REASON: Record<string, { fr: string; en: string }> = {
  mismatch: { fr: 'le secret whsec_ enregistré dans Atlas ne correspond pas à celui de la connexion Fintex qui envoie', en: 'the whsec_ saved in Atlas does not match the one of the Fintex connection that sends' },
  stale_timestamp: { fr: 'l’envoi est arrivé plus de 5 minutes après sa signature (horloge du serveur Fintex décalée ?)', en: 'the delivery arrived more than 5 minutes after it was signed (Fintex server clock off?)' },
  missing_signature: { fr: 'Fintex n’a pas signé l’envoi : vérifiez qu’un secret de signature existe sur la connexion Fintex', en: 'Fintex did not sign the delivery: check the Fintex connection has a signing secret' },
};

/** Says why Fintex deliveries were refused and how to recover the lost events (Fintex marks a 401 as failed, no retry). */
function FintexRejections({ fr, conn, fingerprints }: { fr: boolean; conn: Row; fingerprints: string[] }) {
  const lastRej = conn.last_rejected_at ? new Date(String(conn.last_rejected_at)).getTime() : 0;
  const lastOk = conn.last_event_at ? new Date(String(conn.last_event_at)).getTime() : 0;
  if (!lastRej || lastOk > lastRej) return null;
  const r = (conn.last_rejection || {}) as Row;
  const reason = REJECT_REASON[String(r.reason)] || REJECT_REASON.mismatch;
  return (
    <div className="mb-3 rounded-lg border border-error-200 bg-error-50 p-3 text-error-800" role="alert">
      <p className="font-semibold">{fr ? `${conn.rejected_count || 1} envoi(s) de Fintex refusé(s)` : `${conn.rejected_count || 1} Fintex deliveries refused`} · {fr ? 'dernier' : 'last'} {new Date(lastRej).toLocaleString(fr ? 'fr-FR' : 'en-GB')}{r.event_type ? ` · ${String(r.event_type)}` : ''}</p>
      <p className="mt-1">{fr ? 'Raison : ' : 'Reason: '}{reason[fr ? 'fr' : 'en']}.</p>
      {r.endpoint === 'custom' && <p className="mt-1">{fr ? 'Cet envoi utilise l’ancienne adresse (?platform=custom) : une deuxième connexion Fintex pointe encore vers Atlas. Supprimez-la dans Fintex, ou collez aussi son secret dans Atlas.' : 'This delivery uses the old address (?platform=custom): a second Fintex connection still points to Atlas. Delete it in Fintex, or also paste its secret in Atlas.'}</p>}
      <ol className="mt-2 list-decimal space-y-0.5 ps-4">
        <li>{fr ? 'Dans Fintex > CRM connectors, ouvrez la connexion Atlas et copiez le « Webhook signing secret » actuel (ou régénérez-le).' : 'In Fintex > CRM connectors, open the Atlas connection and copy the current “Webhook signing secret” (or regenerate it).'}</li>
        <li>{fr ? 'Dans Atlas, « Réglages » > collez-le dans « Secret de signature » et enregistrez.' : 'In Atlas, “Settings” > paste it in “Signing secret” and save.'}{fingerprints.length > 0 && <> {fr ? 'Actuellement enregistré :' : 'Currently saved:'} {fingerprints.join(', ')}</>}</li>
        <li>{fr ? 'Dans Fintex, renvoyez les envois en échec (journal de la connexion) : Atlas les dédoublonne, rien ne sera compté deux fois.' : 'In Fintex, redeliver the failed deliveries (connection log): Atlas de-duplicates them, nothing is counted twice.'}</li>
      </ol>
    </div>
  );
}

function EventFormat({ fr }: { fr: boolean }) {
  const sample = `POST /functions/v1/events-ingest
Authorization: Bearer atlas_ek_…
{ "events": [
  { "type": "deposit", "id": "dep-9812", "amount": 500, "currency": "USD",
    "occurred_at": "2026-12-13T09:30:00Z",
    "customer": { "external_id": "100245", "email": "client@exemple.com" },
    "data": { "login": "100245", "status": "completed", "method": "card" } },
  { "type": "withdrawal_request", "id": "wd-311", "amount": 200, "currency": "USD",
    "customer": { "external_id": "100245" } },
  { "type": "login", "customer": { "external_id": "100245" } }
] }`;
  return (
    <details className="card p-4">
      <summary className="cursor-pointer text-sm font-semibold text-ink-800">{fr ? 'Format des événements (MT4, DXtrade, TradingView, plateforme maison, ponts)' : 'Event format (MT4, DXtrade, TradingView, in-house platform, bridges)'}</summary>
      <div className="mt-3 space-y-2 text-sm text-ink-600">
        <p>{fr ? 'Types : deposit, withdrawal, deposit_request, withdrawal_request, credit, bonus, trade_opened, trade_closed, account_opened, account_updated, login, logout. Statuts : pending, processing, approved, completed, rejected, cancelled. Un événement rejoué avec le même id met à jour la ligne, il ne la double jamais.' : 'Types: deposit, withdrawal, deposit_request, withdrawal_request, credit, bonus, trade_opened, trade_closed, account_opened, account_updated, login, logout. Statuses: pending, processing, approved, completed, rejected, cancelled. Replaying an event with the same id updates the row, it never duplicates it.'}</p>
        <p>{fr ? 'Les enregistrements bruts de l’API MT5 (Deal, Login, Action…) et les deals cTrader sont aussi acceptés tels quels.' : 'Raw MT5 Web API records (Deal, Login, Action…) and cTrader deals are also accepted as-is.'}</p>
        <pre className="overflow-x-auto rounded-lg bg-navy-900 p-3 text-xs text-white">{sample}</pre>
      </div>
    </details>
  );
}

function PlatformModal({ def, conn, secretsSet, onClose, onSaved }: { def: PlatformDef; conn?: Row; secretsSet: string[]; onClose: () => void; onSaved: (id: string) => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const cfg = (conn?.config || {}) as Row;
  const [label, setLabel] = useState(String(conn?.label || def.name));
  const [env, setEnv] = useState(String(conn?.environment || 'live'));
  const [baseUrl, setBaseUrl] = useState(String(conn?.base_url || ''));
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(def.fields.filter((f) => !f.secret).map((f) => [f.key, cfg[f.key] === undefined ? '' : String(cfg[f.key])])));
  const [autoCreate, setAutoCreate] = useState(cfg.auto_create_contacts !== false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    const config: Row = { auto_create_contacts: autoCreate };
    const secret: Row = {};
    for (const f of def.fields) { const v = (vals[f.key] || '').trim(); if (f.secret) { if (v) secret[f.key] = v; } else if (v) config[f.key] = v; }
    const r = await callFunction<{ id: string }>('trading-connector', { action: 'save', id: conn?.id, platform: def.id, label, environment: env, base_url: baseUrl || null, config, secret });
    setBusy(false);
    if (!r.ok) { setErr(r.msg || 'Erreur'); return; }
    onSaved(r.id);
  }
  return (
    <Modal open onClose={onClose} size="lg" title={`${conn ? (fr ? 'Réglages' : 'Settings') : (fr ? 'Connecter' : 'Connect')} · ${def.name}`} description={tr(def.how, fr)}>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom de la connexion' : 'Connection name'}<input className="input mt-1" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} /></label>
          <label className="block text-sm font-medium text-ink-700">{fr ? 'Environnement' : 'Environment'}
            <select className="input mt-1" value={env} onChange={(e) => setEnv(e.target.value)}><option value="live">{fr ? 'Réel (live)' : 'Live'}</option><option value="demo">Demo</option><option value="sandbox">Sandbox / UAT</option></select>
          </label>
        </div>
        {def.baseUrl && <label className="block text-sm font-medium text-ink-700">{tr(def.baseUrl.label, fr)}<input className="input mt-1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} placeholder={def.baseUrl.placeholder} inputMode="url" /></label>}
        {def.fields.length > 0 && <FieldInputs fields={def.fields} values={vals} set={(k, v) => setVals((x) => ({ ...x, [k]: v }))} secretsSet={secretsSet} fr={fr} />}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoCreate} onChange={(e) => setAutoCreate(e.target.checked)} /> {fr ? 'Créer un contact pour un compte inconnu (sinon, seuls les comptes déjà reliés à un contact sont suivis)' : 'Create a contact for an unknown account (otherwise only accounts already linked to a contact are tracked)'}</label>
        {!def.baseUrl && <p className="flex items-start gap-2 rounded-lg bg-ink-50 p-3 text-xs text-ink-600"><Info size={14} className="mt-0.5 flex-none" />{fr ? 'Après l’enregistrement, générez la clé d’événements et donnez-la à votre pont ou back-office.' : 'After saving, generate the event key and give it to your bridge or back office.'}</p>}
        {err && <Result r={{ ok: false, msg: err }} />}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
          <button className="btn-primary btn-sm" disabled={busy || (Boolean(def.baseUrl) && !/^https:\/\//.test(baseUrl))} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{def.baseUrl ? (fr ? 'Enregistrer et tester' : 'Save and test') : (fr ? 'Enregistrer' : 'Save')}</button>
        </div>
      </div>
    </Modal>
  );
}

/* ═════════════════════ Dialers & SIP ═════════════════════ */

interface TelData { connections: Row[]; whatsapp: Row[]; secrets_set: Record<string, string[]>; providers: Record<string, { testable: boolean; dial?: boolean; fallback: string }>; dialers?: Row[]; can_manage: boolean }

function useTelephony() {
  const [data, setData] = useState<TelData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await callFunction<TelData>('telephony-connector', { action: 'list' });
    if (!r.ok) { setErr(r.msg || 'Erreur'); return; }
    setErr(null); setData(r as unknown as TelData);
  }, []);
  useEffect(() => { load(); }, [load]);
  return { data, err, load };
}

export function TelephonyPage() {
  const { language } = useAuth();
  const fr = language === 'fr';
  const { data, err, load } = useTelephony();
  const [tab, setTab] = useState<'dialer' | 'sip'>('dialer');
  const [editing, setEditing] = useState<{ def: ProviderDef; conn?: Row } | null>(null);
  const [hook, setHook] = useState<{ conn: Row; provider: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const catalog = tab === 'dialer' ? DIALERS : SIP_PROVIDERS;

  async function test(c: Row) {
    setBusy(String(c.id));
    const r = await callFunction('telephony-connector', { action: 'test', id: c.id });
    setBusy(null); setResult((x) => ({ ...x, [String(c.id)]: { ok: r.ok, msg: r.msg || '' } })); load();
  }
  async function del(c: Row) {
    if (!confirm(fr ? `Supprimer « ${c.label} » et ses identifiants ?` : `Delete “${c.label}” and its credentials?`)) return;
    await callFunction('telephony-connector', { action: 'delete', id: c.id }); load();
  }

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Dialers & SIP' : 'Dialers & SIP'}
          subtitle={fr ? 'Trois rôles séparés : l’opérateur SIP transporte les appels, le dialer gère les campagnes, Atlas centralise clients, résultats et enregistrements. Un fournisseur n’est « Connecté » qu’après une vraie réponse de son API.' : 'Three separate roles: the SIP carrier carries calls, the dialer runs campaigns, Atlas centralizes clients, outcomes and recordings. A provider is “Connected” only after a real answer from its API.'} />
        {err && <Result r={{ ok: false, msg: err }} />}
        <div className="flex gap-1 rounded-lg bg-ink-50 p-1 sm:w-max" role="tablist">
          {(['dialer', 'sip'] as const).map((k) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-md px-4 py-1.5 text-sm font-semibold ${tab === k ? 'bg-white text-ink-900 shadow-card' : 'text-ink-500'}`}>{k === 'dialer' ? `Dialers · ${DIALERS.length}` : `SIP & Voice · ${SIP_PROVIDERS.length}`}</button>)}
        </div>
        {!data && !err ? <Loading /> : data && (
          <>
            {tab === 'sip' && <RoutingSummary conns={data.connections.filter((c) => c.kind === 'sip')} fr={fr} />}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {catalog.map((def) => {
                const mine = data.connections.filter((c) => c.provider === def.id);
                const prov = data.providers[def.id];
                const defaultStatus = prov ? (prov.testable ? 'available' : prov.fallback === 'configured' ? 'available' : prov.fallback) : 'available';
                return (
                  <div key={def.id} className="card flex flex-col p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-ink-900">{def.name}{prov?.dial && <span className="ms-2 rounded-full bg-primary-50 px-2 py-0.5 text-[10px] font-semibold text-primary-700">{fr ? 'Appel en un clic' : 'Click-to-call'}</span>}</p>
                      {mine.length ? <StatusBadge s={String(mine[0].status)} fr={fr} /> : <StatusBadge s={defaultStatus} fr={fr} />}
                    </div>
                    <p className="mt-2 flex-1 text-xs text-ink-600">{tr(def.note, fr)}</p>
                    {mine.map((c) => (
                      <div key={String(c.id)} className="mt-3 rounded-lg border border-ink-100 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-ink-800">{String(c.label)}{c.kind === 'sip' ? ` · ${String(c.route_priority)}` : ''}</span>
                          <span className="text-ink-400">{c.last_test_at ? ago(c.last_test_at as string, fr) : ''}</span>
                        </div>
                        {(c.countries as string[])?.length ? <p className="mt-0.5 text-ink-500">{(c.countries as string[]).join(', ')}</p> : null}
                        {c.cost_per_minute !== null && c.cost_per_minute !== undefined ? <p className="mt-0.5 text-ink-500">{money(Number(c.cost_per_minute), String(c.cost_currency || '') || null, language)} / min</p> : null}
                        {c.last_error ? <p className="mt-0.5 text-error-600">{String(c.last_error)}</p> : null}
                        {c.last_event_at ? <p className="mt-0.5 text-success-700">{fr ? 'Dernier événement reçu' : 'Last event received'} {ago(String(c.last_event_at), fr)}</p> : null}
                        {data.can_manage && (
                          <div className="mt-2 flex gap-1.5">
                            <button className="btn-secondary btn-sm" disabled={busy === c.id} onClick={() => test(c)}>{busy === c.id ? <Loader2 size={13} className="animate-spin" /> : <Plug size={13} />} {fr ? 'Tester' : 'Test'}</button>
                            <button className="btn-secondary btn-sm" onClick={() => setEditing({ def, conn: c })} aria-label={fr ? 'Réglages' : 'Settings'}><Settings2 size={13} /></button>
                            {c.kind === 'dialer' && <button className="btn-secondary btn-sm" onClick={() => setHook({ conn: c, provider: def.id, name: def.name })}><Webhook size={13} /> {fr ? 'Événements' : 'Events'}</button>}
                            <button className="btn-icon h-8 w-8 hover:text-error-600" aria-label={fr ? 'Supprimer' : 'Delete'} onClick={() => del(c)}><Trash2 size={13} /></button>
                          </div>
                        )}
                        {result[String(c.id)] && <div className="mt-2"><Result r={result[String(c.id)]} /></div>}
                      </div>
                    ))}
                    <div className="mt-3 flex items-center justify-between">
                      {def.docs ? <a href={def.docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-primary-700 hover:underline">{fr ? 'Documentation' : 'Docs'} <ExternalLink size={11} /></a> : <span />}
                      {data.can_manage && <button className="btn-primary btn-sm" onClick={() => setEditing({ def })}><Plus size={13} /> {mine.length ? (fr ? 'Autre compte' : 'Another account') : (fr ? 'Configurer' : 'Configure')}</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {hook && <DialerWebhookModal conn={hook.conn} provider={hook.provider} name={hook.name} onClose={() => { setHook(null); load(); }} />}
        {editing && data && <ProviderModal def={editing.def} conn={editing.conn} canDial={Boolean(data.providers[editing.def.id]?.dial)} secretsSet={editing.conn ? data.secrets_set[String(editing.conn.id)] || [] : []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      </div>
    </BrokerageGate>
  );
}

function RoutingSummary({ conns, fr }: { conns: Row[]; fr: boolean }) {
  if (!conns.length) return null;
  const order = ['primary', 'secondary', 'backup'];
  const sorted = [...conns].sort((a, b) => order.indexOf(String(a.route_priority)) - order.indexOf(String(b.route_priority)));
  return (
    <section className="card p-4">
      <h2 className="card-title mb-2">{fr ? 'Routage des appels' : 'Call routing'}</h2>
      <ol className="space-y-1 text-sm">
        {sorted.map((c) => (
          <li key={String(c.id)} className="flex flex-wrap items-center gap-2">
            <Badge variant={c.route_priority === 'primary' ? 'primary' : 'neutral'}>{c.route_priority === 'primary' ? (fr ? 'Principal' : 'Primary') : c.route_priority === 'secondary' ? (fr ? 'Secondaire' : 'Secondary') : (fr ? 'Secours' : 'Backup')}</Badge>
            <span className="font-semibold">{String(c.label)}</span>
            <span className="text-xs text-ink-500">{(c.countries as string[])?.length ? `${fr ? 'pays' : 'countries'} : ${(c.countries as string[]).join(', ')}` : (fr ? 'tous pays' : 'all countries')}</span>
            <StatusBadge s={String(c.status)} fr={fr} />
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-ink-500">{fr ? 'Ce plan de routage (priorité, pays, coût) est transmis à votre dialer/PBX, qui exécute la bascule. Atlas ne passe pas d’appel SIP lui-même.' : 'This routing plan (priority, countries, cost) is what your dialer/PBX applies for failover. Atlas does not place SIP calls itself.'}</p>
    </section>
  );
}

function ProviderModal({ def, conn, secretsSet, canDial, onClose, onSaved }: { def: ProviderDef; conn?: Row; secretsSet: string[]; canDial?: boolean; onClose: () => void; onSaved: () => void }) {
  const people = useTeamPeople();
  const [agentMap, setAgentMap] = useState<Record<string, string>>(() => ({ ...(((conn?.config as Row | undefined)?.agent_map as Record<string, string>) || {}) }));
  const { language } = useAuth();
  const fr = language === 'fr';
  const cfg = (conn?.config || {}) as Row;
  const [label, setLabel] = useState(String(conn?.label || def.name));
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(def.fields.filter((f) => !f.secret).map((f) => [f.key, cfg[f.key] === undefined ? '' : String(cfg[f.key])])));
  const [priority, setPriority] = useState(String(conn?.route_priority || 'primary'));
  const [countries, setCountries] = useState(((conn?.countries as string[]) || []).join(', '));
  const [cost, setCost] = useState(conn?.cost_per_minute === null || conn?.cost_per_minute === undefined ? '' : String(conn.cost_per_minute));
  const [costCur, setCostCur] = useState(String(conn?.cost_currency || 'USD'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    const config: Row = {}; const secret: Row = {};
    for (const f of def.fields) { const v = (vals[f.key] || '').trim(); if (f.secret) { if (v) secret[f.key] = v; } else if (v) config[f.key] = v; }
    if (canDial) config.agent_map = Object.fromEntries(Object.entries(agentMap).filter(([, v]) => v.trim()));
    const r = await callFunction('telephony-connector', {
      action: 'save', id: conn?.id, provider: def.id, label, config, secret, route_priority: priority,
      countries: countries.split(/[\s,;]+/).filter(Boolean), cost_per_minute: cost, cost_currency: costCur,
    });
    setBusy(false);
    if (!r.ok) { setErr(r.msg || 'Erreur'); return; }
    onSaved();
  }
  return (
    <Modal open onClose={onClose} size="lg" title={`${def.name}`} description={tr(def.note, fr)}>
      <div className="space-y-3">
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom' : 'Name'}<input className="input mt-1" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} /></label>
        <FieldInputs fields={def.fields} values={vals} set={(k, v) => setVals((x) => ({ ...x, [k]: v }))} secretsSet={secretsSet} fr={fr} />
        {def.kind === 'sip' && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Priorité' : 'Priority'}
              <select className="input mt-1" value={priority} onChange={(e) => setPriority(e.target.value)}><option value="primary">{fr ? 'Principal' : 'Primary'}</option><option value="secondary">{fr ? 'Secondaire' : 'Secondary'}</option><option value="backup">{fr ? 'Secours' : 'Backup'}</option></select>
            </label>
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Coût / minute' : 'Cost / minute'}<input className="input mt-1" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ''))} /></label>
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Devise' : 'Currency'}<input className="input mt-1" maxLength={3} value={costCur} onChange={(e) => setCostCur(e.target.value.toUpperCase())} /></label>
            <label className="block text-sm font-medium text-ink-700 sm:col-span-3">{fr ? 'Pays routés (codes ISO, vide = tous)' : 'Routed countries (ISO codes, empty = all)'}<input className="input mt-1" value={countries} onChange={(e) => setCountries(e.target.value.toUpperCase())} placeholder="FR, BE, CM, CI" /></label>
          </div>
        )}
        {canDial && (
          <div>
            <p className="text-sm font-medium text-ink-700">{fr ? 'Postes des agents (appel en un clic)' : 'Agent extensions (click-to-call)'}</p>
            <p className="mb-2 text-xs text-ink-500">{fr ? 'Le numéro de poste de chaque membre sur ce dialer. Sans poste, l’agent ne peut pas appeler en un clic.' : 'Each member’s extension on this dialer. Without one, the agent cannot click-to-call.'}</p>
            <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-ink-100 p-2">
              {people.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{personName(p)}</span>
                  <input className="input h-8 w-28 text-sm" value={agentMap[p.id] || ''} maxLength={40} placeholder={fr ? 'poste' : 'ext.'} onChange={(e) => setAgentMap((m) => ({ ...m, [p.id]: e.target.value }))} />
                </label>
              ))}
            </div>
          </div>
        )}
        <p className="text-xs text-ink-500">{fr ? 'Les champs secrets sont chiffrés côté serveur et ne sont jamais renvoyés au navigateur.' : 'Secret fields are encrypted server-side and never sent back to the browser.'}</p>
        {err && <Result r={{ ok: false, msg: err }} />}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
          <button className="btn-primary btn-sm" disabled={busy} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer' : 'Save'}</button>
        </div>
      </div>
    </Modal>
  );
}

/* ═════════════════════ WhatsApp numbers ═════════════════════ */

export function WhatsAppNumbersPage() {
  const { language } = useAuth();
  const fr = language === 'fr';
  const { data, err, load } = useTelephony();
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [editing, setEditing] = useState<Row | null | 'new'>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  useEffect(() => { supabase.from('teams').select('id,name').order('name').then(({ data: t }) => setTeams((t || []) as typeof teams)); }, []);
  async function test(n: Row) {
    setBusy(String(n.id));
    const r = await callFunction('telephony-connector', { action: 'wa_test', id: n.id });
    setBusy(null); setResult((x) => ({ ...x, [String(n.id)]: { ok: r.ok, msg: r.msg || '' } })); load();
  }
  async function del(n: Row) {
    if (!confirm(fr ? 'Supprimer ce numéro et son jeton ?' : 'Delete this number and its token?')) return;
    await callFunction('telephony-connector', { action: 'wa_delete', id: n.id }); load();
  }
  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Canaux de messagerie' : 'Messaging channels'}
          subtitle={fr ? 'WhatsApp (API officielle WhatsApp Cloud de Meta uniquement), Telegram et e-mail. Les messages reçus arrivent dans la Boîte de réception. Plusieurs numéros par courtier, chacun rattachable à une équipe. Hors de la fenêtre de 24 h après le dernier message du client, Meta n’autorise que des modèles approuvés.' : 'WhatsApp (official Meta WhatsApp Cloud API only), Telegram and e-mail. Inbound messages land in the Inbox. Several numbers per brokerage, each can belong to a team. Outside the 24-hour window after the client’s last message, Meta only allows approved templates.'}
          actions={data?.can_manage ? <button className="btn-primary btn-sm" onClick={() => setEditing('new')}><Plus size={14} /> {fr ? 'Ajouter un numéro' : 'Add a number'}</button> : undefined} />
        {err && <Result r={{ ok: false, msg: err }} />}
        {!data && !err ? <Loading /> : data && (
          data.whatsapp.length === 0 ? (
            <div className="card p-8 text-center text-sm text-ink-600">
              <MessageCircle size={24} className="mx-auto mb-2 text-ink-300" />
              {fr ? 'Aucun numéro. Il vous faut un compte WhatsApp Business (WABA), le Phone number ID du numéro et un jeton d’accès permanent (utilisateur système) de votre application Meta.' : 'No number yet. You need a WhatsApp Business Account (WABA), the number’s Phone number ID and a permanent access token (system user) from your Meta app.'}
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {data.whatsapp.map((n) => (
                <div key={String(n.id)} className="card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div><p className="font-semibold text-ink-900">{String(n.label)}</p><p className="text-sm text-ink-600">{String(n.display_number || n.phone_number_id)}{n.verified_name ? ` · ${String(n.verified_name)}` : ''}</p></div>
                    <StatusBadge s={String(n.status)} fr={fr} />
                  </div>
                  <p className="mt-2 text-xs text-ink-500">
                    {fr ? 'Équipe' : 'Team'} : {teams.find((t) => t.id === n.team_id)?.name || (fr ? 'toute l’organisation' : 'whole organization')}
                    {n.quality_rating ? ` · ${fr ? 'qualité Meta' : 'Meta quality'} ${String(n.quality_rating)}` : ''} · {fr ? 'testé' : 'tested'} {ago(n.last_test_at as string, fr)}
                  </p>
                  {n.last_error ? <p className="mt-1 text-xs text-error-600">{String(n.last_error)}</p> : null}
                  {data.can_manage && n.verify_token ? (
                    <div className="mt-3 space-y-1 rounded-lg bg-ink-50 p-2.5 text-xs text-ink-700">
                      <p className="font-semibold">{fr ? 'Webhook à saisir dans Meta (application > WhatsApp > Configuration)' : 'Webhook to enter in Meta (app > WhatsApp > Configuration)'}</p>
                      <div className="flex items-center gap-1"><span className="w-28 flex-none text-ink-500">{fr ? 'URL de rappel' : 'Callback URL'}</span><code className="min-w-0 flex-1 truncate">{WA_HOOK}</code><CopyBtn text={WA_HOOK} /></div>
                      <div className="flex items-center gap-1"><span className="w-28 flex-none text-ink-500">{fr ? 'Jeton de vérif.' : 'Verify token'}</span><code className="min-w-0 flex-1 truncate">{String(n.verify_token)}</code><CopyBtn text={String(n.verify_token)} /></div>
                      <p className="text-ink-500">{fr ? 'Abonnez le champ « messages ». Le secret de l’application Meta doit être enregistré (Réglages) : sans lui, Atlas refuse les messages entrants.' : 'Subscribe the “messages” field. The Meta app secret must be saved (Settings): without it Atlas refuses inbound messages.'} {(data.secrets_set[String(n.id)] || []).includes('app_secret') ? <span className="font-semibold text-success-700">✓ {fr ? 'secret enregistré' : 'secret saved'}</span> : <span className="font-semibold text-warning-700">{fr ? 'secret manquant' : 'secret missing'}</span>}</p>
                    </div>
                  ) : null}
                  {data.can_manage && (
                    <div className="mt-3 flex gap-2">
                      <button className="btn-secondary btn-sm" disabled={busy === n.id} onClick={() => test(n)}>{busy === n.id ? <Loader2 size={13} className="animate-spin" /> : <Plug size={13} />} {fr ? 'Vérifier auprès de Meta' : 'Verify with Meta'}</button>
                      <button className="btn-secondary btn-sm" onClick={() => setEditing(n)}><Settings2 size={13} /></button>
                      <button className="btn-icon hover:text-error-600" aria-label={fr ? 'Supprimer' : 'Delete'} onClick={() => del(n)}><Trash2 size={13} /></button>
                    </div>
                  )}
                  {result[String(n.id)] && <div className="mt-2"><Result r={result[String(n.id)]} /></div>}
                </div>
              ))}
            </div>
          )
        )}
        <OtherChannels fr={fr} canManage={Boolean(data?.can_manage)} teams={teams} />
        {editing && data && <WaModal n={editing === 'new' ? undefined : editing} teams={teams} tokenSet={editing !== 'new' ? (data.secrets_set[String(editing.id)] || []).includes('access_token') : false} secretSet={editing !== 'new' ? (data.secrets_set[String(editing.id)] || []).includes('app_secret') : false} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      </div>
    </BrokerageGate>
  );
}

const WA_HOOK = `${import.meta.env.VITE_SUPABASE_URL || 'https://wmajotxkrbriudqrkuxr.supabase.co'}/functions/v1/whatsapp-webhook`;

function WaModal({ n, teams, tokenSet, secretSet, onClose, onSaved }: { n?: Row; teams: { id: string; name: string }[]; tokenSet: boolean; secretSet?: boolean; onClose: () => void; onSaved: () => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [f, setF] = useState({ label: String(n?.label || 'WhatsApp'), phone_number_id: String(n?.phone_number_id || ''), waba_id: String(n?.waba_id || ''), team_id: String(n?.team_id || ''), token: '', app_secret: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    const r = await callFunction<{ id: string }>('telephony-connector', { action: 'wa_save', id: n?.id, label: f.label, phone_number_id: f.phone_number_id, waba_id: f.waba_id, team_id: f.team_id || null, secret: { ...(f.token ? { access_token: f.token } : {}), ...(f.app_secret ? { app_secret: f.app_secret } : {}) } });
    if (!r.ok) { setBusy(false); setErr(r.msg || 'Erreur'); return; }
    await callFunction('telephony-connector', { action: 'wa_test', id: r.id });
    setBusy(false); onSaved();
  }
  return (
    <Modal open onClose={onClose} title={fr ? 'Numéro WhatsApp (Cloud API)' : 'WhatsApp number (Cloud API)'} description={fr ? 'Meta > WhatsApp > Configuration de l’API : Phone number ID et WABA ID. Jeton : utilisateur système avec whatsapp_business_messaging.' : 'Meta > WhatsApp > API setup: Phone number ID and WABA ID. Token: a system user with whatsapp_business_messaging.'}>
      <div className="space-y-3">
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom' : 'Name'}<input className="input mt-1" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium text-ink-700">Phone number ID<input className="input mt-1" inputMode="numeric" value={f.phone_number_id} onChange={(e) => setF({ ...f, phone_number_id: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="block text-sm font-medium text-ink-700">WABA ID<input className="input mt-1" inputMode="numeric" value={f.waba_id} onChange={(e) => setF({ ...f, waba_id: e.target.value.replace(/\D/g, '') })} /></label>
        </div>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Jeton d’accès' : 'Access token'}<input className="input mt-1" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} placeholder={tokenSet ? (fr ? '•••• enregistré (laisser vide pour garder)' : '•••• saved (leave blank to keep)') : 'EAAG…'} /></label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Secret de l’application Meta' : 'Meta app secret'}<input className="input mt-1" type="password" autoComplete="off" value={f.app_secret} onChange={(e) => setF({ ...f, app_secret: e.target.value })} placeholder={secretSet ? (fr ? '•••• enregistré (laisser vide pour garder)' : '•••• saved (leave blank to keep)') : (fr ? 'Paramètres de l’app > Général > Clé secrète' : 'App settings > Basic > App secret')} /><span className="mt-0.5 block text-xs text-ink-500">{fr ? 'Sert à vérifier la signature des messages reçus (X-Hub-Signature-256).' : 'Used to verify the signature of inbound messages (X-Hub-Signature-256).'}</span></label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Équipe qui utilise ce numéro' : 'Team using this number'}
          <select className="input mt-1" value={f.team_id} onChange={(e) => setF({ ...f, team_id: e.target.value })}><option value="">{fr ? 'Toute l’organisation' : 'Whole organization'}</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        </label>
        {err && <Result r={{ ok: false, msg: err }} />}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
          <button className="btn-primary btn-sm" disabled={busy || !f.phone_number_id || (!n && !f.token)} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer et vérifier' : 'Save and verify'}</button>
        </div>
      </div>
    </Modal>
  );
}

/* ═════════════════════ Contact center ═════════════════════ */

export function ContactCenterPage() {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const people = useTeamPeople();
  const [days, setDays] = useState(7);
  const [teamId, setTeamId] = useState('');
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [members, setMembers] = useState<{ team_id: string; user_id: string }[]>([]);
  const [status, setStatus] = useState<Row[]>([]);
  const [calls, setCalls] = useState<Row[]>([]);
  const [tx, setTx] = useState<Row[]>([]);
  const [online, setOnline] = useState(0);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const from = new Date(Date.now() - days * 86_400_000).toISOString();
    const [s, c, t, o, tm, mm] = await Promise.all([
      supabase.from('agent_status').select('user_id,status,updated_at,source'),
      supabase.from('activities').select('id,user_id,status,metadata,created_at,contact_id').eq('type', 'call').gte('created_at', from).limit(10000),
      supabase.from('trading_transactions').select('agent_id,kind,status,amount,currency,is_ftd,campaign,created_at').gte('created_at', from).eq('kind', 'deposit').in('status', ['completed', 'approved']).limit(10000),
      supabase.from('trader_profiles').select('contact_id', { count: 'exact', head: true }).eq('online_status', 'online'),
      supabase.from('teams').select('id,name').order('name'),
      supabase.from('team_members').select('team_id,user_id'),
    ]);
    setStatus((s.data || []) as Row[]); setCalls((c.data || []) as Row[]); setTx((t.data || []) as Row[]); setOnline(o.count || 0);
    setTeams((tm.data || []) as typeof teams); setMembers((mm.data || []) as typeof members); setLoading(false);
  }, [days]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const ch = supabase.channel('contact-center').on('postgres_changes', { event: '*', schema: 'public', table: 'agent_status' }, () => load()).subscribe();
    return () => { supabase.removeChannel?.(ch); };
  }, [load]);

  async function setMine(s: string) {
    if (!profile) return;
    await supabase.from('agent_status').upsert({ user_id: profile.id, org_id: profile.org_id, status: s, source: 'crm', updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    load();
  }

  const inTeam = useCallback((uid: string | null | undefined) => !teamId || members.some((m) => m.team_id === teamId && m.user_id === uid), [teamId, members]);
  const agents = people.filter((p) => inTeam(p.id));
  const mainCur = useMemo(() => { const m = new Map<string, number>(); for (const t of tx) m.set(String(t.currency || ''), (m.get(String(t.currency || '')) || 0) + Number(t.amount)); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null; }, [tx]);
  const rows = agents.map((p) => {
    const mineCalls = calls.filter((c) => c.user_id === p.id);
    const answered = mineCalls.filter((c) => Number(((c.metadata || {}) as Row).duration) > 0);
    const talk = answered.reduce((n, c) => n + Number(((c.metadata || {}) as Row).duration || 0), 0);
    const deps = tx.filter((t) => t.agent_id === p.id && (String(t.currency || '') === (mainCur || '')));
    return {
      p, st: status.find((s) => s.user_id === p.id), calls: mineCalls.length, answered: answered.length, talk,
      ftd: deps.filter((d) => d.is_ftd).length, deposits: deps.reduce((n, d) => n + Number(d.amount), 0),
    };
  }).sort((a, b) => b.deposits - a.deposits || b.calls - a.calls);
  const totalCalls = rows.reduce((n, r) => n + r.calls, 0);
  const totalAnswered = rows.reduce((n, r) => n + r.answered, 0);
  const totalFtd = rows.reduce((n, r) => n + r.ftd, 0);
  const totalDep = rows.reduce((n, r) => n + r.deposits, 0);
  const byState = (k: string) => rows.filter((r) => (r.st?.status || 'offline') === k).length;
  const myState = String(status.find((s) => s.user_id === profile?.id)?.status || 'offline');
  const campaigns = useMemo(() => {
    const m = new Map<string, { n: number; ftd: number; sum: number }>();
    for (const t of tx) { if (String(t.currency || '') !== (mainCur || '')) continue; const k = String(t.campaign || (fr ? 'sans campagne' : 'no campaign')); const e = m.get(k) || { n: 0, ftd: 0, sum: 0 }; e.n++; if (t.is_ftd) e.ftd++; e.sum += Number(t.amount); m.set(k, e); }
    return [...m.entries()].sort((a, b) => b[1].sum - a[1].sum);
  }, [tx, mainCur, fr]);

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Centre de contact' : 'Contact center'}
          subtitle={fr ? 'Agents, appels et dépôts attribués. L’attribution d’un dépôt est figée à son arrivée (agent assigné à ce moment), jamais recalculée.' : 'Agents, calls and attributed deposits. A deposit’s attribution is frozen when it arrives (agent assigned at that time), never recomputed.'}
          actions={<div className="flex flex-wrap gap-2">
            <select className="input h-9 w-auto text-sm" value={teamId} onChange={(e) => setTeamId(e.target.value)} aria-label={fr ? 'Équipe' : 'Team'}><option value="">{fr ? 'Toutes les équipes' : 'All teams'}</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <select className="input h-9 w-auto text-sm" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={fr ? 'Période' : 'Period'}>{[1, 7, 30, 90].map((d) => <option key={d} value={d}>{d === 1 ? '24 h' : `${d} ${fr ? 'jours' : 'days'}`}</option>)}</select>
          </div>} />
        <section className="card flex flex-wrap items-center gap-3 p-4">
          <span className="text-sm font-semibold text-ink-700">{fr ? 'Mon statut' : 'My status'}</span>
          {Object.entries(AGENT_STATUS).map(([k, v]) => (
            <button key={k} onClick={() => setMine(k)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${myState === k ? 'bg-primary-50 text-primary-700 ring-primary-200' : 'text-ink-600 ring-ink-200 hover:bg-ink-50'}`}><span className={`h-2 w-2 rounded-full ${v.dot}`} />{tr(v, fr)}</button>
          ))}
          <span className="text-xs text-ink-500">{fr ? 'Mis à jour par vous, ou automatiquement par un dialer connecté qui envoie l’état des agents.' : 'Set by you, or automatically by a connected dialer that sends agent states.'}</span>
        </section>
        {loading ? <Loading /> : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard label={fr ? 'Agents disponibles' : 'Available agents'} value={`${byState('available')}`} hint={`${byState('on_call')} ${fr ? 'en appel' : 'on a call'} · ${byState('break')} ${fr ? 'en pause' : 'on break'}`} icon={<Headset size={18} />} color="success" />
              <StatCard label={fr ? 'Appels' : 'Calls'} value={String(totalCalls)} hint={`${totalAnswered} ${fr ? 'aboutis (durée > 0)' : 'connected (duration > 0)'}`} icon={<PhoneCall size={18} />} color="primary" />
              <StatCard label={fr ? 'FTD attribués' : 'Attributed FTDs'} value={String(totalFtd)} hint={money(totalDep, mainCur, language)} icon={<ArrowDownLeft size={18} />} color="accent" />
              <StatCard label={fr ? 'Traders en ligne' : 'Traders online'} value={String(online)} icon={<CircleDot size={18} />} color="success" to="/app/traders" />
            </div>
            <section className="card overflow-hidden">
              <div className="card-header"><h2 className="card-title">{fr ? 'Agents' : 'Agents'}</h2><span className="text-xs text-ink-500">{mainCur ? `${fr ? 'Dépôts en' : 'Deposits in'} ${mainCur}` : ''}</span></div>
              {rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucun agent dans ce filtre.' : 'No agent in this filter.'}</p> : (
                <div className="overflow-x-auto"><table className="w-full text-sm">
                  <thead><tr className="bg-ink-50/60"><th className="th text-start">{fr ? 'Agent' : 'Agent'}</th><th className="th text-start">{fr ? 'État' : 'State'}</th><th className="th text-end">{fr ? 'Appels' : 'Calls'}</th><th className="th text-end">{fr ? 'Aboutis' : 'Connected'}</th><th className="th text-end">{fr ? 'Temps de parole' : 'Talk time'}</th><th className="th text-end">FTD</th><th className="th text-end">{fr ? 'Dépôts attribués' : 'Attributed deposits'}</th></tr></thead>
                  <tbody>{rows.map((r) => {
                    const st = AGENT_STATUS[String(r.st?.status || 'offline')];
                    return (
                      <tr key={r.p.id} className="border-t border-ink-50">
                        <td className="px-3 py-2 font-semibold text-ink-800">{personName(r.p)}</td>
                        <td className="px-3 py-2"><span className="inline-flex items-center gap-1.5 text-xs"><span className={`h-2 w-2 rounded-full ${st.dot}`} />{tr(st, fr)}{r.st?.updated_at ? <span className="text-ink-400"> · {ago(String(r.st.updated_at), fr)}</span> : null}</span></td>
                        <td className="px-3 py-2 text-end tabular">{r.calls}</td>
                        <td className="px-3 py-2 text-end tabular">{r.answered}{r.calls ? <span className="text-ink-400"> · {Math.round((r.answered / r.calls) * 100)} %</span> : null}</td>
                        <td className="px-3 py-2 text-end tabular">{r.talk ? `${Math.floor(r.talk / 60)} min` : '—'}</td>
                        <td className="px-3 py-2 text-end tabular">{r.ftd}</td>
                        <td className="px-3 py-2 text-end font-semibold tabular">{money(r.deposits, mainCur, language)}</td>
                      </tr>
                    );
                  })}</tbody>
                </table></div>
              )}
            </section>
            <DispositionSummary fr={fr} calls={calls.filter((c) => inTeam(c.user_id as string))} />
            {campaigns.length > 0 && (
              <section className="card overflow-hidden">
                <div className="card-header"><h2 className="card-title">{fr ? 'Campagnes' : 'Campaigns'}</h2></div>
                <ul className="divide-y divide-ink-100">{campaigns.map(([k, v]) => (
                  <li key={k} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm"><span className="font-semibold text-ink-800">{k}</span><span className="tabular text-ink-600">{v.n} {fr ? 'dépôts' : 'deposits'} · {v.ftd} FTD · {money(v.sum, mainCur, language)}</span></li>
                ))}</ul>
              </section>
            )}
            <p className="flex items-start gap-2 text-xs text-ink-500"><Users size={14} className="mt-0.5 flex-none" />{fr ? 'Appels : ceux passés depuis Atlas et ceux remontés par Aircall, Ringover ou votre dialer via le flux d’événements. ' : 'Calls: those placed from Atlas and those reported by Aircall, Ringover or your dialer through the event feed. '}<Link to="/app/telephony" className="font-semibold text-primary-700 hover:underline">{fr ? 'Dialers & SIP' : 'Dialers & SIP'}</Link></p>
          </>
        )}
      </div>
    </BrokerageGate>
  );
}


/** Call results over the period (dispositions recorded by agents after each call). */
function DispositionSummary({ fr, calls }: { fr: boolean; calls: Row[] }) {
  const list = useDispositions();
  const counts = new Map<string, number>();
  let without = 0;
  for (const c of calls) {
    const d = ((c.metadata || {}) as Row).disposition;
    if (d) counts.set(String(d), (counts.get(String(d)) || 0) + 1); else without++;
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const known = list.filter((d) => counts.has(d.key));
  const unknown = [...counts.keys()].filter((k) => !list.some((d) => d.key === k));
  return (
    <section className="card overflow-hidden">
      <div className="card-header"><h2 className="card-title">{fr ? 'Résultats d’appel' : 'Call results'}</h2><span className="text-xs text-ink-500">{total} {fr ? 'qualifiés' : 'recorded'}{without ? ` · ${without} ${fr ? 'sans résultat' : 'without result'}` : ''}</span></div>
      {total === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucun résultat noté sur la période. Après chaque appel, l’agent choisit un résultat (bouton « Appeler » ou « Noter un appel » sur la fiche).' : 'No result recorded in this period. After each call, the agent picks a result (“Call” or “Log a call” on the record).'}</p> : (
        <ul className="divide-y divide-ink-100">
          {[...known.map((d) => ({ key: d.key, label: fr ? d.fr : d.en, kind: d.kind })), ...unknown.map((k) => ({ key: k, label: k, kind: 'neutral' as const }))]
            .sort((a, b) => (counts.get(b.key) || 0) - (counts.get(a.key) || 0))
            .map((d) => {
              const n = counts.get(d.key) || 0;
              const pct = Math.round((n / total) * 100);
              return (
                <li key={d.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-2 text-sm">
                  <div className="min-w-0">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${KIND_STYLE[d.kind]}`}>{d.label}</span>
                    <div className="mt-1 h-1.5 w-full rounded-full bg-ink-100" aria-hidden><div className={`h-1.5 rounded-full ${d.kind === 'positive' ? 'bg-success-500' : d.kind === 'negative' ? 'bg-error-400' : 'bg-ink-400'}`} style={{ width: `${pct}%` }} /></div>
                  </div>
                  <span className="tabular text-ink-700">{n} · {pct} %</span>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );
}

/** Where a dialer sends call and agent events (edge function telephony-webhook), with per-provider steps. */
function DialerWebhookModal({ conn, provider, name, onClose }: { conn: Row; provider: string; name: string; onClose: () => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [info, setInfo] = useState<{ url: string; url_without_token: string; token: string } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const get = useCallback(async (rotate = false) => {
    setBusy(true); setErr('');
    const r = await callFunction<{ url: string; url_without_token: string; token: string }>('telephony-connector', { action: 'webhook', id: conn.id, rotate });
    setBusy(false);
    if (!r.ok) { setErr(r.msg || 'Erreur'); return; }
    setInfo({ url: r.url, url_without_token: r.url_without_token, token: r.token });
  }, [conn.id]);
  useEffect(() => { get(); }, [get]);
  const generic = `POST <URL>
{ "event": "call.ended",            // call.answered · call.ended · call.missed
  "call": { "id": "c-98213", "direction": "outbound", "number": "+237677000000",
            "duration": 95, "recording_url": "https://…", "disposition": "Answered",
            "wrap_up": "Intéressé", "notes": "…" },
  "agent": { "email": "agent@exemple.com", "extension": "104" } }
{ "event": "agent.status", "agent": { "extension": "104", "status": "break" } }`;
  const threecxBody = `{ "CallType": "[CallType]", "Number": "[Number]", "Agent": "[Agent]",
  "AgentEmail": "[AgentEmail]", "Duration": "[Duration]",
  "CallStartTimeUTC": "[CallStartTimeUTC]", "CallEndTimeUTC": "[CallEndTimeUTC]" }`;
  return (
    <Modal open onClose={onClose} size="lg" title={`${fr ? 'Événements d’appel' : 'Call events'} · ${name}`} description={fr ? 'Le dialer envoie à Atlas la fin des appels (durée, enregistrement, code de clôture), les appels manqués et l’état des agents.' : 'The dialer sends Atlas the end of calls (duration, recording, wrap-up code), missed calls and agent states.'}>
      {!info ? (err ? <p role="alert" className="text-sm text-error-700">{err}</p> : <Loader2 size={18} className="animate-spin text-ink-400" />) : (
        <div className="space-y-4 text-sm text-ink-700">
          <div>
            <p className="font-medium text-ink-800">{fr ? 'Adresse du webhook' : 'Webhook address'}</p>
            <div className="mt-1 flex items-start gap-1"><code className="block flex-1 break-all rounded bg-ink-50 px-2 py-1.5 text-xs">{info.url}</code><CopyBtn text={info.url} /></div>
            <p className="mt-1 text-xs text-ink-500">{fr ? 'Elle contient un jeton secret : ne la partagez qu’avec le dialer. Si elle a fuité, régénérez-la.' : 'It contains a secret token: only share it with the dialer. If it leaked, regenerate it.'}</p>
          </div>
          {provider === 'voiso' && (
            <ol className="list-decimal space-y-1 ps-5">
              <li>{fr ? 'Voiso > Administration > Webhooks > nouveau webhook, URL ci-dessus (HTTPS).' : 'Voiso > Administration > Webhooks > new webhook, URL above (HTTPS).'}</li>
              <li>{fr ? 'Événements : outbound/inbound/dialer.call.answered, .hangup et .ended, et agent.status.update.' : 'Events: outbound/inbound/dialer.call.answered, .hangup and .ended, and agent.status.update.'}</li>
              <li>{fr ? 'Les agents sont reconnus par leur poste (Réglages du dialer) ou leur e-mail. Un code de clôture Voiso portant le même nom qu’un résultat d’appel Atlas devient ce résultat.' : 'Agents are matched by their extension (dialer settings) or e-mail. A Voiso wrap-up code with the same name as an Atlas call result becomes that result.'}</li>
            </ol>
          )}
          {provider === 'threecx' && (
            <div className="space-y-2">
              <ol className="list-decimal space-y-1 ps-5">
                <li>{fr ? '3CX > Intégrations > CRM : modèle CRM personnalisé (assistant « CRM Template Generator ») avec la journalisation des appels activée.' : '3CX > Integrations > CRM: custom CRM template (“CRM Template Generator” wizard) with call journaling turned on.'}</li>
                <li>{fr ? 'Scénario ReportCall : requête REST POST vers l’URL ci-dessus, corps JSON :' : 'ReportCall scenario: REST POST to the URL above, JSON body:'}</li>
              </ol>
              <pre className="overflow-x-auto rounded bg-ink-50 p-2 text-xs">{threecxBody}</pre>
              <p className="text-xs text-ink-500">{fr ? '3CX n’envoie pas l’état des agents par webhook (seulement par sa WebSocket Call Control) : l’état reste celui choisi dans Atlas, et passe en appel lors d’un click-to-call.' : '3CX does not send agent states by webhook (only over its Call Control WebSocket): the state stays the one chosen in Atlas, and switches to on call during a click-to-call.'}</p>
            </div>
          )}
          {provider !== 'voiso' && provider !== 'threecx' && (
            <div className="space-y-2">
              <p>{provider === 'squaretalk'
                ? (fr ? 'Squaretalk ne publie pas le format de ses webhooks. Si votre portail (ou votre gestionnaire de compte) permet d’envoyer les appels vers une URL, utilisez ce format, ou un outil comme Make/n8n pour le reformater :' : 'Squaretalk does not publish its webhook format. If your portal (or account manager) can send calls to a URL, use this format, or a tool like Make/n8n to reshape it:')
                : (fr ? 'Format attendu (JSON, un événement ou { "events": [...] }) :' : 'Expected format (JSON, one event or { "events": [...] }):')}</p>
              <pre className="overflow-x-auto rounded bg-ink-50 p-2 text-xs">{generic}</pre>
            </div>
          )}
          <p className="text-xs text-ink-500">{fr ? 'Effets : une seule activité par appel (celle du click-to-call est complétée), appel entrant manqué → tâche de rappel (Automatisations), fin d’appel → agent en « post-appel » jusqu’au résultat.' : 'Effects: one activity per call (the click-to-call one is completed), missed inbound call → call-back task (Automations), end of call → agent in “wrap-up” until the result.'}</p>
          {err && <p role="alert" className="text-sm text-error-700">{err}</p>}
          <div className="flex justify-between gap-2">
            <button className="btn-secondary btn-sm" disabled={busy} onClick={() => { if (window.confirm(fr ? 'Régénérer l’adresse ? L’ancienne cessera de fonctionner.' : 'Regenerate the address? The old one will stop working.')) get(true); }}>{fr ? 'Régénérer' : 'Regenerate'}</button>
            <button className="btn-primary btn-sm" onClick={onClose}>{fr ? 'Fermer' : 'Close'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Telegram bots and the workspace e-mail inbox, next to the WhatsApp numbers (migration 076). */
/** The workspace e-mail inbox: its OWN sending addresses (chosen when sending) and the technical inbound address. */
function EmailChannelCard({ fr, canManage, mail }: { fr: boolean; canManage: boolean; mail?: Row; onSaved?: () => void }) {
  const inbound = String(((mail?.config || {}) as Row).address || '');
  const [reload, setReload] = useState(0);
  const senders = useEmailSenders(reload);
  const [form, setForm] = useState({ address: '', display_name: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  async function run(payload: Row) {
    setBusy(true); setMsg(null);
    const r = await callFunction('telephony-connector', payload);
    setBusy(false); setMsg({ ok: r.ok, msg: r.msg || '' });
    if (r.ok) setReload((n) => n + 1);
    return r.ok;
  }
  return (
    <div className="card space-y-4 p-5 text-sm text-ink-600">
      <div>
        <p className="font-semibold text-ink-900">{fr ? 'Vos adresses d’envoi' : 'Your sending addresses'}</p>
        <p className="mt-1">{fr ? 'Les adresses de votre entreprise. On choisit l’une d’elles au moment d’écrire ; vos clients voient uniquement celle-ci et y répondent. Le domaine doit être validé dans votre compte Resend (ou en marque blanche).' : 'Your company addresses. You pick one when writing; your clients only see that address and reply to it. The domain must be verified in your Resend account (or white label).'}</p>
        {senders === null ? <Loading /> : senders.length === 0 ? <p className="mt-2 text-ink-500">{fr ? 'Aucune adresse pour l’instant.' : 'No address yet.'}</p> : (
          <ul className="mt-2 divide-y divide-ink-100 rounded-lg border border-ink-100">
            {senders.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0 truncate"><span className="font-medium text-ink-900">{senderLabel(s)}</span>{s.is_default && <span className="ms-2 rounded-full bg-primary-50 px-2 py-0.5 text-xs text-primary-700">{fr ? 'par défaut' : 'default'}</span>}</span>
                {canManage && (
                  <span className="flex gap-1">
                    {!s.is_default && <button className="btn-secondary btn-sm" disabled={busy} onClick={() => run({ action: 'sender_save', id: s.id, address: s.address, display_name: s.display_name || '', is_default: true })}>{fr ? 'Par défaut' : 'Make default'}</button>}
                    <button className="btn-icon hover:text-error-600" disabled={busy} aria-label={fr ? 'Retirer' : 'Remove'} onClick={() => { if (window.confirm(fr ? `Retirer ${s.address} ?` : `Remove ${s.address}?`)) run({ action: 'sender_delete', id: s.id }); }}><Trash2 size={13} /></button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <div className="mt-3 flex flex-wrap gap-2">
            <input className="input max-w-[14rem] flex-1" placeholder={fr ? 'Nom affiché (ex. Fintex Support)' : 'Display name (e.g. Acme Support)'} value={form.display_name} maxLength={120} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
            <input className="input max-w-xs flex-1" type="email" autoComplete="off" placeholder="support@votresociete.com" value={form.address} maxLength={200} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            <button className="btn-primary btn-sm" disabled={busy || !form.address.trim()} onClick={async () => { if (await run({ action: 'sender_save', address: form.address.trim(), display_name: form.display_name.trim() })) setForm({ address: '', display_name: '' }); }}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} {fr ? 'Ajouter' : 'Add'}</button>
          </div>
        )}
        {msg && <div className="mt-2"><Result r={msg} /></div>}
      </div>
      <div className="border-t border-ink-100 pt-4">
        <p className="font-semibold text-ink-900">{fr ? 'Recevoir dans Atlas' : 'Receive in Atlas'}</p>
        {senders?.some((s) => s.inbound_routed) && <p className="mt-1">{fr ? 'Reçues directement dans la Boîte de réception : ' : 'Delivered straight to the Inbox: '}{senders.filter((s) => s.inbound_routed).map((s) => s.address).join(', ')}.</p>}
        {inbound ? (
          <p className="mt-1">{fr ? 'Pour une adresse hébergée ailleurs, transférez-la automatiquement vers ' : 'For an address hosted elsewhere, forward it automatically to '}<code className="rounded bg-ink-50 px-1">{inbound}</code>{fr ? ' : c’est une adresse technique que vos clients ne voient jamais.' : ': a technical address your clients never see.'}</p>
        ) : (
          <p className="mt-1">{fr ? 'Activez l’adresse de réception dans Workspace (offres Pro et Enterprise), puis transférez vos adresses vers elle.' : 'Turn on the inbound address in Workspace (Pro and Enterprise), then forward your addresses to it.'}</p>
        )}
      </div>
    </div>
  );
}

/** Workspace e-mail templates (079): owner, admin and manager write them; everyone uses them when writing. */
function EmailTemplatesCard({ fr }: { fr: boolean }) {
  const { profile } = useAuth();
  const canWrite = ['owner', 'admin', 'manager'].includes(String(profile?.role || ''));
  const [reload, setReload] = useState(0);
  const templates = useEmailTemplates(reload);
  const [form, setForm] = useState<{ id?: string; name: string; subject: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  async function save() {
    if (!form) return;
    setBusy(true); setMsg(null);
    const row = { name: form.name.trim(), subject: form.subject.trim(), body: form.body, updated_at: new Date().toISOString() };
    const { error } = form.id ? await supabase.from('email_templates').update(row).eq('id', form.id) : await supabase.from('email_templates').insert(row);
    setBusy(false);
    if (error) { setMsg({ ok: false, msg: error.message }); return; }
    resetEmailTemplatesCache(); setForm(null); setReload((n) => n + 1);
    setMsg({ ok: true, msg: fr ? 'Modèle enregistré.' : 'Template saved.' });
  }
  async function del(t: EmailTemplate) {
    if (!window.confirm(fr ? `Supprimer le modèle « ${t.name} » ?` : `Delete the template “${t.name}”?`)) return;
    const { error } = await supabase.from('email_templates').delete().eq('id', t.id);
    if (error) { setMsg({ ok: false, msg: error.message }); return; }
    resetEmailTemplatesCache(); setReload((n) => n + 1);
  }
  const insertVar = (k: string) => form && setForm({ ...form, body: `${form.body}{{${k}}}` });
  return (
    <div className="card space-y-3 p-5 text-sm text-ink-600">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-ink-900">{fr ? 'Modèles d’e-mail' : 'E-mail templates'}</p>
          <p className="mt-1">{fr ? 'Proposés dans « Utiliser un modèle… » quand on écrit à un client ; les variables sont remplacées par ses informations.' : 'Offered under “Use a template…” when writing to a client; variables are replaced with their details.'}</p>
        </div>
        {canWrite && <button className="btn-secondary btn-sm" onClick={() => { setMsg(null); setForm({ name: '', subject: '', body: '' }); }}><Plus size={14} /> {fr ? 'Nouveau modèle' : 'New template'}</button>}
      </div>
      {templates === null ? <Loading /> : templates.length === 0 ? <p className="text-ink-500">{fr ? 'Aucun modèle pour l’instant.' : 'No template yet.'}</p> : (
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-100">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0"><span className="font-medium text-ink-900">{t.name}</span>{t.subject && <span className="ms-2 text-ink-500">{t.subject}</span>}</span>
              {canWrite && (
                <span className="flex gap-1">
                  <button className="btn-secondary btn-sm" onClick={() => { setMsg(null); setForm({ id: t.id, name: t.name, subject: t.subject, body: t.body }); }}><Settings2 size={13} /> {fr ? 'Modifier' : 'Edit'}</button>
                  <button className="btn-icon hover:text-error-600" aria-label={fr ? 'Supprimer' : 'Delete'} onClick={() => del(t)}><Trash2 size={13} /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {msg && !form && <Result r={msg} />}
      {form && (
        <Modal open onClose={() => setForm(null)} size="lg" title={form.id ? (fr ? 'Modifier le modèle' : 'Edit the template') : (fr ? 'Nouveau modèle d’e-mail' : 'New e-mail template')}>
          <div className="space-y-3">
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom (visible par l’équipe)' : 'Name (seen by the team)'}<input className="input mt-1" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={fr ? 'Bienvenue nouveau client' : 'Welcome new client'} /></label>
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Objet' : 'Subject'}<input className="input mt-1" value={form.subject} maxLength={300} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder={fr ? 'Bienvenue {{first_name}}' : 'Welcome {{first_name}}'} /></label>
            <label className="block text-sm font-medium text-ink-700">Message<textarea className="input mt-1 min-h-[180px]" value={form.body} maxLength={20000} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder={fr ? 'Bonjour {{first_name}},\n\n…\n\n{{agent_name}}' : 'Hello {{first_name}},\n\n…\n\n{{agent_name}}'} /></label>
            <div>
              <p className="mb-1 text-xs text-ink-500">{fr ? 'Ajouter une variable :' : 'Add a variable:'}</p>
              <div className="flex flex-wrap gap-1.5">{TEMPLATE_VARIABLES.map((v) => <button key={v.key} type="button" className="rounded-full bg-ink-50 px-2.5 py-1 text-xs text-ink-700 ring-1 ring-inset ring-ink-200 hover:bg-ink-100" onClick={() => insertVar(v.key)} title={`{{${v.key}}}`}>{fr ? v.fr : v.en}</button>)}</div>
            </div>
            {msg && <Result r={msg} />}
            <div className="flex justify-end gap-2">
              <button className="btn-secondary btn-sm" onClick={() => setForm(null)}>{fr ? 'Annuler' : 'Cancel'}</button>
              <button className="btn-primary btn-sm" disabled={busy || !form.name.trim() || !form.body.trim()} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer' : 'Save'}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function OtherChannels({ fr, canManage, teams }: { fr: boolean; canManage: boolean; teams: { id: string; name: string }[] }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [form, setForm] = useState<{ id?: string; label: string; team_id: string; bot_token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  const load = useCallback(() => { supabase.from('messaging_channels').select('*').order('created_at').then(({ data }) => setRows((data || []) as Row[])); }, []);
  useEffect(() => { load(); }, [load]);
  const bots = (rows || []).filter((r) => r.kind === 'telegram');
  const mail = (rows || []).find((r) => r.kind === 'email');
  async function save() {
    if (!form) return;
    setBusy(true); setMsg(null);
    const r = await callFunction('telephony-connector', { action: 'tg_save', id: form.id, label: form.label, team_id: form.team_id || null, bot_token: form.bot_token || undefined });
    setBusy(false); setMsg({ ok: r.ok, msg: r.msg || '' });
    if (r.ok) { setForm(null); load(); }
  }
  async function del(r: Row) {
    if (!window.confirm(fr ? `Déconnecter le bot « ${String(r.label)} » ? Les conversations Telegram seront supprimées.` : `Disconnect the bot “${String(r.label)}”? Its Telegram conversations will be deleted.`)) return;
    const res = await callFunction('telephony-connector', { action: 'tg_delete', id: r.id });
    setMsg({ ok: res.ok, msg: res.msg || (res.ok ? (fr ? 'Bot déconnecté.' : 'Bot disconnected.') : '') }); load();
  }
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-ink-900">Telegram</h2>
        {canManage && <button className="btn-secondary btn-sm" onClick={() => { setMsg(null); setForm({ label: 'Telegram', team_id: '', bot_token: '' }); }}><Plus size={14} /> {fr ? 'Connecter un bot' : 'Connect a bot'}</button>}
      </div>
      {rows === null ? <Loading /> : bots.length === 0 ? (
        <p className="card p-5 text-sm text-ink-600">{fr ? 'Créez un bot avec @BotFather sur Telegram (/newbot), copiez son jeton et connectez-le ici : les messages privés reçus par le bot arrivent dans la Boîte de réception, vos agents répondent depuis Atlas. Un client peut partager son numéro avec le bot pour être relié à sa fiche.' : 'Create a bot with @BotFather on Telegram (/newbot), copy its token and connect it here: private messages to the bot land in the Inbox and your agents answer from Atlas. A client can share their number with the bot to be linked to their record.'}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {bots.map((b) => {
            const cfg = (b.config || {}) as Row;
            return (
              <div key={String(b.id)} className="card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div><p className="font-semibold text-ink-900">{String(b.label)}</p><p className="text-sm text-ink-600">{cfg.bot_username ? <a className="text-primary-700 hover:underline" href={`https://t.me/${String(cfg.bot_username)}`} target="_blank" rel="noreferrer noopener">@{String(cfg.bot_username)}</a> : '—'}</p></div>
                  <StatusBadge s={String(b.status) === 'connected' ? 'connected' : String(b.status) === 'error' ? 'error' : 'not_connected'} fr={fr} />
                </div>
                <p className="mt-2 text-xs text-ink-500">{fr ? 'Équipe' : 'Team'} : {teams.find((t) => t.id === b.team_id)?.name || (fr ? 'toute l’organisation' : 'whole organization')}{b.last_event_at ? ` · ${fr ? 'dernier message' : 'last message'} ${ago(String(b.last_event_at), fr)}` : ''}</p>
                {b.last_error ? <p className="mt-1 text-xs text-error-600">{String(b.last_error)}</p> : null}
                {canManage && (
                  <div className="mt-3 flex gap-2">
                    <button className="btn-secondary btn-sm" onClick={() => { setMsg(null); setForm({ id: String(b.id), label: String(b.label), team_id: String(b.team_id || ''), bot_token: '' }); }}><Settings2 size={13} /> {fr ? 'Réglages' : 'Settings'}</button>
                    <button className="btn-icon hover:text-error-600" aria-label={fr ? 'Déconnecter' : 'Disconnect'} onClick={() => del(b)}><Trash2 size={13} /></button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {msg && !form && <Result r={msg} />}
      <h2 className="pt-2 text-lg font-bold text-ink-900">E-mail</h2>
      <EmailChannelCard fr={fr} canManage={canManage} mail={mail} />
      <EmailTemplatesCard fr={fr} />
      {form && (
        <Modal open onClose={() => setForm(null)} title={form.id ? (fr ? 'Bot Telegram' : 'Telegram bot') : (fr ? 'Connecter un bot Telegram' : 'Connect a Telegram bot')} description={fr ? 'Le jeton est vérifié auprès de Telegram (getMe) puis Atlas enregistre son webhook avec un secret. Il n’est jamais réaffiché.' : 'The token is checked with Telegram (getMe), then Atlas sets its webhook with a secret. It is never shown again.'}>
          <div className="space-y-3">
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Nom' : 'Name'}<input className="input mt-1" value={form.label} maxLength={80} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Jeton du bot (@BotFather)' : 'Bot token (@BotFather)'}
              <input className="input mt-1 font-mono text-xs" type="password" autoComplete="off" value={form.bot_token} placeholder={form.id ? (fr ? 'Laisser vide pour garder le jeton actuel' : 'Leave empty to keep the current token') : '123456789:AA…'} onChange={(e) => setForm({ ...form, bot_token: e.target.value })} />
            </label>
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Équipe' : 'Team'}
              <select className="input mt-1" value={form.team_id} onChange={(e) => setForm({ ...form, team_id: e.target.value })}>
                <option value="">{fr ? 'Toute l’organisation' : 'Whole organization'}</option>
                {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            {msg && <Result r={msg} />}
            <div className="flex justify-end gap-2">
              <button className="btn-secondary btn-sm" onClick={() => setForm(null)}>{fr ? 'Annuler' : 'Cancel'}</button>
              <button className="btn-primary btn-sm" disabled={busy || (!form.id && !form.bot_token.trim())} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Vérifier et connecter' : 'Check and connect'}</button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
