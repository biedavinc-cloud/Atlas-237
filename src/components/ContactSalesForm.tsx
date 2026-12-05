import { useState } from 'react';
import { CheckCircle2, Loader2, Send } from 'lucide-react';
import { callFunction } from '@/lib/functions';

type Props = {
  lang: 'fr' | 'en';
  source?: string;
  defaults?: { full_name?: string; company?: string; email?: string; phone?: string; country?: string };
};

const SIZES = ['1–10', '11–50', '51–200', '201–1000', '1000+'];

/**
 * Enterprise "Contact sales" form. Saved through the sales-inquiry edge
 * function (works signed in or out); the sales team then sets the price and
 * activates full access from Super Admin.
 */
export function ContactSalesForm({ lang, source = 'pricing', defaults = {} }: Props) {
  const fr = lang === 'fr';
  const [form, setForm] = useState({
    full_name: defaults.full_name || '', company: defaults.company || '', email: defaults.email || '',
    phone: defaults.phone || '', country: defaults.country || '', team_size: '', message: '', website: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const r = await callFunction('sales-inquiry', { ...form, language: lang, source });
    setBusy(false);
    if (r.ok) setDone(true);
    else setError(r.msg || (fr ? 'Envoi impossible. Écrivez-nous à sales@liafrik.com.' : 'Could not send. Write to us at sales@liafrik.com.'));
  }

  if (done) {
    return (
      <div className="rounded-xl border border-success-200 bg-success-50 p-6 text-center" role="status">
        <CheckCircle2 size={32} className="mx-auto text-success-600" />
        <p className="mt-3 text-lg font-bold text-ink-900">{fr ? 'Demande envoyée' : 'Request sent'}</p>
        <p className="mt-1 text-sm text-ink-600">
          {fr ? 'Notre équipe commerciale vous répond sous un jour ouvré pour fixer avec vous le tarif et activer votre accès complet.' : 'Our sales team will reply within one business day to agree your pricing and activate your full access.'}
        </p>
      </div>
    );
  }

  const label = 'block text-sm font-medium text-ink-700';
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label htmlFor="cs-name" className={label}>{fr ? 'Nom complet' : 'Full name'} *</label><input id="cs-name" required autoComplete="name" className="input mt-1" value={form.full_name} onChange={set('full_name')} /></div>
        <div><label htmlFor="cs-company" className={label}>{fr ? 'Entreprise' : 'Company'} *</label><input id="cs-company" required autoComplete="organization" className="input mt-1" value={form.company} onChange={set('company')} /></div>
        <div><label htmlFor="cs-email" className={label}>{fr ? 'E-mail professionnel' : 'Work e-mail'} *</label><input id="cs-email" type="email" required autoComplete="email" className="input mt-1" value={form.email} onChange={set('email')} /></div>
        <div><label htmlFor="cs-phone" className={label}>{fr ? 'Téléphone' : 'Phone'}</label><input id="cs-phone" type="tel" autoComplete="tel" className="input mt-1" value={form.phone} onChange={set('phone')} /></div>
        <div><label htmlFor="cs-country" className={label}>{fr ? 'Pays' : 'Country'}</label><input id="cs-country" autoComplete="country-name" className="input mt-1" value={form.country} onChange={set('country')} /></div>
        <div>
          <label htmlFor="cs-size" className={label}>{fr ? 'Taille de l’équipe' : 'Team size'}</label>
          <select id="cs-size" className="input mt-1" value={form.team_size} onChange={set('team_size')}>
            <option value="">{fr ? 'Choisir' : 'Choose'}</option>
            {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="cs-msg" className={label}>{fr ? 'Vos besoins' : 'What you need'}</label>
        <textarea id="cs-msg" rows={4} className="input mt-1" value={form.message} onChange={set('message')}
          placeholder={fr ? 'Nombre d’utilisateurs, centre d’appels, domaine en marque blanche, intégrations…' : 'Number of users, call center, white-label domain, integrations…'} />
      </div>
      {/* Honeypot: hidden from people, filled by bots. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label>
      </div>
      {error && <p className="rounded-lg bg-error-50 px-3 py-2 text-sm text-error-700" role="alert">{error}</p>}
      <button type="submit" disabled={busy} className="btn-primary w-full justify-center">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} {fr ? 'Envoyer la demande' : 'Send request'}
      </button>
      <p className="text-center text-xs text-ink-400">{fr ? 'Ou écrivez directement à sales@liafrik.com' : 'Or write directly to sales@liafrik.com'}</p>
    </form>
  );
}
