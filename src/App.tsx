import { isTenantHost } from '@/lib/tenantHost';
import { PwaUpdateToast } from '@/components/PwaPrompts';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { AuthPage } from '@/pages/AuthPage';
import { OAuthCallbackPage } from '@/pages/OAuthCallbackPage';
import { SetPasswordPage } from '@/pages/SetPasswordPage';
import { LandingPage } from '@/pages/LandingPage';
import type { LegalPage as LegalPageKey } from '@/pages/LegalPage';
const LegalPage = lazy(() => import('@/pages/LegalPage').then(m => ({ default: m.LegalPage })));
import { AppLayout } from '@/components/AppLayout';
import { IS_DEMO, enterDemo } from '@/lib/demo/mode';
import { Paywall } from '@/components/Paywall';
import { Loading } from '@/components/Loading';
import type { Language } from '@/lib/i18n';

// Lazy-load protected pages for faster initial load (smaller main bundle)
const ContactSalesPage = lazy(() => import('@/pages/ContactSalesPage').then(m => ({ default: m.ContactSalesPage })));
const SalesInquiriesPage = lazy(() => import('@/pages/SalesInquiriesPage').then(m => ({ default: m.SalesInquiriesPage })));
const PlatformKeysPage = lazy(() => import('@/pages/PlatformKeysPage').then(m => ({ default: m.PlatformKeysPage })));
const BrokerageOverviewPage = lazy(() => import('@/pages/BrokeragePages').then(m => ({ default: m.BrokerageOverviewPage })));
const TradersPage = lazy(() => import('@/pages/BrokeragePages').then(m => ({ default: m.TradersPage })));
const TraderProfilePage = lazy(() => import('@/pages/BrokeragePages').then(m => ({ default: m.TraderProfilePage })));
const TradingPlatformsPage = lazy(() => import('@/pages/ConnectorPages').then(m => ({ default: m.TradingPlatformsPage })));
const TelephonyPage = lazy(() => import('@/pages/ConnectorPages').then(m => ({ default: m.TelephonyPage })));
const WhatsAppNumbersPage = lazy(() => import('@/pages/ConnectorPages').then(m => ({ default: m.WhatsAppNumbersPage })));
const WhatsAppInboxPage = lazy(() => import('@/pages/WhatsAppInbox').then(m => ({ default: m.WhatsAppInboxPage })));
const ContactCenterPage = lazy(() => import('@/pages/ConnectorPages').then(m => ({ default: m.ContactCenterPage })));
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then(m => ({ default: m.DashboardPage })));
const AskAtlasPage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.AskAtlasPage })));
const NotificationsPage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.NotificationsPage })));
const AuditLogPage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.AuditLogPage })));
const SettingsPage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.SettingsPage })));
const BillingPage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.BillingPage })));
const UsagePage = lazy(() => import('@/pages/SystemPages').then(m => ({ default: m.UsagePage })));
const ContactsPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.ContactsPage })));
const CompaniesPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.CompaniesPage })));
const LeadsPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.LeadsPage })));
const DealsPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.DealsPage })));
const PipelinesPage = lazy(() => import('@/pages/PipelinePage').then(m => ({ default: m.PipelinesPage })));
const ActivitiesPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.ActivitiesPage })));
const CalendarPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.CalendarPage })));
const ContactDetailPage = lazy(() => import('@/pages/RecordPages').then(m => ({ default: m.ContactDetailPage })));
const CompanyDetailPage = lazy(() => import('@/pages/RecordPages').then(m => ({ default: m.CompanyDetailPage })));
const DealDetailPage = lazy(() => import('@/pages/RecordPages').then(m => ({ default: m.DealDetailPage })));
const LeadDetailPage = lazy(() => import('@/pages/RecordPages').then(m => ({ default: m.LeadDetailPage })));
const DocumentPage = lazy(() => import('@/pages/DocumentPage').then(m => ({ default: m.DocumentPage })));
const BlogIndexPage = lazy(() => import('@/pages/BlogPages').then(m => ({ default: m.BlogIndexPage })));
const BlogArticlePage = lazy(() => import('@/pages/BlogPages').then(m => ({ default: m.BlogArticlePage })));
const TasksPage = lazy(() => import('@/pages/CRMPages').then(m => ({ default: m.TasksPage })));
const WorkspaceSettingsPage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.WorkspaceSettingsPage })));
const LiveActivityPage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.LiveActivityPage })));
const DistributionPage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.DistributionPage })));
const PerformancePage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.PerformancePage })));
const ReviewsPage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.ReviewsPage })));
const SeoLandingPage = lazy(() => import('@/pages/SeoLandingPage').then(m => ({ default: m.SeoLandingPage })));
const PublicReviewPage = lazy(() => import('@/pages/WorkspacePages').then(m => ({ default: m.PublicReviewPage })));
const ProductsPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.ProductsPage })));
const QuotesPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.QuotesPage })));
const OrdersPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.OrdersPage })));
const InvoicesPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.InvoicesPage })));
const PaymentsPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.PaymentsPage })));
const MarketingPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.MarketingPage })));
const SupportPage = lazy(() => import('@/pages/BusinessPages').then(m => ({ default: m.SupportPage })));
const AIEmployeesPage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.AIEmployeesPage })));
const AITasksPage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.AITasksPage })));
const ApprovalsPage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.ApprovalsPage })));
const AIWorkflowsPage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.AIWorkflowsPage })));
const AIMemoryPage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.AIMemoryPage })));
const KnowledgeBasePage = lazy(() => import('@/pages/AIPages').then(m => ({ default: m.KnowledgeBasePage })));
const ReportsPage = lazy(() => import('@/pages/AnalyticsPages').then(m => ({ default: m.ReportsPage })));
const DashboardsPage = lazy(() => import('@/pages/AnalyticsPages').then(m => ({ default: m.DashboardsPage })));
const AIInsightsPage = lazy(() => import('@/pages/AnalyticsPages').then(m => ({ default: m.AIInsightsPage })));
const EmployeesPage = lazy(() => import('@/pages/TeamPages').then(m => ({ default: m.EmployeesPage })));
const TeamsPage = lazy(() => import('@/pages/TeamPages').then(m => ({ default: m.TeamsPage })));
const PermissionsPage = lazy(() => import('@/pages/TeamPages').then(m => ({ default: m.PermissionsPage })));
const MarketplacePage = lazy(() => import('@/pages/IntegrationPages').then(m => ({ default: m.MarketplacePage })));
const ConnectedAppsPage = lazy(() => import('@/pages/IntegrationPages').then(m => ({ default: m.ConnectedAppsPage })));
const APIWebhooksPage = lazy(() => import('@/pages/IntegrationPages').then(m => ({ default: m.APIWebhooksPage })));
const SuperAdminLayout = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminLayout })));
const SuperAdminDashboard = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminDashboard })));
const SuperAdminUsersPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminUsersPage })));
const SuperAdminSubscriptionsPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminSubscriptionsPage })));
const SuperAdminAnalyticsPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminAnalyticsPage })));
const SuperAdminEmployeesPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminEmployeesPage })));
const SuperAdminSalesCodesPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminSalesCodesPage })));
const SuperAdminPermissionsPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminPermissionsPage })));
const SuperAdminAuditPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminAuditPage })));
const SuperAdminStaffPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminStaffPage })));
const SuperAdminAccountingPage = lazy(() => import('@/pages/SuperAdminPages').then(m => ({ default: m.SuperAdminAccountingPage })));

const PageFallback = () => <div className="flex h-full items-center justify-center"><Loading /></div>;

function ProtectedRoutes() {
  const { session, loading } = useAuth();

  if (loading) return <Loading fullPage />;
  if (!session) return <Navigate to="/auth" replace />;

  return (
    <Paywall>
      <AppLayout>
        <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route index element={<DashboardPage />} />
        <Route path="ask-atlas" element={<AskAtlasPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        {/* CRM */}
        <Route path="contacts" element={<ContactsPage />} />
        <Route path="contacts/:id" element={<ContactDetailPage />} />
        <Route path="companies" element={<CompaniesPage />} />
        <Route path="companies/:id" element={<CompanyDetailPage />} />
        <Route path="leads" element={<LeadsPage />} />
        <Route path="leads/:id" element={<LeadDetailPage />} />
        <Route path="deals" element={<DealsPage />} />
        <Route path="deals/:id" element={<DealDetailPage />} />
        <Route path="pipelines" element={<PipelinesPage />} />
        <Route path="activities" element={<ActivitiesPage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="workspace" element={<WorkspaceSettingsPage />} />
        <Route path="live" element={<LiveActivityPage />} />
        <Route path="brokerage" element={<BrokerageOverviewPage />} />
        <Route path="traders" element={<TradersPage />} />
        <Route path="traders/:id" element={<TraderProfilePage />} />
        <Route path="trading-platforms" element={<TradingPlatformsPage />} />
        <Route path="telephony" element={<TelephonyPage />} />
        <Route path="whatsapp-numbers" element={<WhatsAppNumbersPage />} />
        <Route path="whatsapp" element={<WhatsAppInboxPage />} />
        <Route path="contact-center" element={<ContactCenterPage />} />
        <Route path="distribution" element={<DistributionPage />} />
        <Route path="performance" element={<PerformancePage />} />
        <Route path="reviews" element={<ReviewsPage />} />
        {/* Business */}
        <Route path="products" element={<ProductsPage />} />
        <Route path="quotes" element={<QuotesPage />} />
        <Route path="quotes/:id" element={<DocumentPage kind="quote" key="quote" />} />
        <Route path="orders" element={<OrdersPage />} />
        <Route path="invoices" element={<InvoicesPage />} />
        <Route path="invoices/:id" element={<DocumentPage kind="invoice" key="invoice" />} />
        <Route path="payments" element={<PaymentsPage />} />
        <Route path="marketing" element={<MarketingPage />} />
        <Route path="support" element={<SupportPage />} />
        {/* AI Workforce */}
        <Route path="ai-employees" element={<AIEmployeesPage />} />
        <Route path="ai-tasks" element={<AITasksPage />} />
        <Route path="ai-workflows" element={<AIWorkflowsPage />} />
        <Route path="ai-memory" element={<AIMemoryPage />} />
        <Route path="knowledge-base" element={<KnowledgeBasePage />} />
        {/* Analytics */}
        <Route path="reports" element={<ReportsPage />} />
        <Route path="dashboards" element={<DashboardsPage />} />
        <Route path="ai-insights" element={<AIInsightsPage />} />
        {/* Team */}
        <Route path="employees" element={<EmployeesPage />} />
        <Route path="teams" element={<TeamsPage />} />
        <Route path="permissions" element={<PermissionsPage />} />
        {/* Integrations */}
        <Route path="marketplace" element={<MarketplacePage />} />
        <Route path="connected-apps" element={<ConnectedAppsPage />} />
        <Route path="api-webhooks" element={<APIWebhooksPage />} />
        {/* System */}
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="audit-log" element={<AuditLogPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="usage" element={<UsagePage />} />
      </Routes>
        </Suspense>
      </AppLayout>
    </Paywall>
  );
}

function LandingRoutes({ lang }: { lang?: Language }) {
  const { session, loading, language, setLanguage } = useAuth();
  // Public URLs carry their language: "/…" is French, "/en/…" English.
  // A signed-in user is sent to the app in their own language instead.
  const want: Language = lang || 'fr';
  useEffect(() => { if (!loading && !session && want !== language) setLanguage(want); }, [want, language, setLanguage, loading, session]);
  if (loading) return <Loading fullPage />;
  if (session) return <Navigate to="/app" replace />;
  // A company's own address (societe.liafrik.com) goes straight to its sign-in.
  if (isTenantHost()) return <Navigate to="/auth" replace />;
  return <LandingPage />;
}

function AuthRoutes({ lang }: { lang?: Language }) {
  const { session, loading, language, setLanguage } = useAuth();
  // Public URLs carry their language: "/…" is French, "/en/…" English.
  // A signed-in user is sent to the app in their own language instead.
  const want: Language = lang || 'fr';
  useEffect(() => { if (!loading && !session && want !== language) setLanguage(want); }, [want, language, setLanguage, loading, session]);
  if (loading) return <Loading fullPage />;
  if (session) return <Navigate to="/app" replace />;
  return <AuthPage />;
}

export default function App() {
  return (
    <AuthProvider>
      <PwaUpdateToast />
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingRoutes />} />
          <Route path="/en" element={<LandingRoutes lang="en" />} />
          <Route path="/auth" element={<AuthRoutes />} />
          <Route path="/en/auth" element={<AuthRoutes lang="en" />} />
          <Route path="/auth/callback" element={<OAuthCallbackPage />} />
          <Route path="/auth/set-password" element={<SetPasswordPage />} />
          <Route path="/app/*" element={<ProtectedRoutes />} />
          <Route path="/super-admin" element={<SuperAdminRoute />}>
            <Route index element={<Suspense fallback={<PageFallback />}><SuperAdminDashboard /></Suspense>} />
            <Route path="users" element={<Suspense fallback={<PageFallback />}><SuperAdminUsersPage /></Suspense>} />
            <Route path="subscriptions" element={<Suspense fallback={<PageFallback />}><SuperAdminSubscriptionsPage /></Suspense>} />
            <Route path="analytics" element={<Suspense fallback={<PageFallback />}><SuperAdminAnalyticsPage /></Suspense>} />
            <Route path="employees" element={<Suspense fallback={<PageFallback />}><SuperAdminEmployeesPage /></Suspense>} />
            <Route path="sales-codes" element={<Suspense fallback={<PageFallback />}><SuperAdminSalesCodesPage /></Suspense>} />
            <Route path="permissions" element={<Suspense fallback={<PageFallback />}><SuperAdminPermissionsPage /></Suspense>} />
            <Route path="audit" element={<Suspense fallback={<PageFallback />}><SuperAdminAuditPage /></Suspense>} />
            <Route path="staff" element={<Suspense fallback={<PageFallback />}><SuperAdminStaffPage /></Suspense>} />
            <Route path="accounting" element={<Suspense fallback={<PageFallback />}><SuperAdminAccountingPage /></Suspense>} />
            <Route path="keys" element={<Suspense fallback={<PageFallback />}><PlatformKeysPage /></Suspense>} />
            <Route path="sales" element={<Suspense fallback={<PageFallback />}><SalesInquiriesPage /></Suspense>} />
          </Route>
          <Route path="/crm-en-ligne" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/crm-afrique" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/crm-centre-appels" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/en/online-crm" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/en/crm-for-africa" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/en/call-center-crm" element={<Suspense fallback={<Loading fullPage />}><SeoLandingPage /></Suspense>} />
          <Route path="/r/:token" element={<Suspense fallback={<Loading fullPage />}><PublicReviewPage /></Suspense>} />
          <Route path="/demo" element={<DemoEntry />} />
          <Route path="/en/demo" element={<DemoEntry lang="en" />} />
          <Route path="/blog" element={<Suspense fallback={<Loading fullPage />}><BlogIndexPage /></Suspense>} />
          <Route path="/blog/:slug" element={<Suspense fallback={<Loading fullPage />}><BlogArticlePage /></Suspense>} />
          <Route path="/en/blog" element={<Suspense fallback={<Loading fullPage />}><BlogIndexPage lang="en" /></Suspense>} />
          <Route path="/en/blog/:slug" element={<Suspense fallback={<Loading fullPage />}><BlogArticlePage lang="en" /></Suspense>} />
          <Route path="/contact-sales" element={<Suspense fallback={<Loading fullPage />}><ContactSalesPage /></Suspense>} />
          <Route path="/en/contact-sales" element={<Suspense fallback={<Loading fullPage />}><ContactSalesPage lang="en" /></Suspense>} />
          <Route path="/legal/:page" element={<LegalRoute />} />
          <Route path="/en/legal/:page" element={<LegalRoute lang="en" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

const LEGAL_PAGES = ['privacy','terms','cookies','about','security','contact','careers','pricing','docs','status','community','blog','gdpr','refund','legal-notice','pledge','sales-cloud','service-cloud','agentforce','data-360','tableau'];

function LegalRoute({ lang }: { lang?: Language }) {
  const { page } = useParams();
  const { language, setLanguage, session, loading } = useAuth();
  const want: Language = lang || 'fr';
  useEffect(() => { if (!loading && !session && want !== language) setLanguage(want); }, [want, language, setLanguage, loading, session]);
  if (page === 'blog') return <Navigate to={lang === 'en' ? '/en/blog' : '/blog'} replace />;
  if (!page || !LEGAL_PAGES.includes(page)) return <Navigate to="/" replace />;
  return <Suspense fallback={<Loading fullPage />}><LegalPage page={page as LegalPageKey} /></Suspense>;
}

/** /demo: switches this tab to the sample workspace (full reload so the demo client loads). */
/** /demo?to=/app/pipelines opens the demo straight on one page (landing page "check it yourself" links). */
function demoTarget(): string {
  const to = new URLSearchParams(window.location.search).get('to') || '';
  return /^\/app(\/[a-z0-9-]+)*$/.test(to) ? to : '/app';
}

function DemoEntry({ lang }: { lang?: Language }) {
  useEffect(() => { if (!IS_DEMO) enterDemo(lang || (window.location.pathname.startsWith('/en') ? 'en' : 'fr')); }, [lang]);
  if (IS_DEMO) return <Navigate to={demoTarget()} replace />;
  return <Loading fullPage />;
}

function SuperAdminRoute() {
  const { session, loading, isSuperAdmin } = useAuth();
  // The demo workspace never exposes platform administration.
  if (IS_DEMO) return <Navigate to="/app" replace />;
  if (loading) return <Loading fullPage />;
  if (!session) return <Navigate to="/auth" replace />;
  if (!isSuperAdmin) return <Navigate to="/app" replace />;
  return <Suspense fallback={<Loading fullPage />}><SuperAdminLayout /></Suspense>;
}
