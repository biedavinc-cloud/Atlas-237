// Plan-based feature gating — ensures module access matches subscription plan.
// Coherent with the pricing grid advertised on the landing page.

import type { Plan } from '@/types';
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';

/**
 * Central hook for plan-based feature gating. Super admins (and platform
 * staff exempted from billing) always pass every check — they should never
 * be blocked from any module regardless of which organization's plan they're
 * viewing. Every page that gates a feature by plan should use this instead
 * of calling hasFeature()/getPlanFeatures() directly, so the bypass logic
 * lives in exactly one place.
 */
export function usePlanAccess() {
  const { organization, isSuperAdmin, isPlatformExempt } = useAuth();
  const plan = organization?.plan || 'starter';
  const exempt = isSuperAdmin || isPlatformExempt;
  const features = exempt ? UNLIMITED_FEATURES : getPlanFeatures(plan);
  // Stable identity: pages list hasFeature in useEffect deps. A new function
  // on every render made those effects reload forever for allowed users
  // (white label tab, distribution, performance, reviews never finished loading).
  const has = useCallback(
    (feature: keyof Omit<PlanFeatures, 'maxContacts' | 'maxAIEmployees' | 'maxUsers'>) => (exempt ? true : hasFeature(plan, feature)),
    [exempt, plan],
  );
  return useMemo(() => ({ plan, isSuperAdmin, isPlatformExempt, features, hasFeature: has }), [plan, isSuperAdmin, isPlatformExempt, features, has]);
}

const UNLIMITED_FEATURES: PlanFeatures = {
  maxContacts: 'unlimited',
  maxAIEmployees: 'unlimited',
  maxUsers: 'unlimited',
  advancedAnalytics: true,
  apiAccess: true,
  webhooks: true,
  customDashboards: true,
  customBranding: true,
  ssoSaml: true,
  customAITraining: true,
  prioritySupport: true,
  dedicatedManager: true,
  sla: true,
  reviews: true,
  workspaceControls: true,
  liveEvents: true,
  brokerage: true,
  exportData: true,
  customRoles: true,
  salesCodeTracking: true,
  quotesInvoicing: true,
  tickets: true,
  knowledgeBase: true,
  workflowAutomation: true,
  auditLog: true,
  whiteLabel: true,
};



export interface PlanFeatures {
  maxContacts: number | 'unlimited';
  maxAIEmployees: number | 'unlimited';
  maxUsers: number | 'unlimited';
  advancedAnalytics: boolean;
  apiAccess: boolean;
  webhooks: boolean;
  customDashboards: boolean;
  customBranding: boolean;
  ssoSaml: boolean;
  customAITraining: boolean;
  prioritySupport: boolean;
  dedicatedManager: boolean;
  sla: boolean;
  /** Review requests + public review page (Growth+). */
  reviews: boolean;
  /** Contact masking, portfolios, distribution, team performance, custom fields, dedicated address (Pro+). */
  workspaceControls: boolean;
  /** Live customer events from outside platforms (Pro+). */
  liveEvents: boolean;
  /** Brokerage suite: traders, trading platforms, dialers & SIP, contact center (Pro & Enterprise). */
  brokerage: boolean;
  exportData: boolean;
  customRoles: boolean;
  salesCodeTracking: boolean;
  /** "Devis & facturation" / "Quotes & invoicing" on the pricing matrix — gates QuotesPage + InvoicesPage. */
  quotesInvoicing: boolean;
  /** "Tickets clients" / "Customer tickets" on the pricing matrix — gates TicketsPage. */
  tickets: boolean;
  /** "Base de connaissances" / "Knowledge base" on the pricing matrix — gates KnowledgeBasePage. */
  knowledgeBase: boolean;
  /** "Automations / workflows" on the pricing matrix — gates the Workflows page. */
  workflowAutomation: boolean;
  /** "Journal d'audit" / "Audit log" on the pricing matrix — gates AuditLogPage. */
  auditLog: boolean;
  /** Own domain, e-mails from own domain, full branding (Enterprise). */
  whiteLabel: boolean;
}

export const PLAN_FEATURES: Record<Plan, PlanFeatures> = {
  starter: {
    maxContacts: 'unlimited',
    maxAIEmployees: 5,
    maxUsers: 3,
    advancedAnalytics: false,
    apiAccess: false,
    webhooks: false,
    customDashboards: false,
    customBranding: false,
    ssoSaml: false,
    customAITraining: false,
    prioritySupport: false,
    dedicatedManager: false,
    sla: false,
    reviews: false,
    workspaceControls: false,
    liveEvents: false,
    brokerage: false,
    exportData: true,
    customRoles: false,
    salesCodeTracking: false,
    quotesInvoicing: false,
    tickets: false,
    knowledgeBase: false,
    workflowAutomation: false,
    auditLog: false,
    whiteLabel: false,
  },
  growth: {
    maxContacts: 'unlimited',
    maxAIEmployees: 15,
    maxUsers: 10,
    // Matches the "Analyses prédictives" row on the pricing matrix, which
    // advertises predictive analytics/AI Insights starting at Pro — not
    // Growth. Growth's own marketing copy ("Automatisation, campagnes et
    // croissance commerciale") never mentions analytics either; that's
    // Pro's headline ("Analyses IA, support prioritaire..."). Keep this
    // false unless the pricing table is updated to promise it at Growth.
    advancedAnalytics: false,
    apiAccess: true,
    webhooks: true,
    customDashboards: false,
    customBranding: true,
    ssoSaml: false,
    customAITraining: false,
    prioritySupport: true,
    dedicatedManager: false,
    sla: false,
    reviews: true,
    workspaceControls: false,
    liveEvents: false,
    brokerage: false,
    exportData: true,
    customRoles: true,
    salesCodeTracking: true,
    quotesInvoicing: true,
    tickets: true,
    knowledgeBase: false,
    workflowAutomation: true,
    auditLog: true,
    whiteLabel: false,
  },
  pro: {
    maxContacts: 'unlimited',
    maxAIEmployees: 'unlimited',
    maxUsers: 25,
    advancedAnalytics: true,
    apiAccess: true,
    webhooks: true,
    customDashboards: true,
    customBranding: true,
    ssoSaml: true,
    customAITraining: false,
    prioritySupport: true,
    dedicatedManager: false,
    sla: true,
    reviews: true,
    workspaceControls: true,
    liveEvents: true,
    brokerage: true,
    exportData: true,
    customRoles: true,
    salesCodeTracking: true,
    quotesInvoicing: true,
    tickets: true,
    knowledgeBase: true,
    workflowAutomation: true,
    auditLog: true,
    whiteLabel: false,
  },
  enterprise: {
    maxContacts: 'unlimited',
    maxAIEmployees: 'unlimited',
    maxUsers: 'unlimited',
    advancedAnalytics: true,
    apiAccess: true,
    webhooks: true,
    customDashboards: true,
    customBranding: true,
    ssoSaml: true,
    customAITraining: true,
    prioritySupport: true,
    dedicatedManager: true,
    sla: true,
    reviews: true,
    workspaceControls: true,
    liveEvents: true,
    brokerage: true,
    exportData: true,
    customRoles: true,
    salesCodeTracking: true,
    quotesInvoicing: true,
    tickets: true,
    knowledgeBase: true,
    workflowAutomation: true,
    auditLog: true,
    whiteLabel: true,
  },
};

export const PLAN_PRICES: Record<Plan, { monthly: number; annual: number; label: string }> = {
  starter: { monthly: 19, annual: 190, label: 'Starter' },
  growth: { monthly: 49, annual: 490, label: 'Growth' },
  pro: { monthly: 119, annual: 1190, label: 'Pro' },
  // Enterprise is sold through the sales team at a negotiated price (no
  // public price, no self-serve checkout). These figures only exist so the
  // payment functions can still settle a renewal for a legacy subscriber.
  enterprise: { monthly: 219, annual: 2190, label: 'Enterprise' },
};

/** Plans sold through "Contact sales" instead of a public price. */
export const CONTACT_SALES_PLANS: Plan[] = ['enterprise'];
export const isContactSalesPlan = (plan: Plan) => CONTACT_SALES_PLANS.includes(plan);

export function getPlanFeatures(plan: Plan): PlanFeatures {
  return PLAN_FEATURES[plan] || PLAN_FEATURES.starter;
}

export function hasFeature(plan: Plan, feature: keyof PlanFeatures): boolean {
  const features = getPlanFeatures(plan);
  return Boolean(features[feature]);
}

export function featureGated(plan: Plan, feature: keyof PlanFeatures): { allowed: boolean; upgradeTo?: Plan } {
  const features = getPlanFeatures(plan);
  if (features[feature]) return { allowed: true };
  // Suggest minimum plan for this feature
  const planOrder: Plan[] = ['starter', 'growth', 'pro', 'enterprise'];
  for (const p of planOrder) {
    if (PLAN_FEATURES[p][feature]) return { allowed: false, upgradeTo: p };
  }
  return { allowed: false };
}
