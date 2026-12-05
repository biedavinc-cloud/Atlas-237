import { useCallback, useEffect, useState } from 'react';
import { Handshake, Loader2, Mail, Phone, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { Modal } from '@/components/Modal';

type Inquiry = {
  id: string; full_name: string; company: string; email: string; phone: string | null; country: string | null;
  team_size: string | null; message: string | null; language: string; org_id: string | null; source: string;
  status: 'new' | 'contacted' | 'negotiating' | 'won' | 'lost'; agreed_price_usd: number | null;
  agreed_cycle: 'monthly' | 'annual' | 'custom' | null; admin_notes: string | null; created_at: string;
  organizations?: { name: string; plan: string } | null;
};

const STATUSES = ['new', 'contacted', 'negotiating', 'won', 'lost'] as const;
const LABEL: Record<string, { fr: string; en: string; cls: string }> = {
  new: { fr: 'Nouvelle', en: 'New', cls: 'bg-primary-50 text-primary-700' },
  contacted: { fr: 'Contactée', en: 'Contacted', cls: 'bg-warning-50 text-warning-700' },
  negotiating: { fr: 'Négociation', en: 'Negotiating', cls: 'bg-accent-50 text-accent-700' },
  won: { fr: 'Gagnée', en: 'Won', cls: 'bg-success-50 text-success-700' },
  lost: { fr: 'Perdue', en: 'Lost', cls: 'bg-ink-100 text-ink-600' },
};

/**
 * /super-admin/sales — Enterprise "Contact sales" requests. The team records
 * the negotiated price and activates the workspace: plan → enterprise (full
 * access, white label; never super admin) until the date agreed.
 */
export function SalesInquiriesPage() {
  const { language } = useAuth();
  const fr = language === 'fr';
  const [notice, setNotice] = useState('');
  const [rows, setRows] = useState<Inquiry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('open');
  const [edit, setEdit] = useState<Inquiry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    let q = supabase.from('sales_inquiries').select('*, organizations(name, plan)').order('created_at', { ascending: false }).limit(200);
    if (filter === 'open') q = q.in('status', ['new', 'contacted', 'negotiating']);
    else if (filter !== 'all') q = q.eq('status', filter);
    const { data } = await q;
    setRows((data as Inquiry[]) || []);
    setLoading(false);
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-ink-900"><Handshake size={22} className="text-primary-600" /> {fr ? 'Demandes Enterprise' : 'Enterprise requests'}</h1>
          <p className="mt-1 text-sm text-ink-500">{fr ? 'Formulaire « Contacter les ventes » : fixez le prix avec le client puis activez son accès complet.' : '“Contact sales” form: agree the price with the customer, then activate full access.'}</p>
        </div>
        <div className="flex items-center gap-2">
          <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={fr ? 'Filtrer' : 'Filter'}>
            <option value="open">{fr ? 'En cours' : 'Open'}</option>
            {STATUSES.map((s) => <option key={s} value={s}>{LABEL[s][fr ? 'fr' : 'en']}</option>)}
            <option value="all">{fr ? 'Toutes' : 'All'}</option>
          </select>
          <button className="btn-icon" onClick={load} aria-label={fr ? 'Actualiser' : 'Refresh'}><RefreshCw size={16} /></button>
        </div>
      </div>

      {notice && <p className="rounded-lg bg-success-50 px-4 py-2 text-sm text-success-700" role="status">{notice}</p>}
      <div className="card overflow-hidden">
        {loading ? <div className="p-10 text-center"><Loader2 className="mx-auto animate-spin text-ink-400" /></div>
          : rows.length === 0 ? <p className="p-10 text-center text-sm text-ink-500">{fr ? 'Aucune demande pour ce filtre.' : 'No requests for this filter.'}</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead><tr className="border-b border-ink-100 bg-ink-50/60 text-left">
                  <th className="th">{fr ? 'Date' : 'Date'}</th><th className="th">{fr ? 'Entreprise' : 'Company'}</th><th className="th">{fr ? 'Contact' : 'Contact'}</th>
                  <th className="th">{fr ? 'Équipe' : 'Team'}</th><th className="th">{fr ? 'Statut' : 'Status'}</th><th className="th">{fr ? 'Prix convenu' : 'Agreed price'}</th>
                </tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="cursor-pointer border-b border-ink-50 hover:bg-ink-50/50" onClick={() => setEdit(r)}>
                      <td className="px-4 py-3 text-ink-500">{new Date(r.created_at).toLocaleDateString(fr ? 'fr-FR' : 'en-GB')}</td>
                      <td className="px-4 py-3"><span className="font-medium text-ink-900">{r.company}</span>{r.organizations && <span className="block text-xs text-ink-500">{fr ? 'Espace' : 'Workspace'} : {r.organizations.name} · {r.organizations.plan}</span>}</td>
                      <td className="px-4 py-3"><span className="block text-ink-800">{r.full_name}</span><span className="text-xs text-ink-500">{r.email}</span></td>
                      <td className="px-4 py-3 text-ink-600">{r.team_size || '—'}</td>
                      <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${LABEL[r.status].cls}`}>{LABEL[r.status][fr ? 'fr' : 'en']}</span></td>
                      <td className="px-4 py-3 text-ink-700">{r.agreed_price_usd != null ? `$${r.agreed_price_usd} / ${r.agreed_cycle === 'annual' ? (fr ? 'an' : 'yr') : r.agreed_cycle === 'custom' ? (fr ? 'contrat' : 'contract') : (fr ? 'mois' : 'mo')}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
      {edit && <InquiryModal inquiry={edit} fr={fr} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); load(); setNotice(m); }} />}
    </div>
  );
}

function InquiryModal({ inquiry, fr, onClose, onSaved }: { inquiry: Inquiry; fr: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const [err, setErr] = useState('');
  const [form, setForm] = useState({
    status: inquiry.status, agreed_price_usd: inquiry.agreed_price_usd?.toString() || '', agreed_cycle: inquiry.agreed_cycle || 'monthly',
    admin_notes: inquiry.admin_notes || '', org_id: inquiry.org_id || '',
  });
  const [orgQuery, setOrgQuery] = useState('');
  const [orgs, setOrgs] = useState<{ id: string; name: string; plan: string }[]>([]);
  const [until, setUntil] = useState(() => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (orgQuery.trim().length < 2) { setOrgs([]); return; }
    const h = setTimeout(async () => {
      const { data } = await supabase.from('organizations').select('id, name, plan').ilike('name', `%${orgQuery.trim()}%`).limit(8);
      setOrgs(data || []);
    }, 250);
    return () => clearTimeout(h);
  }, [orgQuery]);

  async function save(activate = false) {
    setBusy(true);
    const price = form.agreed_price_usd.trim() === '' ? null : Number(form.agreed_price_usd);
    if (price !== null && (!Number.isFinite(price) || price < 0)) { setErr(fr ? 'Prix invalide' : 'Invalid price'); setBusy(false); return; }
    if (activate) {
      if (!form.org_id) { setErr(fr ? 'Choisissez l’espace du client.' : 'Choose the customer’s workspace.'); setBusy(false); return; }
      const { error: e1 } = await supabase.rpc('admin_set_org_plan', { target_org_id: form.org_id, new_plan: 'enterprise' });
      const { error: e2 } = e1 ? { error: null } : await supabase.rpc('admin_set_org_access_until', { target_org_id: form.org_id, until_ts: new Date(`${until}T23:59:59Z`).toISOString() });
      if (e1 || e2) { setErr((e1 || e2)!.message); setBusy(false); return; }
    }
    const { error } = await supabase.from('sales_inquiries').update({
      status: activate ? 'won' : form.status, agreed_price_usd: price, agreed_cycle: form.agreed_cycle,
      admin_notes: form.admin_notes || null, org_id: form.org_id || null,
    }).eq('id', inquiry.id);
    setBusy(false);
    if (error) { setErr(error.message); return; }
    onSaved(activate ? (fr ? 'Accès Enterprise activé.' : 'Enterprise access activated.') : (fr ? 'Demande enregistrée.' : 'Request saved.'));
  }

  return (
    <Modal open onClose={onClose} title={`${inquiry.company} — ${inquiry.full_name}`} size="lg">
      <div className="space-y-5">
        <div className="grid gap-2 rounded-lg bg-ink-50 p-4 text-sm sm:grid-cols-2">
          <a href={`mailto:${inquiry.email}`} className="flex items-center gap-2 text-primary-700 hover:underline"><Mail size={14} /> {inquiry.email}</a>
          {inquiry.phone && <a href={`tel:${inquiry.phone}`} className="flex items-center gap-2 text-primary-700 hover:underline"><Phone size={14} /> {inquiry.phone}</a>}
          <span className="text-ink-600">{fr ? 'Pays' : 'Country'} : {inquiry.country || '—'}</span>
          <span className="text-ink-600">{fr ? 'Équipe' : 'Team'} : {inquiry.team_size || '—'} · {inquiry.language.toUpperCase()}</span>
          {inquiry.message && <p className="whitespace-pre-wrap text-ink-800 sm:col-span-2">{inquiry.message}</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="text-sm font-medium text-ink-700" htmlFor="si-status">{fr ? 'Statut' : 'Status'}</label>
            <select id="si-status" className="input mt-1" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Inquiry['status'] })}>
              {STATUSES.map((s) => <option key={s} value={s}>{LABEL[s][fr ? 'fr' : 'en']}</option>)}
            </select>
          </div>
          <div>
            <label className="text-sm font-medium text-ink-700" htmlFor="si-price">{fr ? 'Prix convenu (USD)' : 'Agreed price (USD)'}</label>
            <input id="si-price" type="number" min="0" step="1" className="input mt-1" value={form.agreed_price_usd} onChange={(e) => setForm({ ...form, agreed_price_usd: e.target.value })} />
          </div>
          <div>
            <label className="text-sm font-medium text-ink-700" htmlFor="si-cycle">{fr ? 'Périodicité' : 'Billing'}</label>
            <select id="si-cycle" className="input mt-1" value={form.agreed_cycle} onChange={(e) => setForm({ ...form, agreed_cycle: e.target.value as 'monthly' })}>
              <option value="monthly">{fr ? 'Mensuel' : 'Monthly'}</option><option value="annual">{fr ? 'Annuel' : 'Annual'}</option><option value="custom">{fr ? 'Contrat' : 'Contract'}</option>
            </select>
          </div>
        </div>
        <div>
          <label className="text-sm font-medium text-ink-700" htmlFor="si-notes">{fr ? 'Notes internes' : 'Internal notes'}</label>
          <textarea id="si-notes" rows={3} className="input mt-1" value={form.admin_notes} onChange={(e) => setForm({ ...form, admin_notes: e.target.value })} />
        </div>

        <div className="rounded-lg border border-ink-100 p-4">
          <p className="flex items-center gap-2 font-semibold text-ink-900"><ShieldCheck size={16} className="text-success-600" /> {fr ? 'Activer l’accès complet' : 'Activate full access'}</p>
          <p className="mt-1 text-xs text-ink-500">{fr ? 'Passe l’espace au plan Enterprise (tous les modules, marque blanche) jusqu’à la date choisie. Ne donne jamais d’accès Super Admin.' : 'Moves the workspace to Enterprise (every module, white label) until the chosen date. Never grants Super Admin access.'}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-sm font-medium text-ink-700" htmlFor="si-org">{fr ? 'Espace du client' : 'Customer workspace'}</label>
              {form.org_id ? (
                <div className="mt-1 flex items-center justify-between rounded-lg border border-ink-200 px-3 py-2 text-sm">
                  <span>{inquiry.organizations?.name && inquiry.org_id === form.org_id ? inquiry.organizations.name : orgs.find((o) => o.id === form.org_id)?.name || form.org_id.slice(0, 8)}</span>
                  <button type="button" className="text-xs text-primary-700 hover:underline" onClick={() => setForm({ ...form, org_id: '' })}>{fr ? 'Changer' : 'Change'}</button>
                </div>
              ) : (
                <>
                  <input id="si-org" className="input mt-1" placeholder={fr ? 'Rechercher par nom…' : 'Search by name…'} value={orgQuery} onChange={(e) => setOrgQuery(e.target.value)} />
                  {orgs.length > 0 && (
                    <ul className="mt-1 max-h-40 overflow-auto rounded-lg border border-ink-100 bg-white text-sm shadow-pop">
                      {orgs.map((o) => <li key={o.id}><button type="button" className="w-full px-3 py-2 text-left hover:bg-ink-50" onClick={() => { setForm({ ...form, org_id: o.id }); setOrgQuery(''); }}>{o.name} <span className="text-xs text-ink-400">{o.plan}</span></button></li>)}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div>
              <label className="text-sm font-medium text-ink-700" htmlFor="si-until">{fr ? 'Accès jusqu’au' : 'Access until'}</label>
              <input id="si-until" type="date" className="input mt-1" value={until} onChange={(e) => setUntil(e.target.value)} />
            </div>
          </div>
        </div>

        {err && <p className="rounded-lg bg-error-50 px-3 py-2 text-sm text-error-700" role="alert">{err}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn-secondary" onClick={() => save(false)} disabled={busy}><Save size={15} /> {fr ? 'Enregistrer' : 'Save'}</button>
          <button className="btn-primary" onClick={() => save(true)} disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />} {fr ? 'Activer Enterprise' : 'Activate Enterprise'}</button>
        </div>
      </div>
    </Modal>
  );
}
