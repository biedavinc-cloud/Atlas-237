import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, Copy, Globe, ImageIcon, Loader2, Mail, Palette, RefreshCw, Trash2, Upload, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { injectBrandColor, setFavicon } from '@/lib/tenantHost';
import { callFunction } from '@/lib/functions';
import { usePlanAccess } from '@/lib/plans';
import { useAuth } from '@/context/AuthContext';

type Rec = { type: string; name: string; value: string; priority?: number | null; status?: string; purpose?: string };
type Settings = {
  custom_domain: string | null; domain_status: 'none' | 'pending' | 'active' | 'error'; domain_records: Rec[]; domain_checked_at: string | null;
  email_domain: string | null; email_status: 'none' | 'pending' | 'verified' | 'failed'; email_records: Rec[]; email_checked_at: string | null;
  from_name: string | null; from_local: string; reply_to: string | null;
  brand_name: string | null; brand_color: string | null; favicon_url: string | null; support_email: string | null; hide_platform_branding: boolean;
};

function StatusPill({ status, fr }: { status: string; fr: boolean }) {
  const map: Record<string, { cls: string; icon: typeof CheckCircle2; fr: string; en: string }> = {
    active: { cls: 'bg-success-50 text-success-700', icon: CheckCircle2, fr: 'Actif', en: 'Active' },
    verified: { cls: 'bg-success-50 text-success-700', icon: CheckCircle2, fr: 'Vérifié', en: 'Verified' },
    pending: { cls: 'bg-warning-50 text-warning-700', icon: Clock, fr: 'En attente des DNS', en: 'Waiting for DNS' },
    error: { cls: 'bg-error-50 text-error-700', icon: XCircle, fr: 'Erreur', en: 'Error' },
    failed: { cls: 'bg-error-50 text-error-700', icon: XCircle, fr: 'Échec', en: 'Failed' },
  };
  const m = map[status];
  if (!m) return null;
  const Icon = m.icon;
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${m.cls}`}><Icon size={12} /> {fr ? m.fr : m.en}</span>;
}

function DnsTable({ records, fr }: { records: Rec[]; fr: boolean }) {
  if (!records.length) return null;
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-ink-100">
      <table className="w-full min-w-[560px] text-xs">
        <thead><tr className="bg-ink-50 text-left text-ink-600"><th className="px-3 py-2">Type</th><th className="px-3 py-2">{fr ? 'Nom / hôte' : 'Name / host'}</th><th className="px-3 py-2">{fr ? 'Valeur' : 'Value'}</th><th className="px-3 py-2">{fr ? 'Priorité' : 'Priority'}</th><th className="px-3 py-2" /></tr></thead>
        <tbody>
          {records.map((r, i) => (
            <tr key={i} className="border-t border-ink-100 align-top">
              <td className="px-3 py-2 font-semibold text-ink-800">{r.type}</td>
              <td className="px-3 py-2 font-mono break-all text-ink-700">{r.name}<CopyBtn text={r.name} /></td>
              <td className="px-3 py-2 font-mono break-all text-ink-700">{r.value}<CopyBtn text={r.value} /></td>
              <td className="px-3 py-2 text-ink-600">{r.priority ?? '—'}</td>
              <td className="px-3 py-2">{r.status === 'verified' ? <CheckCircle2 size={14} className="text-success-600" /> : r.status === 'failed' ? <XCircle size={14} className="text-error-600" /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="ms-1.5 inline-flex align-middle text-ink-400 hover:text-ink-700" aria-label="Copy"
      onClick={() => { navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }).catch(() => undefined); }}>
      {done ? <CheckCircle2 size={12} className="text-success-600" /> : <Copy size={12} />}
    </button>
  );
}

/**
 * Settings → White label (Enterprise): branding, own domain, own e-mail
 * domain. Every write goes through the white-label edge function (plan and
 * role checks, Cloudflare / Resend provisioning).
 */
export function WhiteLabelTab({ language }: { language: string }) {
  const fr = language === 'fr';
  const { hasFeature } = usePlanAccess();
  const { profile, organization, refreshOrg } = useAuth();
  const [favBusy, setFavBusy] = useState(false);
  const [showFavUrl, setShowFavUrl] = useState(false);
  const canManage = profile?.role === 'owner' || profile?.role === 'admin';
  const [s, setS] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ area: string; ok: boolean; text: string } | null>(null);
  const [brand, setBrand] = useState({ brand_name: '', brand_color: '#2563eb', favicon_url: '', support_email: '', hide_platform_branding: true, from_name: '', from_local: 'hello', reply_to: '' });
  const [domain, setDomain] = useState('');
  const [emailDomain, setEmailDomain] = useState('');

  const apply = (st: Settings | null) => {
    setS(st);
    if (st) {
      setBrand({
        brand_name: st.brand_name || '', brand_color: st.brand_color || '#2563eb', favicon_url: st.favicon_url || '', support_email: st.support_email || '',
        hide_platform_branding: st.hide_platform_branding, from_name: st.from_name || '', from_local: st.from_local || 'hello', reply_to: st.reply_to || '',
      });
      setDomain(st.custom_domain || '');
      setEmailDomain(st.email_domain || '');
    }
  };
  const load = useCallback(async () => {
    setLoading(true);
    const r = await callFunction<{ settings: Settings | null }>('white-label', { action: 'get', lang: language });
    if (r.ok) apply(r.settings);
    setLoading(false);
  }, [language]);
  useEffect(() => { if (hasFeature('whiteLabel')) load(); else setLoading(false); }, [hasFeature, load]);

  async function act(area: string, action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setMsg(null);
    const r = await callFunction<{ settings: Settings }>('white-label', { action, lang: language, ...extra });
    setBusy(null);
    setMsg({ area, ok: r.ok, text: r.msg || (r.ok ? 'OK' : 'Error') });
    if (r.ok && r.settings) {
      apply(r.settings);
      if (area === 'brand') {
        // Show the new colour and tab icon right away, without a reload.
        injectBrandColor(r.settings.brand_color);
        if (r.settings.favicon_url) setFavicon(r.settings.favicon_url);
        refreshOrg?.();
      }
    }
  }

  // Tab icon as an image file: uploaded to the public "branding" bucket under
  // logos/<org>/ (the storage policy only lets members write their own org's
  // folder), then saved like the logo. A new file name busts browser caches.
  async function uploadFavicon(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !organization) return;
    const okType = ['image/png', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/webp', 'image/jpeg'].includes(file.type);
    if (!okType) { setMsg({ area: 'brand', ok: false, text: fr ? 'Format non pris en charge : PNG, SVG, ICO, WEBP ou JPG.' : 'Unsupported format: PNG, SVG, ICO, WEBP or JPG.' }); return; }
    if (file.size > 512 * 1024) { setMsg({ area: 'brand', ok: false, text: fr ? 'Image trop lourde (512 Ko maximum).' : 'Image too large (512 KB max).' }); return; }
    setFavBusy(true);
    setMsg(null);
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const path = `logos/${organization.id}/favicon-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from('branding').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false });
    if (error) { setFavBusy(false); setMsg({ area: 'brand', ok: false, text: (fr ? 'Envoi impossible : ' : 'Upload failed: ') + error.message }); return; }
    const url = supabase.storage.from('branding').getPublicUrl(path).data.publicUrl;
    const next = { ...brand, favicon_url: url };
    setBrand(next);
    setFavBusy(false);
    await act('brand', 'save_branding', next);
  }

  if (!hasFeature('whiteLabel')) {
    return (
      <div className="card p-8 text-center">
        <Globe size={28} className="mx-auto text-primary-500" />
        <h3 className="mt-3 text-lg font-bold text-ink-900">{fr ? 'Marque blanche' : 'White label'}</h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-600">{fr ? 'Votre espace sur votre propre domaine, vos e-mails envoyés depuis votre adresse et aucune mention de la plateforme. Inclus dans le plan Enterprise, dont le tarif est fixé avec notre équipe commerciale.' : 'Your workspace on your own domain, e-mails sent from your own address and no platform mention. Included in the Enterprise plan, priced with our sales team.'}</p>
        <Link to={fr ? '/contact-sales' : '/en/contact-sales'} className="btn-primary mt-5 inline-flex">{fr ? 'Contacter les ventes' : 'Contact sales'}</Link>
      </div>
    );
  }
  if (loading) return <div className="card p-10 text-center"><Loader2 className="mx-auto animate-spin text-ink-400" /></div>;

  const Note = ({ area }: { area: string }) => msg && msg.area === area
    ? <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${msg.ok ? 'bg-success-50 text-success-800' : 'bg-error-50 text-error-700'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p> : null;
  const disabled = !canManage || !!busy;
  const fromPreview = `${brand.from_name || brand.brand_name || ''} <${brand.from_local || 'hello'}@${s?.email_domain || (fr ? 'votre-domaine.com' : 'your-domain.com')}>`.trim();

  return (
    <div className="space-y-6">
      {!canManage && <p className="rounded-lg bg-warning-50 px-4 py-2 text-sm text-warning-800">{fr ? 'Seuls le propriétaire et les admins peuvent modifier la marque blanche.' : 'Only the owner and admins can change white label settings.'}</p>}

      {/* Branding */}
      <section className="card p-6">
        <h3 className="flex items-center gap-2 font-bold text-ink-900"><Palette size={18} className="text-primary-600" /> {fr ? 'Identité' : 'Identity'}</h3>
        <p className="mt-1 text-sm text-ink-500">{fr ? 'Nom, couleur et icône affichés sur votre page de connexion et dans l’onglet du navigateur. Le logo se règle dans l’onglet Branding.' : 'Name, colour and icon shown on your sign-in page and in the browser tab. The logo is set in the Branding tab.'}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div><label className="text-sm font-medium text-ink-700" htmlFor="wl-name">{fr ? 'Nom affiché' : 'Display name'}</label><input id="wl-name" className="input mt-1" maxLength={60} value={brand.brand_name} onChange={(e) => setBrand({ ...brand, brand_name: e.target.value })} /></div>
          <div>
            <label className="text-sm font-medium text-ink-700" htmlFor="wl-color">{fr ? 'Couleur principale' : 'Main colour'}</label>
            <div className="mt-1 flex gap-2"><input id="wl-color" type="color" className="h-10 w-14 cursor-pointer rounded-lg border border-ink-200" value={brand.brand_color} onChange={(e) => setBrand({ ...brand, brand_color: e.target.value })} /><input className="input font-mono" value={brand.brand_color} onChange={(e) => setBrand({ ...brand, brand_color: e.target.value })} aria-label="Hex" /></div>
          </div>
          <div>
            <span className="text-sm font-medium text-ink-700">{fr ? 'Icône d’onglet (favicon)' : 'Tab icon (favicon)'}</span>
            <div className="mt-1 flex items-center gap-3">
              <span className="flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-lg border border-ink-200 bg-white">
                {brand.favicon_url ? <img src={brand.favicon_url} alt="" className="h-7 w-7 object-contain" /> : <ImageIcon size={18} className="text-ink-300" />}
              </span>
              <label className={`btn-secondary btn-sm cursor-pointer ${disabled || favBusy ? 'pointer-events-none opacity-60' : ''}`}>
                {favBusy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} {fr ? 'Choisir une image' : 'Choose an image'}
                <input type="file" accept="image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/webp,image/jpeg,.ico" className="sr-only" onChange={uploadFavicon} disabled={disabled || favBusy} />
              </label>
              {brand.favicon_url && <button type="button" className="text-xs text-error-700 hover:underline" disabled={disabled} onClick={() => setBrand({ ...brand, favicon_url: '' })}>{fr ? 'Retirer' : 'Remove'}</button>}
            </div>
            <p className="mt-1 text-xs text-ink-500">{fr ? 'Carré, PNG ou SVG conseillé (64 × 64 px ou plus), 512 Ko max.' : 'Square, PNG or SVG recommended (64 × 64 px or more), 512 KB max.'}{' '}
              <button type="button" className="font-medium text-primary-700 hover:underline" onClick={() => setShowFavUrl((v) => !v)}>{fr ? 'ou coller un lien' : 'or paste a link'}</button></p>
            {showFavUrl && <input id="wl-fav" className="input mt-1" placeholder="https://…/favicon.png" aria-label={fr ? 'Lien de l’icône' : 'Icon link'} value={brand.favicon_url} onChange={(e) => setBrand({ ...brand, favicon_url: e.target.value })} />}
          </div>
          <div><label className="text-sm font-medium text-ink-700" htmlFor="wl-sup">{fr ? 'E-mail du support (affiché à vos utilisateurs)' : 'Support e-mail (shown to your users)'}</label><input id="wl-sup" type="email" className="input mt-1" value={brand.support_email} onChange={(e) => setBrand({ ...brand, support_email: e.target.value })} /></div>
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm text-ink-700"><input type="checkbox" checked={brand.hide_platform_branding} onChange={(e) => setBrand({ ...brand, hide_platform_branding: e.target.checked })} /> {fr ? 'Masquer toute mention de la plateforme (Atlas, Liafrik) sur votre domaine et dans vos e-mails' : 'Hide every platform mention (Atlas, Liafrik) on your domain and in your e-mails'}</label>
        <h4 className="mt-6 flex items-center gap-2 text-sm font-bold text-ink-900"><Mail size={15} /> {fr ? 'Expéditeur des e-mails' : 'E-mail sender'}</h4>
        <div className="mt-2 grid gap-4 sm:grid-cols-3">
          <div><label className="text-sm font-medium text-ink-700" htmlFor="wl-fromname">{fr ? 'Nom d’expéditeur' : 'Sender name'}</label><input id="wl-fromname" className="input mt-1" maxLength={80} value={brand.from_name} onChange={(e) => setBrand({ ...brand, from_name: e.target.value })} /></div>
          <div><label className="text-sm font-medium text-ink-700" htmlFor="wl-local">{fr ? 'Adresse (avant @)' : 'Address (before @)'}</label><input id="wl-local" className="input mt-1 font-mono" value={brand.from_local} onChange={(e) => setBrand({ ...brand, from_local: e.target.value.toLowerCase() })} /></div>
          <div><label className="text-sm font-medium text-ink-700" htmlFor="wl-reply">{fr ? 'Répondre à' : 'Reply-to'}</label><input id="wl-reply" type="email" className="input mt-1" value={brand.reply_to} onChange={(e) => setBrand({ ...brand, reply_to: e.target.value })} /></div>
        </div>
        <p className="mt-2 text-xs text-ink-500">{fr ? 'Aperçu : ' : 'Preview: '}<span className="font-mono">{fromPreview}</span></p>
        <button className="btn-primary mt-5" disabled={disabled} onClick={() => act('brand', 'save_branding', brand)}>{busy === 'save_branding' && <Loader2 size={15} className="animate-spin" />} {fr ? 'Enregistrer' : 'Save'}</button>
        <Note area="brand" />
      </section>

      {/* Own domain */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-bold text-ink-900"><Globe size={18} className="text-primary-600" /> {fr ? 'Votre domaine' : 'Your domain'}</h3>
          {s?.custom_domain && <StatusPill status={s.domain_status} fr={fr} />}
        </div>
        <p className="mt-1 text-sm text-ink-500">{fr ? 'Vos équipes se connectent sur votre propre adresse (ex. crm.votreentreprise.com), avec un certificat HTTPS émis automatiquement. Vous gardez la main sur vos DNS : rien ne dépend d’un domaine de la plateforme.' : 'Your teams sign in on your own address (e.g. crm.yourcompany.com), with an HTTPS certificate issued automatically. You keep control of your DNS: nothing depends on a platform domain.'}</p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1" placeholder="crm.votreentreprise.com" value={domain} onChange={(e) => setDomain(e.target.value)} aria-label={fr ? 'Domaine' : 'Domain'} />
          <button className="btn-primary" disabled={disabled || !domain.trim()} onClick={() => act('domain', 'set_domain', { domain })}>{busy === 'set_domain' && <Loader2 size={15} className="animate-spin" />} {s?.custom_domain ? (fr ? 'Mettre à jour' : 'Update') : (fr ? 'Connecter' : 'Connect')}</button>
        </div>
        {s?.custom_domain && (
          <>
            {s.domain_status !== 'active' && <p className="mt-4 text-sm text-ink-700">{fr ? 'Chez votre hébergeur DNS (Cloudflare, OVH, GoDaddy, Namecheap…), créez cet enregistrement :' : 'At your DNS host (Cloudflare, OVH, GoDaddy, Namecheap…), create this record:'}</p>}
            <DnsTable records={s.domain_records} fr={fr} />
            {s.domain_status === 'active' && <p className="mt-3 text-sm text-success-700">{fr ? 'En ligne : ' : 'Live: '}<a className="font-semibold underline" href={`https://${s.custom_domain}`} target="_blank" rel="noopener noreferrer">https://{s.custom_domain}</a></p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-secondary btn-sm" disabled={disabled} onClick={() => act('domain', 'check_domain')}>{busy === 'check_domain' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {fr ? 'Vérifier' : 'Check'}</button>
              <button className="btn-ghost btn-sm text-error-700" disabled={disabled} onClick={() => { if (confirm(fr ? 'Retirer ce domaine ?' : 'Remove this domain?')) act('domain', 'remove_domain'); }}><Trash2 size={14} /> {fr ? 'Retirer' : 'Remove'}</button>
            </div>
          </>
        )}
        <Note area="domain" />
      </section>

      {/* Own e-mail domain */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-bold text-ink-900"><Mail size={18} className="text-primary-600" /> {fr ? 'E-mails depuis votre domaine' : 'E-mails from your domain'}</h3>
          {s?.email_domain && <StatusPill status={s.email_status} fr={fr} />}
        </div>
        <p className="mt-1 text-sm text-ink-500">{fr ? 'Les e-mails envoyés depuis Atlas (fiches contacts, devis, factures, workflows) partent de votre adresse, signés SPF et DKIM pour votre domaine. Vos clients ne voient que votre marque.' : 'E-mails sent from Atlas (contact records, quotes, invoices, workflows) go out from your address, signed with SPF and DKIM for your domain. Your customers only see your brand.'}</p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1" placeholder="votreentreprise.com" value={emailDomain} onChange={(e) => setEmailDomain(e.target.value)} aria-label={fr ? 'Domaine d’envoi' : 'Sending domain'} />
          <button className="btn-primary" disabled={disabled || !emailDomain.trim()} onClick={() => act('email', 'set_email_domain', { domain: emailDomain })}>{busy === 'set_email_domain' && <Loader2 size={15} className="animate-spin" />} {s?.email_domain ? (fr ? 'Changer' : 'Change') : (fr ? 'Ajouter' : 'Add')}</button>
        </div>
        {s?.email_domain && (
          <>
            {s.email_status !== 'verified' && <p className="mt-4 text-sm text-ink-700">{fr ? 'Ajoutez ces enregistrements chez votre hébergeur DNS, puis cliquez sur « Vérifier » :' : 'Add these records at your DNS host, then click “Verify”:'}</p>}
            <DnsTable records={s.email_records} fr={fr} />
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-secondary btn-sm" disabled={disabled} onClick={() => act('email', 'verify_email_domain')}>{busy === 'verify_email_domain' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {fr ? 'Vérifier' : 'Verify'}</button>
              <button className="btn-ghost btn-sm text-error-700" disabled={disabled} onClick={() => { if (confirm(fr ? 'Retirer ce domaine d’envoi ?' : 'Remove this sending domain?')) act('email', 'remove_email_domain'); }}><Trash2 size={14} /> {fr ? 'Retirer' : 'Remove'}</button>
            </div>
          </>
        )}
        <Note area="email" />
      </section>
    </div>
  );
}
