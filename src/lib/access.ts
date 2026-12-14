import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import type { PermissionModule } from '@/lib/rbac';

/**
 * Single access model for the app shell (menu, ⌘K palette, page guard).
 * A user can use a module when:
 *  - their base role (profiles.role) grants it by default (ROLE_DEFAULTS), or
 *  - one of their assigned RBAC roles (rbac_user_roles → rbac_permissions) lists it.
 * Owner and admin can do everything; platform staff (super admin / exempt) too.
 * The server keeps its own checks (RLS, edge functions): this layer makes the
 * interface match them instead of showing pages that would fail.
 */
export type AccessKey = PermissionModule | 'admin' | 'everyone';

const BUSINESS: PermissionModule[] = ['contacts', 'companies', 'leads', 'deals', 'invoices', 'reports'];
export const ROLE_DEFAULTS: Record<string, PermissionModule[]> = {
  manager: [...BUSINESS, 'team', 'traders', 'trading', 'finance', 'compliance', 'telephony', 'whatsapp', 'connectors'],
  qc: [...BUSINESS, 'traders', 'trading', 'compliance', 'telephony', 'whatsapp'],
  finance: ['contacts', 'companies', 'deals', 'invoices', 'reports', 'traders', 'trading', 'finance'],
  sales: ['contacts', 'companies', 'leads', 'deals', 'traders', 'telephony', 'whatsapp'],
  agent: ['contacts', 'companies', 'leads', 'deals', 'traders', 'telephony', 'whatsapp'],
  support: ['contacts', 'companies', 'traders', 'telephony', 'whatsapp'],
  marketing: ['contacts', 'companies', 'leads', 'reports'],
  // historical default role: keeps the CRM it always had, without the administration pages
  member: [...BUSINESS, 'traders', 'telephony', 'whatsapp'],
};

let cache: { user: string; modules: PermissionModule[] } | null = null;

export function useAccess() {
  const { profile, isSuperAdmin, isPlatformExempt } = useAuth();
  const role = profile?.role || 'member';
  const all = role === 'owner' || role === 'admin' || isSuperAdmin || isPlatformExempt;
  const [custom, setCustom] = useState<PermissionModule[]>(cache && cache.user === profile?.id ? cache.modules : []);
  useEffect(() => {
    if (!profile?.id || all) return;
    if (cache && cache.user === profile.id) { setCustom(cache.modules); return; }
    let alive = true;
    supabase.from('rbac_user_roles').select('role_id, rbac_roles(rbac_permissions(module))').eq('user_id', profile.id).then(({ data }) => {
      const mods = new Set<PermissionModule>();
      for (const r of (data || []) as { rbac_roles?: { rbac_permissions?: { module: PermissionModule }[] } | null }[]) {
        for (const p of r.rbac_roles?.rbac_permissions || []) mods.add(p.module);
      }
      cache = { user: profile.id, modules: [...mods] };
      if (alive) setCustom([...mods]);
    });
    return () => { alive = false; };
  }, [profile?.id, all]);

  return useMemo(() => {
    const allowed = new Set<PermissionModule>([...(ROLE_DEFAULTS[role] || ROLE_DEFAULTS.member), ...custom]);
    const can = (key: AccessKey | undefined) => {
      if (!key || key === 'everyone') return true;
      if (all) return true;
      if (key === 'admin') return false;
      return allowed.has(key);
    };
    return { can, isAdmin: all, role };
  }, [role, custom, all]);
}

/** Called after roles change (Permissions page) so the menu reflects them without a reload. */
export const resetAccessCache = () => { cache = null; };
