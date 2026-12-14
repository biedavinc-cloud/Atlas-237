import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowDownLeft, ArrowUpRight, Wallet, Users, Radio, AlertTriangle, Plus, Loader2, ChevronLeft, ShieldCheck,
  CircleDot, ExternalLink, FileText, Upload, Trash2, Download, CheckCircle2, AlertCircle, Info,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { usePlanAccess } from '@/lib/plans';
import { UpgradeGate } from '@/components/UpgradeGate';
import { PageHeader, Badge, StatCard } from '@/components/ui';
import { Modal } from '@/components/Modal';
import { Loading } from '@/components/Loading';
import { EmptyState } from '@/components/EmptyState';
import { DataGrid, type GridColumn, type GridPreset } from '@/components/DataGrid';
import { QuickCallButton } from '@/components/QuickCallButton';
import { DialButton } from '@/components/DialButton';
import { LogCallButton, DispositionBadge, CallOutcomeModal } from '@/components/CallOutcome';
import { BulkAssignBar, useCanBulkAssign } from '@/components/BulkAssignBar';
import { QuickEmailButton } from '@/components/QuickEmailButton';
import { QuickMessageButton } from '@/components/QuickMessageButton';
import { CustomerLiveCard } from '@/components/CustomerLiveCard';
import { Timeline, TasksCard } from '@/pages/RecordPages';
import { callFunction } from '@/lib/functions';
import { tStatus } from '@/lib/i18n';
import { getCountryName } from '@/lib/i18n-countries';
import {
  money, ago, tr, LIFECYCLE, KYC, TX_STATUS, TX_KIND, platformName, useIsBrokerage, downloadCsv,
} from '@/lib/brokerage';

type Row = Record<string, unknown>;
interface TraderProfile {
  contact_id: string; lifecycle_status: string; kyc_status: string; risk_level: string | null; sales_agent_id: string | null; retention_agent_id: string | null;
  team_id: string | null; campaign: string | null; affiliate: string | null; ftd_at: string | null; ftd_amount: number | null; deposits_count: number;
  total_deposits: number; total_withdrawals: number; pending_withdrawals: number; net_deposits: number; currency: string | null;
  last_deposit_at: string | null; last_withdrawal_at: string | null; last_trade_at: string | null; online_status: string; last_seen_at: string | null;
  last_login_at: string | null; created_at: string;
}
interface Account { id: string; contact_id: string | null; platform: string; login: string; account_type: string; currency: string | null; balance: number | null; equity: number | null; credit: number | null; margin: number | null; free_margin: number | null; margin_level: number | null; floating_pnl: number | null; leverage: number | null; group_name: string | null; status: string; open_positions: number | null; last_synced_at: string | null; opened_at: string | null; source: string }
interface Trader {
  id: string; name: string; email: string | null; phone: string | null; country: string | null; created_at: string;
  tp: TraderProfile; accounts: Account[]; balance: number | null; equity: number | null; accCurrency: string | null;
}
interface Person { id: string; first_name: string | null; last_name: string | null; email: string; role: string }

const DAY = 86_400_000;
const personName = (p?: Person | null) => (p ? `${p.first_name || ''} ${p.last_name || ''}`.trim() || p.email : '—');

function useTeamPeople() {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => { supabase.from('profiles').select('id,first_name,last_name,email,role').order('first_name').then(({ data }) => setPeople((data || []) as Person[])); }, []);
  return people;
}

function BrokerageGate({ children }: { children: ReactNode }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const { hasFeature } = usePlanAccess();
  const brokerage = useIsBrokerage();
  if (!hasFeature('brokerage')) return <UpgradeGate language={language} feature={fr ? 'Suite courtage' : 'Brokerage suite'} minPlan="pro" />;
  if (!brokerage) {
    return (
      <EmptyState icon={<Radio size={22} />} title={fr ? 'Activez le mode courtage' : 'Turn on brokerage mode'}
        description={fr ? 'Ces pages sont faites pour les courtiers : traders, comptes de trading, dépôts et retraits, plateformes, centre de contact. Le propriétaire ou un administrateur l’active dans Espace de travail.' : 'These pages are built for brokerages: traders, trading accounts, deposits and withdrawals, platforms, contact center. The owner or an admin turns it on in Workspace.'}
        action={<Link to="/app/workspace" className="btn-primary btn-sm">{fr ? 'Ouvrir Espace de travail' : 'Open Workspace'}</Link>} />
    );
  }
  return <>{children}</>;
}

/** Visible traders (contacts with a trader profile), their accounts, through the caller's own RLS. */
function useTraders() {
  const [traders, setTraders] = useState<Trader[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    const [{ data: tps }, { data: accs }] = await Promise.all([
      supabase.from('trader_profiles').select('*').order('created_at', { ascending: false }).limit(5000),
      supabase.from('trading_accounts').select('id,contact_id,platform,login,account_type,currency,balance,equity,credit,margin,free_margin,margin_level,floating_pnl,leverage,group_name,status,open_positions,last_synced_at,opened_at,source').limit(10000),
    ]);
    const profiles = (tps || []) as TraderProfile[];
    const ids = profiles.map((p) => p.contact_id);
    const contacts = new Map<string, Row>();
    for (let i = 0; i < ids.length; i += 300) {
      const { data } = await supabase.from('contacts_v').select('id,first_name,last_name,email,phone,country,created_at').in('id', ids.slice(i, i + 300));
      for (const c of (data || []) as Row[]) contacts.set(String(c.id), c);
    }
    const byContact = new Map<string, Account[]>();
    for (const a of (accs || []) as Account[]) if (a.contact_id) byContact.set(a.contact_id, [...(byContact.get(a.contact_id) || []), a]);
    setTraders(profiles.filter((p) => contacts.has(p.contact_id)).map((p) => {
      const c = contacts.get(p.contact_id)!;
      const live = (byContact.get(p.contact_id) || []).filter((a) => a.account_type === 'live');
      const cur = live[0]?.currency || null;
      const same = live.filter((a) => a.currency === cur);
      const sum = (k: 'balance' | 'equity') => (same.some((a) => a[k] !== null) ? same.reduce((n, a) => n + Number(a[k] || 0), 0) : null);
      return {
        id: p.contact_id, name: `${c.first_name || ''} ${c.last_name || ''}`.trim() || '—', email: (c.email as string) || null, phone: (c.phone as string) || null,
        country: (c.country as string) || null, created_at: String(c.created_at), tp: p, accounts: byContact.get(p.contact_id) || [],
        balance: sum('balance'), equity: sum('equity'), accCurrency: cur,
      };
    }));
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);
  return { traders, loading, reload: load };
}

function LifecycleBadge({ s, fr }: { s: string; fr: boolean }) {
  const v = s === 'ftd' || s === 'active' ? 'success' : s === 'inactive' || s === 'dormant' ? 'warning' : s === 'closed' ? 'neutral' : 'primary';
  return <Badge variant={v}>{tr(LIFECYCLE[s] || { fr: s, en: s }, fr)}</Badge>;
}
function KycBadge({ s, fr }: { s: string; fr: boolean }) {
  const v = s === 'approved' ? 'success' : s === 'rejected' || s === 'expired' ? 'error' : s === 'pending' ? 'warning' : 'neutral';
  return <Badge variant={v}>KYC · {tr(KYC[s] || { fr: s, en: s }, fr)}</Badge>;
}
function Presence({ s, at, fr }: { s: string; at: string | null; fr: boolean }) {
  const on = s === 'online';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold" title={at ? new Date(at).toLocaleString() : ''}>
      <span className={`h-2 w-2 rounded-full ${on ? 'bg-success-500' : s === 'offline' ? 'bg-ink-300' : 'bg-ink-200'}`} aria-hidden />
      {on ? (fr ? 'En ligne' : 'Online') : s === 'offline' ? `${fr ? 'Hors ligne' : 'Offline'} · ${ago(at, fr)}` : (fr ? 'Inconnu' : 'Unknown')}
    </span>
  );
}

/* ═════════════════════ Brokerage overview ═════════════════════ */

interface Tx { id: string; contact_id: string | null; kind: string; status: string; amount: number; currency: string | null; is_ftd: boolean; processed_at: string | null; requested_at: string | null; created_at: string; agent_id: string | null; platform: string; login: string | null }

export function BrokerageOverviewPage() {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [days, setDays] = useState(30);
  const [tx, setTx] = useState<Tx[]>([]);
  const [profiles, setProfiles] = useState<TraderProfile[]>([]);
  const [conns, setConns] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const from = new Date(Date.now() - days * DAY).toISOString();
    const [t, p, c] = await Promise.all([
      supabase.from('trading_transactions').select('id,contact_id,kind,status,amount,currency,is_ftd,processed_at,requested_at,created_at,agent_id,platform,login')
        .or(`processed_at.gte.${from},requested_at.gte.${from},created_at.gte.${from}`).order('created_at', { ascending: false }).limit(10000),
      supabase.from('trader_profiles').select('contact_id,lifecycle_status,kyc_status,online_status,last_seen_at,ftd_at,ftd_amount,currency,pending_withdrawals,last_trade_at,created_at').limit(10000),
      supabase.from('trading_connections').select('id,label,platform,status,mode,last_sync_at,last_success_at,last_error'),
    ]);
    setTx((t.data || []) as Tx[]); setProfiles((p.data || []) as TraderProfile[]); setConns((c.data || []) as Row[]);
    setLoading(false);
  }, [days]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ch = supabase.channel('brokerage-overview').on('postgres_changes', { event: '*', schema: 'public', table: 'trading_transactions' }, () => { clearTimeout(timer); timer = setTimeout(load, 800); }).subscribe();
    return () => { clearTimeout(timer); supabase.removeChannel?.(ch); };
  }, [load]);

  const from = Date.now() - days * DAY;
  const at = (x: Tx) => Date.parse(x.processed_at || x.requested_at || x.created_at);
  // never mix currencies: one block per currency, the largest first
  const byCur = useMemo(() => {
    const m = new Map<string, { dep: number; depN: number; wd: number; wdN: number; pend: number; pendN: number; ftd: number; ftdN: number }>();
    for (const x of tx) {
      if (at(x) < from) continue;
      const k = x.currency || '—';
      const e = m.get(k) || { dep: 0, depN: 0, wd: 0, wdN: 0, pend: 0, pendN: 0, ftd: 0, ftdN: 0 };
      const done = x.status === 'completed' || x.status === 'approved';
      if (x.kind === 'deposit' && done) { e.dep += Number(x.amount); e.depN++; if (x.is_ftd) { e.ftd += Number(x.amount); e.ftdN++; } }
      if (x.kind === 'withdrawal' && done) { e.wd += Number(x.amount); e.wdN++; }
      if (x.kind === 'withdrawal' && (x.status === 'pending' || x.status === 'processing')) { e.pend += Number(x.amount); e.pendN++; }
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => b[1].dep - a[1].dep);
  }, [tx, from]);
  const main = byCur[0];
  const cur = main && main[0] !== '—' ? main[0] : null;
  const online = profiles.filter((p) => p.online_status === 'online').length;
  const kycPending = profiles.filter((p) => p.kyc_status === 'pending').length;
  const newTraders = profiles.filter((p) => Date.parse(p.created_at) >= from).length;

  const series = useMemo(() => {
    const n = Math.min(days, 90);
    const buckets = Array.from({ length: n }, (_, i) => { const d = new Date(Date.now() - (n - 1 - i) * DAY); return { day: d.toISOString().slice(0, 10), dep: 0, wd: 0 }; });
    const idx = new Map(buckets.map((b, i) => [b.day, i]));
    for (const x of tx) {
      if ((x.currency || '—') !== (main?.[0] ?? '—') || !(x.status === 'completed' || x.status === 'approved')) continue;
      const i = idx.get(new Date(at(x)).toISOString().slice(0, 10));
      if (i === undefined) continue;
      if (x.kind === 'deposit') buckets[i].dep += Number(x.amount);
      if (x.kind === 'withdrawal') buckets[i].wd += Number(x.amount);
    }
    return buckets;
  }, [tx, days, main]);

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Vue courtage' : 'Brokerage overview'}
          subtitle={fr ? 'Chiffres lus sur vos plateformes de trading. Atlas n’encaisse ni ne déplace aucun fonds : un retrait demandé n’est jamais compté comme exécuté.' : 'Figures read from your trading platforms. Atlas never holds or moves funds: a requested withdrawal is never counted as executed.'}
          actions={<div className="flex gap-1 rounded-lg bg-ink-50 p-1" role="group" aria-label={fr ? 'Période' : 'Period'}>
            {[1, 7, 30, 90].map((d) => <button key={d} onClick={() => setDays(d)} className={`rounded-md px-3 py-1 text-xs font-semibold ${days === d ? 'bg-white shadow-card text-ink-900' : 'text-ink-500'}`}>{d === 1 ? (fr ? '24 h' : '24 h') : `${d} ${fr ? 'j' : 'd'}`}</button>)}
          </div>} />
        {loading ? <Loading /> : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard label={fr ? 'Dépôts exécutés' : 'Completed deposits'} value={money(main?.[1].dep ?? 0, cur, language)} hint={`${main?.[1].depN ?? 0} ${fr ? 'opérations' : 'transactions'}`} icon={<ArrowDownLeft size={18} />} color="success" />
              <StatCard label={fr ? 'Retraits exécutés' : 'Completed withdrawals'} value={money(main?.[1].wd ?? 0, cur, language)} hint={`${main?.[1].wdN ?? 0} ${fr ? 'opérations' : 'transactions'}`} icon={<ArrowUpRight size={18} />} color="warning" />
              <StatCard label={fr ? 'Dépôts nets' : 'Net deposits'} value={money((main?.[1].dep ?? 0) - (main?.[1].wd ?? 0), cur, language)} hint={fr ? 'dépôts − retraits exécutés' : 'deposits − completed withdrawals'} icon={<Wallet size={18} />} color="primary" />
              <StatCard label={fr ? 'Premiers dépôts (FTD)' : 'First deposits (FTD)'} value={String(main?.[1].ftdN ?? 0)} hint={money(main?.[1].ftd ?? 0, cur, language)} icon={<CheckCircle2 size={18} />} color="accent" />
              <StatCard label={fr ? 'Retraits en attente' : 'Pending withdrawals'} value={money(main?.[1].pend ?? 0, cur, language)} hint={`${main?.[1].pendN ?? 0} ${fr ? 'demandes à traiter sur la plateforme' : 'requests to handle on the platform'}`} icon={<AlertTriangle size={18} />} color="error" />
              <StatCard label={fr ? 'Traders en ligne' : 'Traders online'} value={String(online)} hint={fr ? `sur ${profiles.length} traders` : `of ${profiles.length} traders`} icon={<CircleDot size={18} />} color="success" to="/app/traders" />
              <StatCard label={fr ? 'Nouveaux traders' : 'New traders'} value={String(newTraders)} hint={fr ? 'sur la période' : 'in the period'} icon={<Users size={18} />} color="primary" />
              <StatCard label={fr ? 'KYC à examiner' : 'KYC to review'} value={String(kycPending)} icon={<ShieldCheck size={18} />} color="warning" to="/app/traders" />
            </div>
            {byCur.length > 1 && (
              <div className="card p-4 text-sm">
                <p className="mb-2 font-semibold text-ink-700">{fr ? 'Autres devises (jamais additionnées entre elles)' : 'Other currencies (never added together)'}</p>
                <div className="flex flex-wrap gap-4">
                  {byCur.slice(1).map(([c, v]) => <span key={c} className="tabular text-ink-600">{c} · {fr ? 'dépôts' : 'deposits'} {money(v.dep, c === '—' ? null : c, language)} · {fr ? 'retraits' : 'withdrawals'} {money(v.wd, c === '—' ? null : c, language)} · FTD {v.ftdN}</span>)}
                </div>
              </div>
            )}
            <section className="card p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="card-title">{fr ? 'Dépôts et retraits exécutés par jour' : 'Completed deposits and withdrawals per day'} {cur ? `(${cur})` : ''}</h2>
                <span className="flex gap-3 text-xs text-ink-500"><span className="flex items-center gap-1"><span className="h-2 w-3 rounded bg-success-500" /> {fr ? 'Dépôts' : 'Deposits'}</span><span className="flex items-center gap-1"><span className="h-2 w-3 rounded bg-warning-500" /> {fr ? 'Retraits' : 'Withdrawals'}</span></span>
              </div>
              <BarPairs data={series} fr={fr} currency={cur} lang={language} />
            </section>
            <section className="card">
              <div className="card-header"><h2 className="card-title">{fr ? 'Santé des connexions' : 'Connection health'}</h2><Link to="/app/trading-platforms" className="text-sm font-semibold text-primary-700 hover:underline">{fr ? 'Gérer' : 'Manage'}</Link></div>
              {conns.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucune plateforme connectée : les chiffres ci-dessus restent à zéro tant qu’aucune donnée réelle n’arrive.' : 'No platform connected: the figures above stay at zero until real data arrives.'}</p> : (
                <ul className="divide-y divide-ink-100">
                  {conns.map((c) => (
                    <li key={String(c.id)} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <span className="font-semibold text-ink-800">{String(c.label)} <span className="font-normal text-ink-500">· {platformName(String(c.platform))}</span></span>
                      <span className="flex items-center gap-3 text-xs text-ink-500">
                        <span>{fr ? 'Dernière synchro' : 'Last sync'} : {ago(c.last_sync_at as string, fr)}</span>
                        <Badge variant={c.status === 'connected' ? 'success' : c.status === 'error' ? 'error' : 'neutral'}>{c.status === 'connected' ? (fr ? 'Connecté' : 'Connected') : c.status === 'error' ? (fr ? 'Erreur' : 'Error') : (fr ? 'À configurer' : 'To configure')}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <p className="flex items-start gap-2 text-xs text-ink-500"><Info size={14} className="mt-0.5 flex-none" />{fr ? 'Soldes et équités = fonds des clients sur la plateforme. Dépôts = argent versé par les clients. Résultat de trading = gains ou pertes des clients. Aucun de ces chiffres n’est le revenu du courtier, qu’Atlas ne calcule pas.' : 'Balances and equity = client funds on the platform. Deposits = money paid in by clients. Trading P/L = clients’ gains or losses. None of these is the broker’s revenue, which Atlas does not compute.'}</p>
          </>
        )}
      </div>
    </BrokerageGate>
  );
}

function BarPairs({ data, fr, currency, lang }: { data: { day: string; dep: number; wd: number }[]; fr: boolean; currency: string | null; lang: string }) {
  const max = Math.max(1, ...data.map((d) => Math.max(d.dep, d.wd)));
  const total = data.reduce((n, d) => n + d.dep + d.wd, 0);
  if (!total) return <p className="py-10 text-center text-sm text-ink-500">{fr ? 'Aucune opération exécutée sur la période.' : 'No completed transaction in the period.'}</p>;
  const w = 100 / data.length;
  return (
    <figure>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-44 w-full" role="img" aria-label={fr ? 'Graphique des dépôts et retraits' : 'Deposits and withdrawals chart'}>
        {data.map((d, i) => (
          <g key={d.day}>
            <rect x={i * w + w * 0.1} y={40 - (d.dep / max) * 38} width={w * 0.38} height={(d.dep / max) * 38} className="fill-success-500"><title>{`${d.day} · ${money(d.dep, currency, lang)}`}</title></rect>
            <rect x={i * w + w * 0.52} y={40 - (d.wd / max) * 38} width={w * 0.38} height={(d.wd / max) * 38} className="fill-warning-500"><title>{`${d.day} · ${money(d.wd, currency, lang)}`}</title></rect>
          </g>
        ))}
      </svg>
      <figcaption className="mt-1 flex justify-between text-[11px] text-ink-400"><span>{data[0]?.day}</span><span>{fr ? 'max/jour' : 'max/day'} {money(max, currency, lang)}</span><span>{data[data.length - 1]?.day}</span></figcaption>
    </figure>
  );
}

/* ═════════════════════ Traders list ═════════════════════ */

export function TradersPage() {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const navigate = useNavigate();
  const people = useTeamPeople();
  const { traders, loading, reload } = useTraders();
  const [adding, setAdding] = useState(false);
  const pName = useCallback((id: string | null) => personName(people.find((p) => p.id === id)), [people]);
  const canExport = ['owner', 'admin', 'manager', 'qc', 'finance'].includes(profile?.role || '');
  const canAssign = useCanBulkAssign('traders_sales');
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const columns = useMemo<GridColumn<Trader>[]>(() => [
    { key: 'name', label: fr ? 'Trader' : 'Trader', value: (r) => r.name, width: 200, render: (r) => <span className="font-semibold text-ink-900">{r.name}</span> },
    { key: 'email', label: 'E-mail', value: (r) => r.email, width: 210 },
    { key: 'phone', label: fr ? 'Téléphone' : 'Phone', value: (r) => r.phone, width: 150, defaultHidden: true },
    { key: 'country', label: fr ? 'Pays' : 'Country', value: (r) => (r.country ? getCountryName(r.country, language) : null), width: 130 },
    { key: 'status', label: fr ? 'Statut' : 'Status', value: (r) => tr(LIFECYCLE[r.tp.lifecycle_status] || { fr: r.tp.lifecycle_status, en: r.tp.lifecycle_status }, fr), width: 120, render: (r) => <LifecycleBadge s={r.tp.lifecycle_status} fr={fr} /> },
    { key: 'kyc', label: 'KYC', value: (r) => tr(KYC[r.tp.kyc_status] || { fr: r.tp.kyc_status, en: r.tp.kyc_status }, fr), width: 140, render: (r) => <KycBadge s={r.tp.kyc_status} fr={fr} /> },
    { key: 'online', label: fr ? 'Présence' : 'Presence', value: (r) => r.tp.online_status, width: 170, render: (r) => <Presence s={r.tp.online_status} at={r.tp.last_seen_at} fr={fr} /> },
    { key: 'sales', label: fr ? 'Agent vente' : 'Sales agent', value: (r) => pName(r.tp.sales_agent_id), width: 150 },
    { key: 'retention', label: fr ? 'Agent rétention' : 'Retention agent', value: (r) => pName(r.tp.retention_agent_id), width: 150 },
    { key: 'ftd_at', label: fr ? 'Date FTD' : 'FTD date', type: 'date', value: (r) => r.tp.ftd_at, width: 120, render: (r) => (r.tp.ftd_at ? new Date(r.tp.ftd_at).toLocaleDateString(language) : '—') },
    { key: 'ftd_amount', label: fr ? 'Montant FTD' : 'FTD amount', type: 'number', align: 'end', value: (r) => r.tp.ftd_amount, width: 130, render: (r) => money(r.tp.ftd_amount, r.tp.currency, language) },
    { key: 'deposits', label: fr ? 'Dépôts' : 'Deposits', type: 'number', align: 'end', value: (r) => r.tp.total_deposits, width: 130, render: (r) => money(r.tp.total_deposits, r.tp.currency, language) },
    { key: 'withdrawals', label: fr ? 'Retraits' : 'Withdrawals', type: 'number', align: 'end', value: (r) => r.tp.total_withdrawals, width: 130, render: (r) => money(r.tp.total_withdrawals, r.tp.currency, language) },
    { key: 'net', label: fr ? 'Net' : 'Net', type: 'number', align: 'end', value: (r) => r.tp.net_deposits, width: 130, render: (r) => money(r.tp.net_deposits, r.tp.currency, language) },
    { key: 'pending', label: fr ? 'Retraits en attente' : 'Pending withdrawals', type: 'number', align: 'end', value: (r) => r.tp.pending_withdrawals, width: 150, render: (r) => (r.tp.pending_withdrawals ? <span className="font-semibold text-warning-700">{money(r.tp.pending_withdrawals, r.tp.currency, language)}</span> : '—') },
    { key: 'balance', label: fr ? 'Solde (comptes réels)' : 'Balance (live accounts)', type: 'number', align: 'end', value: (r) => r.balance, width: 160, render: (r) => money(r.balance, r.accCurrency, language) },
    { key: 'equity', label: fr ? 'Équité' : 'Equity', type: 'number', align: 'end', value: (r) => r.equity, width: 130, render: (r) => money(r.equity, r.accCurrency, language) },
    { key: 'accounts', label: fr ? 'Comptes' : 'Accounts', type: 'number', align: 'end', value: (r) => r.accounts.length, width: 100 },
    { key: 'platforms', label: fr ? 'Plateformes' : 'Platforms', value: (r) => [...new Set(r.accounts.map((a) => platformName(a.platform)))].join(', ') || null, width: 150, defaultHidden: true },
    { key: 'last_deposit', label: fr ? 'Dernier dépôt' : 'Last deposit', type: 'date', value: (r) => r.tp.last_deposit_at, width: 130, render: (r) => ago(r.tp.last_deposit_at, fr) },
    { key: 'last_trade', label: fr ? 'Dernier trade' : 'Last trade', type: 'date', value: (r) => r.tp.last_trade_at, width: 130, render: (r) => ago(r.tp.last_trade_at, fr) },
    { key: 'campaign', label: fr ? 'Campagne' : 'Campaign', value: (r) => r.tp.campaign, width: 140, defaultHidden: true },
    { key: 'affiliate', label: fr ? 'Affilié' : 'Affiliate', value: (r) => r.tp.affiliate, width: 140, defaultHidden: true },
    { key: 'risk', label: fr ? 'Risque' : 'Risk', value: (r) => r.tp.risk_level, width: 100, defaultHidden: true },
    { key: 'created', label: fr ? 'Inscrit le' : 'Registered', type: 'date', value: (r) => r.tp.created_at, width: 120, defaultHidden: true, render: (r) => new Date(r.tp.created_at).toLocaleDateString(language) },
  ], [fr, language, pName]);

  // retention segments: informative only, no pressure on the client
  const presets = useMemo<GridPreset[]>(() => {
    const t = (fn: (r: Trader) => boolean) => (row: unknown) => fn(row as Trader);
    const old = (iso: string | null, d: number) => !iso || Date.parse(iso) < Date.now() - d * DAY;
    return [
      { id: 'online', label: fr ? 'En ligne' : 'Online', test: t((r) => r.tp.online_status === 'online') },
      { id: 'noftd', label: fr ? 'Inscrits sans FTD' : 'Registered, no FTD', test: t((r) => !r.tp.ftd_at) },
      { id: 'ftd30', label: fr ? 'FTD des 30 derniers jours' : 'FTD in last 30 days', test: t((r) => Boolean(r.tp.ftd_at) && !old(r.tp.ftd_at, 30)) },
      { id: 'one', label: fr ? 'Un seul dépôt' : 'Single deposit', test: t((r) => r.tp.deposits_count === 1) },
      { id: 'inactive', label: fr ? 'Sans trade depuis 30 j' : 'No trade for 30 d', test: t((r) => Boolean(r.tp.ftd_at) && old(r.tp.last_trade_at, 30)) },
      { id: 'dormant', label: fr ? 'Sans dépôt depuis 90 j' : 'No deposit for 90 d', test: t((r) => Boolean(r.tp.ftd_at) && old(r.tp.last_deposit_at, 90)) },
      { id: 'pending', label: fr ? 'Retrait en attente' : 'Pending withdrawal', test: t((r) => Number(r.tp.pending_withdrawals) > 0) },
      { id: 'kyc', label: fr ? 'KYC à examiner' : 'KYC to review', test: t((r) => r.tp.kyc_status === 'pending') },
      { id: 'mine', label: fr ? 'Mes traders' : 'My traders', test: t((r) => r.tp.sales_agent_id === profile?.id || r.tp.retention_agent_id === profile?.id) },
    ];
  }, [fr, profile?.id]);

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-6">
        <PageHeader title={fr ? 'Traders' : 'Traders'}
          subtitle={fr ? 'Chaque trader est un contact avec ses comptes, ses dépôts et ses retraits synchronisés depuis vos plateformes. Les segments sont informatifs : à vous de décider de l’action, sans pression sur le client.' : 'Each trader is a contact with accounts, deposits and withdrawals synced from your platforms. Segments are informative: you decide the action, with no pressure on the client.'}
          actions={<button className="btn-primary btn-sm" onClick={() => setAdding(true)}><Plus size={14} /> {fr ? 'Ajouter des traders' : 'Add traders'}</button>} />
        <DataGrid tableKey="traders" columns={columns} rows={traders} loading={loading} presets={presets} exportName="traders" canExport={canExport}
          selection={canAssign ? { selected: picked, onChange: setPicked } : undefined}
          onRowClick={(r) => navigate(`/app/traders/${r.id}`)}
          empty={fr ? 'Aucun trader pour l’instant. Connectez une plateforme (les comptes arrivent seuls) ou ajoutez des contacts existants.' : 'No traders yet. Connect a platform (accounts come in on their own) or add existing contacts.'} />
        {canAssign && <BulkAssignBar table="traders_sales" tableChoice ids={Array.from(picked)} onClear={() => setPicked(new Set())} onDone={() => reload()} />}
        <AddTradersModal open={adding} onClose={() => setAdding(false)} existing={new Set(traders.map((t) => t.id))} onDone={() => { setAdding(false); reload(); }} />
      </div>
    </BrokerageGate>
  );
}

function AddTradersModal({ open, onClose, existing, onDone }: { open: boolean; onClose: () => void; existing: Set<string>; onDone: () => void }) {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const [q, setQ] = useState('');
  const [list, setList] = useState<Row[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      let query = supabase.from('contacts_v').select('id,first_name,last_name,email').is('deleted_at', null).order('created_at', { ascending: false }).limit(50);
      if (q.trim()) query = query.or(`first_name.ilike.%${q.trim()}%,last_name.ilike.%${q.trim()}%,email.ilike.%${q.trim()}%`);
      const { data } = await query;
      setList(((data || []) as Row[]).filter((c) => !existing.has(String(c.id))));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, existing]);
  async function add() {
    setBusy(true); setErr(null);
    const { error } = await supabase.from('trader_profiles').insert([...picked].map((id) => ({ contact_id: id, org_id: profile?.org_id, lifecycle_status: 'registered' })));
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setPicked(new Set()); onDone();
  }
  return (
    <Modal open={open} onClose={onClose} title={fr ? 'Ajouter des traders' : 'Add traders'} description={fr ? 'Transforme des contacts existants en traders. Les comptes synchronisés depuis une plateforme créent aussi les traders tout seuls.' : 'Turns existing contacts into traders. Accounts synced from a platform also create traders on their own.'}>
      <input className="input" placeholder={fr ? 'Nom ou e-mail…' : 'Name or e-mail…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label={fr ? 'Rechercher un contact' : 'Search a contact'} />
      <ul className="mt-3 max-h-72 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-100">
        {list.length === 0 && <li className="p-4 text-sm text-ink-500">{fr ? 'Aucun contact trouvé.' : 'No contact found.'}</li>}
        {list.map((c) => (
          <li key={String(c.id)}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-ink-50">
            <input type="checkbox" checked={picked.has(String(c.id))} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(String(c.id)); else n.delete(String(c.id)); return n; })} />
            <span className="font-medium">{`${c.first_name || ''} ${c.last_name || ''}`.trim() || '—'}</span><span className="text-ink-500">{String(c.email || '')}</span>
          </label></li>
        ))}
      </ul>
      {err && <p className="mt-2 text-sm text-error-600">{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
        <button className="btn-primary btn-sm" disabled={!picked.size || busy} onClick={add}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? `Ajouter ${picked.size || ''}` : `Add ${picked.size || ''}`}</button>
      </div>
    </Modal>
  );
}

/* ═════════════════════ Trader profile ═════════════════════ */

const TABS = [
  ['overview', 'Vue d’ensemble', 'Overview'], ['personal', 'Informations', 'Personal info'], ['accounts', 'Comptes de trading', 'Trading accounts'],
  ['open', 'Positions ouvertes', 'Open positions'], ['history', 'Historique des trades', 'Trade history'], ['deposits', 'Dépôts', 'Deposits'],
  ['withdrawals', 'Retraits', 'Withdrawals'], ['transactions', 'Transactions', 'Transactions'], ['financial', 'Vue financière', 'Financial overview'],
  ['kyc', 'KYC & documents', 'KYC & documents'], ['calls', 'Appels', 'Calls'], ['whatsapp', 'WhatsApp', 'WhatsApp'], ['emails', 'E-mails', 'Emails'],
  ['notes', 'Notes', 'Notes'], ['tasks', 'Tâches', 'Tasks'], ['timeline', 'Chronologie', 'Activity timeline'], ['agents', 'Agents assignés', 'Assigned agents'],
  ['audit', 'Historique d’audit', 'Audit history'],
] as const;
type TabId = typeof TABS[number][0];

export function TraderProfilePage() {
  const { id } = useParams();
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const people = useTeamPeople();
  const [tab, setTab] = useState<TabId>('overview');
  const [c, setC] = useState<Row | null>(null);
  const [tp, setTp] = useState<TraderProfile | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [tx, setTx] = useState<Tx[]>([]);
  const [positions, setPositions] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    const [cr, tpr, ar, txr, pr] = await Promise.all([
      supabase.from('contacts_v').select('*').eq('id', id).maybeSingle(),
      supabase.from('trader_profiles').select('*').eq('contact_id', id).maybeSingle(),
      supabase.from('trading_accounts').select('*').eq('contact_id', id).order('created_at'),
      supabase.from('trading_transactions').select('*').eq('contact_id', id).order('created_at', { ascending: false }).limit(2000),
      supabase.from('trading_positions').select('*').eq('contact_id', id).order('opened_at', { ascending: false }).limit(2000),
    ]);
    if (!cr.data) { setMissing(true); setLoading(false); return; }
    setC(cr.data as Row); setTp((tpr.data as TraderProfile) || null); setAccounts((ar.data || []) as Account[]);
    setTx((txr.data || []) as Tx[]); setPositions((pr.data || []) as Row[]); setLoading(false);
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function makeTrader() {
    const { error } = await supabase.from('trader_profiles').insert({ contact_id: id, org_id: profile?.org_id, lifecycle_status: 'registered' });
    if (error) alert(error.message); else load();
  }

  if (loading) return <Loading />;
  if (missing || !c || !id) return <EmptyState icon={<Users size={22} />} title={fr ? 'Trader introuvable' : 'Trader not found'} description={fr ? 'Il a peut-être été supprimé, ou il n’est pas dans votre portefeuille.' : 'It may have been deleted, or it is not in your portfolio.'} action={<Link to="/app/traders" className="btn-secondary btn-sm">{fr ? 'Retour aux traders' : 'Back to traders'}</Link>} />;

  const name = `${c.first_name || ''} ${c.last_name || ''}`.trim() || '—';
  const live = accounts.filter((a) => a.account_type === 'live');
  const cur = live[0]?.currency || tp?.currency || null;
  const sameCur = live.filter((a) => a.currency === cur);
  const sum = (k: 'balance' | 'equity' | 'floating_pnl') => (sameCur.some((a) => a[k] !== null) ? sameCur.reduce((n, a) => n + Number(a[k] || 0), 0) : null);
  const deposits = tx.filter((t) => t.kind === 'deposit');
  const withdrawals = tx.filter((t) => t.kind === 'withdrawal');
  const open = positions.filter((p) => p.status === 'open');
  const closed = positions.filter((p) => p.status === 'closed');

  return (
    <BrokerageGate>
      <div className="animate-fade-in space-y-5">
        <Link to="/app/traders" className="inline-flex items-center gap-1 text-sm font-semibold text-ink-500 hover:text-ink-800"><ChevronLeft size={15} /> {fr ? 'Traders' : 'Traders'}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-12 w-12 flex-none items-center justify-center rounded-full bg-navy-900 text-lg font-bold text-white">{(name[0] || '?').toUpperCase()}</span>
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold text-ink-900">{name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {tp ? <><LifecycleBadge s={tp.lifecycle_status} fr={fr} /><KycBadge s={tp.kyc_status} fr={fr} /><Presence s={tp.online_status} at={tp.last_seen_at} fr={fr} /></> : <Badge variant="neutral">{fr ? 'Contact sans fiche trader' : 'Contact without trader profile'}</Badge>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <DialButton contactId={id} hasPhone={Boolean(c.phone)} />
            <LogCallButton contactId={id} />
            <QuickEmailButton to={c.email as string} name={name} target={{ fk: 'contact_id', id }} />
            <QuickCallButton phone={c.phone as string} name={name} record={{ table: 'contacts', id }} />
            <QuickMessageButton phone={c.phone as string} name={name} record={{ table: 'contacts', id }} />
            <Link to={`/app/contacts/${id}`} className="btn-secondary btn-sm"><ExternalLink size={14} /> {fr ? 'Fiche contact' : 'Contact record'}</Link>
            {!tp && <button className="btn-primary btn-sm" onClick={makeTrader}><Plus size={14} /> {fr ? 'Créer la fiche trader' : 'Create trader profile'}</button>}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Mini label={fr ? 'Solde' : 'Balance'} value={money(sum('balance'), cur, language)} />
          <Mini label={fr ? 'Équité' : 'Equity'} value={money(sum('equity'), cur, language)} />
          <Mini label={fr ? 'P/L flottant' : 'Floating P/L'} value={money(sum('floating_pnl'), cur, language)} />
          <Mini label={fr ? 'Dépôts' : 'Deposits'} value={money(tp?.total_deposits ?? null, tp?.currency, language)} hint={`${tp?.deposits_count ?? 0}×`} />
          <Mini label={fr ? 'Retraits' : 'Withdrawals'} value={money(tp?.total_withdrawals ?? null, tp?.currency, language)} hint={tp?.pending_withdrawals ? `${fr ? 'en attente' : 'pending'} ${money(tp.pending_withdrawals, tp.currency, language)}` : undefined} />
          <Mini label="FTD" value={tp?.ftd_at ? money(tp.ftd_amount, tp.currency, language) : '—'} hint={tp?.ftd_at ? new Date(tp.ftd_at).toLocaleDateString(language) : (fr ? 'pas encore' : 'not yet')} />
        </div>

        <div className="-mx-1 overflow-x-auto"><div role="tablist" className="flex min-w-max gap-1 border-b border-ink-100 px-1">
          {TABS.map(([k, f, e]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold ${tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-ink-500 hover:text-ink-800'}`}>
              {fr ? f : e}
              {k === 'accounts' && accounts.length ? <span className="ms-1 text-xs text-ink-400">{accounts.length}</span> : null}
              {k === 'open' && open.length ? <span className="ms-1 text-xs text-ink-400">{open.length}</span> : null}
            </button>
          ))}
        </div></div>

        <div role="tabpanel">
          {tab === 'overview' && (
            <div className="grid gap-5 lg:grid-cols-3">
              <div className="space-y-5 lg:col-span-2">
                <TxTable rows={tx.slice(0, 10)} title={fr ? 'Dernières opérations' : 'Latest transactions'} />
                <AccountsTable accounts={accounts} contactId={id} onChanged={load} />
              </div>
              <div className="space-y-5">{(c.external_source === 'fintex' || accounts.some((a) => a.platform === 'fintex')) && <FintexActions contactId={id} />}<CustomerLiveCard contactId={id} /><TasksCard relatedType="contact" id={id} /></div>
            </div>
          )}
          {tab === 'personal' && (
            <section className="card p-5">
              <dl className="grid gap-4 sm:grid-cols-2">
                {[
                  [fr ? 'Prénom' : 'First name', c.first_name], [fr ? 'Nom' : 'Last name', c.last_name], ['E-mail', c.email], [fr ? 'Téléphone' : 'Phone', c.phone],
                  ['WhatsApp', c.whatsapp], [fr ? 'Pays' : 'Country', c.country ? getCountryName(String(c.country), language) : null], [fr ? 'Ville' : 'City', c.city],
                  [fr ? 'Langue' : 'Language', c.language], [fr ? 'Source' : 'Source', c.lead_source], [fr ? 'Créé le' : 'Created', new Date(String(c.created_at)).toLocaleString(language)],
                ].map(([l, v]) => <div key={String(l)}><dt className="text-xs font-semibold text-ink-500">{String(l)}</dt><dd className="mt-0.5 text-sm text-ink-900">{v ? String(v) : '—'}</dd></div>)}
              </dl>
              <Link to={`/app/contacts/${id}`} className="btn-secondary btn-sm mt-5">{fr ? 'Modifier sur la fiche contact' : 'Edit on the contact record'}</Link>
            </section>
          )}
          {tab === 'accounts' && <AccountsTable accounts={accounts} contactId={id} onChanged={load} />}
          {tab === 'open' && <PositionsTable rows={open} open />}
          {tab === 'history' && <PositionsTable rows={closed} />}
          {tab === 'deposits' && <TxTable rows={deposits} title={fr ? 'Dépôts' : 'Deposits'} />}
          {tab === 'withdrawals' && <TxTable rows={withdrawals} title={fr ? 'Retraits' : 'Withdrawals'} />}
          {tab === 'transactions' && <TxTable rows={tx} title={fr ? 'Toutes les opérations' : 'All transactions'} />}
          {tab === 'financial' && <FinancialTab tx={tx} positions={closed} currency={tp?.currency || cur} />}
          {tab === 'kyc' && <KycTab contactId={id} tp={tp} onChanged={load} />}
          {tab === 'calls' && <ActivityList contactId={id} types={['call']} empty={fr ? 'Aucun appel enregistré. Les appels passés depuis Atlas ou remontés par votre dialer apparaissent ici, avec leur enregistrement quand il existe.' : 'No call logged. Calls made from Atlas or reported by your dialer appear here, with their recording when there is one.'} action={<QuickCallButton phone={c.phone as string} name={name} record={{ table: 'contacts', id }} />} />}
          {tab === 'whatsapp' && <ActivityList contactId={id} types={['whatsapp']} empty={fr ? 'Aucun message WhatsApp avec ce trader.' : 'No WhatsApp message with this trader.'} action={<div className="flex gap-1"><OpenWhatsApp contactId={id} /><QuickMessageButton phone={c.phone as string} name={name} record={{ table: 'contacts', id }} /></div>} />}
          {tab === 'emails' && <ActivityList contactId={id} types={['email']} empty={fr ? 'Aucun e-mail.' : 'No e-mail.'} action={<QuickEmailButton to={c.email as string} name={name} target={{ fk: 'contact_id', id }} />} />}
          {tab === 'notes' && <Timeline fk="contact_id" id={id} />}
          {tab === 'tasks' && <TasksCard relatedType="contact" id={id} />}
          {tab === 'timeline' && <div className="grid gap-5 lg:grid-cols-2"><CustomerLiveCard contactId={id} /><Timeline fk="contact_id" id={id} /></div>}
          {tab === 'agents' && <AgentsTab tp={tp} people={people} onChanged={load} />}
          {tab === 'audit' && <AuditTab contactId={id} accountIds={accounts.map((a) => a.id)} />}
        </div>
      </div>
    </BrokerageGate>
  );
}

/** Agent actions sent to Fintex through its REST API (the API key's role decides what is allowed). */
function FintexActions({ contactId }: { contactId: string }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [kind, setKind] = useState<'note' | 'message' | 'task' | 'call'>('note');
  const [f, setF] = useState({ text: '', channel: 'whatsapp', subject: '', title: '', due_at: '', priority: 'normal', outcome: 'answered', duration: '', summary: '' });
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; msg: string } | null>(null);
  async function send() {
    setBusy(true); setRes(null);
    const input = kind === 'note' ? { text: f.text }
      : kind === 'message' ? { channel: f.channel, subject: f.subject || undefined, body: f.text }
      : kind === 'task' ? { title: f.title, description: f.text || undefined, due_at: f.due_at ? new Date(f.due_at).toISOString() : undefined, priority: f.priority }
      : { outcome: f.outcome, duration_seconds: Number(f.duration || 0), summary: f.summary || undefined, direction: 'outbound' };
    const r = await callFunction('trading-connector', { action: 'fintex_action', kind, contact_id: contactId, input, idempotency_key: `${contactId}-${kind}-${Date.now()}` });
    setBusy(false);
    setRes({ ok: r.ok, msg: r.msg || (r.ok ? 'OK' : 'Erreur') });
    if (r.ok) { setF((x) => ({ ...x, text: '', subject: '', title: '', summary: '', duration: '' })); window.dispatchEvent(new Event('atlas:activity-logged')); }
  }
  const valid = kind === 'note' || kind === 'message' ? f.text.trim().length > 0 : kind === 'task' ? f.title.trim().length > 0 : true;
  const tabs: [typeof kind, string][] = [['note', fr ? 'Note' : 'Note'], ['message', fr ? 'Message' : 'Message'], ['task', fr ? 'Tâche' : 'Task'], ['call', fr ? 'Appel' : 'Call']];
  return (
    <section className="card p-4">
      <h2 className="card-title">{fr ? 'Agir dans Fintex' : 'Act in Fintex'}</h2>
      <p className="mt-0.5 text-xs text-ink-500">{fr ? 'Enregistré dans Fintex à votre nom, et dans la chronologie Atlas.' : 'Saved in Fintex under your name, and on the Atlas timeline.'}</p>
      <div className="mt-3 flex gap-1 rounded-lg bg-ink-50 p-1" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={`flex-1 rounded-md px-2 py-1 text-xs font-semibold ${kind === k ? 'bg-white text-ink-900 shadow-card' : 'text-ink-500'}`}>{l}</button>)}
      </div>
      <div className="mt-3 space-y-2">
        {kind === 'message' && (
          <div className="grid grid-cols-2 gap-2">
            <select className="input text-sm" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} aria-label={fr ? 'Canal' : 'Channel'}><option value="whatsapp">WhatsApp</option><option value="email">E-mail</option><option value="in_app">{fr ? 'Notification' : 'In-app'}</option></select>
            {f.channel === 'email' && <input className="input text-sm" placeholder={fr ? 'Objet' : 'Subject'} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />}
          </div>
        )}
        {kind === 'task' && (
          <>
            <input className="input text-sm" placeholder={fr ? 'Titre de la tâche' : 'Task title'} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={200} />
            <div className="grid grid-cols-2 gap-2">
              <input type="datetime-local" className="input text-sm" value={f.due_at} onChange={(e) => setF({ ...f, due_at: e.target.value })} aria-label={fr ? 'Échéance' : 'Due'} />
              <select className="input text-sm" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} aria-label={fr ? 'Priorité' : 'Priority'}><option value="low">{fr ? 'Basse' : 'Low'}</option><option value="normal">Normal</option><option value="high">{fr ? 'Haute' : 'High'}</option></select>
            </div>
          </>
        )}
        {kind === 'call' ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <select className="input text-sm" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} aria-label={fr ? 'Résultat' : 'Outcome'}>
                {[['answered', fr ? 'Répondu' : 'Answered'], ['no_answer', fr ? 'Pas de réponse' : 'No answer'], ['busy', fr ? 'Occupé' : 'Busy'], ['voicemail', fr ? 'Messagerie' : 'Voicemail'], ['failed', fr ? 'Échec' : 'Failed']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <input className="input text-sm" inputMode="numeric" placeholder={fr ? 'Durée (s)' : 'Duration (s)'} value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value.replace(/\D/g, '') })} />
            </div>
            <textarea className="input min-h-[70px] text-sm" placeholder={fr ? 'Résumé de l’appel' : 'Call summary'} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} maxLength={2000} />
          </>
        ) : (
          <textarea className="input min-h-[80px] text-sm" placeholder={kind === 'task' ? (fr ? 'Description (facultatif)' : 'Description (optional)') : kind === 'message' ? (fr ? 'Votre message au trader' : 'Your message to the trader') : (fr ? 'Votre note' : 'Your note')} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} maxLength={4000} />
        )}
        <button className="btn-primary btn-sm w-full justify-center" disabled={busy || !valid} onClick={send}>{busy && <Loader2 size={14} className="animate-spin" />}{kind === 'message' ? (fr ? 'Envoyer via Fintex' : 'Send through Fintex') : (fr ? 'Enregistrer dans Fintex' : 'Save in Fintex')}</button>
        {res && <p className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${res.ok ? 'bg-success-50 text-success-700' : 'bg-error-50 text-error-700'}`}>{res.ok ? <CheckCircle2 size={14} className="mt-0.5 flex-none" /> : <AlertCircle size={14} className="mt-0.5 flex-none" />}{res.msg}</p>}
      </div>
    </section>
  );
}

/** Opens (or creates) the trader's conversation in the WhatsApp inbox, on one of the org's numbers. */
function OpenWhatsApp({ contactId }: { contactId: string }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const navigate = useNavigate();
  const [nums, setNums] = useState<{ id: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { supabase.from('whatsapp_numbers').select('id,label').eq('status', 'connected').then(({ data }) => setNums((data || []) as typeof nums)); }, []);
  if (!nums.length) return null;
  async function open(numberId: string) {
    setBusy(true); setErr(null);
    const { data: ex } = await supabase.from('wa_conversations').select('id').eq('contact_id', contactId).eq('number_id', numberId).maybeSingle();
    if (ex) { navigate(`/app/whatsapp?c=${ex.id}`); return; }
    const r = await callFunction<{ conversation_id: string }>('telephony-connector', { action: 'wa_start', contact_id: contactId, number_id: numberId });
    setBusy(false);
    if (r.ok && r.conversation_id) navigate(`/app/whatsapp?c=${r.conversation_id}`); else setErr(r.msg || 'Erreur');
  }
  return (
    <span className="relative">
      <button className="btn-secondary btn-sm" disabled={busy} onClick={() => open(nums[0].id)}>{busy ? <Loader2 size={13} className="animate-spin" /> : null}{fr ? 'Ouvrir dans la boîte WhatsApp' : 'Open in WhatsApp inbox'}</button>
      {err && <span className="absolute end-0 top-full z-20 mt-1 w-64 rounded-lg bg-error-50 px-3 py-2 text-xs text-error-700 shadow-pop">{err}</span>}
    </span>
  );
}

function Mini({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="card p-3"><p className="text-xs font-semibold text-ink-500">{label}</p><p className="mt-0.5 truncate text-base font-bold text-ink-900 tabular">{value}</p>{hint && <p className="truncate text-[11px] text-ink-400">{hint}</p>}</div>;
}

function TxTable({ rows, title }: { rows: Tx[]; title: string }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  return (
    <section className="card overflow-hidden">
      <div className="card-header"><h2 className="card-title">{title}</h2>
        {rows.length > 0 && <button className="btn-icon h-8 w-8" aria-label="CSV" title={fr ? 'Exporter' : 'Export'} onClick={() => downloadCsv('transactions.csv', ['date', 'type', 'status', 'amount', 'currency', 'platform', 'login', 'ftd'], rows.map((t) => [t.processed_at || t.requested_at || t.created_at, t.kind, t.status, t.amount, t.currency, t.platform, t.login, t.is_ftd ? 'yes' : '']))}><Download size={14} /></button>}
      </div>
      {rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucune opération synchronisée.' : 'No synced transaction.'}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="bg-ink-50/60"><th className="th text-start">{fr ? 'Date' : 'Date'}</th><th className="th text-start">{fr ? 'Type' : 'Type'}</th><th className="th text-start">{fr ? 'Statut' : 'Status'}</th><th className="th text-end">{fr ? 'Montant' : 'Amount'}</th><th className="th text-start">{fr ? 'Compte' : 'Account'}</th></tr></thead>
          <tbody>{rows.map((t) => {
            const s = TX_STATUS[t.status];
            return (
              <tr key={t.id} className="border-t border-ink-50">
                <td className="px-3 py-2 text-ink-600">{new Date(t.processed_at || t.requested_at || t.created_at).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td className="px-3 py-2">{tr(TX_KIND[t.kind] || { fr: t.kind, en: t.kind }, fr)}{t.is_ftd && <span className="ms-2"><Badge variant="success">FTD</Badge></span>}</td>
                <td className="px-3 py-2"><Badge variant={s?.variant || 'neutral'}>{s ? tr(s, fr) : t.status}</Badge></td>
                <td className={`px-3 py-2 text-end font-semibold tabular ${t.kind === 'withdrawal' ? 'text-warning-700' : 'text-ink-900'}`}>{t.kind === 'withdrawal' ? '−' : ''}{money(t.amount, t.currency, language)}</td>
                <td className="px-3 py-2 text-ink-500">{platformName(t.platform)} {t.login ? `#${t.login}` : ''}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </section>
  );
}

function PositionsTable({ rows, open }: { rows: Row[]; open?: boolean }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const n = (v: unknown, d = 5) => (v === null || v === undefined ? '—' : Number(v).toLocaleString(language, { maximumFractionDigits: d }));
  return (
    <section className="card overflow-hidden">
      <div className="card-header"><h2 className="card-title">{open ? (fr ? 'Positions ouvertes' : 'Open positions') : (fr ? 'Historique des trades' : 'Trade history')}</h2></div>
      {rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{open ? (fr ? 'Aucune position ouverte d’après la dernière synchronisation.' : 'No open position as of the last sync.') : (fr ? 'Aucun trade clôturé synchronisé.' : 'No closed trade synced.')}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="bg-ink-50/60">
            <th className="th text-start">{fr ? 'Symbole' : 'Symbol'}</th><th className="th text-start">{fr ? 'Sens' : 'Side'}</th><th className="th text-end">{fr ? 'Volume (lots)' : 'Volume (lots)'}</th>
            <th className="th text-end">{fr ? 'Ouverture' : 'Open'}</th>{!open && <th className="th text-end">{fr ? 'Clôture' : 'Close'}</th>}
            <th className="th text-end">SL / TP</th><th className="th text-end">{fr ? 'Résultat client' : 'Client P/L'}</th><th className="th text-start">{fr ? 'Date' : 'Date'}</th>
          </tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={String(p.id)} className="border-t border-ink-50">
              <td className="px-3 py-2 font-semibold">{String(p.symbol || '—')}</td>
              <td className="px-3 py-2">{p.side === 'sell' ? <Badge variant="error">{fr ? 'Vente' : 'Sell'}</Badge> : p.side === 'buy' ? <Badge variant="success">{fr ? 'Achat' : 'Buy'}</Badge> : '—'}</td>
              <td className="px-3 py-2 text-end tabular">{n(p.volume, 2)}</td>
              <td className="px-3 py-2 text-end tabular">{n(p.open_price)}</td>
              {!open && <td className="px-3 py-2 text-end tabular">{n(p.close_price)}</td>}
              <td className="px-3 py-2 text-end tabular text-ink-500">{n(p.stop_loss)} / {n(p.take_profit)}</td>
              <td className={`px-3 py-2 text-end font-semibold tabular ${Number(p.profit) < 0 ? 'text-error-600' : 'text-success-700'}`}>{n(p.profit, 2)}</td>
              <td className="px-3 py-2 text-ink-500">{new Date(String(p.closed_at || p.opened_at || p.created_at)).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
}

function AccountsTable({ accounts, contactId, onChanged }: { accounts: Account[]; contactId: string; onChanged: () => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [creating, setCreating] = useState(false);
  return (
    <section className="card overflow-hidden">
      <div className="card-header">
        <h2 className="card-title">{fr ? 'Comptes de trading' : 'Trading accounts'}</h2>
        <button className="btn-primary btn-sm" onClick={() => setCreating(true)}><Plus size={14} /> {fr ? 'Ouvrir un compte' : 'Create trading account'}</button>
      </div>
      {accounts.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucun compte relié à ce trader.' : 'No account linked to this trader.'}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="bg-ink-50/60">
            <th className="th text-start">{fr ? 'Compte' : 'Account'}</th><th className="th text-start">{fr ? 'Type' : 'Type'}</th><th className="th text-end">{fr ? 'Solde' : 'Balance'}</th>
            <th className="th text-end">{fr ? 'Équité' : 'Equity'}</th><th className="th text-end">{fr ? 'Marge libre' : 'Free margin'}</th><th className="th text-end">{fr ? 'Niveau de marge' : 'Margin level'}</th>
            <th className="th text-end">{fr ? 'Levier' : 'Leverage'}</th><th className="th text-start">{fr ? 'Groupe' : 'Group'}</th><th className="th text-start">{fr ? 'Synchro' : 'Sync'}</th>
          </tr></thead>
          <tbody>{accounts.map((a) => (
            <tr key={a.id} className="border-t border-ink-50">
              <td className="px-3 py-2"><span className="font-semibold">{platformName(a.platform)}</span> <span className="tabular text-ink-500">#{a.login}</span></td>
              <td className="px-3 py-2"><Badge variant={a.account_type === 'live' ? 'primary' : 'neutral'}>{a.account_type === 'live' ? (fr ? 'Réel' : 'Live') : 'Demo'}</Badge> {a.status !== 'active' && <Badge variant="warning">{a.status}</Badge>}</td>
              <td className="px-3 py-2 text-end tabular">{money(a.balance, a.currency, language)}</td>
              <td className="px-3 py-2 text-end tabular">{money(a.equity, a.currency, language)}</td>
              <td className="px-3 py-2 text-end tabular">{money(a.free_margin, a.currency, language)}</td>
              <td className={`px-3 py-2 text-end tabular ${a.margin_level !== null && a.margin_level > 0 && a.margin_level < 150 ? 'font-semibold text-error-600' : ''}`}>{a.margin_level ? `${Number(a.margin_level).toFixed(0)} %` : '—'}</td>
              <td className="px-3 py-2 text-end tabular">{a.leverage ? `1:${a.leverage}` : '—'}</td>
              <td className="px-3 py-2 text-ink-500">{a.group_name || '—'}</td>
              <td className="px-3 py-2 text-xs text-ink-500">{ago(a.last_synced_at, fr)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <CreateAccountModal open={creating} onClose={() => setCreating(false)} contactId={contactId} onDone={() => { setCreating(false); onChanged(); }} />
    </section>
  );
}

function CreateAccountModal({ open, onClose, contactId, onDone }: { open: boolean; onClose: () => void; contactId: string; onDone: () => void }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [conns, setConns] = useState<Row[]>([]);
  const [connId, setConnId] = useState('');
  const [offer, setOffer] = useState('');
  const [group, setGroup] = useState('');
  const [leverage, setLeverage] = useState('');
  const [currency, setCurrency] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; msg: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    setRes(null);
    callFunction<{ connections: Row[]; capabilities: Record<string, { createAccount: boolean }> }>('trading-connector', { action: 'list' }).then((r) => {
      if (!r.ok) { setRes({ ok: false, msg: r.msg || (fr ? 'Connexions illisibles.' : 'Could not read connections.') }); return; }
      const usable = (r.connections || []).filter((c) => c.status === 'connected' && r.capabilities?.[String(c.platform)]?.createAccount);
      setConns(usable); setConnId(String(usable[0]?.id || ''));
    });
  }, [open, fr]);
  const conn = conns.find((c) => c.id === connId);
  const offers = ((conn?.config as Row)?.offers as Row[] | undefined) || [];
  async function create() {
    setBusy(true); setRes(null);
    const fintex = conn?.platform === 'fintex';
    const r = await callFunction('trading-connector', { action: 'create_account', id: connId, contact_id: contactId, offer: offer || undefined, group: fintex ? undefined : group || undefined, account_type: fintex && group === 'demo' ? 'demo' : 'live', leverage: leverage || undefined, currency: currency || undefined });
    setBusy(false);
    setRes({ ok: r.ok, msg: r.msg || (r.ok ? 'OK' : 'Erreur') });
    if (r.ok) setTimeout(onDone, 1800);
  }
  return (
    <Modal open={open} onClose={onClose} title={fr ? 'Ouvrir un compte de trading' : 'Create a trading account'} description={fr ? 'Le compte n’est affiché comme créé qu’après confirmation de la plateforme. Aucun mot de passe n’est stocké ni affiché : le trader le définit par la plateforme.' : 'The account is shown as created only once the platform confirms it. No password is stored or shown: the trader sets it through the platform.'}>
      {conns.length === 0 ? (
        <p className="rounded-lg bg-ink-50 p-4 text-sm text-ink-600">{fr ? 'Aucune plateforme connectée ne permet l’ouverture de compte par API (MT5, cTrader et Match-Trader le permettent). ' : 'No connected platform allows account opening through its API (MT5, cTrader and Match-Trader do). '}<Link to="/app/trading-platforms" className="font-semibold text-primary-700 hover:underline">{fr ? 'Connecter une plateforme' : 'Connect a platform'}</Link></p>
      ) : (
        <div className="space-y-3">
          <label className="block text-sm font-medium text-ink-700">{fr ? 'Plateforme' : 'Platform'}
            <select className="input mt-1" value={connId} onChange={(e) => setConnId(e.target.value)}>{conns.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.label)} · {platformName(String(c.platform))}</option>)}</select>
          </label>
          {conn?.platform === 'fintex' ? (
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Type de compte' : 'Account type'}
              <select className="input mt-1" value={group || 'real'} onChange={(e) => setGroup(e.target.value)}><option value="real">{fr ? 'Réel' : 'Live'}</option><option value="demo">Demo</option></select>
            </label>
          ) : conn?.platform === 'matchtrader' ? (
            <label className="block text-sm font-medium text-ink-700">{fr ? 'Offre (groupe, devise, levier)' : 'Offer (group, currency, leverage)'}
              <select className="input mt-1" value={offer} onChange={(e) => setOffer(e.target.value)}>
                <option value="">{fr ? 'Choisir' : 'Pick one'}</option>
                {offers.map((o) => <option key={String(o.uuid)} value={String(o.uuid)}>{String(o.name || o.uuid)} {o.currency ? `· ${o.currency}` : ''} {o.demo ? '· demo' : ''}</option>)}
              </select>
              {!offers.length && <span className="mt-1 block text-xs text-ink-500">{fr ? 'Testez la connexion pour charger les offres.' : 'Test the connection to load the offers.'}</span>}
            </label>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-sm font-medium text-ink-700">{fr ? 'Groupe' : 'Group'}<input className="input mt-1" value={group} onChange={(e) => setGroup(e.target.value)} placeholder={String(((conn?.config as Row) || {}).default_group || '')} /></label>
              <label className="block text-sm font-medium text-ink-700">{fr ? 'Levier' : 'Leverage'}<input className="input mt-1" inputMode="numeric" value={leverage} onChange={(e) => setLeverage(e.target.value.replace(/\D/g, ''))} placeholder={String(((conn?.config as Row) || {}).default_leverage || '100')} /></label>
              {conn?.platform === 'ctrader' && <label className="block text-sm font-medium text-ink-700">{fr ? 'Devise' : 'Currency'}<input className="input mt-1" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} placeholder={String(((conn?.config as Row) || {}).default_currency || 'USD')} /></label>}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button className="btn-secondary btn-sm" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
            <button className="btn-primary btn-sm" disabled={busy || (conn?.platform === 'matchtrader' && !offer)} onClick={create}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Ouvrir le compte' : 'Create account'}</button>
          </div>
        </div>
      )}
      {res && <p className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${res.ok ? 'bg-success-50 text-success-700' : 'bg-error-50 text-error-700'}`}>{res.ok ? <CheckCircle2 size={15} className="mt-0.5 flex-none" /> : <AlertCircle size={15} className="mt-0.5 flex-none" />}{res.msg}</p>}
    </Modal>
  );
}

function FinancialTab({ tx, positions, currency }: { tx: Tx[]; positions: Row[]; currency: string | null }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const done = tx.filter((t) => (t.status === 'completed' || t.status === 'approved') && (!currency || t.currency === currency || !t.currency));
  const months = new Map<string, { dep: number; wd: number }>();
  for (const t of done) {
    const k = (t.processed_at || t.requested_at || t.created_at).slice(0, 7);
    const e = months.get(k) || { dep: 0, wd: 0 };
    if (t.kind === 'deposit') e.dep += Number(t.amount);
    if (t.kind === 'withdrawal') e.wd += Number(t.amount);
    months.set(k, e);
  }
  const rows = [...months.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  let cum = 0;
  const cumul = rows.map(([m, v]) => { cum += v.dep - v.wd; return { m, v: cum }; });
  const pnl = positions.reduce((n, p) => n + Number(p.profit || 0), 0);
  const wins = positions.filter((p) => Number(p.profit) > 0).length;
  const maxBar = Math.max(1, ...rows.map(([, v]) => Math.max(v.dep, v.wd)));
  const minC = Math.min(0, ...cumul.map((c) => c.v)); const maxC = Math.max(1, ...cumul.map((c) => c.v));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Mini label={fr ? 'Dépôts exécutés' : 'Completed deposits'} value={money(done.filter((t) => t.kind === 'deposit').reduce((n, t) => n + Number(t.amount), 0), currency, language)} />
        <Mini label={fr ? 'Retraits exécutés' : 'Completed withdrawals'} value={money(done.filter((t) => t.kind === 'withdrawal').reduce((n, t) => n + Number(t.amount), 0), currency, language)} />
        <Mini label={fr ? 'Résultat client (trades clôturés)' : 'Client P/L (closed trades)'} value={positions.length ? money(pnl, currency, language) : '—'} hint={positions.length ? `${wins}/${positions.length} ${fr ? 'gagnants' : 'winning'}` : undefined} />
        <Mini label={fr ? 'Crédits / bonus' : 'Credits / bonus'} value={money(done.filter((t) => t.kind === 'credit' || t.kind === 'bonus').reduce((n, t) => n + Number(t.amount), 0), currency, language)} />
      </div>
      <section className="card p-5">
        <h2 className="card-title mb-3">{fr ? 'Dépôts et retraits par mois' : 'Deposits and withdrawals per month'} {currency ? `(${currency})` : ''}</h2>
        {rows.length === 0 ? <p className="text-sm text-ink-500">{fr ? 'Pas encore d’opération exécutée.' : 'No completed transaction yet.'}</p> : (
          <div className="space-y-2">{rows.map(([m, v]) => (
            <div key={m} className="grid grid-cols-[70px_1fr] items-center gap-3 text-xs">
              <span className="tabular text-ink-500">{m}</span>
              <div className="space-y-1">
                <div className="flex items-center gap-2"><span className="h-2.5 rounded bg-success-500" style={{ width: `${(v.dep / maxBar) * 100}%` }} /><span className="tabular text-ink-600">{money(v.dep, currency, language)}</span></div>
                <div className="flex items-center gap-2"><span className="h-2.5 rounded bg-warning-500" style={{ width: `${(v.wd / maxBar) * 100}%` }} /><span className="tabular text-ink-600">{money(v.wd, currency, language)}</span></div>
              </div>
            </div>
          ))}</div>
        )}
      </section>
      {cumul.length > 1 && (
        <section className="card p-5">
          <h2 className="card-title mb-3">{fr ? 'Dépôts nets cumulés' : 'Cumulative net deposits'}</h2>
          <svg viewBox={`0 0 ${cumul.length - 1} 30`} preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={fr ? 'Courbe des dépôts nets cumulés' : 'Cumulative net deposits line'}>
            <polyline fill="none" strokeWidth={0.6} vectorEffect="non-scaling-stroke" className="stroke-primary-600" style={{ strokeWidth: 2 }}
              points={cumul.map((c, i) => `${i},${30 - ((c.v - minC) / (maxC - minC || 1)) * 28 - 1}`).join(' ')} />
          </svg>
          <p className="mt-1 text-xs text-ink-500">{fr ? 'Aujourd’hui' : 'Today'} : {money(cumul[cumul.length - 1].v, currency, language)}</p>
        </section>
      )}
      <p className="flex items-start gap-2 text-xs text-ink-500"><Info size={14} className="mt-0.5 flex-none" />{fr ? 'Le résultat client est le gain ou la perte du trader sur ses positions : ce n’est pas un revenu du courtier. Les montants d’une autre devise que celle du compte principal ne sont pas additionnés ici.' : 'Client P/L is the trader’s gain or loss on positions: it is not broker revenue. Amounts in a currency other than the main account’s are not added here.'}</p>
    </div>
  );
}

function ActivityList({ contactId, types, empty, action }: { contactId: string; types: string[]; empty: string; action?: ReactNode }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [rows, setRows] = useState<Row[]>([]);
  const [outcome, setOutcome] = useState<string | null>(null);
  const load = useCallback(() => {
    supabase.from('activities').select('id,type,title,description,metadata,created_at,completed_at,status').eq('contact_id', contactId).in('type', types).order('created_at', { ascending: false }).limit(200).then(({ data }) => setRows((data || []) as Row[]));
  }, [contactId, types]);
  useEffect(() => { load(); const h = () => load(); window.addEventListener('atlas:activity-logged', h); return () => window.removeEventListener('atlas:activity-logged', h); }, [load]);
  return (
    <section className="card">
      <div className="card-header"><h2 className="card-title">{tStatus(types[0], language)}</h2><div>{action}</div></div>
      {rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{empty}</p> : (
        <ul className="divide-y divide-ink-100">{rows.map((a) => {
          const meta = (a.metadata || {}) as Row;
          const rec = String(meta.recording_url || '');
          return (
            <li key={String(a.id)} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-ink-800">{String(a.title || '')}</p>
                {a.type === 'call' && (meta.disposition
                  ? <DispositionBadge value={meta.disposition} fr={fr} />
                  : <button className="text-xs font-semibold text-primary-700 hover:underline" onClick={() => setOutcome(String(a.id))}>{fr ? 'Noter le résultat' : 'Record result'}</button>)}
              </div>
              {a.description && a.description !== a.title && !String(a.description).startsWith('http') ? <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink-600">{String(a.description)}</p> : null}
              {rec && /^https:\/\//.test(rec) && <audio controls preload="none" src={rec} className="mt-2 h-9 w-full max-w-md" aria-label={fr ? 'Enregistrement' : 'Recording'} />}
              <p className="mt-0.5 text-xs text-ink-400">{new Date(String(a.created_at)).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}{meta.duration ? ` · ${Math.round(Number(meta.duration))} s` : ''}{meta.direction ? ` · ${String(meta.direction)}` : ''}</p>
            </li>
          );
        })}</ul>
      )}
      {outcome && <CallOutcomeModal activityId={outcome} onClose={() => setOutcome(null)} onSaved={load} />}
    </section>
  );
}

function AgentsTab({ tp, people, onChanged }: { tp: TraderProfile | null; people: Person[]; onChanged: () => void }) {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const [f, setF] = useState(() => ({ sales: tp?.sales_agent_id || '', retention: tp?.retention_agent_id || '', team: tp?.team_id || '', campaign: tp?.campaign || '', affiliate: tp?.affiliate || '', lifecycle: tp?.lifecycle_status || 'registered' }));
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { supabase.from('teams').select('id,name').order('name').then(({ data }) => setTeams((data || []) as typeof teams)); }, []);
  if (!tp) return <p className="text-sm text-ink-500">{fr ? 'Créez d’abord la fiche trader.' : 'Create the trader profile first.'}</p>;
  const canAssign = ['owner', 'admin', 'manager'].includes(profile?.role || '');
  async function save() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.from('trader_profiles').update({
      sales_agent_id: f.sales || null, retention_agent_id: f.retention || null, team_id: f.team || null,
      campaign: f.campaign.trim() || null, affiliate: f.affiliate.trim() || null, lifecycle_status: f.lifecycle,
    }).eq('contact_id', tp!.contact_id);
    setBusy(false);
    setMsg(error ? { ok: false, t: error.message } : { ok: true, t: fr ? 'Enregistré. Les dépôts suivants seront attribués à ces agents.' : 'Saved. Next deposits will be attributed to these agents.' });
    if (!error) onChanged();
  }
  const sel = (k: 'sales' | 'retention', label: string) => (
    <label className="block text-sm font-medium text-ink-700">{label}
      <select className="input mt-1" value={f[k]} disabled={!canAssign} onChange={(e) => setF({ ...f, [k]: e.target.value })}>
        <option value="">{fr ? 'Personne' : 'Nobody'}</option>
        {people.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}
      </select>
    </label>
  );
  return (
    <section className="card space-y-4 p-5">
      {!canAssign && <p className="rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-600">{fr ? 'Seuls le propriétaire, les administrateurs et les managers réaffectent les traders.' : 'Only the owner, admins and managers reassign traders.'}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {sel('sales', fr ? 'Agent de vente' : 'Sales agent')}
        {sel('retention', fr ? 'Agent de rétention' : 'Retention agent')}
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Équipe' : 'Team'}
          <select className="input mt-1" value={f.team} disabled={!canAssign} onChange={(e) => setF({ ...f, team: e.target.value })}><option value="">—</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        </label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Statut du cycle de vie' : 'Lifecycle status'}
          <select className="input mt-1" value={f.lifecycle} onChange={(e) => setF({ ...f, lifecycle: e.target.value })}>{Object.entries(LIFECYCLE).map(([k, v]) => <option key={k} value={k}>{tr(v, fr)}</option>)}</select>
        </label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Campagne' : 'Campaign'}<input className="input mt-1" value={f.campaign} onChange={(e) => setF({ ...f, campaign: e.target.value })} /></label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Affilié' : 'Affiliate'}<input className="input mt-1" value={f.affiliate} onChange={(e) => setF({ ...f, affiliate: e.target.value })} /></label>
      </div>
      <p className="text-xs text-ink-500">{fr ? 'Attribution : chaque dépôt garde l’agent assigné au moment où il arrive (agent de vente avant le FTD, agent de rétention ensuite). Changer d’agent ne réécrit pas le passé.' : 'Attribution: each deposit keeps the agent assigned when it arrives (sales agent before the FTD, retention agent after). Changing the agent never rewrites the past.'}</p>
      {msg && <p className={`text-sm ${msg.ok ? 'text-success-700' : 'text-error-600'}`}>{msg.t}</p>}
      <button className="btn-primary btn-sm" disabled={busy} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer' : 'Save'}</button>
    </section>
  );
}

function KycTab({ contactId, tp, onChanged }: { contactId: string; tp: TraderProfile | null; onChanged: () => void }) {
  const { language, profile } = useAuth();
  const fr = language === 'fr';
  const compliance = ['owner', 'admin', 'manager', 'qc'].includes(profile?.role || '');
  const [kyc, setKyc] = useState(tp?.kyc_status || 'not_started');
  const [risk, setRisk] = useState(tp?.risk_level || '');
  const [files, setFiles] = useState<{ name: string; created_at?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const folder = `${profile?.org_id}/${contactId}`;
  const loadFiles = useCallback(async () => {
    const { data } = await supabase.storage.from('kyc-documents').list(folder, { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
    setFiles(((data || []) as { name: string; created_at?: string }[]).filter((f) => f.name && !f.name.startsWith('.')));
  }, [folder]);
  useEffect(() => { loadFiles(); }, [loadFiles]);
  if (!tp) return <p className="text-sm text-ink-500">{fr ? 'Créez d’abord la fiche trader.' : 'Create the trader profile first.'}</p>;
  async function save() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.from('trader_profiles').update({ kyc_status: kyc, risk_level: risk || null }).eq('contact_id', contactId);
    setBusy(false);
    setMsg(error ? { ok: false, t: error.message } : { ok: true, t: fr ? 'Statut KYC enregistré (journal d’audit).' : 'KYC status saved (audit log).' });
    if (!error) {
      await supabase.from('audit_logs').insert({ org_id: profile?.org_id, actor_type: 'user', actor_id: profile?.id, action: 'update', entity_type: 'kyc', entity_id: contactId, changes: { kyc_status: kyc, risk_level: risk || null }, source: 'trader-profile' });
      onChanged();
    }
  }
  async function upload(file: File) {
    if (file.size > 10 * 1024 * 1024) { setMsg({ ok: false, t: fr ? '10 Mo maximum.' : '10 MB maximum.' }); return; }
    setBusy(true); setMsg(null);
    const safe = file.name.replace(/[^\w.-]+/g, '_').slice(-80);
    const { error } = await supabase.storage.from('kyc-documents').upload(`${folder}/${Date.now()}-${safe}`, file, { upsert: false });
    setBusy(false);
    setMsg(error ? { ok: false, t: error.message } : { ok: true, t: fr ? 'Document ajouté.' : 'Document added.' });
    if (!error) loadFiles();
  }
  async function open(name: string) {
    const { data, error } = await supabase.storage.from('kyc-documents').createSignedUrl(`${folder}/${name}`, 120);
    if (error || !data?.signedUrl) { setMsg({ ok: false, t: error?.message || 'Error' }); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  }
  async function remove(name: string) {
    if (!confirm(fr ? 'Supprimer ce document ?' : 'Delete this document?')) return;
    const { error } = await supabase.storage.from('kyc-documents').remove([`${folder}/${name}`]);
    if (error) setMsg({ ok: false, t: error.message }); else loadFiles();
  }
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="card space-y-4 p-5">
        <h2 className="card-title">{fr ? 'Statut KYC' : 'KYC status'}</h2>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Statut' : 'Status'}
          <select className="input mt-1" value={kyc} disabled={!compliance} onChange={(e) => setKyc(e.target.value)}>{Object.entries(KYC).map(([k, v]) => <option key={k} value={k}>{tr(v, fr)}</option>)}</select>
        </label>
        <label className="block text-sm font-medium text-ink-700">{fr ? 'Niveau de risque' : 'Risk level'}
          <select className="input mt-1" value={risk} disabled={!compliance} onChange={(e) => setRisk(e.target.value)}><option value="">—</option><option value="low">{fr ? 'Faible' : 'Low'}</option><option value="medium">{fr ? 'Moyen' : 'Medium'}</option><option value="high">{fr ? 'Élevé' : 'High'}</option></select>
        </label>
        {!compliance && <p className="text-xs text-ink-500">{fr ? 'Décision réservée à la conformité (propriétaire, administrateur, manager, QC).' : 'Decision reserved to compliance (owner, admin, manager, QC).'}</p>}
        {compliance && <button className="btn-primary btn-sm" disabled={busy} onClick={save}>{busy && <Loader2 size={14} className="animate-spin" />}{fr ? 'Enregistrer' : 'Save'}</button>}
        {msg && <p className={`text-sm ${msg.ok ? 'text-success-700' : 'text-error-600'}`}>{msg.t}</p>}
      </section>
      <section className="card p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="card-title">{fr ? 'Documents' : 'Documents'}</h2>
          {compliance && <label className="btn-secondary btn-sm cursor-pointer"><Upload size={14} /> {fr ? 'Ajouter' : 'Add'}<input type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} /></label>}
        </div>
        <p className="mb-3 text-xs text-ink-500">{fr ? 'Stockage privé, isolé par organisation. Liens temporaires de 2 minutes à l’ouverture.' : 'Private storage, isolated per organization. 2-minute temporary links when opened.'}</p>
        {files.length === 0 ? <p className="text-sm text-ink-500">{fr ? 'Aucun document.' : 'No document.'}</p> : (
          <ul className="divide-y divide-ink-100">{files.map((f) => (
            <li key={f.name} className="flex items-center gap-2 py-2 text-sm">
              <FileText size={15} className="text-ink-400" />
              <button className="min-w-0 flex-1 truncate text-start font-medium text-primary-700 hover:underline" onClick={() => open(f.name)}>{f.name.replace(/^\d+-/, '')}</button>
              {compliance && <button className="btn-icon h-7 w-7 hover:text-error-600" aria-label={fr ? 'Supprimer' : 'Delete'} onClick={() => remove(f.name)}><Trash2 size={13} /></button>}
            </li>
          ))}</ul>
        )}
      </section>
    </div>
  );
}

function AuditTab({ contactId, accountIds }: { contactId: string; accountIds: string[] }) {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    const ids = [contactId, ...accountIds].slice(0, 100);
    supabase.from('audit_logs').select('id,action,entity_type,entity_name,changes,actor_name,actor_id,source,created_at').in('entity_id', ids).order('created_at', { ascending: false }).limit(200).then(({ data }) => setRows((data || []) as Row[]));
  }, [contactId, accountIds]);
  return (
    <section className="card">
      <div className="card-header"><h2 className="card-title">{fr ? 'Historique d’audit' : 'Audit history'}</h2></div>
      {rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink-500">{fr ? 'Aucune entrée.' : 'No entry.'}</p> : (
        <ul className="divide-y divide-ink-100">{rows.map((r) => (
          <li key={String(r.id)} className="px-5 py-3 text-sm">
            <p className="font-semibold text-ink-800">{String(r.action)} · {String(r.entity_type || '')} {r.entity_name ? `· ${String(r.entity_name)}` : ''}</p>
            {r.changes ? <pre className="mt-1 overflow-x-auto rounded bg-ink-50 p-2 text-xs text-ink-600">{JSON.stringify(r.changes, null, 1).slice(0, 600)}</pre> : null}
            <p className="mt-0.5 text-xs text-ink-400">{new Date(String(r.created_at)).toLocaleString(language)} · {String(r.source || '')}</p>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

export { BrokerageGate, useTeamPeople, personName };
