import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import type { Factor } from '@supabase/supabase-js';
import { Bell, ScrollText, CreditCard, Gauge, Sparkles, ArrowRight, CheckCircle2, Loader2, Upload, ShieldCheck, Building2, User, Lock, Image as ImageIcon, Smartphone, Monitor, Globe } from 'lucide-react';
import { Avatar } from '@/components/Avatar';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { askAtlas } from '@/lib/askAtlas';
import { t } from '@/lib/i18n';
import { getErrorMessage } from '@/lib/errors';
import { confirmPayunitPayment } from '@/lib/payunit';
import { verifyRedirectCheckout } from '@/lib/redirectBilling';
import { IS_DEMO } from '@/lib/demo/mode';
import { getAvailablePsps, payWithPsp, type PspOption } from '@/lib/psp';
import { PspCheckoutModal } from '@/components/PspCheckoutModal';
import { PageHeader, Badge, StatCard } from '@/components/ui';
import { EmptyState } from '@/components/EmptyState';
import { UpgradeGate } from '@/components/UpgradeGate';
import { WhiteLabelTab } from '@/components/WhiteLabelTab';
import { BrandLogo } from '@/components/BrandLogos';
import { Loading } from '@/components/Loading';
import { AtlasMark } from '@/components/AtlasMark';
import { COUNTRIES, CURRENCIES, TIMEZONES } from '@/lib/i18n-countries';
import { fetchRoles, createRole, deleteRole, setRolePermissions, fetchPermissions, MODULES, ACTIONS, type RbacRole, type PermissionModule, type PermissionAction } from '@/lib/rbac';
import { usePlanAccess, PLAN_PRICES, isContactSalesPlan } from '@/lib/plans';
import { useAccess } from '@/lib/access';
import type { Notification, AuditLog, Organization, Profile, Plan } from '@/types';
import type { Language } from '@/lib/i18n';

export function NotificationsPage() {
  const { language, profile } = useAuth();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  async function load() {
    let query = supabase.from('notifications').select('*').order('created_at', { ascending: false });
    if (profile?.id) query = query.eq('user_id', profile.id);
    const { data } = await query;
    setNotifications((data || []) as Notification[]);
    setLoading(false);
  }

  async function markRead(id: string) {
    const { error } = await supabase.from('notifications').update({ read: true }).eq('id', id);
    if (error) { console.error('markRead failed:', error.message); return; }
    window.dispatchEvent(new Event('atlas:notifications-changed'));
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  }

  async function markAllRead() {
    const unread = notifications.filter(n => !n.read);
    if (unread.length === 0) return;
    const { error } = await supabase.from('notifications').update({ read: true }).in('id', unread.map(n => n.id));
    if (error) { console.error('markAllRead failed:', error.message); return; }
    window.dispatchEvent(new Event('atlas:notifications-changed'));
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  }

  async function clearAll() {
    if (!confirm(t('notif.clearConfirm', language))) return;
    let query = supabase.from('notifications').delete();
    if (profile?.id) query = query.eq('user_id', profile.id);
    await query;
    setNotifications([]);
  }

  if (loading) return <Loading text={t('common.loading', language)} />;

  const unreadCount = notifications.filter(n => !n.read).length;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title={t('nav.notifications', language)}
        subtitle=""
        actions={notifications.length > 0 ? (
          <div className="flex gap-2">
            {unreadCount > 0 && <button onClick={markAllRead} className="btn-secondary btn-sm">{t('notif.markAllRead', language)}</button>}
            <button onClick={clearAll} className="btn-secondary btn-sm">{t('notif.clearAll', language)}</button>
          </div>
        ) : undefined}
      />
      {notifications.length === 0 ? (
        <div className="card"><EmptyState icon={<Bell size={28} />} title={t('notif.noNotifications', language)} description={t('notif.caughtUp', language)} /></div>
      ) : (
        <div className="space-y-2">
          {notifications.map(n => (
            <div key={n.id} className={`card p-4 flex items-start gap-3 ${!n.read ? 'border-primary-200' : ''}`}>
              <div className={`h-2 w-2 rounded-full mt-2 flex-shrink-0 ${!n.read ? 'bg-primary-500' : 'bg-ink-300'}`} />
              <div className="flex-1">
                <p className="font-medium text-ink-800">{n.title}</p>
                {n.message && <p className="text-sm text-ink-500 mt-0.5">{n.message}</p>}
                <p className="text-xs text-ink-400 mt-1">{new Date(n.created_at).toLocaleString(language)}</p>
              </div>
              {!n.read && <button onClick={() => markRead(n.id)} className="text-xs text-primary-600 hover:underline">{t('notif.markRead', language)}</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AuditLogPage() {
  const { language } = useAuth();
  const { hasFeature: hasPlanFeature } = usePlanAccess();
  const allowed = hasPlanFeature('auditLog');
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!allowed) { setLoading(false); return; }
    supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(100)
      .then(({ data }) => { setLogs((data || []) as AuditLog[]); setLoading(false); });
  }, [allowed]);

  if (!allowed) return <UpgradeGate language={language} feature={t('nav.auditLog', language)} minPlan="growth" />;
  if (loading) return <Loading text={t('common.loading', language)} />;

  return (
    <div className="animate-fade-in">
      <PageHeader title={t('nav.auditLog', language)} subtitle="" />
      {logs.length === 0 ? (
        <div className="card"><EmptyState icon={<ScrollText size={28} />} title={t('audit.noLogs', language)} description={t('audit.logsDesc', language)} /></div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead><tr className="border-b border-ink-100 bg-ink-50/50">
              <th className="th">{t('audit.actor', language)}</th>
              <th className="th">{t('audit.action', language)}</th>
              <th className="th">{t('audit.entity', language)}</th>
              <th className="th">{t('audit.date', language)}</th>
            </tr></thead>
            <tbody>
              {logs.map(log => (
                <tr key={log.id} className="border-b border-ink-50 last:border-0 table-row-hover">
                  <td className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <Badge variant={log.actor_type === 'ai' ? 'primary' : 'neutral'}>{log.actor_type}</Badge>
                      <span className="text-ink-700">{log.actor_name || '—'}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-ink-700">{log.action}</td>
                  <td className="px-4 py-3 text-sm text-ink-500">{log.entity_name || log.entity_type || '—'}</td>
                  <td className="px-4 py-3 text-sm text-ink-500">{new Date(log.created_at).toLocaleString(language)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function SettingsPage() {
  const { language, organization, profile, refreshOrg } = useAuth();
  // ?tab=profile (account menu → "My profile") opens a specific tab directly.
  const [settingsParams] = useSearchParams();
  const initialTab = settingsParams.get('tab');
  const [activeTab, setActiveTab] = useState<'account' | 'profile' | 'branding' | 'whitelabel' | 'roles' | 'security' | 'ai'>(
    initialTab === 'profile' || initialTab === 'branding' || initialTab === 'whitelabel' || initialTab === 'roles' || initialTab === 'security' || initialTab === 'ai' ? initialTab : 'account'
  );

  // Organization tabs are for owner/admin (the server only lets them write organizations);
  // every member keeps their own profile (photo, name) and personal security (2FA, sessions).
  const orgAdmin = useAccess().isAdmin;
  const allTabs = [
    { key: 'account' as const, label: language === 'fr' ? 'Compte' : 'Account', icon: Building2 },
    { key: 'profile' as const, label: language === 'fr' ? 'Profil' : 'Profile', icon: User },
    { key: 'branding' as const, label: language === 'fr' ? 'Branding' : 'Branding', icon: ImageIcon },
    { key: 'whitelabel' as const, label: language === 'fr' ? 'Marque blanche' : 'White label', icon: Globe },
    { key: 'roles' as const, label: language === 'fr' ? 'Rôles & Permissions' : 'Roles & Permissions', icon: ShieldCheck },
    { key: 'security' as const, label: language === 'fr' ? 'Sécurité' : 'Security', icon: Lock },
    { key: 'ai' as const, label: language === 'fr' ? 'Assistant IA' : 'AI Assistant', icon: Sparkles },
  ];
  const tabs = orgAdmin ? allTabs : allTabs.filter((tab) => tab.key === 'profile' || tab.key === 'security');
  const shownTab = tabs.some((tab) => tab.key === activeTab) ? activeTab : 'profile';

  return (
    <div className="animate-fade-in">
      <PageHeader title={t('nav.settings', language)} subtitle="" />
      <div className="max-w-4xl">
        {/* Tab bar */}
        <div className="flex flex-wrap gap-1 mb-6 border-b border-ink-200">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition ${shownTab === tab.key ? 'border-primary-600 text-primary-600' : 'border-transparent text-ink-500 hover:text-ink-700'}`}
            >
              <tab.icon size={16} />
              {tab.label}
            </button>
          ))}
        </div>

        {shownTab === 'account' && <AccountTab language={language} organization={organization} onSave={refreshOrg} />}
        {shownTab === 'profile' && <ProfileTab language={language} profile={profile} />}
        {shownTab === 'branding' && <BrandingTab language={language} organization={organization} onSave={refreshOrg} />}
        {shownTab === 'whitelabel' && <WhiteLabelTab language={language} />}
        {shownTab === 'roles' && <RolesPermissionsTab language={language} organization={organization} />}
        {shownTab === 'security' && <SecurityTab language={language} organization={organization} onSave={refreshOrg} />}
        {shownTab === 'ai' && <AIProviderTab language={language} organization={organization} onSave={refreshOrg} />}
      </div>
    </div>
  );
}

/* ── AI Provider Tab ── */
function AIProviderTab({ language, organization, onSave }: { language: Language; organization: Organization | null; onSave: () => Promise<void> }) {
  const [provider, setProvider] = useState(organization?.ai_provider || 'platform_free');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [connected, setConnected] = useState<string[]>([]);

  useEffect(() => {
    setProvider(organization?.ai_provider || 'platform_free');
  }, [organization?.ai_provider]);

  useEffect(() => {
    supabase.from('integrations').select('provider,status').in('provider', ['openai', 'anthropic', 'gemini']).eq('status', 'connected')
      .then(({ data }) => setConnected((data || []).map((i: { provider: string }) => i.provider)));
  }, []);

  const options: { value: string; label: string; desc: string; byok: boolean }[] = [
    { value: 'platform_free', label: language === 'fr' ? 'Atlas AI (gratuit)' : 'Atlas AI (free)', desc: language === 'fr' ? 'Inclus dans votre plan, aucune configuration requise.' : 'Included with your plan, no setup needed.', byok: false },
    { value: 'openai', label: 'OpenAI (ChatGPT)', desc: language === 'fr' ? 'Utilise votre propre clé API OpenAI.' : 'Uses your own OpenAI API key.', byok: true },
    { value: 'anthropic', label: 'Anthropic (Claude)', desc: language === 'fr' ? 'Utilise votre propre clé API Anthropic.' : 'Uses your own Anthropic API key.', byok: true },
    { value: 'gemini', label: 'Google Gemini', desc: language === 'fr' ? 'Utilise votre propre clé API Gemini.' : 'Uses your own Gemini API key.', byok: true },
  ];

  async function save(next: string) {
    if (!organization) return;
    setProvider(next);
    setSaving(true); setSaved(false);
    const { error } = await supabase.from('organizations').update({ ai_provider: next }).eq('id', organization.id);
    if (error) { alert(error.message); setSaving(false); return; }
    setSaved(true);
    await onSave();
    setSaving(false);
  }

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-1">
        <Sparkles className="text-primary-500" size={24} />
        <h3 className="font-bold text-ink-800">{language === 'fr' ? 'Choisissez votre IA' : 'Choose your AI'}</h3>
      </div>
      <p className="text-sm text-ink-500 mb-6">
        {language === 'fr'
          ? "Ask Atlas et les insights IA fonctionnent avec Atlas AI gratuitement. Pour utiliser un modèle payant (GPT, Claude, Gemini), connectez votre propre clé API dans Intégrations, puis sélectionnez-le ici."
          : 'Ask Atlas and AI insights work with Atlas AI for free. To use a paid model (GPT, Claude, Gemini), connect your own API key in Integrations, then select it here.'}
      </p>
      <div className="space-y-3">
        {options.map((opt) => {
          const isConnected = !opt.byok || connected.includes(opt.value);
          return (
            <label key={opt.value} className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition ${provider === opt.value ? 'border-primary-400 bg-primary-50' : 'border-ink-200 hover:border-ink-300'} ${!isConnected ? 'opacity-60' : ''}`}>
              <input
                type="radio"
                name="ai_provider"
                checked={provider === opt.value}
                disabled={!isConnected || saving}
                onChange={() => save(opt.value)}
                className="mt-1"
              />
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <BrandLogo provider={opt.value === 'platform_free' ? 'atlas' : opt.value} size={20} />
                  <span className="font-semibold text-ink-800">{opt.label}</span>
                  {opt.byok && !isConnected && (
                    <span className="text-xs text-warning-700 bg-warning-50 rounded-full px-2 py-0.5">{language === 'fr' ? 'Non connecté' : 'Not connected'}</span>
                  )}
                </div>
                <p className="text-xs text-ink-500 mt-0.5">{opt.desc}</p>
              </div>
            </label>
          );
        })}
      </div>
      {saved && <p className="mt-4 text-xs text-success-600">{language === 'fr' ? 'Préférence enregistrée.' : 'Preference saved.'}</p>}
      <Link to="/app/marketplace" className="mt-4 inline-flex items-center gap-1 text-sm text-primary-600 hover:underline">
        {language === 'fr' ? 'Connecter une clé API IA' : 'Connect an AI API key'} →
      </Link>
    </div>
  );
}

/* ── Account Tab ── */
function AccountTab({ language, organization, onSave }: { language: Language; organization: Organization | null; onSave: () => Promise<void> }) {
  const { profile } = useAuth();
  const canEdit = profile ? ['owner', 'admin'].includes(profile.role) : false;
  const [org, setOrg] = useState<Organization | null>(organization);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => { setOrg(organization); }, [organization]);

  async function save() {
    if (!canEdit) return;
    setSaving(true); setSaved(false);
    if (org) {
      const { error } = await supabase.from('organizations').update({
        name: org.name, industry: org.industry, website: org.website,
        country: org.country, address: org.address, currency: org.currency, timezone: org.timezone,
      }).eq('id', org.id);
      if (!error) { setSaved(true); await onSave(); }
      else alert(error.message);
    }
    setSaving(false);
  }

  return (
    <div className="card p-6">
      <h3 className="font-bold text-ink-800 mb-4">{language === 'fr' ? 'Organisation' : 'Organization'}</h3>
      {!canEdit && (
        <p className="mb-4 rounded-lg bg-ink-50 p-2 text-xs text-ink-600">
          {language === 'fr' ? 'Seul le propriétaire ou un administrateur peut modifier ces informations.' : 'Only an owner or admin can edit these settings.'}
        </p>
      )}
      <fieldset disabled={!canEdit} className="contents">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="label">{language === 'fr' ? "Nom de l'entreprise" : 'Company Name'}</label>
          <input className="input" value={org?.name || ''} onChange={e => setOrg({ ...org!, name: e.target.value })} />
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Industrie' : 'Industry'}</label>
          <input className="input" value={org?.industry || ''} onChange={e => setOrg({ ...org!, industry: e.target.value })} />
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Site web' : 'Website'}</label>
          <input className="input" value={org?.website || ''} onChange={e => setOrg({ ...org!, website: e.target.value })} />
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Pays' : 'Country'}</label>
          <select className="input" value={org?.country || ''} onChange={e => setOrg({ ...org!, country: e.target.value })}>
            <option value="">{language === 'fr' ? 'Sélectionner...' : 'Select...'}</option>
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{language === 'fr' ? c.nameFr : c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Devise' : 'Currency'}</label>
          <select className="input" value={org?.currency || 'USD'} onChange={e => setOrg({ ...org!, currency: e.target.value })}>
            {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.symbol} ({c.name})</option>)}
          </select>
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Fuseau horaire' : 'Timezone'}</label>
          <select className="input" value={org?.timezone || 'UTC'} onChange={e => setOrg({ ...org!, timezone: e.target.value })}>
            {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
          </select>
        </div>
        <div className="col-span-2">
          <label className="label">{language === 'fr' ? 'Adresse' : 'Address'}</label>
          <input className="input" value={org?.address || ''} onChange={e => setOrg({ ...org!, address: e.target.value })} />
        </div>
      </div>
      </fieldset>
      {canEdit && (
        <div className="flex items-center gap-3 mt-4">
          <button onClick={save} disabled={saving} className="btn-primary btn-sm">{saving ? '...' : t('common.save', language)}</button>
          {saved && <span className="text-sm text-success-600">✓ {language === 'fr' ? 'Enregistré' : 'Saved'}</span>}
        </div>
      )}
    </div>
  );
}

/* ── Profile Tab ── */
const LANGUAGE_OPTIONS: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' },
  { value: 'pt', label: 'Português' },
  { value: 'ar', label: 'العربية' },
];

/** Profile photo: own folder of the public "avatars" bucket (migration 066), 2 MB, PNG/JPG/WEBP/GIF. */
function AvatarField({ language, profile }: { language: Language; profile: Profile | null }) {
  const { refreshProfile } = useAuth();
  const fr = language === 'fr';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = `${profile?.first_name || ''} ${profile?.last_name || ''}`.trim() || profile?.email || '';
  async function upload(file: File) {
    if (!profile) return;
    setErr(null);
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { setErr(fr ? 'Format accepté : PNG, JPG, WEBP ou GIF.' : 'Accepted: PNG, JPG, WEBP or GIF.'); return; }
    if (file.size > 2 * 1024 * 1024) { setErr(fr ? '2 Mo maximum.' : '2 MB maximum.'); return; }
    setBusy(true);
    const ext = file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1];
    const path = `${profile.id}/avatar-${Date.now()}.${ext}`;
    let url: string | null = null;
    const up = await supabase.storage.from('avatars').upload(path, file, { upsert: false, contentType: file.type, cacheControl: '31536000' });
    if (!up.error) url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
    else if (IS_DEMO) url = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(file); });
    if (!url) { setBusy(false); setErr(up.error?.message || 'Upload failed'); return; }
    const { error } = await supabase.from('profiles').update({ avatar_url: url }).eq('id', profile.id);
    // keep only the current photo
    if (!error && !IS_DEMO) {
      const { data: old } = await supabase.storage.from('avatars').list(profile.id, { limit: 50 });
      const stale = (old || []).map((o) => `${profile.id}/${o.name}`).filter((p) => p !== path);
      if (stale.length) await supabase.storage.from('avatars').remove(stale);
    }
    setBusy(false);
    if (error) { setErr(error.message); return; }
    await refreshProfile();
  }
  async function remove() {
    if (!profile) return;
    setBusy(true); setErr(null);
    const { error } = await supabase.from('profiles').update({ avatar_url: null }).eq('id', profile.id);
    if (!IS_DEMO) {
      const { data: old } = await supabase.storage.from('avatars').list(profile.id, { limit: 50 });
      if (old?.length) await supabase.storage.from('avatars').remove(old.map((o) => `${profile.id}/${o.name}`));
    }
    setBusy(false);
    if (error) setErr(error.message); else await refreshProfile();
  }
  return (
    <div className="mb-5 flex flex-wrap items-center gap-4">
      <Avatar url={profile?.avatar_url} name={name} size={64} />
      <div className="space-y-1">
        <div className="flex flex-wrap gap-2">
          <label className={`btn-secondary btn-sm cursor-pointer ${busy ? 'pointer-events-none opacity-60' : ''}`}>
            {busy ? (fr ? 'Envoi…' : 'Uploading…') : profile?.avatar_url ? (fr ? 'Changer la photo' : 'Change photo') : (fr ? 'Ajouter une photo' : 'Add a photo')}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
          </label>
          {profile?.avatar_url && <button type="button" className="btn-ghost btn-sm text-error-600" disabled={busy} onClick={remove}>{fr ? 'Retirer' : 'Remove'}</button>}
        </div>
        <p className="text-xs text-ink-500">{fr ? 'PNG, JPG, WEBP ou GIF, 2 Mo maximum. Visible par votre équipe.' : 'PNG, JPG, WEBP or GIF, 2 MB max. Visible to your team.'}</p>
        {err && <p className="text-xs text-error-600">{err}</p>}
      </div>
    </div>
  );
}

function ProfileTab({ language, profile }: { language: Language; profile: Profile | null }) {
  const { setLanguage, refreshProfile } = useAuth();
  const [firstName, setFirstName] = useState(profile?.first_name || '');
  const [lastName, setLastName] = useState(profile?.last_name || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  // Local draft so switching the dropdown doesn't change the whole app's
  // language until Save is pressed — consistent with every other field
  // on this tab, and avoids the interface language jumping out from under
  // someone mid-edit on their own name/phone.
  const [langDraft, setLangDraft] = useState<Language>(language);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setFirstName(profile?.first_name || '');
    setLastName(profile?.last_name || '');
    setPhone(profile?.phone || '');
  }, [profile?.id, profile?.first_name, profile?.last_name, profile?.phone]);

  useEffect(() => {
    setLangDraft(language);
  }, [language]);

  async function save() {
    if (!profile) return;
    setSaving(true); setSaved(false);
    // Previously only first_name/last_name/phone were saved here, and the
    // interface/AI-assistant language had no in-app control at all — it
    // could only be set once, before signing up, on the public Auth page,
    // then never changed again (setLanguage() only ever wrote to
    // localStorage, never to the profile). Persisting `language` here too
    // means it follows the account across devices/browsers like every
    // other profile field, not just this one.
    const { error } = await supabase.from('profiles').update({ first_name: firstName, last_name: lastName, phone, language: langDraft }).eq('id', profile.id);
    if (!error) {
      setLanguage(langDraft);
      setSaved(true);
      await refreshProfile();
    }
    setSaving(false);
  }

  return (
    <div className="card p-6">
      <h3 className="font-bold text-ink-800 mb-4">{language === 'fr' ? 'Profil' : 'Profile'}</h3>
      <AvatarField language={language} profile={profile} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="label">{t('auth.firstName', language)}</label>
          <input className="input" value={firstName} onChange={e => setFirstName(e.target.value)} />
        </div>
        <div>
          <label className="label">{t('auth.lastName', language)}</label>
          <input className="input" value={lastName} onChange={e => setLastName(e.target.value)} />
        </div>
        <div>
          <label className="label">{t('common.email', language)}</label>
          <input className="input" defaultValue={profile?.email || ''} disabled />
        </div>
        <div>
          <label className="label">{t('common.phone', language)}</label>
          <input className="input" value={phone} onChange={e => setPhone(e.target.value)} />
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Langue' : 'Language'}</label>
          <select className="input" value={langDraft} onChange={e => setLangDraft(e.target.value as Language)}>
            {LANGUAGE_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <p className="text-xs text-ink-400 mt-1">
            {language === 'fr'
              ? "Change la langue de l'interface et des réponses d'Atlas (l'assistant IA)."
              : "Changes the interface language and Atlas's (the AI assistant) reply language."}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 mt-4">
        <button onClick={save} disabled={saving} className="btn-primary btn-sm">{saving ? '...' : t('common.save', language)}</button>
        {saved && <span className="text-sm text-success-600">✓ {language === 'fr' ? 'Enregistré' : 'Saved'}</span>}
      </div>
    </div>
  );
}

/* ── Branding Tab (conditional on plan) ── */
function BrandingTab({ language, organization, onSave }: { language: Language; organization: Organization | null; onSave: () => Promise<void> }) {
  const [logoUrl, setLogoUrl] = useState(organization?.logo_url || '');
  const [brandingEnabled, setBrandingEnabled] = useState(organization?.branding_enabled || false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const { hasFeature: hasPlanFeature } = usePlanAccess();
  const brandingAllowed = hasPlanFeature('customBranding');

  useEffect(() => {
    setLogoUrl(organization?.logo_url || '');
    setBrandingEnabled(organization?.branding_enabled || false);
  }, [organization?.logo_url, organization?.branding_enabled]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !organization) return;
    setUploading(true);
    const ext = file.name.split('.').pop();
    const path = `logos/${organization.id}/logo.${ext}`;
    const { error: upErr } = await supabase.storage.from('branding').upload(path, file, { upsert: true });
    if (upErr) {
      // If bucket doesn't exist, store as data URL fallback
      const reader = new FileReader();
      reader.onload = () => setLogoUrl(reader.result as string);
      reader.readAsDataURL(file);
    } else {
      const { data } = supabase.storage.from('branding').getPublicUrl(path);
      setLogoUrl(data.publicUrl);
    }
    setUploading(false);
  }

  async function save() {
    if (!organization) return;
    setSaving(true); setSaved(false);
    const { error } = await supabase.from('organizations').update({
      logo_url: logoUrl, branding_enabled: brandingEnabled,
    }).eq('id', organization.id);
    if (!error) { setSaved(true); await onSave(); }
    setSaving(false);
  }

  if (!brandingAllowed) {
    return (
      <div className="card p-6">
        <div className="flex items-center gap-3 mb-4">
          <ImageIcon className="text-ink-400" size={24} />
          <h3 className="font-bold text-ink-800">{language === 'fr' ? 'Branding' : 'Branding'}</h3>
        </div>
        <div className="rounded-lg bg-ink-50 p-4 text-center">
          <p className="text-sm text-ink-600 mb-2">
            {language === 'fr'
              ? 'La personnalisation du logo est disponible sur les plans Growth, Pro et Enterprise.'
              : 'Custom logo branding is available on Growth, Pro, and Enterprise plans.'}
          </p>
          <button onClick={() => window.location.href = '/app/billing'} className="btn-primary btn-sm mt-2">
            {language === 'fr' ? 'Améliorer votre plan' : 'Upgrade your plan'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="card p-6">
      <h3 className="font-bold text-ink-800 mb-4">{language === 'fr' ? 'Branding' : 'Branding'}</h3>
      <p className="text-sm text-ink-500 mb-4">
        {language === 'fr'
          ? "Téléchargez le logo de votre entreprise. Il remplacera le logo par défaut dans votre tableau de bord."
          : 'Upload your company logo. It will replace the default logo in your dashboard.'}
      </p>
      <div className="flex items-start gap-6">
        <div className="flex-shrink-0">
          <div className="h-24 w-24 rounded-lg border-2 border-dashed border-ink-200 flex items-center justify-center overflow-hidden bg-ink-50">
            {logoUrl ? <img src={logoUrl} alt="Logo" className="h-full w-full object-contain" /> : <ImageIcon className="text-ink-300" size={32} />}
          </div>
        </div>
        <div className="flex-1 space-y-4">
          <label className="btn-ghost btn-sm cursor-pointer inline-flex items-center gap-2">
            <Upload size={14} />
            {uploading ? (language === 'fr' ? 'Téléversement...' : 'Uploading...') : (language === 'fr' ? 'Choisir un fichier' : 'Choose file')}
            <input type="file" accept="image/*" onChange={handleUpload} disabled={uploading} className="hidden" />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={brandingEnabled} onChange={e => setBrandingEnabled(e.target.checked)} className="h-4 w-4 rounded text-primary-600" />
            <span className="text-sm text-ink-700">{language === 'fr' ? 'Activer le branding personnalisé' : 'Enable custom branding'}</span>
          </label>
          <div className="flex items-center gap-3">
            <button onClick={save} disabled={saving} className="btn-primary btn-sm">{saving ? '...' : t('common.save', language)}</button>
            {saved && <span className="text-sm text-success-600">✓ {language === 'fr' ? 'Enregistré' : 'Saved'}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Roles & Permissions Tab (tenant scope) ── */
function RolesPermissionsTab({ language, organization }: { language: Language; organization: Organization | null }) {
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [selectedRole, setSelectedRole] = useState<RbacRole | null>(null);
  const [perms, setPerms] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [showNewRole, setShowNewRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');

  useEffect(() => {
    if (organization) loadRoles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organization?.id]);

  async function loadRoles() {
    if (!organization) return;
    const data = await fetchRoles(organization.id);
    setRoles(data);
    setLoading(false);
  }

  async function selectRole(role: RbacRole) {
    setSelectedRole(role);
    const rolePerms = await fetchPermissions([role.id]);
    const map: Record<string, boolean> = {};
    rolePerms.forEach((p) => { map[`${p.module}:${p.action}`] = true; });
    setPerms(map);
  }

  async function handleCreateRole() {
    if (!organization || !newRoleName.trim()) return;
    const role = await createRole(organization.id, newRoleName, newRoleDesc);
    if (role) {
      setNewRoleName(''); setNewRoleDesc(''); setShowNewRole(false);
      await loadRoles();
    }
  }

  async function handleDeleteRole(role: RbacRole) {
    if (role.is_system) { alert(language === 'fr' ? 'Les rôles système ne peuvent pas être supprimés.' : 'System roles cannot be deleted.'); return; }
    if (!confirm(language === 'fr' ? `Supprimer le rôle ${role.name} ?` : `Delete role ${role.name}?`)) return;
    await deleteRole(role.id);
    if (selectedRole?.id === role.id) setSelectedRole(null);
    await loadRoles();
  }

  async function savePermissions() {
    if (!selectedRole) return;
    const permList = Object.entries(perms).filter(([, v]) => v).map(([k]) => {
      const [module, action] = k.split(':') as [PermissionModule, PermissionAction];
      return { module, action };
    });
    await setRolePermissions(selectedRole.id, permList);
    alert(language === 'fr' ? 'Permissions enregistrées' : 'Permissions saved');
  }

  if (loading) return <Loading />;

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-ink-800">{language === 'fr' ? 'Rôles' : 'Roles'}</h3>
          <button onClick={() => setShowNewRole(!showNewRole)} className="btn-ghost btn-sm">+</button>
        </div>
        {showNewRole && (
          <div className="mb-3 space-y-2 p-3 rounded-lg bg-ink-50">
            <input className="input" placeholder={language === 'fr' ? 'Nom du rôle' : 'Role name'} value={newRoleName} onChange={e => setNewRoleName(e.target.value)} />
            <input className="input" placeholder={language === 'fr' ? 'Description' : 'Description'} value={newRoleDesc} onChange={e => setNewRoleDesc(e.target.value)} />
            <button onClick={handleCreateRole} className="btn-primary btn-sm w-full">{language === 'fr' ? 'Créer' : 'Create'}</button>
          </div>
        )}
        <div className="space-y-1">
          {roles.map((r) => (
            <div key={r.id} className="flex items-center group">
              <button
                onClick={() => selectRole(r)}
                className={`flex-1 text-start px-3 py-2 rounded-lg transition ${selectedRole?.id === r.id ? 'bg-primary-50 text-primary-700' : 'hover:bg-ink-50 text-ink-700'}`}
              >
                <p className="font-medium text-sm">{r.name}</p>
                <p className="text-xs text-ink-400">{r.is_system ? (language === 'fr' ? 'Système' : 'System') : (language === 'fr' ? 'Personnalisé' : 'Custom')}</p>
              </button>
              {!r.is_system && (
                <button onClick={() => handleDeleteRole(r)} className="opacity-0 group-hover:opacity-100 p-1.5 text-error-500 hover:bg-error-50 rounded transition">
                  ×
                </button>
              )}
            </div>
          ))}
          {roles.length === 0 && <p className="text-xs text-ink-400 p-3">{language === 'fr' ? 'Aucun rôle. Les rôles par défaut sont créés automatiquement.' : 'No roles. Default roles are auto-created.'}</p>}
        </div>
      </div>

      <div className="md:col-span-2 card p-6">
        {selectedRole ? (
          <>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-ink-800">{selectedRole.name} — {language === 'fr' ? 'Permissions' : 'Permissions'}</h3>
              <button onClick={savePermissions} className="btn-primary btn-sm">{t('common.save', language)}</button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-ink-100">
                    <th className="text-start py-2 font-semibold text-ink-700">{language === 'fr' ? 'Module' : 'Module'}</th>
                    {ACTIONS.map((a) => <th key={a.key} className="px-3 py-2 text-center font-semibold text-ink-700">{a.label[language === 'fr' ? 'fr' : 'en']}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {MODULES.filter(m => m.key !== 'super_admin').map((m) => (
                    <tr key={m.key} className="border-b border-ink-50">
                      <td className="py-2 font-medium text-ink-700">{m.label[language === 'fr' ? 'fr' : 'en']}</td>
                      {ACTIONS.map((a) => (
                        <td key={a.key} className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={perms[`${m.key}:${a.key}`] || false}
                            onChange={(e) => setPerms({ ...perms, [`${m.key}:${a.key}`]: e.target.checked })}
                            className="h-4 w-4 rounded text-primary-600 focus:ring-primary-500"
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-xs text-ink-400">
              {language === 'fr'
                ? "Backend: les permissions sont vérifiées via la fonction SQL rbac_check(). L'application frontend est une heuristique rapide."
                : 'Backend: permissions enforced via rbac_check() SQL function. Frontend is a fast heuristic.'}
            </p>
          </>
        ) : (
          <EmptyState icon={<ShieldCheck size={28} />} title={language === 'fr' ? 'Sélectionner un rôle' : 'Select a role'} description={language === 'fr' ? 'Choisissez un rôle pour gérer ses permissions.' : 'Choose a role to manage its permissions.'} />
        )}
      </div>
    </div>
  );
}

/* ── Security Tab ── */
function SecurityTab({ language, organization, onSave }: { language: Language; organization: Organization | null; onSave: () => Promise<void> }) {
  const { hasFeature: hasPlanFeature } = usePlanAccess();
  const orgAdmin = useAccess().isAdmin;
  const [factors, setFactors] = useState<Factor[]>([]);
  const [loading, setLoading] = useState(true);
  const [enrolling, setEnrolling] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [factorId, setFactorId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { loadFactors(); }, []);

  async function loadFactors() {
    setLoading(true);
    try {
      const { data } = await supabase.auth.mfa.listFactors();
      setFactors(data?.totp || []);
    } catch { /* ignore */ }
    setLoading(false);
  }

  async function startEnroll() {
    setError(''); setEnrolling(true);
    try {
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: 'Atlas CRM' });
      if (error) { setError(error.message); setEnrolling(false); return; }
      setQrUrl(data.totp.qr_code || '');
      setFactorId(data.id);
    } catch (e) { setError(getErrorMessage(e)); setEnrolling(false); }
  }

  async function verifyEnroll() {
    setError('');
    try {
      const { data: challenge, error: cerr } = await supabase.auth.mfa.challenge({ factorId });
      if (cerr) { setError(cerr.message); return; }
      if (!challenge) { setError('MFA challenge failed'); return; }
      const { error: verr } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code: verifyCode });
      if (verr) { setError(verr.message); return; }
      setEnrolling(false); setQrUrl(''); setFactorId(''); setVerifyCode('');
      await loadFactors();
    } catch (e) { setError(getErrorMessage(e)); }
  }

  async function unenrollFactor(id: string) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: id });
    if (error) { setError(error.message); return; }
    await loadFactors();
  }

  async function signOutAll() {
    await supabase.auth.signOut({ scope: 'global' });
    window.location.href = '/auth';
  }

  if (loading) return <div className="card p-6 text-sm text-ink-500">{t('common.loading', language)}</div>;

  const has2FA = factors.some((f) => f.status === 'verified');

  return (
    <div className="space-y-6">
      {error && <div className="rounded-lg bg-error-50 border border-error-200 p-3 text-sm text-error-700">{error}</div>}
      <div className="card p-6">
        <div className="flex items-center gap-3 mb-4">
          <Lock className="text-ink-600" size={20} />
          <h3 className="font-bold text-ink-800">{language === 'fr' ? 'Authentification à deux facteurs (2FA)' : 'Two-Factor Authentication (2FA)'}</h3>
          {has2FA && <Badge variant="success">{language === 'fr' ? 'Activé' : 'Enabled'}</Badge>}
        </div>
        <p className="text-sm text-ink-500 mb-4">
          {language === 'fr'
            ? "Renforcez la sécurité de votre compte avec l'authentification à deux facteurs TOTP (Google Authenticator, Authy, etc.)."
            : 'Secure your account with TOTP two-factor authentication (Google Authenticator, Authy, etc.).'}
        </p>

        {enrolling ? (
          <div className="space-y-4">
            {qrUrl && (
              <div className="flex flex-col items-center gap-3 p-4 bg-ink-50 rounded-lg">
                <img src={qrUrl} alt="QR Code" className="w-48 h-48" />
                <p className="text-xs text-ink-500 text-center">
                  {language === 'fr' ? 'Scannez ce QR code avec votre application d\'authentification, puis entrez le code à 6 chiffres ci-dessous.' : 'Scan this QR code with your authenticator app, then enter the 6-digit code below.'}
                </p>
              </div>
            )}
            <input
              className="input"
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              placeholder="123456"
              maxLength={6}
            />
            <div className="flex gap-2">
              <button onClick={verifyEnroll} disabled={verifyCode.length !== 6} className="btn-primary btn-sm">
                {language === 'fr' ? 'Vérifier et activer' : 'Verify & enable'}
              </button>
              <button onClick={() => { setEnrolling(false); setQrUrl(''); setFactorId(''); }} className="btn-secondary btn-sm">
                {t('common.cancel', language)}
              </button>
            </div>
          </div>
        ) : factors.length === 0 ? (
          <button onClick={startEnroll} className="btn-primary btn-sm">
            {language === 'fr' ? 'Activer 2FA' : 'Enable 2FA'}
          </button>
        ) : (
          <div className="space-y-2">
            {factors.map((f) => (
              <div key={f.id} className="flex items-center justify-between p-3 bg-ink-50 rounded-lg">
                <div className="flex items-center gap-2">
                  <Smartphone size={16} className="text-ink-500" />
                  <span className="text-sm font-medium text-ink-700">{f.friendly_name || 'Authenticator app'}</span>
                  <Badge variant={f.status === 'verified' ? 'success' : 'neutral'}>{f.status}</Badge>
                </div>
                <button onClick={() => unenrollFactor(f.id)} className="text-xs text-error-600 hover:underline">
                  {language === 'fr' ? 'Désactiver' : 'Remove'}
                </button>
              </div>
            ))}
            <button onClick={startEnroll} className="btn-secondary btn-sm mt-2">
              {language === 'fr' ? 'Ajouter un appareil' : 'Add another device'}
            </button>
          </div>
        )}
      </div>

      <div className="card p-6">
        <div className="flex items-center gap-3 mb-4">
          <ShieldCheck className="text-ink-600" size={20} />
          <h3 className="font-bold text-ink-800">{language === 'fr' ? 'Sessions actives' : 'Active Sessions'}</h3>
        </div>
        <p className="text-sm text-ink-500 mb-4">
          {language === 'fr' ? 'Gérez vos sessions connectées sur différents appareils. Vous pouvez déconnecter toutes les autres sessions.' : 'Manage your active sessions across devices. You can sign out of all other sessions.'}
        </p>
        <div className="flex items-center justify-between p-3 bg-ink-50 rounded-lg mb-3">
          <div className="flex items-center gap-2">
            <Monitor size={16} className="text-ink-500" />
            <span className="text-sm font-medium text-ink-700">{language === 'fr' ? 'Cette session' : 'Current session'}</span>
          </div>
          <Badge variant="success">{language === 'fr' ? 'Actif' : 'Active'}</Badge>
        </div>
        <button onClick={signOutAll} className="btn-secondary btn-sm">
          {language === 'fr' ? 'Déconnecter toutes les sessions' : 'Sign out all sessions'}
        </button>
      </div>

      {orgAdmin && <SsoSection language={language} organization={organization} allowed={hasPlanFeature('ssoSaml')} onSave={onSave} />}
    </div>
  );
}

/* ── SSO / SAML Section (Pro & Enterprise) ── */
function SsoSection({ language, organization, allowed, onSave }: { language: Language; organization: Organization | null; allowed: boolean; onSave: () => Promise<void> }) {
  const [entityId, setEntityId] = useState('');
  const [ssoUrl, setSsoUrl] = useState('');
  const [certificate, setCertificate] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const cfg = organization?.sso_config as { entity_id?: string; sso_url?: string; certificate?: string } | null;
    setEntityId(cfg?.entity_id || '');
    setSsoUrl(cfg?.sso_url || '');
    setCertificate(cfg?.certificate || '');
  }, [organization?.sso_config]);

  async function save() {
    if (!organization) return;
    setSaving(true); setSaved(false);
    const { error } = await supabase.from('organizations').update({
      sso_config: { entity_id: entityId, sso_url: ssoUrl, certificate },
    }).eq('id', organization.id);
    if (error) { alert(error.message); setSaving(false); return; }
    setSaved(true);
    await onSave();
    setSaving(false);
  }

  if (!allowed) {
    return (
      <div className="card p-6">
        <div className="flex items-center gap-3 mb-2">
          <ShieldCheck className="text-ink-400" size={20} />
          <h3 className="font-bold text-ink-800">SSO & SAML</h3>
        </div>
        <p className="text-sm text-ink-500">
          {language === 'fr'
            ? "L'authentification unique (SSO/SAML) est disponible à partir du plan Pro. Passez à un plan supérieur pour connecter votre fournisseur d'identité (Okta, Azure AD, Google Workspace...)."
            : 'Single sign-on (SSO/SAML) is available starting on the Pro plan. Upgrade to connect your identity provider (Okta, Azure AD, Google Workspace...).'}
        </p>
        <Link to="/app/billing" className="mt-3 inline-flex items-center gap-1 text-sm text-primary-600 hover:underline">
          {language === 'fr' ? 'Voir les plans' : 'View plans'} →
        </Link>
      </div>
    );
  }

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-2">
        <ShieldCheck className="text-primary-500" size={20} />
        <h3 className="font-bold text-ink-800">SSO & SAML</h3>
        <Badge variant={organization?.sso_enabled ? 'success' : 'neutral'}>
          {organization?.sso_enabled ? (language === 'fr' ? 'Actif' : 'Active') : (language === 'fr' ? 'Non configuré' : 'Not set up')}
        </Badge>
      </div>
      <p className="text-sm text-ink-500 mb-4">
        {language === 'fr'
          ? "Renseignez les informations de votre fournisseur d'identité (IdP) SAML 2.0. Une fois enregistrées, notre équipe finalise l'activation avec vous."
          : 'Provide your SAML 2.0 identity provider (IdP) details. Once saved, our team finalizes activation with you.'}
      </p>
      <div className="space-y-3">
        <div>
          <label className="label">Entity ID</label>
          <input className="input" value={entityId} onChange={e => setEntityId(e.target.value)} placeholder="https://idp.example.com/entity" />
        </div>
        <div>
          <label className="label">SSO URL</label>
          <input className="input" value={ssoUrl} onChange={e => setSsoUrl(e.target.value)} placeholder="https://idp.example.com/sso" />
        </div>
        <div>
          <label className="label">{language === 'fr' ? 'Certificat X.509' : 'X.509 Certificate'}</label>
          <textarea className="input" rows={4} value={certificate} onChange={e => setCertificate(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />
        </div>
      </div>
      {saved && <p className="mt-3 text-xs text-success-600">{language === 'fr' ? 'Configuration enregistrée. Contactez support@liafrik.com pour finaliser l\'activation.' : 'Configuration saved. Contact support@liafrik.com to finalize activation.'}</p>}
      <button onClick={save} disabled={saving || !entityId || !ssoUrl} className="btn-primary btn-sm mt-4">
        {saving ? <Loader2 size={14} className="animate-spin" /> : null}
        {language === 'fr' ? 'Enregistrer' : 'Save'}
      </button>
    </div>
  );
}

export function BillingPage() {
  const { language, organization, session, profile, refreshOrg } = useAuth();
  const canManageBilling = profile ? ['owner', 'admin'].includes(profile.role) : false;
  const lang = language;
  const [currentPlan, setCurrentPlan] = useState<string>(organization?.plan || 'starter');
  const [busy, setBusy] = useState<string | null>(null);
  const [payError, setPayError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [availablePsps, setAvailablePsps] = useState<PspOption[] | null>(null);
  const [selectedPsp, setSelectedPsp] = useState<string>('');
  const [checkoutPlan, setCheckoutPlan] = useState<{ name: string; key: string; price: number; annualPrice: number; features: readonly string[] } | null>(null);

  useEffect(() => { setCurrentPlan(organization?.plan || 'starter'); }, [organization?.plan]);

  // Detect which payment providers are actually configured (not just
  // "exist in code") and auto-pick the best available one. The customer
  // can still switch manually if more than one is available — nothing is
  // hardcoded to exactly two providers, so adding a future PSP to
  // src/lib/psp.ts is the only change needed for it to show up here.
  useEffect(() => {
    getAvailablePsps().then((psps) => {
      setAvailablePsps(psps);
      if (psps.length > 0) setSelectedPsp(psps[0].key);
    });
  }, []);

  useEffect(() => { setCurrentPlan(organization?.plan || 'starter'); }, [organization?.plan]);

  // Returning from PayUnit's hosted payment page: confirm the real status
  // server-side (never trust the redirect alone) before showing anything.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('payunit_status') !== 'return') return;
    const pendingTxId = sessionStorage.getItem('payunit_pending_tx');
    if (!pendingTxId) return;
    setVerifying(true);
    confirmPayunitPayment(pendingTxId).then(async (res) => {
      setVerifying(false);
      sessionStorage.removeItem('payunit_pending_tx');
      window.history.replaceState({}, '', window.location.pathname);
      if (res.ok && res.status === 'SUCCESS') {
        await refreshOrg();
        alert(lang === 'fr' ? 'Paiement confirmé !' : 'Payment confirmed!');
      } else if (res.ok) {
        alert(lang === 'fr' ? `Paiement non finalisé (statut: ${res.status}).` : `Payment not completed (status: ${res.status}).`);
      } else {
        alert(res.msg || (lang === 'fr' ? 'Impossible de confirmer le paiement.' : 'Could not confirm payment.'));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // Returning from a Korapay / CinetPay hosted checkout
  // (?billing_provider=…&billing_ref=…): confirm with the provider
  // server-side before showing anything or unlocking the plan.
  const [returnNotice, setReturnNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('billing_ref') || params.get('reference');
    if (!params.get('billing_provider') || !ref) return;
    setVerifying(true);
    verifyRedirectCheckout(ref).then(async (res) => {
      setVerifying(false);
      window.history.replaceState({}, '', window.location.pathname);
      if (res.status === 'succeeded') {
        await refreshOrg();
        setReturnNotice({ tone: 'success', text: lang === 'fr' ? 'Paiement confirmé, votre abonnement est actif.' : 'Payment confirmed, your subscription is active.' });
      } else if (res.status === 'pending') {
        setReturnNotice({ tone: 'warning', text: lang === 'fr' ? 'Paiement en attente de confirmation par l’opérateur. Votre plan sera activé automatiquement dès réception.' : 'Payment is awaiting operator confirmation. Your plan will activate automatically once it arrives.' });
      } else {
        setReturnNotice({ tone: 'error', text: res.msg || (lang === 'fr' ? 'Le paiement n’a pas abouti.' : 'The payment did not go through.') });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  // Prices come from PLAN_PRICES and every bullet maps to a real flag in
  // PLAN_FEATURES (src/lib/plans.ts) — this card used to sell "Advanced
  // analytics" on Growth while the code only unlocks it from Pro.
  const L = (fr: string, en: string) => (lang === 'fr' ? fr : en);
  const plans = [
    { name: PLAN_PRICES.starter.label, key: 'starter', price: PLAN_PRICES.starter.monthly, annualPrice: PLAN_PRICES.starter.annual, features: [L('5 employés IA', '5 AI employees'), L('3 utilisateurs', '3 users'), L('Contacts illimités', 'Unlimited contacts'), L('Pipelines de ventes', 'Sales pipelines'), L('Export de données', 'Data export')] },
    { name: PLAN_PRICES.growth.label, key: 'growth', price: PLAN_PRICES.growth.monthly, annualPrice: PLAN_PRICES.growth.annual, features: [L('15 employés IA', '15 AI employees'), L('10 utilisateurs', '10 users'), L('Devis, factures & tickets', 'Quotes, invoices & tickets'), L('Workflows automatisés', 'Workflow automation'), L('API, webhooks & support prioritaire', 'API, webhooks & priority support'), L('Demandes d’avis clients', 'Customer review requests')] },
    { name: PLAN_PRICES.pro.label, key: 'pro', price: PLAN_PRICES.pro.monthly, annualPrice: PLAN_PRICES.pro.annual, features: [L('Employés IA illimités', 'Unlimited AI employees'), L('25 utilisateurs', '25 users'), L('Analytique avancée & insights IA', 'Advanced analytics & AI insights'), L('Tableaux de bord & base de connaissances', 'Custom dashboards & knowledge base'), L('SSO / SAML + délais SLA tickets', 'SSO / SAML + ticket SLA timers'), L('Contacts masqués, portefeuilles & distribution', 'Hidden contacts, portfolios & distribution'), L('Activité client en direct + adresse dédiée', 'Live customer activity + dedicated address'), L('Suite courtage (traders, plateformes, dialers)', 'Brokerage suite (traders, platforms, dialers)')] },
    { name: PLAN_PRICES.enterprise.label, key: 'enterprise', price: PLAN_PRICES.enterprise.monthly, annualPrice: PLAN_PRICES.enterprise.annual, features: [L('Accès complet à tous les modules', 'Full access to every module'), L('Marque blanche : votre domaine et vos e-mails', 'White label: your domain and e-mails'), L('Utilisateurs illimités', 'Unlimited users'), L('Gestionnaire dédié', 'Dedicated manager')] },
  ] as const;

  // refreshOrg isn't memoised in AuthContext; run once on mount only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refreshOrg(); }, []);

  async function pay(plan: { key: string }) {
    if (!organization || !selectedPsp) return;
    setPayError('');
    setBusy(plan.key);
    const result = await payWithPsp(selectedPsp, {
      plan: plan.key,
      orgId: organization.id,
      email: session?.user?.email || '',
      paymentCountry: organization.country || undefined,
      billingCycle,
    });
    if (result.redirected) return; // browser is navigating away to the PSP's hosted page
    if (result.ok) {
      // Refresh the real, shared organization record (not just local state) —
      // otherwise the plan-gated features across the rest of the app
      // (sidebar, usePlanAccess()) would keep reading the pre-payment plan
      // until the next full login, and revisiting this page would silently
      // show the OLD plan as "current" again since the effect above re-syncs
      // currentPlan from organization.plan on every mount.
      await refreshOrg();
      setBusy(null);
      setCheckoutPlan(null);
    } else {
      if (result.msg && result.msg !== 'cancelled') {
        setPayError(result.msg);
      }
      setBusy(null);
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader title={t('nav.billing', lang)} subtitle="" />
      <div className="card p-6 mb-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-ink-500">{lang === 'fr' ? 'Plan actuel' : 'Current Plan'}</p>
            <p className="text-2xl font-bold text-ink-900 capitalize">{currentPlan}</p>
            {organization?.trial_ends_at && (
              <p className="text-sm text-warning-600 mt-1">
                {lang === 'fr' ? 'Essai jusqu\'au' : 'Trial ends'} {new Date(organization.trial_ends_at).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-US')}
              </p>
            )}
          </div>
          <CreditCard size={32} className="text-ink-300" />
        </div>
        {availablePsps !== null && availablePsps.length === 0 && (
          <p className="mt-3 rounded-lg bg-warning-50 p-2 text-xs text-warning-700">
            {IS_DEMO
              ? (lang === 'fr' ? 'Le paiement est désactivé dans la démo. Créez votre compte gratuit pour vous abonner.' : 'Payment is disabled in the demo. Create your free account to subscribe.')
              : (lang === 'fr' ? 'Aucun moyen de paiement n\'est configuré actuellement. Contactez le support.' : 'No payment provider is currently configured. Contact support.')}
          </p>
        )}
        {!canManageBilling && (
          <p className="mt-3 rounded-lg bg-ink-50 p-2 text-xs text-ink-600">
            {lang === 'fr' ? 'Seul le propriétaire ou un administrateur de l\'organisation peut changer de plan.' : 'Only an organization owner or admin can change the plan.'}
          </p>
        )}
        {verifying && (
          <p className="mt-3 rounded-lg bg-primary-50 p-2 text-xs text-primary-700 flex items-center gap-2">
            <Loader2 size={12} className="animate-spin" /> {lang === 'fr' ? 'Confirmation du paiement...' : 'Confirming payment...'}
          </p>
        )}
        {returnNotice && (
          <p role="status" className={`mt-3 rounded-lg p-2.5 text-sm ${returnNotice.tone === 'success' ? 'bg-success-50 text-success-700' : returnNotice.tone === 'warning' ? 'bg-warning-50 text-warning-800' : 'bg-error-50 text-error-700'}`}>
            {returnNotice.text}
          </p>
        )}
      </div>
      <div className="mb-6 flex items-center justify-center gap-3">
        <button
          onClick={() => setBillingCycle('monthly')}
          className={`btn-sm rounded-lg font-medium ${billingCycle === 'monthly' ? 'bg-primary-600 text-white' : 'bg-ink-100 text-ink-600'}`}
        >
          {lang === 'fr' ? 'Mensuel' : 'Monthly'}
        </button>
        <button
          onClick={() => setBillingCycle('annual')}
          className={`btn-sm rounded-lg font-medium inline-flex items-center gap-1.5 ${billingCycle === 'annual' ? 'bg-primary-600 text-white' : 'bg-ink-100 text-ink-600'}`}
        >
          {lang === 'fr' ? 'Annuel' : 'Annual'}
          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${billingCycle === 'annual' ? 'bg-white text-primary-700' : 'bg-success-100 text-success-700'}`}>
            {lang === 'fr' ? '2 mois offerts' : '2 months free'}
          </span>
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {plans.map(plan => {
          const isCurrent = plan.key === currentPlan;
          // Enterprise: no public price, no self-serve checkout — priced by the sales team.
          if (isContactSalesPlan(plan.key as Plan)) {
            return (
              <div key={plan.name} className={`card p-6 ${isCurrent ? 'border-primary-300 ring-2 ring-primary-100' : ''}`}>
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-ink-800">{plan.name}</h3>
                  {isCurrent && <span className="rounded-full bg-primary-100 px-2 py-0.5 text-xs font-medium text-primary-700">{lang === 'fr' ? 'Plan actuel' : 'Current plan'}</span>}
                </div>
                <p className="text-2xl font-bold text-ink-900 mt-2">{lang === 'fr' ? 'Sur devis' : 'Custom pricing'}</p>
                <p className="text-xs text-ink-400">{isCurrent ? (lang === 'fr' ? 'Contrat géré avec notre équipe commerciale' : 'Contract managed with our sales team') : (lang === 'fr' ? 'Tarif fixé avec vous' : 'Priced with you')}</p>
                <ul className="mt-4 space-y-2">
                  {plan.features.map(f => (
                    <li key={f} className="text-sm text-ink-600 flex items-start gap-2"><CheckCircle2 size={14} className="text-success-500 mt-0.5 flex-shrink-0" /> {f}</li>
                  ))}
                </ul>
                <Link to={lang === 'fr' ? '/contact-sales' : '/en/contact-sales'} className="btn-sm w-full mt-4 rounded-lg font-medium inline-flex items-center justify-center gap-1.5 bg-ink-950 text-white hover:bg-ink-800">
                  {lang === 'fr' ? 'Contacter les ventes' : 'Contact sales'}
                </Link>
              </div>
            );
          }
          const displayPrice = billingCycle === 'annual' ? plan.annualPrice : plan.price;
          const perMonthEquivalent = billingCycle === 'annual' ? (plan.annualPrice / 12).toFixed(0) : null;
          return (
            <div key={plan.name} className={`card p-6 ${isCurrent ? 'border-primary-300 ring-2 ring-primary-100' : ''}`}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-ink-800">{plan.name}</h3>
                {isCurrent && (
                  <span className="rounded-full bg-primary-100 px-2 py-0.5 text-xs font-medium text-primary-700">
                    {lang === 'fr' ? 'Plan actuel' : 'Current plan'}
                  </span>
                )}
              </div>
              <p className="text-2xl font-bold text-ink-900 mt-2">
                {`$${displayPrice}/${billingCycle === 'annual' ? (lang === 'fr' ? 'an' : 'yr') : (lang === 'fr' ? 'mois' : 'mo')}`}
              </p>
              {perMonthEquivalent && (
                <p className="text-xs text-ink-400">{lang === 'fr' ? `soit $${perMonthEquivalent}/mois` : `≈ $${perMonthEquivalent}/mo`}</p>
              )}
              <ul className="mt-4 space-y-2">
                {plan.features.map(f => (
                  <li key={f} className="text-sm text-ink-600 flex items-start gap-2">
                    <CheckCircle2 size={14} className="text-success-500 mt-0.5 flex-shrink-0" /> {f}
                  </li>
                ))}
              </ul>
              <button
                onClick={() => { setCheckoutPlan(plan); setPayError(''); }}
                disabled={availablePsps === null || !canManageBilling}
                className="btn-sm w-full mt-4 rounded-lg font-medium inline-flex items-center justify-center gap-1.5 bg-primary-600 text-white hover:bg-primary-700"
              >
                {isCurrent ? (lang === 'fr' ? 'Continuer avec ce plan' : 'Continue with this plan') : (lang === 'fr' ? 'Payer' : 'Pay')}
              </button>
            </div>
          );
        })}
      </div>
      {checkoutPlan && (
        <PspCheckoutModal
          planLabel={checkoutPlan.name}
          priceLabel={`$${billingCycle === 'annual' ? checkoutPlan.annualPrice : checkoutPlan.price}/${billingCycle === 'annual' ? (lang === 'fr' ? 'an' : 'yr') : (lang === 'fr' ? 'mois' : 'mo')}`}
          availablePsps={availablePsps || []}
          selectedPsp={selectedPsp}
          onSelect={setSelectedPsp}
          onConfirm={() => pay(checkoutPlan)}
          onClose={() => { if (busy === null) setCheckoutPlan(null); }}
          busy={busy === checkoutPlan.key}
          error={payError}
          lang={lang}
        />
      )}
    </div>
  );
}

export function UsagePage() {
  const { language } = useAuth();
  const lang = language;
  const fr = lang === 'fr';
  const { plan, features } = usePlanAccess();
  // Real counts only. This page used to show "API calls" (= AI tasks × 12),
  // "storage" and "emails sent" figures that were estimated, not measured,
  // and capped AI tasks at maxAIEmployees × 100 — a limit that exists nowhere.
  const [usage, setUsage] = useState({ agents: 0, users: 0, contacts: 0, aiTasks: 0, workflowRuns: 0, records: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const count = async (table: string) => (await supabase.from(table).select('id', { count: 'exact', head: true })).count || 0;
      try {
        const [agents, users, contacts, aiTasks, workflowRuns, companies, deals, invoices] = await Promise.all(
          ['ai_agents', 'profiles', 'contacts', 'ai_tasks', 'workflow_runs', 'companies', 'deals', 'invoices'].map(count),
        );
        setUsage({ agents, users, contacts, aiTasks, workflowRuns, records: contacts + companies + deals + invoices });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const cap = (v: number | 'unlimited') => (v === 'unlimited' ? null : v);
  const limits: { label: string; value: number; cap: number | null }[] = [
    { label: fr ? 'Employés IA' : 'AI employees', value: usage.agents, cap: cap(features.maxAIEmployees) },
    { label: fr ? 'Utilisateurs' : 'Users', value: usage.users, cap: cap(features.maxUsers) },
    { label: fr ? 'Contacts' : 'Contacts', value: usage.contacts, cap: cap(features.maxContacts) },
  ];

  return (
    <div className="animate-fade-in">
      <PageHeader title={t('nav.usage', lang)} subtitle={`${fr ? 'Plan actuel' : 'Current plan'} : ${plan}`} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard label={fr ? 'Fiches CRM' : 'CRM records'} hint={fr ? 'contacts, entreprises, affaires, factures' : 'contacts, companies, deals, invoices'} value={loading ? '…' : usage.records.toLocaleString(lang)} icon={<Gauge size={18} />} color="primary" />
        <StatCard label={fr ? 'Tâches IA' : 'AI tasks'} value={loading ? '…' : usage.aiTasks.toLocaleString(lang)} icon={<Sparkles size={18} />} color="accent" to="/app/ai-tasks" />
        <StatCard label={fr ? 'Exécutions de workflows' : 'Workflow runs'} value={loading ? '…' : usage.workflowRuns.toLocaleString(lang)} icon={<Gauge size={18} />} color="success" to="/app/ai-workflows" />
        <StatCard label={fr ? 'Utilisateurs' : 'Users'} value={loading ? '…' : usage.users.toLocaleString(lang)} icon={<Gauge size={18} />} color="warning" to="/app/employees" />
      </div>
      <div className="card p-6">
        <h3 className="card-title mb-1">{fr ? 'Limites de votre plan' : 'Your plan limits'}</h3>
        <p className="text-sm text-ink-500 mb-5">{fr ? `Ce que le plan ${plan} inclut, et où vous en êtes.` : `What the ${plan} plan includes, and where you stand.`}</p>
        <div className="space-y-5">
          {limits.map(({ label, value, cap: c }) => {
            const pct = c ? Math.min(100, Math.round((value / c) * 100)) : 0;
            return (
              <div key={label}>
                <div className="flex justify-between text-sm mb-1.5">
                  <span className="font-medium text-ink-700">{label}</span>
                  <span className="text-ink-500 tabular">{value.toLocaleString(lang)} / {c === null ? (fr ? 'illimité' : 'unlimited') : c.toLocaleString(lang)}</span>
                </div>
                <div className="h-2 bg-ink-100 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full ${pct > 90 ? 'bg-error-500' : pct > 70 ? 'bg-warning-500' : 'bg-primary-500'}`} style={{ width: `${c === null ? 0 : pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
        <Link to="/app/billing" className="btn-secondary btn-sm mt-6">{fr ? 'Changer de plan' : 'Change plan'}</Link>
      </div>
    </div>
  );
}

export function AskAtlasPage() {
  const { language, profile } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const lang = language;
  const [messages, setMessages] = useState<{ role: 'user' | 'ai'; text: string; route?: string; live?: boolean }[]>([]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const suggestions = lang === 'fr'
    ? ['Combien d’affaires ouvertes ?', 'Quels sont mes leads chauds ?', 'Quel est mon chiffre d’affaires ?', 'Factures impayées ?', 'Tâches en retard ?']
    : ['How many open deals?', 'Show my hot leads', 'What is my revenue?', 'Unpaid invoices?', 'Overdue tasks?'];

  // Keep the latest message in view.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, thinking]);

  // A question handed over from the command palette (?q=...) is asked once.
  const askedFromUrl = useRef(false);
  useEffect(() => {
    const q = searchParams.get('q');
    if (q && !askedFromUrl.current) {
      askedFromUrl.current = true;
      setSearchParams({}, { replace: true });
      send(q);
    } else {
      inputRef.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function send(text?: string) {
    const value = (text ?? input).trim();
    if (!value || thinking) return;
    setMessages((prev) => [...prev, { role: 'user', text: value }]);
    setInput('');
    setThinking(true);
    setStreaming(false);
    // Words are shown as the model writes them (streamed answer).
    const onDelta = (soFar: string) => {
      setStreaming(true);
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'ai' && last.live) return [...prev.slice(0, -1), { ...last, text: soFar }];
        return [...prev, { role: 'ai', text: soFar, live: true }];
      });
    };
    try {
      const answer = await askAtlas(value, lang, onDelta);
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        const final = { role: 'ai' as const, text: answer.text, route: answer.route };
        return last?.role === 'ai' && last.live ? [...prev.slice(0, -1), final] : [...prev, final];
      });
    } catch {
      setMessages((prev) => [...prev.filter((m) => !m.live), { role: 'ai', text: t('dash.askFailed', lang) }]);
    } finally {
      setThinking(false);
      setStreaming(false);
    }
  }

  const initial = (profile?.first_name?.[0] || profile?.email?.[0] || 'U').toUpperCase();

  return (
    <div className="animate-fade-in flex flex-col h-[calc(100dvh-8.5rem)] min-h-[480px]">
      <PageHeader
        title={t('nav.askAtlas', lang)}
        subtitle={lang === 'fr' ? 'Posez une question sur votre entreprise. Les réponses viennent de vos données réelles.' : 'Ask a question about your business. Answers come from your real data.'}
        actions={messages.length > 0 ? (
          <button onClick={() => setMessages([])} className="btn-secondary btn-sm">{lang === 'fr' ? 'Nouvelle conversation' : 'New conversation'}</button>
        ) : undefined}
      />
      <div className="card flex-1 min-h-0 flex flex-col overflow-hidden">
        <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-thin px-4 sm:px-6 py-6 space-y-5" aria-live="polite">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center">
              <div className="relative mb-5">
                <div className="absolute -inset-4 rounded-full contour-ink" aria-hidden />
                <AtlasMark size={60} className="relative" label="Atlas" />
              </div>
              <h2 className="text-lg font-bold text-ink-900">{t('dash.askAtlas', lang)}</h2>
              <p className="text-sm text-ink-500 mt-1 max-w-md">{t('dash.askPlaceholder', lang)}</p>
              <div className="mt-6 flex flex-wrap gap-2 justify-center max-w-xl">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => send(s)} className="rounded-full border border-ink-200 bg-white px-3.5 py-1.5 text-sm text-ink-700 transition-colors hover:border-primary-300 hover:bg-primary-50 hover:text-primary-700">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : messages.map((msg, i) => (
            <div key={i} className={`flex gap-3 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
              {msg.role === 'user' ? (
                <div className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-primary-600 text-xs font-bold text-white">{initial}</div>
              ) : (
                <AtlasMark size={32} busy={Boolean(msg.live)} label="Atlas" />
              )}
              <div className={`max-w-[80%] sm:max-w-xl rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${msg.role === 'user' ? 'bg-primary-600 text-white rounded-se-md' : 'bg-ink-50 text-ink-800 ring-1 ring-inset ring-ink-200/70 rounded-ss-md'}`}>
                {msg.text}
                {msg.route && (
                  <button onClick={() => navigate(msg.route!)} className="mt-2 flex items-center gap-1 text-xs font-semibold text-primary-600 hover:underline">
                    {t('common.view', lang)} <ArrowRight size={12} className="rtl:rotate-180" />
                  </button>
                )}
              </div>
            </div>
          ))}
          {thinking && !streaming && (
            <div className="flex gap-3">
              <AtlasMark size={32} busy label="Atlas" />
              <div className="flex items-center gap-2.5 rounded-2xl rounded-ss-md bg-ink-50 px-4 py-2.5 text-sm text-ink-500 ring-1 ring-inset ring-ink-200/70">
                <span className="atlas-dots inline-flex gap-1 text-primary-600" aria-hidden><span /><span /><span /></span>
                {t('dash.thinking', lang)}
              </div>
            </div>
          )}
        </div>
        <form onSubmit={e => { e.preventDefault(); send(); }} className="border-t border-ink-100 bg-ink-50/50 p-3 sm:p-4">
          <div className="flex items-end gap-2 rounded-xl border border-ink-200 bg-white p-1.5 focus-within:border-primary-500 focus-within:ring-[3px] focus-within:ring-primary-100 transition-[border-color,box-shadow]">
            <textarea
              ref={inputRef}
              rows={1}
              className="flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-ink-900 placeholder-ink-400 focus:outline-none max-h-32"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder={t('dash.askPlaceholder', lang)}
              aria-label={t('dash.askPlaceholder', lang)}
              disabled={thinking}
            />
            <button type="submit" disabled={thinking || !input.trim()} className="btn-primary btn-sm">
              {thinking ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} className="rtl:rotate-180" />}
              {lang === 'fr' ? 'Envoyer' : 'Send'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
