import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  UserPlus, Trophy, Wallet, Info, ArrowUpRight, ArrowDownRight, Clock, RefreshCw,
  LayoutGrid, ListChecks, Activity as ActivityIcon, PhoneCall, Mail, CalendarDays,
  StickyNote, CheckSquare, Bot, Sparkles, Loader2, X, ChevronRight, AlertTriangle,
  Receipt, LifeBuoy, Settings, Users, UserCircle2, Target, CheckCircle2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { askAtlas } from '@/lib/askAtlas';
import { useAuth } from '@/context/AuthContext';
import { t, tStatus } from '@/lib/i18n';
import { Loading } from '@/components/Loading';
import { AtlasMark } from '@/components/AtlasMark';
import type { Approval } from '@/types';

/* ────────────────────────────── types ────────────────────────────── */

type Period = 7 | 30 | 90;
type Tab = 'summary' | 'mine' | 'activity';
type Act = { id: string; type: string; title: string; status: string | null; performed_by: string | null; created_at: string; scheduled_at: string | null; user_id: string | null };
type Person = { id: string; first_name: string | null; last_name: string | null; avatar_url: string | null };
type Upcoming = { id: string; kind: 'activity' | 'task'; type: string; title: string; at: string; to: string };

interface Data {
  leadsNow: number; leadsPrev: number;
  wonNow: number; wonPrev: number; wonCount: number;
  cashNow: number; cashPrev: number;
  leadStages: { key: string; count: number; next: string | null }[];
  invoiced: number; paid: number; pending: number; overdue: number;
  team: { id: string; won: number; total: number }[];
  people: Record<string, Person>;
  recent: Act[];
  upcoming: Upcoming[];
  weekDone: number; weekTotal: number;
  attention: { risk: number; overdueTasks: number; unpaid: number; tickets: number };
  approvals: Approval[];
  myTasks: { id: string; title: string; due_date: string | null; priority: string | null; status: string }[];
  myDeals: { id: string; name: string; value: number | null; currency: string | null; closing_date: string | null }[];
}

const DAY = 86400000;
const hatch = { backgroundImage: 'repeating-linear-gradient(135deg, rgb(148 163 184 / .22) 0 1px, transparent 1px 7px)' };

/* ───────────────────────────── helpers ───────────────────────────── */

function initials(p?: Person | null, fallback = '?') {
  const s = `${p?.first_name?.[0] || ''}${p?.last_name?.[0] || ''}`.toUpperCase();
  return s || fallback;
}
const AVATAR_TONES = ['bg-primary-100 text-primary-700', 'bg-success-100 text-success-700', 'bg-warning-100 text-warning-700', 'bg-accent-100 text-accent-700', 'bg-error-100 text-error-700'];
function tone(id: string) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return AVATAR_TONES[h % AVATAR_TONES.length]; }

function Avatar({ person, id, size = 24 }: { person?: Person | null; id: string; size?: number }) {
  if (person?.avatar_url) return <img src={person.avatar_url} alt="" className="rounded-full object-cover ring-2 ring-white" style={{ width: size, height: size }} />;
  return <span className={`inline-flex items-center justify-center rounded-full font-bold ring-2 ring-white ${tone(id)}`} style={{ width: size, height: size, fontSize: size * 0.4 }}>{initials(person)}</span>;
}

function Ring({ value, total, color }: { value: number; total: number; color: string }) {
  const r = 15, c = 2 * Math.PI * r, pct = total ? Math.min(1, value / total) : 0;
  return (
    <span className="relative inline-flex h-10 w-10 flex-none items-center justify-center">
      <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="3" className="text-ink-100" />
        <circle cx="18" cy="18" r={r} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} />
      </svg>
      <span className="text-sm font-bold text-ink-900 tabular">{value}</span>
    </span>
  );
}

function Trend({ now, prev, L }: { now: number; prev: number; L: (fr: string, en: string) => string }) {
  if (!prev && !now) return <span className="text-xs text-ink-400">{L('Aucune donnée sur la période', 'No data for this period')}</span>;
  if (!prev) return <span className="inline-flex items-center gap-1 text-xs font-semibold text-success-700"><ArrowUpRight size={13} /> {L('nouveau sur la période', 'new this period')}</span>;
  const pct = Math.round(((now - prev) / prev) * 100);
  const up = pct >= 0;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${up ? 'text-success-700' : 'text-error-600'}`}>
      {up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />} {up ? '+' : ''}{pct}% <span className="font-normal text-ink-500">{L('vs période précédente', 'vs previous period')}</span>
    </span>
  );
}

const ACT_ICON: Record<string, typeof PhoneCall> = { call: PhoneCall, email: Mail, meeting: CalendarDays, note: StickyNote, task: CheckSquare };
const ACT_PILL: Record<string, string> = {
  call: 'bg-primary-50 text-primary-700', email: 'bg-accent-50 text-accent-700', meeting: 'bg-warning-50 text-warning-700',
  note: 'bg-ink-100 text-ink-600', task: 'bg-success-50 text-success-700',
};

/* ───────────────────────────── page ───────────────────────────── */

export function DashboardPage() {
  const { language, profile, organization } = useAuth();
  const lang = language;
  const fr = lang === 'fr';
  const L = useCallback((f: string, e: string) => (fr ? f : e), [fr]);
  const currency = organization?.currency || 'USD';
  const [period, setPeriod] = useState<Period>(7);
  const [tab, setTab] = useState<Tab>('summary');
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [, setTick] = useState(0);
  const [actFilter, setActFilter] = useState<string>('all');
  const [busyApproval, setBusyApproval] = useState<string | null>(null);

  const load = useCallback(async (p: Period) => {
    setRefreshing(true);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const start = new Date(now - p * DAY).toISOString();
    const prevStart = new Date(now - 2 * p * DAY).toISOString();
    const weekStart = (() => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - day); return d; })();
    const weekEnd = new Date(weekStart.getTime() + 7 * DAY);
    const me = profile?.id || '00000000-0000-0000-0000-000000000000';
    try {
      const [
        leadsNow, leadsPrev, wonNow, wonPrev, payNow, payPrev, leadRows, invRows, dealRows, people,
        recent, upActs, upTasks, weekTasks, risk, overdueTasks, unpaid, tickets, approvals, myTasks, myDeals,
      ] = await Promise.all([
        supabase.from('leads').select('id', { count: 'exact', head: true }).gte('created_at', start),
        supabase.from('leads').select('id', { count: 'exact', head: true }).gte('created_at', prevStart).lt('created_at', start),
        supabase.from('deals').select('value, currency').eq('status', 'won').gte('updated_at', start),
        supabase.from('deals').select('value, currency').eq('status', 'won').gte('updated_at', prevStart).lt('updated_at', start),
        supabase.from('payments').select('amount, currency, status').gte('created_at', start),
        supabase.from('payments').select('amount, currency, status').gte('created_at', prevStart).lt('created_at', start),
        supabase.from('leads').select('status, next_activity_at').is('deleted_at', null).limit(5000),
        supabase.from('invoices').select('total, amount_paid, amount_due, payment_status, due_date, currency').gte('created_at', start).limit(5000),
        supabase.from('deals').select('owner_id, status').is('deleted_at', null).limit(5000),
        supabase.from('profiles').select('id, first_name, last_name, avatar_url').limit(500),
        supabase.from('activities').select('id, type, title, status, performed_by, created_at, scheduled_at, user_id').order('created_at', { ascending: false }).limit(25),
        supabase.from('activities').select('id, type, title, scheduled_at').eq('status', 'pending').gte('scheduled_at', nowIso).order('scheduled_at', { ascending: true }).limit(4),
        supabase.from('tasks').select('id, title, due_date').neq('status', 'completed').gte('due_date', nowIso).order('due_date', { ascending: true }).limit(4),
        supabase.from('tasks').select('status').gte('due_date', weekStart.toISOString()).lt('due_date', weekEnd.toISOString()),
        supabase.from('deals').select('id', { count: 'exact', head: true }).eq('status', 'open').lt('closing_date', nowIso),
        supabase.from('tasks').select('id', { count: 'exact', head: true }).eq('status', 'pending').lt('due_date', nowIso),
        supabase.from('invoices').select('id', { count: 'exact', head: true }).neq('payment_status', 'paid'),
        supabase.from('tickets').select('id', { count: 'exact', head: true }).eq('status', 'open'),
        supabase.from('approvals').select('*').eq('status', 'pending').order('created_at', { ascending: false }).limit(3),
        supabase.from('tasks').select('id, title, due_date, priority, status').eq('assignee_id', me).neq('status', 'completed').order('due_date', { ascending: true }).limit(8),
        supabase.from('deals').select('id, name, value, currency, closing_date').eq('owner_id', me).eq('status', 'open').order('closing_date', { ascending: true }).limit(8),
      ]);

      // Money is only added up in the workspace currency: mixing XAF and USD would mean nothing.
      const inCur = <T extends { currency?: string | null }>(rows: T[] | null) => (rows || []).filter((r) => !r.currency || r.currency === currency);
      const sum = (rows: { value?: number | null; amount?: number | null }[]) => rows.reduce((s, r) => s + (Number(r.value ?? r.amount) || 0), 0);
      const okPay = (rows: { status?: string | null }[]) => rows.filter((r) => r.status !== 'failed');

      const stageKeys = ['new', 'contacted', 'qualified', 'converted'];
      const leadStages = stageKeys.map((key) => {
        const rows = (leadRows.data || []).filter((r: { status: string | null }) => r.status === key) as { next_activity_at: string | null }[];
        const next = rows.map((r) => r.next_activity_at).filter((d): d is string => !!d && d >= nowIso).sort()[0] || null;
        return { key, count: rows.length, next };
      });

      let paid = 0, pending = 0, overdue = 0, invoiced = 0;
      for (const i of inCur(invRows.data as { total: number; amount_paid: number | null; amount_due: number | null; due_date: string | null; payment_status: string; currency: string | null }[])) {
        const total = Number(i.total) || 0;
        const due = i.payment_status === 'paid' ? 0 : Number(i.amount_due ?? total - (Number(i.amount_paid) || 0)) || 0;
        invoiced += total;
        paid += Math.max(0, total - due);
        if (due > 0) { if (i.due_date && i.due_date < nowIso) overdue += due; else pending += due; }
      }

      const byOwner = new Map<string, { won: number; total: number }>();
      for (const d of (dealRows.data || []) as { owner_id: string | null; status: string }[]) {
        if (!d.owner_id) continue;
        const o = byOwner.get(d.owner_id) || { won: 0, total: 0 };
        o.total++; if (d.status === 'won') o.won++;
        byOwner.set(d.owner_id, o);
      }
      const team = [...byOwner.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.total - a.total).slice(0, 4);

      const upcoming: Upcoming[] = [
        ...((upActs.data || []) as { id: string; type: string; title: string; scheduled_at: string }[]).map((a) => ({ id: a.id, kind: 'activity' as const, type: a.type, title: a.title, at: a.scheduled_at, to: '/app/calendar' })),
        ...((upTasks.data || []) as { id: string; title: string; due_date: string }[]).map((x) => ({ id: x.id, kind: 'task' as const, type: 'task', title: x.title, at: x.due_date, to: '/app/tasks' })),
      ].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 4);

      const wk = (weekTasks.data || []) as { status: string }[];
      setData({
        leadsNow: leadsNow.count || 0, leadsPrev: leadsPrev.count || 0,
        wonNow: sum(inCur(wonNow.data)), wonPrev: sum(inCur(wonPrev.data)), wonCount: (wonNow.data || []).length,
        cashNow: sum(okPay(inCur(payNow.data))), cashPrev: sum(okPay(inCur(payPrev.data))),
        leadStages, invoiced, paid, pending, overdue, team,
        people: Object.fromEntries(((people.data || []) as Person[]).map((x) => [x.id, x])),
        recent: (recent.data || []) as Act[],
        upcoming,
        weekDone: wk.filter((x) => x.status === 'completed').length, weekTotal: wk.length,
        attention: { risk: risk.count || 0, overdueTasks: overdueTasks.count || 0, unpaid: unpaid.count || 0, tickets: tickets.count || 0 },
        approvals: (approvals.data || []) as Approval[],
        myTasks: (myTasks.data || []) as Data['myTasks'],
        myDeals: (myDeals.data || []) as Data['myDeals'],
      });
      setUpdatedAt(new Date());
    } catch {
      // A brand-new workspace can have empty tables: the page still renders.
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [currency, profile?.id]);

  useEffect(() => { load(period); }, [load, period]);
  useEffect(() => { const h = setInterval(() => setTick((x) => x + 1), 30000); return () => clearInterval(h); }, []);

  const money = useCallback((n: number) => {
    try { return new Intl.NumberFormat(lang, { style: 'currency', currency, maximumFractionDigits: 0, notation: n >= 1e7 ? 'compact' : 'standard' }).format(n); }
    catch { return `${Math.round(n).toLocaleString(lang)} ${currency}`; }
  }, [lang, currency]);
  const dateShort = (d: string) => new Date(d).toLocaleDateString(lang, { day: 'numeric', month: 'short' });
  const timeAgo = (d: string) => {
    const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
    if (s < 60) return rtf.format(0, 'second');
    if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
    if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
    return rtf.format(-Math.round(s / 86400), 'day');
  };

  async function decideApproval(id: string, decision: 'approved' | 'rejected') {
    setBusyApproval(id);
    const { error } = await supabase.from('approvals').update({ status: decision, decided_at: new Date().toISOString(), decided_by: profile?.id || null }).eq('id', id);
    setBusyApproval(null);
    if (error) { alert(error.message); return; }
    setData((d) => d && ({ ...d, approvals: d.approvals.filter((a) => a.id !== id) }));
  }

  if (loading || !data) return <Loading text={t('common.loading', language)} />;

  const periodLabel = { 7: L('7 derniers jours', 'Last 7 days'), 30: L('30 derniers jours', 'Last 30 days'), 90: L('90 derniers jours', 'Last 90 days') }[period];
  const totalLeads = data.leadStages.reduce((s, x) => s + x.count, 0);
  const tabs: { key: Tab; label: string; icon: typeof LayoutGrid }[] = [
    { key: 'summary', label: L('Résumé', 'Summary'), icon: LayoutGrid },
    { key: 'mine', label: L('Mon travail', 'My work'), icon: ListChecks },
    { key: 'activity', label: L('Activité', 'Activity'), icon: ActivityIcon },
  ];

  return (
    <div className="animate-fade-in grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
      {/* ═════════════ Main column ═════════════ */}
      <div className="min-w-0 space-y-6">
        <div className="card overflow-hidden">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-5 py-4">
            <div className="min-w-0">
              <p className="text-xs text-ink-500">{new Date().toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
              <h1 className="text-xl font-bold text-ink-900">{t(greetingKey(), lang)}{profile?.first_name ? `, ${profile.first_name}` : ''}</h1>
            </div>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-500"><Clock size={13} />
                {updatedAt ? `${L('Mis à jour', 'Updated')} ${timeAgo(updatedAt.toISOString())}` : ''}
              </span>
              <TeamStack people={Object.values(data.people)} />
              <button onClick={() => load(period)} className="btn-secondary btn-sm" disabled={refreshing} aria-label={L('Actualiser', 'Refresh')}>
                <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} /> <span className="hidden sm:inline">{L('Actualiser', 'Refresh')}</span>
              </button>
            </div>
          </div>
          {/* Tabs */}
          <div className="flex gap-1 overflow-x-auto px-3" role="tablist">
            {tabs.map((x) => (
              <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => setTab(x.key)}
                className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium transition-colors ${tab === x.key ? 'border-ink-900 text-ink-900' : 'border-transparent text-ink-500 hover:text-ink-800'}`}>
                <x.icon size={15} /> {x.label}
              </button>
            ))}
          </div>
        </div>

        {tab === 'summary' && (
          <>
            {/* Overview */}
            <section>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-base font-bold text-ink-900">{L('Vue d’ensemble', 'Overview')}</h2>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs font-medium text-ink-700">
                  <Clock size={13} />
                  <select value={period} onChange={(e) => setPeriod(Number(e.target.value) as Period)} className="bg-transparent focus:outline-none" aria-label={L('Période', 'Period')}>
                    <option value={7}>{L('7 derniers jours', 'Last 7 days')}</option>
                    <option value={30}>{L('30 derniers jours', 'Last 30 days')}</option>
                    <option value={90}>{L('90 derniers jours', 'Last 90 days')}</option>
                  </select>
                </label>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <OverviewCard to="/app/leads" icon={<UserPlus size={17} />} iconCls="bg-primary-50 text-primary-600" label={L('Nouveaux leads', 'New leads')}
                  hint={L('Leads créés sur la période', 'Leads created in the period')} value={String(data.leadsNow)} trend={<Trend now={data.leadsNow} prev={data.leadsPrev} L={L} />} />
                <OverviewCard to="/app/deals" icon={<Trophy size={17} />} iconCls="bg-warning-50 text-warning-600" label={L('Affaires gagnées', 'Deals won')}
                  hint={L(`Montant des affaires gagnées, en ${currency}`, `Value of deals won, in ${currency}`)} value={money(data.wonNow)}
                  trend={<span className="flex flex-wrap items-center gap-x-2"><Trend now={data.wonNow} prev={data.wonPrev} L={L} /><span className="text-xs text-ink-500">· {data.wonCount} {L('affaire(s)', 'deal(s)')}</span></span>} />
                <OverviewCard to="/app/payments" icon={<Wallet size={17} />} iconCls="bg-success-50 text-success-600" label={L('Encaissé', 'Collected')}
                  hint={L(`Paiements reçus, en ${currency}`, `Payments received, in ${currency}`)} value={money(data.cashNow)} trend={<Trend now={data.cashNow} prev={data.cashPrev} L={L} />} />
              </div>
            </section>

            {/* Lead workload */}
            <section>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-base font-bold text-ink-900">{L('Suivi des leads', 'Lead pipeline')}</h2>
                <Link to="/app/leads" className="inline-flex items-center gap-1 text-xs font-medium text-ink-500 hover:text-ink-800">{totalLeads} {L('leads au total', 'leads in total')} <ChevronRight size={13} className="rtl:rotate-180" /></Link>
              </div>
              <div className="card grid grid-cols-2 divide-ink-100 lg:grid-cols-4 lg:divide-x rtl:divide-x-reverse">
                {data.leadStages.map((s, i) => {
                  const colors = ['#94a3b8', '#f59e0b', '#2563eb', '#16a34a'];
                  return (
                    <Link key={s.key} to="/app/leads" className={`flex items-center gap-3 px-4 py-3.5 hover:bg-ink-50/70 ${i < 2 ? 'border-b border-ink-100 lg:border-b-0' : ''} ${i % 2 === 0 ? 'border-e border-ink-100 lg:border-e-0' : ''}`}>
                      <Ring value={s.count} total={totalLeads} color={colors[i]} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-ink-900">{tStatus(s.key, lang)}</span>
                        <span className="block truncate text-xs text-ink-500">{s.next ? `${L('Relance', 'Follow-up')} ${dateShort(s.next)}` : L('Pas de relance', 'No follow-up')}</span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>

            {/* Billing + team */}
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="card p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-ink-900">{L('Facturation', 'Invoicing')}</h3>
                    <p className="text-xs text-ink-500">{periodLabel} · {currency}</p>
                  </div>
                  <Link to="/app/invoices" className="btn-secondary btn-sm">{L('Factures', 'Invoices')}</Link>
                </div>
                <p className="mt-4 flex items-baseline gap-2"><span className="text-3xl font-bold tracking-tight text-ink-950 tabular">{money(data.invoiced)}</span><span className="text-sm text-ink-500">{L('facturé', 'invoiced')}</span></p>
                <BillingBar paid={data.paid} pending={data.pending} overdue={data.overdue} money={money} L={L} />
              </section>

              <section className="card p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-ink-900">{L('Performance de l’équipe', 'Team performance')}</h3>
                    <p className="text-xs text-ink-500">{L('Affaires gagnées / affaires attribuées', 'Deals won vs. assigned')}</p>
                  </div>
                  <Link to="/app/performance" className="btn-secondary btn-sm">{L('Détails', 'Details')}</Link>
                </div>
                <TeamBars team={data.team} people={data.people} L={L} />
              </section>
            </div>

            {/* Needs attention */}
            <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                { n: data.attention.risk, label: t('dash.dealsAtRisk', lang), icon: AlertTriangle, to: '/app/deals', cls: 'text-warning-600 bg-warning-50' },
                { n: data.attention.overdueTasks, label: t('dash.overdueTasks', lang), icon: Clock, to: '/app/tasks', cls: 'text-error-600 bg-error-50' },
                { n: data.attention.unpaid, label: t('dash.unpaidInvoices', lang), icon: Receipt, to: '/app/invoices', cls: 'text-warning-600 bg-warning-50' },
                { n: data.attention.tickets, label: t('dash.customerIssues', lang), icon: LifeBuoy, to: '/app/support', cls: 'text-error-600 bg-error-50' },
              ].map((a) => (
                <Link key={a.to} to={a.to} className="card flex items-center gap-3 px-4 py-3 transition hover:shadow-card-hover">
                  <span className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg ${a.n ? a.cls : 'bg-ink-50 text-ink-300'}`}><a.icon size={17} /></span>
                  <span className="min-w-0 flex-1 text-xs leading-tight text-ink-600">{a.label}</span>
                  <span className={`text-lg font-bold tabular ${a.n ? 'text-ink-900' : 'text-ink-300'}`}>{a.n}</span>
                </Link>
              ))}
            </section>

            <RecentActivity acts={data.recent.slice(0, 6)} people={data.people} filter={actFilter} setFilter={setActFilter} timeAgo={timeAgo} lang={lang} L={L} />
          </>
        )}

        {tab === 'mine' && (
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="card">
              <div className="card-header"><h2 className="card-title">{L('Mes tâches ouvertes', 'My open tasks')}</h2><Link to="/app/tasks" className="text-sm font-semibold text-primary-700 hover:underline">{t('common.viewAll', lang)}</Link></div>
              {data.myTasks.length === 0 ? <p className="px-5 py-10 text-center text-sm text-ink-500">{L('Aucune tâche ne vous est attribuée.', 'No task is assigned to you.')}</p> : (
                <ul className="divide-y divide-ink-100">
                  {data.myTasks.map((x) => {
                    const late = x.due_date && x.due_date < new Date().toISOString();
                    return (
                      <li key={x.id} className="flex items-center gap-3 px-5 py-3">
                        <CheckSquare size={16} className="flex-none text-ink-400" />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-800">{x.title}</span>
                        {x.due_date && <span className={`text-xs ${late ? 'font-semibold text-error-600' : 'text-ink-500'}`}>{dateShort(x.due_date)}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section className="card">
              <div className="card-header"><h2 className="card-title">{L('Mes affaires en cours', 'My open deals')}</h2><Link to="/app/pipelines" className="text-sm font-semibold text-primary-700 hover:underline">{L('Pipeline', 'Pipeline')}</Link></div>
              {data.myDeals.length === 0 ? <p className="px-5 py-10 text-center text-sm text-ink-500">{L('Aucune affaire ouverte à votre nom.', 'No open deal in your name.')}</p> : (
                <ul className="divide-y divide-ink-100">
                  {data.myDeals.map((d) => (
                    <li key={d.id}><Link to={`/app/deals/${d.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-ink-50">
                      <Target size={16} className="flex-none text-ink-400" />
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-800">{d.name}</span>{d.closing_date && <span className="text-xs text-ink-500">{L('Clôture', 'Closes')} {dateShort(d.closing_date)}</span>}</span>
                      {d.value != null && <span className="text-sm font-semibold text-ink-900 tabular">{(() => { try { return new Intl.NumberFormat(lang, { style: 'currency', currency: d.currency || currency, maximumFractionDigits: 0 }).format(Number(d.value)); } catch { return d.value; } })()}</span>}
                    </Link></li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {tab === 'activity' && (
          <RecentActivity acts={data.recent} people={data.people} filter={actFilter} setFilter={setActFilter} timeAgo={timeAgo} lang={lang} L={L} full />
        )}
      </div>

      {/* ═════════════ Right panel ═════════════ */}
      <aside className="space-y-4">
        <ProfileCard L={L} lang={lang} />

        <section className="card p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="text-ink-600">{L('Tâches de la semaine', 'This week’s tasks')}</span>
            <span className="font-bold text-ink-900 tabular">{data.weekTotal ? `${Math.round((data.weekDone / data.weekTotal) * 100)} %` : '—'}</span>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full" style={hatch}>
            <div className="h-full rounded-full bg-gradient-to-r from-accent-500 via-primary-500 to-primary-600 transition-[width] duration-700" style={{ width: `${data.weekTotal ? (data.weekDone / data.weekTotal) * 100 : 0}%` }} />
          </div>
          <p className="mt-2 text-xs text-ink-500">{data.weekTotal ? L(`${data.weekDone} terminée(s) sur ${data.weekTotal}`, `${data.weekDone} of ${data.weekTotal} done`) : L('Aucune tâche prévue cette semaine', 'No task due this week')}</p>
        </section>

        <section>
          <h2 className="mb-2 px-1 text-sm font-bold text-ink-900">{L('À venir', 'Upcoming')}</h2>
          {data.upcoming.length === 0 ? (
            <Link to="/app/calendar" className="card flex items-center justify-between px-4 py-3 text-sm text-ink-500 hover:text-ink-800">{L('Rien de planifié', 'Nothing scheduled')} <ChevronRight size={15} className="rtl:rotate-180" /></Link>
          ) : (
            <ul className="space-y-2">
              {data.upcoming.map((u) => {
                const Icon = ACT_ICON[u.type] || CalendarDays;
                return (
                  <li key={`${u.kind}-${u.id}`}><Link to={u.to} className="flex items-center gap-3 rounded-xl px-1 py-1.5 hover:bg-white">
                    <span className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg border border-ink-100 bg-white ${u.kind === 'task' ? 'text-success-600' : 'text-primary-600'}`}><Icon size={16} /></span>
                    <span className="min-w-0"><span className="block truncate text-sm font-semibold text-ink-900">{u.title}</span>
                      <span className="block text-xs text-ink-500">{new Date(u.at).toLocaleString(lang, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></span>
                  </Link></li>
                );
              })}
            </ul>
          )}
        </section>

        {data.approvals.length > 0 && (
          <section className="card">
            <div className="card-header"><h2 className="card-title">{t('nav.approvals', lang)}</h2><span className="badge-warning tabular">{data.approvals.length}</span></div>
            <ul className="divide-y divide-ink-100">
              {data.approvals.map((ap) => (
                <li key={ap.id} className="px-4 py-3">
                  <p className="text-sm font-medium text-ink-800">{ap.description}</p>
                  <div className="mt-2 flex gap-2">
                    <button onClick={() => decideApproval(ap.id, 'approved')} disabled={busyApproval === ap.id} className="btn-success btn-sm">{t('common.approve', lang)}</button>
                    <button onClick={() => decideApproval(ap.id, 'rejected')} disabled={busyApproval === ap.id} className="btn-secondary btn-sm">{t('common.reject', lang)}</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <WeekRecap lang={lang} L={L} />
      </aside>
    </div>
  );
}

function greetingKey(): string {
  const h = new Date().getHours();
  if (h < 12) return 'dash.greetingMorning';
  if (h < 18) return 'dash.greetingAfternoon';
  return 'dash.greetingEvening';
}

/* ───────────────────────────── pieces ───────────────────────────── */

function TeamStack({ people }: { people: Person[] }) {
  if (people.length < 2) return null;
  const shown = people.slice(0, 3);
  return (
    <Link to="/app/team" className="hidden items-center sm:flex" aria-label="Team">
      {shown.map((p, i) => <span key={p.id} className={i ? '-ms-1.5' : ''}><Avatar person={p} id={p.id} size={28} /></span>)}
      {people.length > 3 && <span className="-ms-1.5 inline-flex h-[28px] min-w-[28px] items-center justify-center rounded-full bg-ink-100 px-1 text-[10px] font-bold text-ink-600 ring-2 ring-white">+{people.length - 3}</span>}
    </Link>
  );
}

function OverviewCard({ to, icon, iconCls, label, hint, value, trend }: { to: string; icon: React.ReactNode; iconCls: string; label: string; hint: string; value: string; trend: React.ReactNode }) {
  return (
    <Link to={to} className="card group relative overflow-hidden p-4 transition hover:shadow-card-hover">
      <div className="pointer-events-none absolute -bottom-6 -end-6 h-28 w-28 opacity-60 [mask-image:radial-gradient(closest-side,black,transparent)]" style={hatch} aria-hidden />
      <div className="relative flex items-start justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm text-ink-600">{label}<span title={hint} className="text-ink-300"><Info size={13} /></span></span>
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${iconCls}`}>{icon}</span>
      </div>
      <p className="relative mt-3 truncate text-[28px] font-bold leading-none tracking-tight text-ink-950 tabular">{value}</p>
      <div className="relative mt-3">{trend}</div>
    </Link>
  );
}

function BillingBar({ paid, pending, overdue, money, L }: { paid: number; pending: number; overdue: number; money: (n: number) => string; L: (f: string, e: string) => string }) {
  const total = paid + pending + overdue;
  const parts = [
    { key: 'paid', v: paid, cls: 'bg-primary-600', dot: 'bg-primary-600', label: L('Payé', 'Paid') },
    { key: 'pending', v: pending, cls: 'bg-warning-500', dot: 'bg-warning-500', label: L('À encaisser', 'Due') },
    { key: 'overdue', v: overdue, cls: 'bg-error-500', dot: 'bg-error-500', label: L('En retard', 'Overdue') },
  ];
  return (
    <div className="mt-5">
      <div className="grid grid-cols-3 gap-2">
        {parts.map((p) => (
          <div key={p.key}>
            <p className="text-sm font-bold text-ink-900 tabular">{total ? Math.round((p.v / total) * 100) : 0} %</p>
            <p className="truncate text-xs text-ink-500 tabular">{money(p.v)}</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex h-2.5 gap-1 overflow-hidden rounded-full" style={total ? undefined : hatch}>
        {total > 0 && parts.filter((p) => p.v > 0).map((p) => <div key={p.key} className={`h-full rounded-full ${p.cls} transition-[flex-grow] duration-700`} style={{ flexGrow: p.v }} />)}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-600">
        {parts.map((p) => <span key={p.key} className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${p.dot}`} />{p.label}</span>)}
      </div>
      {!total && <p className="mt-3 text-xs text-ink-400">{L('Aucune facture sur la période.', 'No invoice in this period.')}</p>}
    </div>
  );
}

function TeamBars({ team, people, L }: { team: { id: string; won: number; total: number }[]; people: Record<string, Person>; L: (f: string, e: string) => string }) {
  if (!team.length) return <p className="mt-10 pb-6 text-center text-sm text-ink-500">{L('Attribuez des affaires à vos commerciaux pour comparer leurs résultats.', 'Assign deals to your sales reps to compare their results.')}</p>;
  const allWon = team.reduce((s, x) => s + x.won, 0), allTotal = team.reduce((s, x) => s + x.total, 0);
  const avg = allTotal ? Math.round((allWon / allTotal) * 100) : 0;
  const best = Math.max(...team.map((x) => (x.total ? x.won / x.total : 0)));
  const colors = ['bg-success-600', 'bg-warning-500', 'bg-primary-600', 'bg-accent-500'];
  return (
    <div className="mt-4">
      <div className="relative grid h-44 gap-3" style={{ gridTemplateColumns: `repeat(${team.length}, minmax(0, 1fr))` }}>
        <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-ink-300" style={{ bottom: `${avg}%` }} aria-hidden>
          <span className="absolute -top-4 end-0 rounded bg-white px-1 text-[10px] text-ink-500">{L('Moyenne', 'Average')} {avg} %</span>
        </div>
        {team.map((m, i) => {
          const pct = m.total ? Math.round((m.won / m.total) * 100) : 0;
          return (
            <div key={m.id} className="relative flex flex-col justify-end overflow-hidden rounded-lg" style={hatch} title={`${m.won}/${m.total}`}>
              {best > 0 && m.total && m.won / m.total === best && <span className="absolute inset-x-0 top-1.5 mx-auto w-fit rounded-full bg-ink-900 px-1.5 py-0.5 text-[10px] font-bold text-white">★</span>}
              <div className={`flex items-end rounded-lg px-2 pb-1.5 text-xs font-bold text-white ${pct ? colors[i % colors.length] : 'bg-ink-200 text-ink-600'} transition-[height] duration-700`} style={{ height: `${Math.max(pct, 14)}%` }}>{pct} %</div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: `repeat(${team.length}, minmax(0, 1fr))` }}>
        {team.map((m) => (
          <span key={m.id} className="flex min-w-0 items-center justify-center gap-1.5 text-xs text-ink-700">
            <Avatar person={people[m.id]} id={m.id} size={20} /><span className="truncate">{people[m.id]?.first_name || '—'}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function RecentActivity({ acts, people, filter, setFilter, timeAgo, lang, L, full }: {
  acts: Act[]; people: Record<string, Person>; filter: string; setFilter: (f: string) => void; timeAgo: (d: string) => string;
  lang: string; L: (f: string, e: string) => string; full?: boolean;
}) {
  const filters = [
    { key: 'all', label: L('Tout', 'All') }, { key: 'call', label: L('Appels', 'Calls') },
    { key: 'email', label: L('E-mails', 'E-mails') }, { key: 'meeting', label: L('Réunions', 'Meetings') },
  ];
  const shown = filter === 'all' ? acts : acts.filter((a) => a.type === filter);
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink-900">{L('Activité récente', 'Recent activity')}</h2>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-ink-200 bg-white p-0.5 text-xs">
            {filters.map((f) => (
              <button key={f.key} onClick={() => setFilter(f.key)} className={`rounded-md px-2.5 py-1 font-medium ${filter === f.key ? 'bg-ink-100 text-ink-900' : 'text-ink-500 hover:text-ink-800'}`}>{f.label}</button>
            ))}
          </div>
          {!full && <Link to="/app/activities" className="text-sm font-medium text-ink-600 hover:text-ink-900">{L('Tout voir', 'View all')}</Link>}
        </div>
      </div>
      <div className="card">
        {shown.length === 0 ? <p className="px-5 py-10 text-center text-sm text-ink-500">{t('dash.noActivity', lang as 'fr')}</p> : (
          <ul className="divide-y divide-ink-100">
            {shown.map((a) => {
              const person = a.user_id ? people[a.user_id] : null;
              const Icon = ACT_ICON[a.type] || ActivityIcon;
              return (
                <li key={a.id} className="flex items-center gap-3 px-4 py-3">
                  {a.performed_by === 'ai'
                    ? <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-navy-900 text-white"><Bot size={15} /></span>
                    : person ? <Avatar person={person} id={person.id} size={32} />
                      : <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-ink-100 text-ink-500"><Icon size={15} /></span>}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-ink-800">{person && <span className="font-semibold">{person.first_name} · </span>}{a.title}</p>
                    <p className="text-xs text-ink-500">{timeAgo(a.created_at)}</p>
                  </div>
                  <span className={`hidden flex-none items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold sm:inline-flex ${ACT_PILL[a.type] || 'bg-ink-100 text-ink-600'}`}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current" /> {tStatus(a.type, lang as 'fr')}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function ProfileCard({ L, lang }: { L: (f: string, e: string) => string; lang: string }) {
  const { profile, organization } = useAuth();
  const [now, setNow] = useState(new Date());
  useEffect(() => { const h = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(h); }, []);
  const tz = (profile as { timezone?: string | null } | null)?.timezone || organization?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const local = useMemo(() => { try { return now.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', timeZone: tz }); } catch { return now.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }); } }, [now, tz, lang]);
  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') || profile?.email || '';
  const joined = (profile as { created_at?: string } | null)?.created_at;
  const roleLabel: Record<string, string> = { owner: L('Propriétaire', 'Owner'), admin: L('Administrateur', 'Admin'), manager: L('Responsable', 'Manager'), member: L('Membre', 'Member') };
  return (
    <section className="card overflow-hidden">
      <div className="relative h-24 bg-gradient-to-br from-primary-200 via-accent-100 to-warning-100">
        <div className="absolute inset-0 opacity-40" style={hatch} aria-hidden />
        <Link to="/app/settings?tab=profile" className="absolute end-3 top-3 btn-icon h-8 w-8 bg-white/80" aria-label={L('Modifier le profil', 'Edit profile')}><Settings size={15} /></Link>
      </div>
      <div className="px-4 pb-4">
        <div className="relative z-[1] -mt-9">
          {profile?.avatar_url
            ? <img src={profile.avatar_url} alt="" className="h-[72px] w-[72px] rounded-full object-cover ring-4 ring-white" />
            : <span className={`inline-flex h-[72px] w-[72px] items-center justify-center rounded-full text-2xl font-bold ring-4 ring-white ${tone(profile?.id || 'x')}`}>{initials(profile as Person | null)}</span>}
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-lg font-bold text-ink-900">{name}<CheckCircle2 size={16} className="text-primary-600" /></p>
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-500">
          {organization?.name}
          {profile?.role && <span className="rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-semibold text-success-700">{roleLabel[profile.role] || profile.role}</span>}
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          <Link to="/app/settings?tab=profile" className="btn-secondary btn-sm justify-center px-1"><UserCircle2 size={14} /> <span className="truncate">{L('Profil', 'Profile')}</span></Link>
          <Link to="/app/team" className="btn-secondary btn-sm justify-center px-1"><Users size={14} /> <span className="truncate">{L('Équipe', 'Team')}</span></Link>
          <Link to="/app/settings" className="btn-secondary btn-sm justify-center px-1"><Settings size={14} /> <span className="truncate">{L('Réglages', 'Settings')}</span></Link>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-ink-50 px-3 py-2.5">
            <p className="text-xs text-ink-500">{L('Membre depuis', 'Joined')}</p>
            <p className="mt-0.5 text-sm font-semibold text-ink-900">{joined ? new Date(joined).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</p>
          </div>
          <div className="rounded-lg bg-ink-50 px-3 py-2.5">
            <p className="text-xs text-ink-500">{L('Heure locale', 'Local time')}</p>
            <p className="mt-0.5 truncate text-sm font-semibold text-ink-900" title={tz}>{local}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

function WeekRecap({ lang, L }: { lang: string; L: (f: string, e: string) => string }) {
  const KEY = 'atlas-recap-later';
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<{ text: string; route?: string } | null>(null);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setReply(null);
    try {
      const a = await askAtlas(question, lang as 'fr', (soFar) => { setReply({ text: soFar }); setBusy(false); });
      setReply({ text: a.text, route: a.route });
    } catch { setReply({ text: t('dash.askFailed', lang as 'fr') }); }
    finally { setBusy(false); }
  }
  const recapPrompt = L('Fais-moi un récapitulatif de ma semaine : leads, affaires, factures impayées, tâches en retard et tickets ouverts.', 'Give me a recap of my week: leads, deals, unpaid invoices, overdue tasks and open tickets.');

  return (
    <section className="card relative overflow-hidden p-5">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white via-white to-primary-50" aria-hidden />
      <div className="pointer-events-none absolute -end-6 -top-6 h-28 w-28 opacity-70 [mask-image:radial-gradient(closest-side,black,transparent)]" style={{ backgroundImage: 'radial-gradient(rgb(37 99 235 / .35) 1px, transparent 1px)', backgroundSize: '9px 9px' }} aria-hidden />
      <div className="relative">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-100 bg-white shadow-sm"><Sparkles size={18} className="text-ink-900" /></span>
        <h3 className="mt-3 text-lg font-bold text-ink-900">{L('Votre semaine en bref', 'Your week, summarized')}</h3>
        {!hidden && !reply && !busy && <p className="mt-1 text-sm text-ink-600">{L('Un récapitulatif rapide à partir de vos vraies données, avant votre point d’équipe.', 'A quick recap from your real data, before your team meeting.')}</p>}
        {busy && <p className="mt-2 flex items-center gap-2 text-sm text-ink-600" aria-live="polite"><span className="atlas-dots inline-flex gap-1" aria-hidden><span /><span /><span /></span>{t('dash.thinking', lang as 'fr')}</p>}
        {reply && !busy && (
          <div className="mt-3 rounded-xl border border-ink-100 bg-white p-3 text-sm text-ink-800 animate-scale-in" aria-live="polite">
            <div className="flex items-start gap-2"><AtlasMark size={22} label="Atlas" /><p className="flex-1 whitespace-pre-wrap">{reply.text}</p>
              <button onClick={() => setReply(null)} className="btn-icon h-6 w-6" aria-label={t('common.close', lang as 'fr')}><X size={13} /></button></div>
            {reply.route && <Link to={reply.route} className="mt-2 inline-block text-xs font-semibold text-primary-700 hover:underline">{t('common.view', lang as 'fr')}</Link>}
          </div>
        )}
        {!hidden && (
          <div className="mt-4 flex gap-2">
            <button onClick={() => ask(recapPrompt)} disabled={busy} className="btn btn-sm bg-ink-950 text-white hover:bg-ink-800">{busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {L('Générer le récap', 'Generate recap')}</button>
            <button onClick={() => { setHidden(true); try { sessionStorage.setItem(KEY, '1'); } catch { /* private mode */ } }} className="btn-secondary btn-sm">{L('Plus tard', 'Later')}</button>
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); ask(q); }} className="mt-3 flex items-center gap-2 rounded-lg border border-ink-200 bg-white p-1 focus-within:border-primary-400">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('dash.askPlaceholder', lang as 'fr')} aria-label={t('dash.askAtlas', lang as 'fr')} className="min-w-0 flex-1 bg-transparent px-2 py-1 text-sm focus:outline-none" />
          <button type="submit" disabled={busy || !q.trim()} className="btn-primary btn-sm">{t('dash.run', lang as 'fr')}</button>
        </form>
      </div>
    </section>
  );
}
