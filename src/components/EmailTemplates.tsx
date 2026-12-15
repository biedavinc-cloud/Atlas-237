import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';

export interface EmailTemplate { id: string; name: string; subject: string; body: string }

/** Variables a template can use. Values come from the record being written to and the signed-in agent. */
export const TEMPLATE_VARIABLES: { key: string; fr: string; en: string }[] = [
  { key: 'first_name', fr: 'Prénom du client', en: 'Client first name' },
  { key: 'last_name', fr: 'Nom du client', en: 'Client last name' },
  { key: 'full_name', fr: 'Nom complet du client', en: 'Client full name' },
  { key: 'company', fr: 'Société du client', en: 'Client company' },
  { key: 'agent_name', fr: 'Votre nom', en: 'Your name' },
  { key: 'agent_email', fr: 'Votre e-mail', en: 'Your e-mail' },
  { key: 'workspace', fr: 'Nom de votre entreprise', en: 'Your company name' },
];

/** Replaces {{variable}} (spaces allowed inside the braces); unknown or empty variables become ''. */
export function fillTemplate(text: string, vars: Record<string, string | null | undefined>): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k: string) => String(vars[k.toLowerCase()] ?? '').trim());
}

/** Values for the current agent and workspace, plus the client's name (and company when known). */
export function useTemplateVars(client: { name?: string | null; first_name?: string | null; last_name?: string | null; company?: string | null }) {
  const { profile, organization, user } = useAuth() as unknown as {
    profile?: { full_name?: string | null; first_name?: string | null; last_name?: string | null; email?: string | null } | null;
    organization?: { name?: string | null } | null; user?: { email?: string | null } | null;
  };
  const parts = String(client.name || '').trim().split(/\s+/).filter(Boolean);
  const first = client.first_name ?? parts[0] ?? '';
  const last = client.last_name ?? parts.slice(1).join(' ');
  const agent = profile?.full_name || [profile?.first_name, profile?.last_name].filter(Boolean).join(' ');
  return {
    first_name: first, last_name: last, full_name: [first, last].filter(Boolean).join(' ') || client.name || '',
    company: client.company || '', agent_name: agent || '', agent_email: profile?.email || user?.email || '',
    workspace: organization?.name || '',
  };
}

let cache: { org: string; at: number; list: EmailTemplate[] } | null = null;
export const resetEmailTemplatesCache = () => { cache = null; };

/** The workspace's e-mail templates (cached for a minute). */
export function useEmailTemplates(reloadKey = 0): EmailTemplate[] | null {
  const { organization } = useAuth();
  const org = organization?.id || '';
  const [list, setList] = useState<EmailTemplate[] | null>(cache && cache.org === org ? cache.list : null);
  useEffect(() => {
    if (!org) return;
    if (!reloadKey && cache && cache.org === org && Date.now() - cache.at < 60_000) { setList(cache.list); return; }
    let alive = true;
    supabase.from('email_templates').select('id, name, subject, body').order('name').then(({ data }) => {
      const l = (data || []) as EmailTemplate[];
      cache = { org, at: Date.now(), list: l };
      if (alive) setList(l);
    });
    return () => { alive = false; };
  }, [org, reloadKey]);
  return list;
}

/** "Template" picker for a composer. Renders nothing when the workspace has no template. */
export function TemplatePicker({ fr, onPick, className = '' }: { fr: boolean; onPick: (t: EmailTemplate) => void; className?: string }) {
  const templates = useEmailTemplates();
  if (!templates || templates.length === 0) return null;
  return (
    <label className={`flex items-center gap-2 text-sm text-ink-600 ${className}`}>
      <FileText size={14} className="shrink-0 text-ink-400" aria-hidden />
      <select className="input h-9 text-sm" value="" onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) onPick(t); }} aria-label={fr ? 'Utiliser un modèle' : 'Use a template'}>
        <option value="">{fr ? 'Utiliser un modèle…' : 'Use a template…'}</option>
        {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
  );
}
