import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, KeyRound, Loader2, Plug, RefreshCw, ShieldCheck, Unplug, XCircle } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { callFunction } from '@/lib/functions';

type Status = {
  ok: boolean; msg?: string; connected?: boolean; shop?: string; shop_name?: string | null; mode?: 'client_credentials' | 'static';
  client_id?: string | null; token_expires_at?: string | null; scopes?: string[]; error?: string | null; last_sync_at?: string | null;
  sync_counts?: Record<string, number | string> | null; api_version?: string;
  capabilities?: Record<string, boolean>;
  logs?: { event: string; ok: boolean; message: string | null; created_at: string }[];
};

const RESOURCES = [
  { key: 'customers', fr: 'Clients → Contacts', en: 'Customers → Contacts', scope: 'read_customers' },
  { key: 'products', fr: 'Produits', en: 'Products', scope: 'read_products' },
  { key: 'inventory', fr: 'Stock (inventaire)', en: 'Inventory (stock)', scope: 'read_inventory' },
  { key: 'orders', fr: 'Commandes', en: 'Orders', scope: 'read_orders' },
] as const;

/**
 * Shopify connection, all secrets handled by the `shopify` edge function:
 * the Client secret / Admin token are sent once over HTTPS and stored server
 * side only; this component never receives them back.
 */
export function ShopifyModal({ open, onClose, lang, onChanged }: { open: boolean; onClose: () => void; lang: string; onChanged?: () => void }) {
  const fr = lang === 'fr';
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'client_credentials' | 'static'>('client_credentials');
  const [form, setForm] = useState({ shop: '', client_id: '', client_secret: '', access_token: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const s = await callFunction<Status>('shopify', { action: 'status' });
    setStatus(s);
    if (s.shop) setForm((f) => ({ ...f, shop: String(s.shop), client_id: s.client_id || '' }));
    if (s.mode) setMode(s.mode);
    setLoading(false);
  }, []);
  useEffect(() => { if (open) { setMessage(null); setEditing(false); load(); } }, [open, load]);

  async function run(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setMessage(null);
    const r = await callFunction<{ counts?: Record<string, number | string>; missing_scopes?: string[]; shop_name?: string }>('shopify', { action, ...extra });
    setBusy(null);
    if (!r.ok) { setMessage({ ok: false, text: r.msg || 'Error' }); return r; }
    if (action === 'connect') {
      setForm((f) => ({ ...f, client_secret: '', access_token: '' }));
      setEditing(false);
      const missing = r.missing_scopes || [];
      setMessage({ ok: true, text: (fr ? `Connecté à ${r.shop_name}.` : `Connected to ${r.shop_name}.`) + (missing.length ? (fr ? ` Accès manquants : ${missing.join(', ')} — ajoutez-les à l’app dans Shopify pour synchroniser ces données.` : ` Missing access: ${missing.join(', ')} — add them to the app in Shopify to sync that data.`) : '') });
    } else if (action === 'sync') {
      setMessage({ ok: true, text: (fr ? 'Synchronisation terminée : ' : 'Sync finished: ') + Object.entries(r.counts || {}).map(([k, v]) => `${k} ${v}`).join(' · ') });
    } else if (action === 'test') {
      setMessage({ ok: true, text: fr ? `Connexion vérifiée (${r.shop_name}).` : `Connection verified (${r.shop_name}).` });
    } else if (action === 'disconnect') {
      setMessage({ ok: true, text: fr ? 'Shopify déconnecté.' : 'Shopify disconnected.' });
    }
    await load();
    onChanged?.();
    return r;
  }

  const connected = Boolean(status?.connected);
  const showForm = !connected || editing;
  const expires = status?.token_expires_at ? new Date(status.token_expires_at) : null;

  return (
    <Modal open={open} onClose={onClose} title={fr ? 'Shopify' : 'Shopify'} size="lg"
      description={fr ? 'Synchronise vos clients, commandes, produits et stocks Shopify dans Atlas.' : 'Syncs your Shopify customers, orders, products and stock into Atlas.'}>
      {loading && !status ? <div className="py-10 text-center"><Loader2 className="mx-auto animate-spin text-ink-400" /></div> : (
        <div className="space-y-5">
          {connected && (
            <div className="rounded-xl border border-ink-100 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 font-semibold text-ink-900"><CheckCircle2 size={16} className="text-success-600" /> {status?.shop_name || status?.shop}</p>
                  <p className="mt-0.5 text-xs text-ink-500">{status?.shop} · API {status?.api_version}</p>
                </div>
                <span className="rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-medium text-ink-700">
                  {status?.mode === 'client_credentials' ? (fr ? 'Client ID + secret (renouvellement auto)' : 'Client ID + secret (auto-renewal)') : (fr ? 'Jeton fixe' : 'Static token')}
                </span>
              </div>
              {status?.mode === 'client_credentials' && expires && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-600"><KeyRound size={13} />
                  {fr ? `Jeton d’accès valable jusqu’au ${expires.toLocaleString('fr-FR')} — Atlas en redemande un automatiquement avant expiration.` : `Access token valid until ${expires.toLocaleString('en-GB')} — Atlas requests a new one automatically before it expires.`}
                </p>
              )}
              {status?.error && <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-error-50 px-3 py-2 text-xs text-error-700"><AlertCircle size={14} className="mt-0.5 shrink-0" /> {status.error}</p>}

              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {RESOURCES.map((r) => {
                  const ok = status?.capabilities?.[r.key];
                  return (
                    <div key={r.key} className="flex items-center justify-between rounded-lg bg-ink-50 px-3 py-2 text-sm">
                      <span className="text-ink-700">{fr ? r.fr : r.en}</span>
                      {ok ? <span className="flex items-center gap-1 text-xs font-medium text-success-700"><CheckCircle2 size={13} /> {fr ? 'Autorisé' : 'Allowed'}</span>
                        : <span className="flex items-center gap-1 text-xs font-medium text-ink-500" title={r.scope}><XCircle size={13} /> {r.scope}</span>}
                    </div>
                  );
                })}
              </div>
              {status?.last_sync_at && (
                <p className="mt-3 text-xs text-ink-500">{fr ? 'Dernière synchronisation : ' : 'Last sync: '}{new Date(status.last_sync_at).toLocaleString(fr ? 'fr-FR' : 'en-GB')}
                  {status.sync_counts && <> · {Object.entries(status.sync_counts).map(([k, v]) => `${k} ${v}`).join(' · ')}</>}</p>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="btn-primary btn-sm" disabled={!!busy} onClick={() => run('sync')}>{busy === 'sync' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {fr ? 'Synchroniser maintenant' : 'Sync now'}</button>
                <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => run('sync', { full: true })}>{fr ? 'Tout resynchroniser' : 'Full resync'}</button>
                <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => run('test')}>{busy === 'test' ? <Loader2 size={14} className="animate-spin" /> : <Plug size={14} />} {fr ? 'Tester' : 'Test'}</button>
                <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => setEditing((v) => !v)}><KeyRound size={14} /> {fr ? 'Changer les identifiants' : 'Change credentials'}</button>
                <button className="btn-ghost btn-sm text-error-700" disabled={!!busy} onClick={() => { if (confirm(fr ? 'Déconnecter Shopify ? Les données déjà synchronisées restent dans Atlas.' : 'Disconnect Shopify? Data already synced stays in Atlas.')) run('disconnect'); }}><Unplug size={14} /> {fr ? 'Déconnecter' : 'Disconnect'}</button>
              </div>
            </div>
          )}

          {showForm && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('connect', mode === 'client_credentials'
              ? { mode, shop: form.shop, client_id: form.client_id, client_secret: form.client_secret }
              : { mode, shop: form.shop, access_token: form.access_token }); }}>
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-ink-50 p-1 text-sm" role="tablist">
                <button type="button" role="tab" aria-selected={mode === 'client_credentials'} onClick={() => setMode('client_credentials')} className={`rounded-md px-3 py-2 font-medium ${mode === 'client_credentials' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`}>{fr ? 'Client ID + secret (recommandé)' : 'Client ID + secret (recommended)'}</button>
                <button type="button" role="tab" aria-selected={mode === 'static'} onClick={() => setMode('static')} className={`rounded-md px-3 py-2 font-medium ${mode === 'static' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`}>{fr ? 'Jeton Admin (ancienne app)' : 'Admin token (older app)'}</button>
              </div>
              <p className="text-xs leading-5 text-ink-600">
                {mode === 'client_credentials'
                  ? (fr ? 'Créez une app dans le Dev Dashboard Shopify, donnez-lui les accès read_customers, read_orders, read_products, read_inventory (et write_customers pour créer des clients depuis Atlas), installez-la sur votre boutique, puis copiez le Client ID et le Client secret depuis Settings. Atlas obtient lui-même le jeton d’accès (valable 24 h) et le renouvelle.' : 'Create an app in the Shopify Dev Dashboard, give it read_customers, read_orders, read_products, read_inventory (and write_customers to create customers from Atlas), install it on your store, then copy the Client ID and Client secret from Settings. Atlas gets the access token itself (valid 24 h) and renews it.')
                  : (fr ? 'Pour une app personnalisée créée dans l’admin Shopify avant 2026 : collez son jeton Admin API (shpat_…).' : 'For a custom app created in the Shopify admin before 2026: paste its Admin API token (shpat_…).')}
                {' '}<a className="inline-flex items-center gap-0.5 font-medium text-primary-700 hover:underline" href="https://shopify.dev/docs/apps/build/dev-dashboard/create-apps-using-dev-dashboard" target="_blank" rel="noopener noreferrer">{fr ? 'Guide Shopify' : 'Shopify guide'} <ExternalLink size={11} /></a>
              </p>
              <div>
                <label htmlFor="sh-shop" className="text-sm font-medium text-ink-700">{fr ? 'Adresse de la boutique' : 'Store address'}</label>
                <input id="sh-shop" required className="input mt-1" placeholder="mystore.myshopify.com" value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value })} />
              </div>
              {mode === 'client_credentials' ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div><label htmlFor="sh-cid" className="text-sm font-medium text-ink-700">Client ID</label><input id="sh-cid" required className="input mt-1 font-mono" autoComplete="off" value={form.client_id} onChange={(e) => setForm({ ...form, client_id: e.target.value })} /></div>
                  <div><label htmlFor="sh-sec" className="text-sm font-medium text-ink-700">Client secret</label><input id="sh-sec" required type="password" className="input mt-1 font-mono" autoComplete="new-password" value={form.client_secret} onChange={(e) => setForm({ ...form, client_secret: e.target.value })} /></div>
                </div>
              ) : (
                <div><label htmlFor="sh-tok" className="text-sm font-medium text-ink-700">Admin API access token</label><input id="sh-tok" required type="password" className="input mt-1 font-mono" autoComplete="new-password" placeholder="shpat_…" value={form.access_token} onChange={(e) => setForm({ ...form, access_token: e.target.value })} /></div>
              )}
              <p className="flex items-start gap-1.5 text-xs text-ink-500"><ShieldCheck size={14} className="mt-0.5 shrink-0 text-success-600" />{fr ? 'Le secret est envoyé une seule fois et conservé côté serveur uniquement : il n’est jamais réaffiché ni lisible depuis le navigateur.' : 'The secret is sent once and kept server side only: it is never shown again or readable from the browser.'}</p>
              <button type="submit" className="btn-primary w-full justify-center" disabled={!!busy}>{busy === 'connect' ? <Loader2 size={16} className="animate-spin" /> : <Plug size={16} />} {connected ? (fr ? 'Mettre à jour la connexion' : 'Update connection') : (fr ? 'Connecter Shopify' : 'Connect Shopify')}</button>
            </form>
          )}

          {message && <p className={`rounded-lg px-3 py-2 text-sm ${message.ok ? 'bg-success-50 text-success-800' : 'bg-error-50 text-error-700'}`} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

          {!!status?.logs?.length && (
            <details className="rounded-lg border border-ink-100 p-3 text-xs">
              <summary className="cursor-pointer font-medium text-ink-700">{fr ? 'Journal de connexion' : 'Connection log'}</summary>
              <ul className="mt-2 space-y-1.5">
                {status.logs.map((l, i) => (
                  <li key={i} className="flex gap-2"><span className={l.ok ? 'text-success-600' : 'text-error-600'}>{l.ok ? '✓' : '✕'}</span>
                    <span className="text-ink-400">{new Date(l.created_at).toLocaleString(fr ? 'fr-FR' : 'en-GB')}</span>
                    <span className="text-ink-700">{l.event}{l.message ? ` — ${l.message}` : ''}</span></li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Modal>
  );
}
