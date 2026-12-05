import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Globe, Mail, ShieldCheck, Users } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { Logo } from '@/components/Logo';
import { ContactSalesForm } from '@/components/ContactSalesForm';
import { useHreflangLinks } from '@/lib/useHreflang';
import type { Language } from '@/lib/i18n';

/** /contact-sales and /en/contact-sales: Enterprise is priced with the customer. */
export function ContactSalesPage({ lang: urlLang }: { lang?: Language }) {
  const { language, setLanguage, session, loading, profile, organization } = useAuth();
  const lang: 'fr' | 'en' = (urlLang || 'fr') === 'en' ? 'en' : 'fr';
  const fr = lang === 'fr';
  useHreflangLinks('/contact-sales');
  useEffect(() => { if (!loading && !session && lang !== language) setLanguage(lang); }, [lang, language, setLanguage, loading, session]);
  useEffect(() => {
    document.title = fr ? 'Contacter les ventes — Atlas Enterprise' : 'Contact sales — Atlas Enterprise';
  }, [fr]);

  const points = [
    { icon: ShieldCheck, t: fr ? 'Accès complet' : 'Full access', d: fr ? 'Tous les modules et toutes les limites levées : utilisateurs, contacts et agents IA illimités.' : 'Every module, every limit lifted: unlimited users, contacts and AI agents.' },
    { icon: Globe, t: fr ? 'Marque blanche' : 'White label', d: fr ? 'Votre espace sur votre propre domaine, à vos couleurs, sans mention de la plateforme.' : 'Your workspace on your own domain, in your colours, with no platform mention.' },
    { icon: Mail, t: fr ? 'E-mails depuis votre domaine' : 'E-mails from your domain', d: fr ? 'Vos clients reçoivent les e-mails de votre adresse, signée SPF et DKIM.' : 'Your customers receive e-mails from your own address, signed with SPF and DKIM.' },
    { icon: Users, t: fr ? 'Accompagnement dédié' : 'Dedicated support', d: fr ? 'Mise en place, import de vos données et un interlocuteur attitré.' : 'Setup, data import and a named contact person.' },
  ];

  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-ink-100 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <Link to={fr ? '/' : '/en'} className="flex items-center gap-2.5 font-bold text-ink-900"><Logo size={30} /> Atlas CRM</Link>
          <Link to={(fr ? '/' : '/en') + '#pricing'} className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-600 hover:text-ink-900"><ArrowLeft size={15} /> {fr ? 'Tarifs' : 'Pricing'}</Link>
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-10 px-6 py-12 lg:grid-cols-[1fr_1.1fr] lg:py-16">
        <section>
          <p className="text-sm font-semibold text-primary-600">Atlas Enterprise</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-ink-950 sm:text-4xl">{fr ? 'Un tarif fixé avec vous' : 'Pricing set with you'}</h1>
          <p className="mt-4 text-base leading-7 text-ink-600">
            {fr ? 'Enterprise n’a pas de prix public : nous partons de votre organisation (équipes, volumes, intégrations) pour vous proposer un tarif juste, puis nous activons l’accès complet à votre espace.' : 'Enterprise has no public price: we start from your organization (teams, volumes, integrations) to offer fair pricing, then activate full access to your workspace.'}
          </p>
          <ul className="mt-8 space-y-5">
            {points.map(({ icon: Icon, t, d }) => (
              <li key={t} className="flex gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-600"><Icon size={18} /></span>
                <span><span className="block font-semibold text-ink-900">{t}</span><span className="block text-sm leading-6 text-ink-600">{d}</span></span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card p-6 sm:p-8">
          <h2 className="text-lg font-bold text-ink-900">{fr ? 'Parlons de votre projet' : 'Tell us about your project'}</h2>
          <p className="mt-1 mb-6 text-sm text-ink-500">{fr ? 'Réponse sous un jour ouvré.' : 'Reply within one business day.'}</p>
          <ContactSalesForm lang={lang} source={session ? 'app' : 'pricing'} defaults={{
            full_name: [profile?.first_name, profile?.last_name].filter(Boolean).join(' '), email: profile?.email || '', company: organization?.name || '',
          }} />
        </section>
      </main>
    </div>
  );
}

export default ContactSalesPage;
