import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { loadPublicConfig, publicKey } from '@/lib/platformConfig';

/**
 * <slug>.liafrik.com (Pro/Enterprise "dedicated address"): the same app,
 * served on the organization's own subdomain. The landing page is skipped
 * and the sign-in page shows the organization's name and logo
 * (get_org_public_profile, which only answers for Pro/Enterprise orgs).
 */
const NOT_TENANT = new Set(['atlas', 'www', 'app', 'api', 'in', 'mail']);

export function tenantSlugFromHost(host = typeof window !== 'undefined' ? window.location.hostname : ''): string | null {
  const root = publicKey('TENANT_ROOT_DOMAIN', 'liafrik.com')!.toLowerCase();
  const h = host.toLowerCase();
  if (!h.endsWith(`.${root}`)) return null;
  const sub = h.slice(0, -(root.length + 1));
  if (!sub || sub.includes('.') || NOT_TENANT.has(sub)) return null;
  return sub;
}

/**
 * White label (Enterprise): the app served on the customer's own hostname
 * (crm.theircompany.com, a custom domain of the Pages project). Anything that
 * is not a platform host counts as a custom domain.
 */
const PLATFORM_HOSTS = /(^|\.)(liafrik\.com|pages\.dev|localhost)$|^127\.0\.0\.1$|^\[?::1\]?$/;
export function customDomainFromHost(host = typeof window !== 'undefined' ? window.location.hostname : ''): string | null {
  const h = host.toLowerCase();
  if (!h || PLATFORM_HOSTS.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return null;
  return h;
}
/** Company host (own subdomain or own domain): skip the marketing site. */
export const isTenantHost = () => Boolean(tenantSlugFromHost() || customDomainFromHost());

export interface TenantProfile {
  name: string; logo_url: string | null; slug: string;
  brand_color?: string | null; favicon_url?: string | null; hide_platform_branding?: boolean; support_email?: string | null;
}

export function useTenantHost(): { slug: string | null; profile: TenantProfile | null; ready: boolean; whiteLabel: boolean } {
  const initial = tenantSlugFromHost() || customDomainFromHost();
  const [state, setState] = useState<{ slug: string | null; profile: TenantProfile | null; ready: boolean }>({ slug: tenantSlugFromHost(), profile: null, ready: !initial });
  useEffect(() => {
    let alive = true;
    loadPublicConfig().then(async () => {
      const slug = tenantSlugFromHost();
      const custom = customDomainFromHost();
      if (!slug && !custom) { if (alive) setState({ slug: null, profile: null, ready: true }); return; }
      const { data } = custom
        ? await supabase.rpc('get_org_public_profile_by_host', { p_host: custom })
        : await supabase.rpc('get_org_public_profile', { p_slug: slug });
      const profile = (data as TenantProfile) || null;
      if (profile) applyPublicBranding(profile);
      if (alive) setState({ slug: profile?.slug || slug, profile, ready: true });
    });
    return () => { alive = false; };
  }, []);
  return { ...state, whiteLabel: Boolean(state.profile?.hide_platform_branding) };
}

/** Tab title, favicon and theme colour of a white-label sign-in page. */
export function applyPublicBranding(p: TenantProfile) {
  if (!p.hide_platform_branding && !p.favicon_url && !p.brand_color) return;
  if (p.favicon_url) setFavicon(p.favicon_url);
  if (p.brand_color) {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.brand_color);
    injectBrandColor(p.brand_color);
  }
  if (p.hide_platform_branding) document.title = p.name;
}

export function setFavicon(url: string) {
  document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]').forEach((l) => l.setAttribute('href', url));
}

/** Re-colours the primary palette (buttons, links, accents) with the workspace colour. */
export function injectBrandColor(color: string | null) {
  const id = 'wl-brand-color';
  document.getElementById(id)?.remove();
  if (!color || !/^#[0-9a-fA-F]{6}$/.test(color)) return;
  const c = color;
  const mix = (pct: number, base: 'white' | 'black') => `color-mix(in srgb, ${c} ${pct}%, ${base})`;
  const css = `
.bg-primary-600,.btn-primary{background-color:${c}!important}
.hover\\:bg-primary-700:hover,.btn-primary:hover{background-color:${mix(85, 'black')}!important}
.bg-primary-700{background-color:${mix(85, 'black')}!important}
.bg-primary-500{background-color:${mix(90, 'white')}!important}
.bg-primary-50{background-color:${mix(8, 'white')}!important}
.bg-primary-100{background-color:${mix(16, 'white')}!important}
.text-primary-500,.text-primary-600,.text-primary-700{color:${c}!important}
.border-primary-600,.border-primary-300{border-color:${c}!important}
.ring-primary-100{--tw-ring-color:${mix(20, 'white')}!important}
.from-primary-600,.from-primary-700{--tw-gradient-from:${c} var(--tw-gradient-from-position)!important;--tw-gradient-to:${mix(0, 'white')} var(--tw-gradient-to-position)!important;--tw-gradient-stops:var(--tw-gradient-from),var(--tw-gradient-to)!important}
.to-primary-700,.to-primary-900{--tw-gradient-to:${mix(80, 'black')} var(--tw-gradient-to-position)!important}`;
  const el = document.createElement('style');
  el.id = id;
  el.textContent = css;
  document.head.appendChild(el);
}

/**
 * Inside the app: an Enterprise workspace with white-label settings gets its
 * colour, tab icon and name everywhere (any host), and no "Atlas" in the tab
 * title when platform mentions are hidden.
 */
export function useWorkspaceBrand(orgId: string | null | undefined, plan: string | null | undefined) {
  useEffect(() => {
    if (!orgId || plan !== 'enterprise') { injectBrandColor(null); return; }
    let alive = true;
    let observer: MutationObserver | null = null;
    supabase.from('org_white_label').select('brand_name, brand_color, favicon_url, hide_platform_branding').eq('org_id', orgId).maybeSingle().then(({ data }) => {
      if (!alive || !data) return;
      const wl = data as { brand_name: string | null; brand_color: string | null; favicon_url: string | null; hide_platform_branding: boolean };
      injectBrandColor(wl.brand_color);
      if (wl.favicon_url) setFavicon(wl.favicon_url);
      if (wl.hide_platform_branding && wl.brand_name) {
        const name = wl.brand_name;
        const fix = () => { if (/Atlas( CRM)?/.test(document.title)) document.title = document.title.replace(/Atlas( CRM)?/g, name); };
        fix();
        const title = document.querySelector('title');
        if (title) { observer = new MutationObserver(fix); observer.observe(title, { childList: true }); }
      }
    });
    return () => { alive = false; observer?.disconnect(); };
  }, [orgId, plan]);
}
