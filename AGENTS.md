# Atlas CRM — Repository Notes

## Stack
- React 18 + Vite 5 + Tailwind CSS 3 + lucide-react + @supabase/supabase-js
- Path alias `@/` -> `src/`
- Source of truth for the app is `src/` (the root-level `.jsx`/`.tsx` files like `App.jsx`, `CRMModules.jsx`, etc. are stale duplicates and are NOT imported by `src/main.tsx`).

## Build / Deploy
- `npm run build` -> static SPA in `dist/`
- Cloudflare Pages: build command `npm run build`, output dir `dist`.
- `public/_redirects` (SPA fallback `/* /index.html 200`) and `public/_headers` are copied into `dist/` by Vite automatically.
- Env vars `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` should be set in Cloudflare for live auth/data. `src/lib/supabase.ts` now uses safe placeholder fallbacks (no longer throws), so the landing/auth pages render even without env vars. Use the exported `isSupabaseConfigured` flag to gate real backend calls.
- **Pushing to GitHub deploys NONE of the Supabase-side pieces automatically**
  — this has been the root cause of several "I fixed it but it still doesn't
  work" reports. Two separate, manual deploy steps are required after
  pulling any change under `supabase/`:
  - `supabase/migrations/*.sql` → `supabase db push` (or paste into the
    Dashboard SQL Editor). A migration file existing in the repo has zero
    effect on the live database until this runs.
  - `supabase/functions/*/index.ts` → `supabase functions deploy` (all of
    them) or `supabase functions deploy <name>` (one). Cloudflare Pages
    only rebuilds the frontend — it has no idea Edge Functions exist. A
    live project can easily be running edge function code from weeks
    earlier than what's in the repo/frontend, silently. When debugging any
    "the fix didn't work" report that touches an edge function, deploying
    it (again) is the first thing to rule out, before assuming the fix
    itself was wrong.
- All 11 edge functions confirmed live and up to date as of this note
  (deployed directly via the Supabase MCP connector, since this environment
  has no network path to supabase.co for a CLI-based deploy — see
  `search_mcp_registry`/`suggest_connectors` if you don't have it connected).
  Two functions — `flutterwave-verify` and `paystack-verify` — had NEVER
  been deployed at all before this: any real Flutterwave/Paystack checkout
  would complete on the frontend, redirect back, and then 404 trying to
  verify the payment and activate the subscription. Both are deployed now.
- `supabase/config.toml` sets `verify_jwt = false` for `payunit-webhook`
  specifically (every other function keeps the default `true`). PayUnit's
  own servers call this endpoint directly to report a payment's outcome —
  they can never send a Supabase user JWT, so with the platform default
  (`verify_jwt = true`) every real webhook notification was rejected with
  401 by the gateway before the function code ever ran, silently. The
  function's own logic never trusts the webhook body regardless (it
  re-queries PayUnit's status API using the org's own server secrets before
  activating anything), so disabling the platform-level JWT check here
  doesn't weaken that. If you ever regenerate `config.toml`, keep this
  entry — a `supabase functions deploy` without it silently resets
  `payunit-webhook` back to `verify_jwt = true` and reintroduces the bug.
- `src/lib/payunit.ts`'s `isPayunitConfigured()` — the "is PayUnit even
  available" ping — used to send NO Authorization header at all, which
  also gets rejected 401 by the `verify_jwt = true` gateway check on
  `payunit-initialize` (this one correctly keeps verify_jwt = true; it's a
  normal user-facing endpoint) before the function's own `{check: true}`
  branch ever runs. From the frontend this looked identical to "PayUnit
  isn't configured" even when the server secrets were set correctly — the
  exact bug reported. Fixed by sending the project's anon key as
  `Authorization: Bearer <anon key>` (a legitimate signed JWT, sufficient
  for this public availability check — no user session needed).

## Tailwind config gotcha (important)
`tailwind.config.js` must define the full color palettes used across the app:
`primary, ink, success, warning, error, accent, secondary` (each 50-900),
plus `boxShadow.card / card-hover / sidebar`, `keyframes`/`animation` for
`fade-in` and `slide-up`. `src/index.css` uses `@apply shadow-card`,
`@apply animate-fade-in` etc., which FAIL the build if those tokens are missing.
The custom `.sidebar-shadow` utility is defined in `index.css` (not a tailwind shadow token).

## Fonts
- Glacial Indifference is self-hosted in `public/fonts/` (Regular + Bold `.woff`).
- `@font-face` rules live at the top of `src/index.css` and reference `/fonts/*.woff` (absolute, served from Cloudflare origin).
- `index.html` preloads both woff files. The font is applied globally via `html`/`body`/headings in `index.css` and the `glacial` family in `tailwind.config.js`.

## AuthPage (responsive + real)
- Split-screen: full brand panel (cloud-blue, logo, tagline, dashboard illustration,
  social proof) on `lg+`; condensed gradient brand banner on mobile/tablet (`lg:hidden`).
- Form panel centered with `max-w-md`, paddings scale by breakpoint (`px-5` mobile → `lg:px-16`).
- Password field has a show/hide toggle (Eye / EyeOff) inside the input.
- Google SSO uses the real multicolor Google "G" SVG (inline `GoogleIcon`), not a fake badge.
- All strings go through i18n (`auth.or`, `auth.continueGoogle`, `auth.terms`, `auth.confirmEmail`,
  `auth.notConfigured`, `auth.brandTagline`, `auth.brandSub`, `auth.socialProof`) — 5 languages.
- `isSupabaseConfigured` guard shows a clear message if env vars are missing (helps Cloudflare debugging).
- Signup handles email-confirmation flow: if no session returned, shows "check your inbox" message
  and switches to login mode instead of blindly navigating to /app.
- OAuth has its own loading state (`oauthLoading`) with a spinner.
- Inputs use proper `autoComplete` attributes (email, current-password, new-password, given-name…).

## AskAtlas AI assistant (functional, two-tier)
- `src/lib/askAtlas.ts` first tries the org's real configured AI (see
  "Choose your AI" in Settings / `organizations.ai_provider` and the
  `ai-assistant` edge function below); if that can't even be reached
  (no session, network failure), it falls back to a deterministic
  keyword-matched business-question engine that answers in natural
  language by querying live Supabase data (counts/aggregates). Intent
  keywords cover: contacts, leads (hot/new), deals (open/at-risk),
  revenue/payments, invoices (unpaid), tickets, tasks (overdue), meetings,
  AI tasks, employees, and an overview/summary fallback. No external LLM
  key is required for this fallback tier — it reads the org's own tables.
- If the real AI call IS reached but fails for a real reason (missing/bad
  API key, the provider rejecting it, etc.), that reason is shown directly
  to the user (prefixed "⚠️ AI unavailable: ..."), NOT silently swallowed
  into a fallback keyword answer. This used to silently fall back on any
  failure at all — meaning an org that connected and selected their own
  OpenAI/Anthropic/Gemini key, but got the config wrong, would keep
  getting what looked like normal working answers with zero indication
  they were never actually AI-generated. Keep this distinction if you
  touch `tryRealAI()` again: null = genuinely unreachable (fall back
  silently), an error message = reached but failed (show it).
- `supabase/functions/ai-assistant` is the real backend: reads
  `organizations.ai_provider` (`platform_free` by default, using the
  platform's own `GEMINI_API_KEY` server secret; or `openai`/`anthropic`/
  `gemini` once the org both (1) connects their own key for that provider
  in Marketplace AND (2) selects it in Settings > "Choose your AI" — step 1
  alone does nothing, `ai_provider` still has to be flipped in step 2),
  fetches a live CRM snapshot (contacts/leads/deals/invoices/tickets/
  revenue counts) plus the org's 20 most recent Knowledge Base entries
  (title/category/description — metadata only, no file content) as
  grounding context, and calls the selected provider.
- Gemini model name: Google periodically retires older model IDs outright
  (gemini-2.0-flash was fully shut down 2026-06-01, breaking a hardcoded
  call to it with a hard 404 the moment it happened). `callGemini()` tries
  `GEMINI_MODEL_CANDIDATES` in order (currently `gemini-3.6-flash` first)
  and only advances to the next one on a 404/"no longer available"
  response — any other failure (bad key, quota, content policy) surfaces
  immediately rather than retrying pointlessly. When Google deprecates the
  first entry again, update the list rather than going back to a single
  hardcoded model string — that's what caused this bug in the first place.
- It returns `{ text, route? }` (fallback tier only) so answers can
  deep-link to the relevant module page.
- Used in two places: `AskAtlasPage` (full chat UI with clickable
  suggestions + "View" link) and `DashboardPage` AI command bar (inline
  reply panel).

## Data layer
All CRUD goes through Supabase via `src/components/ListPage.tsx` (generic table editor)
and individual pages. Tables expected: contacts, companies, leads, deals, pipelines,
activities, products, quotes, orders, invoices, payments, campaigns, tickets, ai_agents,
ai_tasks, approvals, workflows, ai_memory, knowledge_documents, integrations, api_keys,
webhooks, notifications, audit_logs, profiles, organizations. SQL migrations are at
`supabase/migrations/` (latest: `079_outcomes_and_email_templates`; 064–069 file versions match the live `schema_migrations`, 070–076 were applied live with their own versions).
- Whenever you add or edit a `ListPage` `formFields` array, or a direct
  `supabase.from(table).insert({...})` / `.update({...})` call anywhere else,
  double-check every key against the table's real columns in
  `supabase/migrations/`. A field/column-name mismatch fails silently at
  runtime (Postgres rejects the whole write with "column X does not exist")
  and is easy to miss in review since TypeScript can't catch it — the two
  real bugs fixed for this reason so far: contacts' `company` field had no
  matching column (migration 028), and TeamPages inserted `profile_id` into
  `team_members`, which only has `user_id` (profiles.id IS auth.users.id in
  this schema, so passing a profile id as user_id is correct once renamed).
  A related but distinct failure mode: a column existing with the right
  name but the WRONG TYPE — `contacts.tags` is a real Postgres array
  (`text[]`), but its form field was typed as plain `'text'`, so any value
  typed into it got sent to Postgres as a bare string, which fails with
  "malformed array literal" (Postgres tries to parse the string itself as
  array syntax). `FormField` now has a proper `'tags'` type
  (`ListPage.tsx`) that renders a comma-separated text input and
  converts to/from a real array on save/edit — use it for any other
  `text[]` column exposed in a form, don't reuse plain `'text'`.
- Campaigns (`campaigns` table, `MarketingPage`) and Knowledge Base
  (`knowledge_documents` table, `KnowledgeBasePage`) are intentionally
  metadata-only trackers right now — recording a campaign's budget/subject/
  content or a document's title/file_path, with no button claiming to
  actually send an email or upload a file to storage. That's an honest,
  accurate scope (no fake "Sent"/"Uploaded" state) — but the Knowledge Base
  empty-state copy used to say "Upload documents to train your AI
  employees," which was a real false claim: no upload/parsing ever
  happened, and `ai-assistant` never read `knowledge_documents` at all, so
  nothing added there had any effect on Ask Atlas. Fixed both ends: the
  copy now accurately says these are reference notes whose titles/
  descriptions Ask Atlas can see (not full file contents, no parsing), and
  `ai-assistant`'s context now genuinely includes the org's 20 most recent
  Knowledge Base entries (title/category/description) so that claim is
  true. Actual file upload/parsing into full-text/embeddings would still
  be new functionality, not a bug fix — don't reintroduce upload-sounding
  copy without building that first.

## Data-layer bug-hunting tool
There's no CI check for form-field/column-name drift (the exact bug class
above), so when doing a broader integrity pass, re-derive the column map
from `supabase/migrations/*.sql` (CREATE TABLE + later ALTER TABLE ADD/DROP
COLUMN) and diff it against every `key: '...'` in a ListPage `formFields`
array and every literal key in a direct `.insert({...})`/`.update({...})`
call. Skip keys inside a nested object (most raw `.insert()` calls
correctly nest provider-specific fields inside a jsonb column like `config`
or `permissions` — those are not top-level columns and will show as false
positives in a naive flat-key diff). Also worth periodically re-running:
every `.rpc('name', {...})` call vs. the real function signature in
migrations (param names must match exactly), and every `t('key', lang)`
call vs. the keys actually defined in `src/lib/i18n.ts` — a missing i18n
key doesn't error, `t()` just returns the raw key string, so it silently
renders as e.g. "list.value" instead of "Value"/"Valeur" in the UI (found
and fixed one instance of this: AI Memory page's Value column/field).

## Plan gating (must match the landing page's pricing matrix exactly)
`src/lib/plans.ts` (`PLAN_FEATURES`) is the single source of truth for what
each plan unlocks — every boolean/cap there must have a real enforcement
point somewhere in the app, and every restriction the landing page's
pricing comparison matrix (`src/pages/LandingPage.tsx`, `matrixGroups`)
advertises must have a matching flag here. They drifted once already:
the matrix promised "Devis & facturation"/"Tickets clients" (Growth+),
"Base de connaissances" (Pro+), and "Automations / workflows" (Growth+)
were plan-gated, but nothing in the code enforced any of the four — any
Starter org had full access regardless. Fixed by adding `quotesInvoicing`,
`tickets`, `knowledgeBase`, `workflowAutomation` flags and gating
QuotesPage/InvoicesPage (BusinessPages.tsx), SupportPage/tickets
(BusinessPages.tsx), KnowledgeBasePage, and AIWorkflowsPage (AIPages.tsx)
with `usePlanAccess().hasFeature(...)` + the shared `<UpgradeGate>`
component — the same pattern already used for `customDashboards`/
`advancedAnalytics` (AnalyticsPages.tsx), `apiAccess`/`webhooks`
(IntegrationPages.tsx API Keys & Webhooks tab), `customBranding`/`ssoSaml`
(SystemPages.tsx Settings tabs), and `customRoles`/`maxUsers`
(TeamPages.tsx). If you add a new plan-gated feature, use this same
pattern rather than inventing a new one, and update the matrix and
`PLAN_FEATURES` together — never one without the other.
- That UI-level gate (`UpgradeGate`) only hides pages in React — it never
  stopped a Starter-plan org (with a perfectly valid, active subscription)
  from calling the Supabase API directly to create quotes/tickets/
  knowledge-base entries/workflows anyway. Migration 029 closes that at the
  RLS layer: `org_plan_has_feature(org_id, feature)` mirrors the same
  `PLAN_FEATURES` booleans in SQL, applied as RESTRICTIVE INSERT/UPDATE
  policies on every gated table. Keep both in sync by hand — nothing
  enforces it automatically, and a real plan restriction needs both the
  UI gate (so it's not confusing) and the RLS gate (so it's not fake).

## Migration/DB drift — verified against production directly
As of the latest session, all migrations through `033` and all 11 Edge
Functions were confirmed to actually match this repo by querying the live
project directly (Supabase MCP connector: `list_migrations`,
`list_edge_functions`, `execute_sql` against `information_schema` and
`supabase_migrations.schema_migrations`) — not assumed from the repo
alone. Two migrations (`032_fix_subscriptions_upsert_conflict`,
`033_ai_context_snapshot_function`) had been applied straight to
production (by a session with direct DB/MCP access) before ever being
committed as files — reconstructed from `schema_migrations` and added
to the repo after the fact so the two don't drift apart again. If you
have DB/MCP access and apply a migration directly, still commit the
matching `.sql` file in the same session — the live database being
ahead of the repo is exactly the kind of gap that made several bugs in
this project hard to diagnose (fixes that were "real" in the database
but invisible to anyone reading the code).

## Billing / PSP registry / Trial enforcement
- Plans: Starter $19, Growth $49, Pro $119, Enterprise $219 — flat monthly
  price per organization (not per seat; `maxUsers` in `src/lib/plans.ts`
  caps seats per plan, it doesn't multiply the price). All amounts are
  defined in USD in exactly 5 places that must stay in sync: `src/lib/
  plans.ts` (PLAN_PRICES, feature gating), `src/lib/flutterwave.ts`,
  `src/lib/paystack.ts`, `supabase/functions/payunit-initialize`, and
  `supabase/functions/paddle-verify` (PLAN_PRICES_USD in each). The
  platform's own currency is always USD; each PSP converts from there —
  Flutterwave and Paystack charge the USD amount directly (their own
  checkout UI shows it in the customer's local currency), PayUnit converts
  USD → XAF itself server-side using a live exchange rate fetched from
  open.er-api.com (never a hardcoded/guessed peg), Paddle charges against
  pre-created USD Price objects (see below) and handles its own
  local-currency display and Merchant-of-Record tax/VAT. The frontend
  never performs its own currency conversion.
- `src/lib/psp.ts` is the single PSP registry — Flutterwave (card/bank),
  PayUnit (mobile money: MTN, Orange, Express Union, YUP), Paystack (card/bank/
  mobile money), and Paddle (card/PayPal/Apple Pay, global, Merchant of
  Record). `getAvailablePsps()` only returns a PSP once its
  `checkAvailable()` proves real configuration; `BillingPage`/`PspCheckoutModal`
  render exactly that filtered list, never a hardcoded one.
- **"No payment method is currently available" is expected, not a bug, until
  real PSP credentials are set** — see `.env.example` for the exact variable
  names and where each one goes (Cloudflare Pages `VITE_*` client vars vs.
  Supabase Edge Function secrets for everything else, secret keys included).
  Client-side `checkAvailable()`: Flutterwave/Paystack/Paddle check their
  `VITE_*` public/client token is present in the built bundle (Paddle
  additionally requires all 4 `VITE_PADDLE_PRICE_*` Price IDs to be set —
  it won't show as "available" with only some of them, since a checkout for
  a plan with no Price ID would silently do nothing). PayUnit has no public
  key at all, so it pings `payunit-initialize` with `{ check: true }` and
  trusts only a live server confirmation.
- `src/lib/paddle.ts` — Paddle Billing overlay checkout (`Paddle.Checkout.open`),
  `confirmPaddlePayment()` calls `supabase/functions/paddle-verify`
  (deployed live via Supabase MCP) which re-verifies the transaction against
  Paddle's own API before activating anything — same trust model as the
  other three PSPs (never trust the client-side "checkout.completed" event
  alone). Unlike the others, Paddle checkouts reference pre-created Price
  objects (one per plan) rather than a raw amount — those must be created
  once in the Paddle dashboard (Catalog → Prices) before Paddle can appear
  as a payment option; `paddle_transaction_id` column added to
  `subscriptions` via migration `034`.
- `src/lib/flutterwave.ts` — inline Flutterwave Checkout, `checkSubscriptionAccess(orgId)`
  via Supabase RPC `org_subscription_status`, `recordSubscription()` to upsert
  `subscriptions` table + update `organizations.plan`.
- `src/components/Paywall.tsx` wraps all protected routes; blocks access when trial
  expired and no active subscription. The user CANNOT bypass — the Paywall renders
  before any app content.
- `BillingPage` (in SystemPages.tsx) uses the PSP registry above to upgrade plans.
- DB: `subscriptions` table + `org_subscription_status(check_org_id)` RPC function
  added by migration `005`. RLS enabled and further locked down by migrations
  `024_billing_rls_enforcement` and `025_lock_down_billing_writes`.

## OAuth app integrations (real connections, not decorative icons)
- `supabase/functions/oauth-exchange` is the single server-side token-exchange
  function for every OAuth-based app in `IntegrationPages.tsx`. Its `PROVIDERS`
  registry must list every provider whose `authUrls[...]` entry exists
  client-side — as of this note that's 20 providers (Google family, Slack,
  Zoom, Microsoft family, QuickBooks, Xero, PayPal, GoCardless, Revolut
  Business, Intercom, Facebook family, LinkedIn Ads, Dropbox, DocuSign,
  Notion, Asana). Adding a new "Connect" button to `OAUTH_CLIENT_IDS` /
  `authUrls` without also adding it here reproduces the exact bug that was
  just fixed: the user completes the provider's real consent screen and then
  hits "Unknown OAuth provider" back on `/auth/callback`.
- Most providers are standard OAuth2 (client_id + client_secret in a
  form-urlencoded body). PayPal and Notion are NOT — both require HTTP Basic
  auth instead (`authStyle: 'basic'` in the registry); Notion additionally
  wants a JSON body (`bodyFormat: 'json'`). Get this wrong and the exchange
  is silently rejected by the provider even with correct credentials.
- Known gap: Trello uses the legacy implicit/token flow (`response_type=token`,
  token returned in the URL fragment, not a `code`) — it never reaches
  `oauth-exchange` and `OAuthCallbackPage` currently only reads the query
  string, so a Trello connection attempt ends in "Invalid authorization
  response." Needs its own fragment-reading branch in `OAuthCallbackPage`
  (and a decision on how/where to persist the token) before Trello is real.
  **Fixed** — `OAuthCallbackPage` now branches on `provider === 'trello'`,
  reads the token from `window.location.hash`, and upserts it into
  `integrations` directly from the client (safe: RLS scopes the write to
  the caller's own `org_id`, same guarantee `oauth-exchange` gives
  server-side for every other provider).
- Every provider needs both its own `VITE_<X>_CLIENT_ID` (client-side,
  Cloudflare) and `<X>_CLIENT_SECRET` (server-side, Supabase Edge Function
  secret) registered in the provider's own developer console first — see
  `.env.example` for the exact names.

## Logo
- `src/components/Logo.tsx` — simple CRM logo (stacked card + "A" mark), replaces
  the old Sparkles icon everywhere (AppLayout sidebar, AuthPage, LandingPage header/footer).

## Legal pages
- `src/pages/LegalPage.tsx` serves `/legal/:page` for 20 real pages (privacy, terms,
  cookies, about, security, contact, careers, pricing, docs, status, community, blog,
  gdpr, refund, pledge, sales-cloud, service-cloud, agentforce, data-360, tableau).
  `refund` (Refund Policy) added Sep 2026 — was missing entirely; content is grounded
  in the real 14-day trial and real PSP list (Flutterwave/Paystack/PayUnit/Paddle),
  not generic boilerplate.
- Bilingual EN/FR, scroll-reveal animations.
- Footer (`LandingPage.tsx`) has real social links (TikTok, Facebook, Instagram,
  LinkedIn, YouTube — actual liafrik/liyah accounts, not placeholder `#` hrefs) plus
  the Refund Policy link alongside Privacy/Terms/Cookies/GDPR.

## Landing page (bilingual + animations)
- `src/pages/LandingPage.tsx` is fully bilingual EN/FR via `useAuth().language`.
- Language toggle (Globe icon) in the header switches FR↔EN.
- Scroll-reveal animations via `src/lib/useScrollReveal.ts` (IntersectionObserver).
- Tailwind keyframes: `fade-in-up`, `pulse-slow`, `float`, `shimmer` (see tailwind.config.js).
- CSS: `.reveal` / `.reveal.is-visible` classes in `src/index.css`.

## i18n
- `src/lib/i18n.ts` — `t(key, lang)` with 5 languages (en, fr, es, pt, ar).
- `AuthContext` provides `language` and `setLanguage`.
- `src/lib/i18n-countries.ts` — full country list (195, ISO 3166-1), currencies (50+,
  ISO 4217), timezones, `formatMoney()`, `suggestCurrency()`, `getCountryName()`.
- AuthPage signup includes country/currency/timezone/sales_code selectors (international onboarding).

## Super Admin (platform-level)
- Access via `/super-admin/*` routes (separate `SuperAdminLayout`, NOT inside Paywall).
- `AuthContext.isSuperAdmin` — checked via `is_super_admin()` RPC on login, with email fallback.
- 3 founder emails seeded: `vincentnogue@yahoo.com`, `vincentnogue2@gmail.com`, `webdxb1@gmail.com`.
- Min-2 active super admins rule enforced (UI + DB constraint logic).
- Founders protected: typed "CONFIRM" required for removal.
- All super admin actions logged to `platform_audit_log` (immutable) via `log_platform_action()`.
- `super_admins` table + `is_super_admin()`, `count_active_super_admins()`, `link_super_admin()` RPCs.
- Pages: Dashboard (platform_stats view), Users & Tenants, Subscriptions, Analytics,
  Employee KPIs, Sales Codes, Permissions (RBAC), Audit Log.
- Super Admin nav section appears in tenant AppLayout sidebar only when `isSuperAdmin`.

## RBAC (single engine, platform + tenant scope)
- `src/lib/rbac.ts` — `MODULES`, `ACTIONS`, `fetchRoles()`, `createRole()`, `deleteRole()`,
  `setRolePermissions()`, `checkPermission()` (backend via `rbac_check()` RPC), `usePermission()` hook.
- DB tables: `rbac_roles` (org_id NULL = platform), `rbac_permissions`, `rbac_user_roles`.
- `rbac_check(user_id, module, action, org_id)` SQL function — authoritative backend enforcement.
- Default roles auto-seeded per new org via trigger: Owner (full), Admin (most), Member (basic).
- Tenant admins create custom roles in Settings → Roles & Permissions tab.
- Super Admins manage platform roles in `/super-admin/permissions`.

## Sales Codes (commercial tracking)
- `sales_codes` table: unique code → salesperson, max_uses, uses_count.
- `sales_code_conversions` table: tracks signups + plan subscriptions per code.
- Signup with sales code → `handle_new_user()` increments uses + logs conversion.
- `handle_new_user()` also calls `seed_demo_data()` for every new org, which
  inserts sample CRM records (contacts, deals, tickets, campaigns, workflow
  definitions, etc.) so a new user isn't staring at an empty app. As of
  migration `027` this sample data no longer includes anything that claims
  a real external connection or credential exists — earlier it inserted
  Gmail/Stripe as `status: 'connected'`, an "active" Production API key
  with no real secret, and an "active" webhook to `example.com`, all of
  which were fake and misleading. If you add new columns/tables to
  `seed_demo_data`, keep that boundary: illustrative CRM records are fine,
  anything implying a real connected account or live credential is not.
- Super Admin generates codes in `/super-admin/sales-codes`.

## Branding (conditional on plan)
- Atlas CRM logo ONLY on landing page (marketing site).
- Dashboards show: custom org logo (if `branding_enabled` + `logo_url`) OR neutral placeholder
  (first letter of org name) — NEVER the Atlas logo.
- Custom logo upload available on Growth/Pro/Enterprise plans (Settings → Branding tab).
- Starter plan: neutral placeholder, upgrade CTA.
- `Organization.logo_url`, `Organization.branding_enabled` fields (migration 006).
- Logo upload via Supabase Storage `branding` bucket (data URL fallback if bucket missing).

## Settings page (tabbed)
- Tabs: Account (org info, country, currency, timezone), Profile, Branding, Roles & Permissions, Security.
- `refreshOrg()` in AuthContext reloads org after settings save.

## Bilingualism (FR/EN) — completed audit
All user-facing pages now support FR/EN via `t(key, language)` from `@/lib/i18n`
or inline `lang === 'fr' ? '...' : '...'` ternaries. Key files verified:
- LandingPage: cloudProducts, industries, reports, matrixGroups (comparison
  matrix) all use `{ fr, en }` objects accessed via `[lang]`.
- AuthPage: highlights array, dashboard illustration labels, OAuth error
  message all bilingual.
- SuperAdminPages: entire section bilingual (dashboard cards, users/tenants
  table, subscriptions, analytics, employee KPIs, sales codes, permissions
  RBAC, audit log). `SuperAdminsList` uses bilingual founder confirm prompt.
- SystemPages: notifications, audit log, branding tab, settings tabs bilingual.
- AppLayout: super admin nav section bilingual; collapse toggle hidden on
  mobile (lg:flex).
- DashboardPage: removed fake hardcoded '12%' trend — StatCards now show
  real data only, no fabricated metrics.
- IntegrationPages: already had 53 `lang === 'fr'` checks; config field
  labels (API Key, Secret Key, etc.) are technical terms, left in English.

## Responsive design — mobile drawer
- AppLayout sidebar is now a fixed drawer on mobile (`fixed lg:static`,
  `-translate-x-full lg:translate-x-0`), toggled by a hamburger button
  in the header (`lg:hidden`). Overlay closes on click outside or nav.
- Collapse toggle button hidden on mobile (`hidden lg:flex`).
- Main content padding responsive: `p-4 sm:p-6`.
- Header padding responsive: `px-4 sm:px-6`.
- No "Coming Soon" elements or non-functional buttons remain (verified
  via grep for `coming soon`, `bientôt`, empty `onClick`, `href="#"`).

## Pricing matrix ↔ real feature gates (kept in sync — verify both ways when editing either)
- `src/lib/plans.ts` `PLAN_FEATURES` is the single source of truth for what a
  plan actually unlocks; `src/pages/LandingPage.tsx`'s `matrixGroups` is the
  public-facing description of the same thing. Every row on that matrix must
  correspond to a real `hasFeature()` gate somewhere, and every real gate
  that differentiates plans should have a row — checked both directions in
  Aug 2026: Audit Log had zero plan gating despite being sold as Growth+
  (fixed: `auditLog` feature added, `AuditLogPage` now gated); "Predictive
  analytics" was sold as Pro+ but `advancedAnalytics` granted it at Growth
  (fixed: now Pro+ in code, matching Pro's own "Analyses IA" marketing
  copy); "Workflows personnalisés" was sold as a Pro+ exclusive with no
  code behind it — Growth/Pro/Enterprise all share one Workflows page, so
  the row was removed rather than gating something fictitious; two real
  gates (`customBranding` Growth+, `customDashboards` Pro+) were invisible
  on the pricing page and are now listed. If you change `PLAN_FEATURES`,
  check whether `matrixGroups` needs the same change, and vice versa.

## Webhooks now actually fire on real CRM events (Aug 2026)
- Previously `webhooks` (API & Webhooks page) only supported a manual "Test"
  ping — the event checkboxes on webhook creation (`contact.created`,
  `deal.won`, `invoice.paid`, etc.) were pure UI with nothing behind them.
- `src/lib/webhooks.ts` is now the single source of truth for `WEBHOOK_EVENTS`
  and owns `triggerWebhooks(event, data)`, which looks up the org's active
  webhooks subscribed to `event` and POSTs to each via the `test-webhook`
  edge function (fire-and-forget — a slow/down customer endpoint must never
  block the CRM action). `IntegrationPages.tsx` imports the list instead of
  keeping its own copy.
- Real trigger sites: `src/components/ListPage.tsx` — the generic
  insert/update/delete used by Contacts, Leads, Deals, Invoices, Activities,
  Payments — fires `${entity}.created/.updated/.deleted` plus the specific
  ones detectable from the payload (`lead.converted` when status→converted,
  `deal.won`/`deal.lost` on status change, `invoice.paid` on
  payment_status→paid, `payment.received` on payment insert). `invoice.overdue`
  is NOT wired — it's time-based and this app has no scheduler/cron, so
  nothing can fire it without one; don't claim it works.
- `test-webhook` edge function (needs redeploying — see Build/Deploy section
  above) now accepts a real `data` payload instead of always sending
  `{test:true}`, and returns a numeric `status` for the caller to persist.
  Backward compatible: the "Test" button still calls it with no `data`.

## Workflows now actually execute (Aug 2026)
- `src/pages/AIPages.tsx` `AIWorkflowsPage` was pure CRUD before this — you
  could create a "workflow" with a trigger type and it did nothing; `actions`
  and `workflow_runs` existed as columns/tables with zero UI ever writing to
  them, and `run_count` was permanently stuck at 0.
- `src/lib/workflows.ts` defines the real (small, deliberately non-fake)
  action vocabulary — `create_task`, `create_notification`, `trigger_webhook`
  — and `runWorkflow`/`executeAndLogWorkflow` actually perform them against
  `tasks`/`notifications`/the real webhook path above, then persist a real
  `workflow_runs` row and increment `run_count`.
- The rebuilt `AIWorkflowsPage` has an action editor (add/remove actions,
  per-type fields) and a "Run now" button showing per-step real results.
  Only the manual trigger actually runs a workflow today — `trigger_type`
  values `schedule`/`event`/`webhook` are stored but nothing executes them
  automatically (no scheduler in this app); the UI says so explicitly next
  to the trigger picker. Don't silently drop that caveat if you touch this
  page — a workflow claiming to be "on a schedule" that never runs is
  exactly the kind of fake the Aug 2026 pass was fixing.

## Marketplace apps — what's real vs. stored-only (updated Sep 2026 — 13 providers now real)
- `AVAILABLE_APPS` in `IntegrationPages.tsx` lists ~70 providers. Genuinely
  consumed by the platform:
  - `openai`/`anthropic`/`gemini` (Ask Atlas), `flutterwave`/`paystack`/
    `payunit` (real checkout — separate code path from the marketplace,
    see PSP section above).
  - 13 more, all callable as real Workflow actions via the
    `integration-action` edge function (deployed through the Supabase
    MCP connector — no CLI access from this sandbox, see Build/Deploy):
    `telegram` (send message), `twilio` (send SMS), `whatsapp` (send
    message via Cloud API), `mailchimp` (add subscriber), `hubspot`
    (upsert contact), `freshdesk` (create ticket), `shopify` /
    `woocommerce` (create customer), `mollie` / `cinetpay` / `wave` /
    `chapa` / `campay` (create a real payment/checkout, returns a real
    checkout URL in the run result) — plus the generic `call_custom_app`
    for any org-registered "Custom App" (arbitrary authenticated REST
    call to whatever `base_url` they saved).
  - All 13's action types, provider mapping, and per-action input fields
    are defined once in `src/lib/workflows.ts`
    (`WORKFLOW_ACTION_PROVIDER`, `WORKFLOW_PARAM_FIELDS`) — the
    `AIWorkflowsPage` action editor renders fields generically from that
    schema instead of one hardcoded block per provider. Adding a 14th
    non-OAuth provider means: add a `run()` fn + `ACTIONS` entry in the
    edge function, redeploy, add one line each to `WORKFLOW_ACTION_TYPES`
    / `WORKFLOW_ACTION_PROVIDER` / `WORKFLOW_PARAM_FIELDS` — no new UI
    code needed.
  - 13 others (`LIVE_VERIFIABLE_PROVIDERS` in `integrationValidation.ts`)
    get a real live credential check on connect and via the Connected
    Apps page's "Test" button, but aren't callable from a workflow yet.
  - Every remaining provider — ~45, all `authType: 'oauth'`: Slack, Gmail,
    Google Drive/Calendar/Ads, Notion, Asana, Trello, Zendesk, Intercom,
    Xero, QuickBooks, PayPal, Zoom, Dropbox, DocuSign, Meta/LinkedIn Ads,
    Microsoft Teams/Outlook, and the rest — is stored-credentials-only.
- **The OAuth boundary is hard, not a matter of effort**: those ~45
  providers each need a registered OAuth app (Client ID + Secret) on the
  provider's own developer console — that's the org's own setup, tied to
  their brand/domain/consent screen, and cannot be created or faked by
  Atlas on their behalf. Do not mark one "connected" or build a workflow
  action for it without those real credentials existing. If the person
  wants more of these live, the actual unblocking step is registering the
  OAuth app themselves (see the Google walkthrough already given for
  Sign-in with Google as the template) and supplying the Client ID/Secret
  — then `oauth-exchange` (already built) handles the token exchange.
- A few non-OAuth providers were deliberately left out of this batch
  because their stored config is incomplete for a correct real call —
  don't silently "fake" these by guessing at missing fields:
  - `mpesa`: Safaricom STK push needs a `passkey` in addition to the
    stored `consumer_key`/`consumer_secret`/`shortcode` — add that
    config field first.
  - `orange_money`: needs a merchant key beyond `client_id`/`client_secret`.
  - `mtn_momo`: MTN's flow needs a subscription-generated API key
    alongside the stored `subscription_key`/`api_user`.
  - `zapier`/`make`/`n8n`/`pipedream`: these platforms are meant to be
    triggered via a webhook URL (already real — see the Webhooks section
    above) or need a specific scenario/workflow ID that isn't in the
    stored config; their "connect with API key" flow here doesn't map to
    a single well-defined action.
- New edge functions and edits to existing ones need the same deploy step
  (see Build/Deploy above) — this session deployed via the Supabase MCP
  connector once it was connected; do the same rather than shipping
  undeployed function code that can't be verified.

## Discoverability: quick actions, not just Workflows (Sep 2026)
- Building the 13 real integration actions above only fixed half the gap:
  a person had no natural way to *use* them without first learning to
  build a Workflow with hardcoded, non-record-specific values. Workflows
  aren't bound to a specific contact/invoice — an action's params are
  whatever the person typed when building it, so "send this contact a
  WhatsApp" wasn't really possible there.
- Added `src/lib/integrations.ts`: `useConnectedProviders()` (shared hook,
  used by both AIWorkflowsPage and the quick actions below) and
  `callIntegrationAction()` (the actual fetch to the edge function,
  previously duplicated inside workflows.ts — now the one place both
  Workflows and quick actions call from).
- Added `rowActions?: (row: T) => ReactNode` to `ListPage` — a per-row
  extension point rendered before Edit/Delete. Two real consumers:
  - `QuickMessageButton` (`src/components/QuickMessageButton.tsx`) on
    Contacts and Leads rows — opens a small modal to send that specific
    contact a real WhatsApp or SMS message. Only renders if the contact
    has a phone number AND at least one of whatsapp/twilio is connected.
  - `QuickPaymentLinkButton` (`src/components/QuickPaymentLinkButton.tsx`)
    on Invoices rows — generates a real payment link/checkout session
    (Mollie/CinetPay/Wave/Chapa/CamPay) for that invoice's amount. Only
    renders if at least one of those gateways is connected.
- This is the pattern to follow for future integration-backed features:
  a real action needs a real, discoverable place to trigger it bound to
  the actual record it acts on — not just an entry in a generic Workflow
  builder. When adding a new integration-action provider, ask whether it
  also needs a `rowActions` quick-action on the relevant list page (a
  messaging provider → Contacts/Leads; a payment gateway → Invoices/
  Deals; a support-desk provider → Tickets), not just a Workflow action.

## Security review (Sep 2026) — via Supabase security advisors
- Ran `get_advisors(type: security)` and fixed the two real, safe issues:
  `get_ai_context_snapshot` had a mutable search_path (now pinned to
  `public`), and `auto_provision_liafrik_admin` (a trigger-only function,
  `AFTER INSERT ON auth.users`) had unnecessary EXECUTE grants to
  authenticated/anon/PUBLIC — revoked with zero functional impact, since
  triggers fire regardless of role grants. See migration `037`.
- The remaining ~15 "SECURITY DEFINER callable by authenticated" warnings
  (admin_extend_org_access, admin_set_org_plan, admin_set_org_access_until,
  rbac_check, org_subscription_status, user_org_id, etc.) are the advisor's
  generic caution against a pattern this app uses deliberately and by
  design — see the existing note further up this file: these ARE meant to
  be called directly via `supabase.rpc()` by signed-in users, and every
  sensitive one already gates itself internally (`is_super_admin()`,
  `is_platform_exempt()`, ownership checks) rather than relying on the
  grant alone. Don't mass-revoke these — it would break real, working
  features (billing status checks, RBAC, super admin tools). Re-run the
  advisor after any new admin_*/rbac_*-style function to confirm it has
  its own internal check, not to "fix" the warning by revoking access it
  actually needs.
- `auth_leaked_password_protection` is disabled — this is an Auth setting
  toggled in the Supabase dashboard (Authentication → Policies), same
  category as the Google OAuth provider toggle: no MCP/API tool exposes it,
  so it needs a manual one-click enable by the project owner. Recommended,
  not yet done.
- Webhook delivery signing was fixed (see Webhooks section above): the
  `X-Atlas-Signature` header used to carry the raw stored secret in
  plaintext on every delivery; it's now an HMAC-SHA256 signature of the
  payload, computed with the secret but never transmitting it — same model
  Stripe/GitHub use. Deployed live; `docs` legal page text updated to match.
- `public/_headers` (Cloudflare Pages security headers + CSP) already had a
  solid baseline (HSTS, X-Frame-Options, nosniff, a real CSP) from an
  earlier session, but its CSP only allow-listed Flutterwave's domains —
  adding Paystack (`js.paystack.co`) and Paddle (`cdn.paddle.com`) as real
  PSPs without updating script-src/connect-src/frame-src would have
  silently broken both checkouts in the browser (CSP violations aren't
  visible unless you check the console). Fixed alongside adding those PSPs.
  PayUnit needed no CSP change — it's a full-page redirect, not an inline
  script, so CSP doesn't govern it.
- No `dangerouslySetInnerHTML` anywhere in `src/` — checked directly, the
  most common React XSS vector isn't present. CSRF risk is structurally
  low for this app's architecture: the Supabase JS client stores its
  session in localStorage and sends the JWT as an explicit `Authorization`
  header per request, not an auto-attached cookie, so a malicious
  cross-origin page can't ride a logged-in user's session the way classic
  cookie-based CSRF works. `script-src` still includes `'unsafe-inline'`
  (needed by the current build/PSP scripts) which does weaken CSP's XSS
  mitigation somewhat — a known, deliberate trade-off, not something to
  strip without testing every page first.

## Real production domain (Sep 2026)
- Confirmed: `https://atlas.liafrik.com` (custom domain), also reachable at
  the Cloudflare default `https://atlas-237.pages.dev`. `index.html`'s
  canonical link + `og:url`, and `public/robots.txt`/`sitemap.xml`, now
  point at the real custom domain — search engines and social shares
  should treat that one as canonical, not the `.pages.dev` fallback.
- Paddle's 4 real Price IDs (from the org's actual Paddle dashboard) are
  now set as defaults in `src/lib/paddle.ts` alongside the client token —
  Paddle is fully configured and will appear as a payment option with no
  further setup needed.
- Legal Notice page now has the real company registration: Liafrik (SPC
  FZC), Dubai, UAE, license number 4425201.01 — no more placeholder text.

## Performance advisor findings (Sep 2026) — reviewed, deferred, not launch-blocking
- Ran `get_advisors(type: performance)`. Findings are all standard
  at-scale Postgres hygiene, not correctness bugs — nothing here returns
  wrong data or breaks a feature:
  - ~40 unindexed foreign keys (INFO) — fine at current data volumes;
    worth adding indexes once tables like `deals`/`invoices`/`tickets`
    grow into the tens of thousands of rows per org.
  - ~25 RLS policies re-evaluate `auth.<fn>()` per row instead of once
    per query (WARN — `auth_rls_initplan`) — the fix is wrapping calls as
    `(select auth.uid())` instead of `auth.uid()` inside each policy.
    Real perf win at scale, zero behavior change, but touches ~15 tables'
    worth of existing RLS policies — do this as its own careful,
    tested pass, not blindly mid-launch-prep. Same for the handful of
    "multiple permissive policies" (WARN) on tables like `rbac_permissions`,
    `super_admins`, `teams` — consolidating is a real optimization but
    each one needs its own read of the two policies being merged.
  - A dozen "unused index" (INFO) entries — likely just haven't been
    exercised yet in production traffic, not necessarily dead weight;
    don't drop these based on a brand-new project's index-usage stats.
- Recommendation: revisit this list after the first real cohort of paying
  orgs is on the platform and query volume is real — that's when these
  numbers (and which policies/indexes actually matter) become meaningful,
  rather than optimizing against near-empty tables now.

## Real bug fixed: stale plan after payment (Sep 2026)
- `organization` in AuthContext is fetched once (login) and only refreshed
  via the `refreshOrg()` context function — which was wired to the Settings
  tabs' own save callbacks (Account/Branding/Security/AI Provider) but
  NEVER called after a payment, and never on BillingPage mount.
- Real-world effect: a customer completes a real, successful payment
  (any PSP) — `organizations.plan` updates correctly server-side — but
  their own browser session keeps the pre-payment `organization` object.
  BillingPage's `currentPlan` re-derives from `organization?.plan` on every
  mount, so revisiting/reloading Billing after paying showed the OLD plan
  as "current" again, with EVERY plan (including the one just paid for)
  rendered as payable — a customer could click "Pay" and get charged again
  for the plan they already have. Worse: `usePlanAccess()` (used for every
  feature gate across the app) reads the same stale `organization`, so
  newly-unlocked features wouldn't appear until a full logout/login either.
- Fixed in `BillingPage` (SystemPages.tsx): calls `refreshOrg()` (a) once
  on mount, so an out-of-band plan change (a Super Admin extension, a
  payment completed in another tab) is picked up instead of trusting a
  possibly-stale cached `organization`, and (b) right after a successful
  `payWithPsp()` result and right after a successful PayUnit
  redirect-return confirmation — replacing the old `setCurrentPlan(plan.key)`
  local-only patch, which fixed this page's display but left the shared
  `organization` (and therefore every plan-gated feature) stale.
- If a similar "just did X, but the UI/gates still show the old state"
  report comes up elsewhere, check whether that flow calls `refreshOrg()`
  after a server-side mutation to `organizations` — this bug class can
  recur anywhere a plan/org field changes outside the currently-open page.

## Current-plan renewal (Sep 2026) — the disabled button had no path to renew
- Follow-up to the "stale plan" fix above: once that was fixed, the
  current plan's card correctly showed as current — but its button was
  fully `disabled`, so a customer wanting to renew/extend their existing
  plan (pay for another period) had no way to do it from this page at all.
- Fixed: `pay()` no longer blocks `plan.key === currentPlan` — paying for
  your own current plan again is a legitimate renewal, not a mistake to
  prevent. The button stays active for the current plan too, labeled
  "Continue with this plan" (others say "Pay"); a separate small "Current
  plan" badge next to the plan name (not tied to the button's disabled
  state) is what actually communicates which plan they're on. The button
  is now only disabled for real blockers: no PSP configured, or the
  signed-in profile lacks billing permission (`canManageBilling`).

## Real bug fixed: CSP blocked Paddle's own checkout assets (Sep 2026)
- Confirmed via the person's browser console/network tab: Paddle's own
  stylesheet (`cdn.paddle.com/paddle/v2/assets/css/paddle.css`) was
  blocked by `style-src` (only had `'self' 'unsafe-inline'`, no Paddle
  domain), and Paddle's bundled ProfitWell analytics script
  (`public.profitwell.com`) was blocked by `script-src`. Fixed in
  `public/_headers`: added `cdn.paddle.com` to `style-src`+`font-src`,
  and `public.profitwell.com` to `script-src`+`connect-src`.
- A separate real issue was also visible: a 400 from
  `checkout-service.paddle.com/.../transaction-checkout` — an actual
  server-side rejection of the checkout request, not a CSP block. Domain
  approval in Paddle was already confirmed done at the time this was
  seen; still under investigation — check the Price IDs' environment
  matches the client token's (live vs sandbox) and the exact response
  body next time this surfaces, since the browser console only showed the
  status code, not the response content.
- Lesson for next time a third-party checkout/embed is added: check the
  browser console immediately after wiring it up, not just after a bug
  report — CSP silently blocks sub-resources a script loads internally
  (its own CSS, its own analytics/tracking scripts), which developer docs
  for the embedded service rarely enumerate exhaustively.

## Paddle checkout 400 — root cause found (Sep 2026)
- After fixing the CSP block (previous entry), the checkout still failed
  with a 400 whose real response body (confirmed by the person via
  DevTools Network tab) was:
  `{"errors":[{"status":400,"code":"validation","details":"transaction_default_checkout_url_not_set"}]}`
- Root cause: a Paddle **account setting**, not a code bug — Paddle
  requires a "Default payment link" / default checkout URL configured
  under Checkout → Checkout Settings in the Paddle dashboard before it
  will process any transaction via the overlay checkout. This is
  independent of domain approval (already done) and independent of the
  CSP fix (also needed, but not sufficient on its own).
- No code change possible here — this can only be set in Paddle's own
  dashboard by the account owner. If Paddle checkout still fails after
  this is set, get the response body the same way (Network tab → click
  the red transaction-checkout row → Response tab) rather than guessing.

## Paddle checkout — actual fix (correcting the previous entry)
- The previous AGENTS.md note suggested setting Paddle's account-wide
  "Default payment link" — the person tried that and it did NOT fix
  `transaction_default_checkout_url_not_set`, for a good structural
  reason: **one Paddle account here serves multiple SaaS products**
  (this org runs several), so a single account-level default checkout
  URL can never be correct for all of them — each product's checkout
  needs to return the customer to ITS OWN app.
- Real fix, in code: `src/lib/paddle.ts` `initiatePaddleCheckout()` now
  passes `settings: { successUrl, displayMode: 'overlay' }` explicitly on
  every `Paddle.Checkout.open()` call — `successUrl` is
  `${window.location.origin}/app/billing?paddle_status=success`, i.e.
  Atlas's own billing page. Paddle's error meant "I have no URL for THIS
  transaction," not "the dashboard default is wrong" — supplying it
  per-call removes the dependency on any shared account setting entirely.
- If this account adds more Paddle-billed products later, each one's own
  checkout code should set its own `successUrl` the same way — never rely
  on the Paddle dashboard's account-wide default for a multi-product setup.

## Multilingual SEO — finished for fr/en (real content), honestly scoped for es/pt/ar
- Bug fixed along the way: `/legal/refund` and `/legal/legal-notice` were
  unreachable — added to `PAGE_META` (LegalPage.tsx) but never added to
  the separate `LEGAL_PAGES` whitelist array in `App.tsx`, which silently
  redirected both to `/`.
- Real, distinct, crawlable URLs added for the one language pair that has
  genuinely different content: `/en`, `/en/auth`, `/en/legal/:page`
  alongside the existing French-default `/`, `/auth`, `/legal/:page`.
  `src/lib/useHreflang.ts` (`useHreflangLinks`) injects real
  `<link rel="alternate" hreflang="...">` tags per page, wired into
  LandingPage/AuthPage/LegalPage. `public/sitemap.xml` regenerated with
  matching `xhtml:link` hreflang cross-references for every fr/en pair (46
  URL entries). Language switchers on Landing/Auth now `navigate()` to the
  real `/en` URL instead of only flipping in-memory state — so choosing a
  language actually changes the address bar and is shareable/bookmarkable.
- Deliberately NOT done: `/es`, `/pt`, `/ar` public marketing/legal routes
  and hreflang entries. The app itself has full real es/pt/ar translations
  for signed-in users (`src/lib/i18n.ts`), but the PUBLIC pages
  (LandingPage.tsx's hero/FAQ/features copy, LegalPage.tsx's body text)
  only have real fr/en content — everything else falls back to English.
  Adding `hreflang="es"` pointing at a page that renders in English would
  be exactly the kind of language-mismatch signal that actively hurts SEO
  rather than helping it (Google penalizes/ignores mismatched hreflang).
  Real next step: translate LandingPage.tsx and LegalPage.tsx's actual
  copy to es/pt (LTR, more tractable) and separately to ar (needs RTL
  layout work too — `dir="rtl"`, mirrored spacing/icons — not just text),
  THEN add the matching routes + LANG_PREFIXES entries in useHreflang.ts.
  Don't add the URL/hreflang plumbing ahead of the real content existing.
- Added `index.html` JSON-LD (`SoftwareApplication` + `Organization`)
  with only verified real facts (the 4 real plan prices, the real Liafrik
  legal entity/Dubai address, the real social links) — helps both rich
  search snippets and AI systems that parse schema.org data to describe
  the product accurately instead of guessing.
- Added `public/llms.txt` — an emerging (unofficial) convention some AI
  crawlers/agents use to understand a site, with only real facts (pricing,
  key pages, company registration). Keep it in sync if pricing or key
  pages change; false claims here are exactly as harmful as anywhere else
  in the app.

## Sentry error monitoring (Sep 2026) — real production error tracking
- `@sentry/react` initialized in `src/main.tsx`, DSN provided directly by
  the account owner. Only active when `import.meta.env.PROD` — local dev
  errors while someone is actively coding are not production incidents
  and would just add noise.
- Whole app wrapped in `Sentry.ErrorBoundary` with a plain, dependency-free
  fallback UI (a crashed React tree can't safely rely on the rest of the
  app's components/styles still working) — shows "Something went wrong" +
  a reload button, not a blank white screen.
- `tracesSampleRate: 0` deliberately — session replay and performance
  tracing are NOT enabled by default; they add real Sentry quota cost and
  capture more of what a user was doing than plain error capture needs.
  Turning them on should be a deliberate later choice, not a silent default.
- CSP (`public/_headers`) explicitly allows `*.ingest.de.sentry.io` and
  `*.ingest.sentry.io` in connect-src (already covered by the trailing
  generic `https:` fallback there, but explicit is better documentation
  and future-proofs this if that fallback is ever tightened).
- Adds ~30KB gzipped to the main bundle — an accepted, deliberate
  trade-off for real production error visibility, not an oversight.

## Known, accepted npm audit findings (Sep 2026) — reviewed, not blindly patched
- `npm audit` (independent of the Sentry addition — pre-existing) shows 3
  issues, deliberately NOT fixed via `npm audit fix --force` right before
  a launch push, since the fixes are major-version upgrades (vite 8,
  react-router 7) that need their own dedicated, tested pass:
  - **esbuild/vite** (moderate): dev-server-only request/response
    exposure — doesn't affect the built production site, only a locally
    running dev server, which isn't exposed to the internet in normal use.
  - **react-router** (moderate): open-redirect edge case via backslash in
    `<Link>`/`useNavigate`. Low real exploitability here specifically —
    this app never passes user-controlled/untrusted paths into `navigate()`
    or `<Link to>`, only fixed literal routes written in the code.
  - **xlsx** (high, no fix available upstream): ReDoS + prototype
    pollution when parsing a malicious `.xlsx` file. Attack surface is
    self-inflicted per-org (an org's own CSV/Excel import in `ListPage.tsx`,
    parsed client-side in that user's own browser) — not a cross-tenant
    risk, since nothing server-side parses uploaded spreadsheets.
  - Recommendation: schedule a dedicated pass to upgrade vite/react-router
    (test every route + every PSP checkout flow afterward) and evaluate an
    xlsx alternative or a stricter pre-parse size/shape check — not
    something to rush through right before or during a launch.
- Also noted, non-urgent: `connect-src` in the CSP still ends with a
  generic `https:` fallback (from an earlier session), which makes the
  explicit domain allow-list before it somewhat redundant for connect-src
  specifically. Tightening this (removing the fallback, enumerating every
  real client-side external endpoint) is a good hardening candidate once
  all current + planned PSPs/integrations are stable — not urgent, and
  risky to change without thorough testing of every payment flow.

## Annual billing (Sep 2026) — real feature, was missing entirely
- Before this: no code path anywhere supported paying yearly — every PSP
  (Flutterwave/Paystack/PayUnit/Paddle) and the whole subscriptions schema
  only ever charged and extended by 1 month at a time. A customer could
  not select "pay 1 year" anywhere.
- Pricing: annual = monthly × 10 (2 months free), the standard SaaS
  convention. Defined once in `src/lib/plans.ts` PLAN_PRICES
  (`{monthly, annual}`), and mirrored in the 4 other price-definition
  sites that must stay in sync (see the PSP registry note above) —
  `flutterwave.ts`, `paystack.ts`, `payunit-initialize`,
  `flutterwave-verify`/`paystack-verify`/`payunit-verify`/`paddle-verify`.
- `BillingPage` (SystemPages.tsx) has a real Monthly/Annual toggle above
  the plan cards; picking Annual updates every plan's displayed price and
  is passed through `payWithPsp(..., { billingCycle })` to whichever PSP
  is selected.
- Every verify edge function now: reads `billing_cycle` from the request,
  validates the actually-paid amount against the RIGHT tier (monthly or
  annual price) — never trusts a client-claimed cycle without checking the
  real charged amount — and extends `current_period_end` by a real
  calendar year (`setFullYear(+1)`) instead of a month when the cycle is
  annual. `billing_cycle` itself is now stored correctly on the
  subscription row (was previously hardcoded to `"monthly"` in all four
  verify functions, even before annual existed — a latent bug fixed as
  part of this change).
- Paddle annual is NOT live yet: Paddle Billing checkouts reference
  pre-created Price objects, and no annual Price IDs exist for this
  account yet. `src/lib/paddle.ts` has `PADDLE_PRICE_IDS_ANNUAL` (env-var
  only, no hardcoded fallback) and `isPaddleAnnualConfigured()` ready to
  go — create 4 more prices in the Paddle dashboard (Catalog → Prices,
  billed yearly, one per plan) and set
  `VITE_PADDLE_PRICE_{PLAN}_ANNUAL` for each once they exist. Until then,
  selecting Annual + Paddle will fail the same way monthly Paddle did
  before its Price IDs were set — this is expected, not a regression.
- All 5 affected edge functions (flutterwave-verify, paystack-verify,
  paddle-verify, payunit-initialize, payunit-verify) redeployed live via
  the Supabase MCP connector.

## Removed: @liafrik.com domain auto-admin rule (Sep 2026)
- Earlier session had a deliberate but org-reversed rule: `is_super_admin()`
  granted full super admin to ANY confirmed `@liafrik.com` email
  automatically, and a trigger (`on_auth_user_created_liafrik_admin` on
  `auth.users`) auto-inserted a `super_admins` row for every new
  `@liafrik.com` signup — no manual approval step either way.
- Found during a dedicated Super Admin security audit and explicitly
  reversed at the org's direction: `@liafrik.com` is reserved for
  customer service / other staff roles, NOT automatic admin access.
  Super admin status now comes ONLY from an explicit, active row in
  `public.super_admins` — added manually via the Super Admin → Staff
  page (real, already-working UI: insert by email, `link_super_admin()`
  binds it to the real `user_id` on that person's first login, founder
  removal is extra-protected, minimum 2 active admins enforced). Migration
  `038` (applied live) drops the trigger and rewrites `is_super_admin()`
  to remove the domain-based branch.
- If a future session considers re-adding a domain-wide trust rule for any
  reason, confirm with the org first — this was explicitly and
  deliberately removed, not an oversight to "fix" back.
- Full Super Admin RLS audit at the same time (all confirmed solid, no
  changes needed): `super_admins`, `platform_staff`, `platform_audit_log`,
  `platform_revenue`, `platform_expenses` are correctly locked (active
  staff can read revenue/expenses for internal visibility, only super
  admins can write); `admin_extend_org_access`/`admin_set_org_access_until`/
  `admin_set_org_plan` all correctly gate on `is_super_admin(auth.uid())`
  internally before doing anything.

## Paddle annual billing — now fully live (Sep 2026)
- The 4 real annual Price IDs were created in the Paddle dashboard and
  are now set as defaults in src/lib/paddle.ts, same pattern as the
  monthly ones: Starter (pri_01m219ewv01df2azda6p2s21fg), Growth
  (pri_01m219g8ejmh03bntqcfhx1rwf), Pro (pri_01m219hdz50gsc3hbvc2s4y05h),
  Enterprise (pri_01m219jf6jvz5wmngpx06p8znd).
- Paddle is now the 4th PSP with real annual billing working end to end,
  alongside Flutterwave/Paystack/PayUnit (see "Annual billing" section
  above). `isPaddleAnnualConfigured()` now returns true; no further setup
  needed on the Paddle side.

## Real bug fixed: password reset sent users to localhost:3000 (Sep 2026)
- Two real code bugs, not a dashboard-only issue: `resetPasswordForEmail(email)`
  and `signUp(...)` were both called with no `redirectTo`/`emailRedirectTo`
  option at all — Supabase falls back entirely to the project's "Site URL"
  dashboard setting in that case, which defaults to `http://localhost:3000`
  and has to be manually changed. Fixed by passing the real, current origin
  explicitly on both calls (`${window.location.origin}/auth` and `/app`),
  so the correct link is generated regardless of what the dashboard Site
  URL happens to be set to.
- A second, bigger gap: there was no actual "set a new password" screen at
  all — clicking the reset link had nowhere real to land. AuthPage now
  listens for Supabase's real `PASSWORD_RECOVERY` auth event (fired
  automatically when the link is clicked and a recovery session is
  established) and switches to a dedicated `reset` mode: a simple
  new-password form that calls `supabase.auth.updateUser({ password })` —
  a real, complete password-reset flow end to end, not just a fixed link.
- Still worth checking in the Supabase dashboard (Authentication → URL
  Configuration): the project's "Site URL" and "Redirect URLs" allow-list
  should include the real production domain (`https://atlas.liafrik.com`)
  as a good practice/defense-in-depth, even though the code no longer
  depends on it for these two flows specifically.

## App shell & design system refresh (Nov 2026)
- `src/lib/navigation.ts` is now the single source of truth for app
  navigation: `NAV_SECTIONS` (sidebar), `SUPER_ADMIN_ITEMS`, `QUICK_CREATE`.
  The sidebar and the ⌘K/Ctrl+K `CommandPalette` both read it — add a page
  there (and its `<Route>` in App.tsx), never in only one place.
- `QUICK_CREATE` links use `?new=1`; `ListPage` opens its create form on
  load when it sees that param, then strips it from the URL.
- `/super-admin/*` now renders inside the same `AppLayout` as the tenant app
  (it had its own non-responsive shell whose active state read
  `window.location` and went stale).
- Header: the account menu (profile, settings, billing, language, sign out)
  replaces the old avatar button that signed the user out on a single click.
  The bell shows a real unread count (same filter as NotificationsPage);
  NotificationsPage fires `atlas:notifications-changed` after marking read.
- Arabic: `AppLayout` sets `dir="rtl"` on the app shell only (public pages
  have no Arabic content yet). Prefer logical utilities (`ms-/me-`,
  `ps-/pe-`, `start-/end-`, `text-start`) in app code.
- Design tokens: `navy` palette + `canvas` background, `shadow-pop`,
  `animate-scale-in`; component classes `.th`, `.kbd`, `.btn-icon`,
  `.btn-success`, `.card-header`, `.card-title`; `.contour` /
  `.contour-ink` is the single signature texture (sidebar brand strip,
  Command Center header, empty states) — keep it rare. Labels are sentence
  case (no `uppercase tracking-wide`). Don't set `color` on headings in the
  base layer: several dark panels rely on headings inheriting `text-white`.
- `tStatus(value, lang)` (i18n.ts) renders stored enum values
  (`in_progress`, `won`, `bank_transfer`…) through the `status.*` keys;
  use it in list badges instead of printing the raw value.
- New Tasks page (`/app/tasks`, `TasksPage` in CRMPages.tsx) over the
  `tasks` table. Workflows' `create_task` action (manual and scheduled)
  always wrote there, but no page listed it, so those tasks were invisible.
- BillingPage plan cards now take prices from `PLAN_PRICES` and bullets that
  match `PLAN_FEATURES` (it advertised "Advanced analytics" on Growth while
  the gate unlocks it from Pro).
- `supabase/config.toml` also lists `run-scheduled-workflows` with
  `verify_jwt = false` (pg_cron calls it with a shared secret, not a JWT).
  The function now prefers a `CRON_SECRET` project secret; the hardcoded
  fallback is still committed in a public repo and in migration 041 —
  rotate it (set the secret + reschedule the cron job with the new value).

## CRM core: record pages, relations, pipeline, documents (Nov 2026)
- `src/lib/entityFields.ts` holds the form definitions for contacts,
  companies, leads, deals, quotes, invoices — shared by the list pages and
  the detail pages. `FormField` has a `'relation'` type (foreign-key picker,
  `relation: { table, select, label }`); every relation key must be a real
  FK column (`company_id`, `contact_id`, `deal_id`, `stage_id`).
- `ListPage` now paginates server-side (25/page, `count: 'exact'`), searches
  server-side with `ilike` over `searchColumns`, filters by status, sorts by
  column, exports every matching row to CSV, and opens `rowLink(row)` on row
  click. The form lives in the exported `RecordFormModal` (also used by the
  detail pages). `?new=1&<field>=<value>` prefills the create form.
- Detail pages (`src/pages/RecordPages.tsx`): `/app/contacts/:id`,
  `/companies/:id`, `/deals/:id`, `/leads/:id` — related lists with
  prefilled quick-create, activity timeline/composer (activities.<fk>),
  tasks via `tasks.related_type/related_id`.
- `/app/pipelines` is a kanban board (`src/pages/PipelinePage.tsx`) over
  `pipeline_stages`; drag/drop or move buttons update `stage_id` +
  `probability`; won/lost drop zones; stage manager; open deals without a
  stage appear in a leading "No stage" column of the first pipeline.
- Lead conversion (`ConvertLeadModal`) creates contact (+ company without
  duplicates, + deal on a stage), sets `converted_contact_id/converted_at`,
  fires `lead.converted`.
- Quotes/invoices (`src/pages/DocumentPage.tsx`, `/app/quotes/:id`,
  `/app/invoices/:id`): line items in `quote_items`/`invoice_items`
  (replaced on save), totals/tax/discount/amount due, print-to-PDF via
  `window.print()` (print CSS in index.css prints only `.doc-paper`),
  quote → invoice, "mark as paid" inserts a real `payments` row.
- Real bug fixed: `formatMoney(amount * 100, …)` divides by 10^decimals,
  so every XAF/XOF amount (0 decimals) was shown 100× too large. CRM
  amounts (major units) now go through `formatAmount()`; keep
  `formatMoney()` for values stored in cents (subscriptions, super admin).
- UsagePage showed estimated "API calls/storage/emails sent" — replaced by
  real counts and the real plan caps (AI employees, users, contacts).

## Korapay + CinetPay (subscriptions) — needs deploy + secrets
- Migration `042` (billing_payment_intents + subscription columns) and
  functions `billing-initialize`, `billing-verify`, `billing-webhook`
  (+ shared `supabase/functions/_shared/billing.ts`) are applied/deployed
  live (2026-11-15). They only become usable once the secrets in
  `.env.example` are set. `billing-webhook` has `verify_jwt = false`.
- Flow: initialize records the expected plan/price (USD converted live to
  `KORAPAY_CURRENCY`/`CINETPAY_CURRENCY`, default XAF; refuses if no FX
  rate) BEFORE redirecting; return (`?billing_provider&billing_ref` on
  /app/billing) and webhooks both call `settleIntent()`, which re-queries
  the provider, checks amount/currency, and flips the intent
  pending→succeeded with a conditional update so the subscription is
  extended once. Early renewals extend from the current period end.
- CinetPay's return_url is a POST → it goes through `billing-webhook`
  (`?return=1`), which 303-redirects to the intent's validated return URL.
- Register the Korapay webhook URL in the Korapay dashboard:
  `<SUPABASE_URL>/functions/v1/billing-webhook?provider=korapay`.

## Demo mode (/demo)
- `src/lib/demo/`: `mode.ts` (sessionStorage flag, read once at load),
  `client.ts` (in-memory supabase-js stand-in: query builder, embeds,
  rpc, auth, storage, and a fetch patch for `/functions/v1/*`),
  `seed.ts` (fictional "Savane Distribution", Douala/Yaoundé, XAF, Pro
  trial). `src/lib/supabase.ts` exports the demo client when `IS_DEMO`.
- Super Admin never appears in the demo: `is_super_admin` → false, nav/
  palette hide it, `/super-admin` redirects to `/app`, platform tables
  are empty. No integration/API key/webhook is seeded as connected, and
  `getAvailablePsps()` returns [] so no real checkout can open.
- If you add a new table or a new query-builder method used by the app,
  check the demo still works (open /demo); unknown tables just read empty.

## Blog (/blog, /en/blog) — Liafrik products only
- Content in `src/lib/blog/posts.ts` (FR + EN blocks), pages in
  `src/pages/BlogPages.tsx`, listed in `public/sitemap.xml`. `/legal/blog`
  redirects to `/blog`. Only write about Liafrik products and only claim
  what is verifiable: Atlas from this repo; POS, Sukulu, Zanldo from their
  public pages (liafrik.com/en/products/*, gosukulu.com). Libooks/Sellia
  stay brief until real product descriptions are provided.
- The landing page used invented traction numbers (500+ companies, 2.4M
  contacts, 99.9 %, 4.9/5, 4M+ AI conversations, 66 %, 1.8x), "#1 CRM"
  claims and three fake testimonials/case study. All replaced by product
  facts (195 countries, 50+ currencies, 5 languages, 14-day trial, 4 AI
  engines, 18 workflow actions) and a "check it yourself" section linking to
  the demo. Don't reintroduce testimonials or numbers that aren't real.
- `/legal/status` runs live checks (Auth + REST) from the visitor's browser
  instead of a hardcoded "all systems operational".
- Every article leads to its product: `PRODUCT_INFO` in `posts.ts` holds
  each product's official URL (Atlas → /auth + /demo, POS →
  liafrik.com/en/products/pos, Sukulu → gosukulu.com, Zanldo → zanldo.com,
  others → liafrik.com), tagline, CTA and accent. The blog index opens with
  product tiles linking to each product and a filter (`?product=`);
  articles show a product pill, a sticky product card + table of contents
  (desktop), a product card under the intro (mobile), a product CTA band,
  share buttons (WhatsApp, LinkedIn, copy) and a reading progress bar.
  Official addresses written in the text are turned into links by
  `linkify()` in BlogPages.tsx — keep writing them as plain domains.
- Product names: the retail till is **POS Flow** (not "Liafrik POS"); old
  slug `liafrik-pos-…` redirects via `SLUG_ALIASES`. Suite also includes
  Health Cloud (hospital management), Nutro (restaurant POS, Pro and
  Premium), Stella (salon/spa bookings and checkout), Libooks, Sellia.
  Official logos/icons live in `public/brands/` (`PRODUCT_INFO.icon/logo`).
  Official sites: Health Cloud → health.liafrik.com, Nutro →
  nutro.liafrik.com (Starter $29 / Premium $69 / Enterprise $189 a month,
  14-day trial; there is no "Pro" plan on its site), Stella Art →
  stella.liafrik.com. Their articles only state what those pages say
  (Health Cloud and Stella Art pages currently expose little more than
  their description — keep their articles short until more is public).
  linkify() turns any *.liafrik.com address in an article into a link.
- Stella Art: `stella-logo.png` is the full official logo (tall, shown at
  h-24 via `logoTall`); `stella-icon.png` is the purple face profile
  extracted from it with slightly thickened lines so it stays readable at
  20–40 px. Regenerate from the official file rather than editing it.

## Branding
- The company name is written "Liafrik" (not "LiAfrik"). Credit line:
  "Atlas — développé par Liafrik Tech · Dubaï – Yaoundé".

## Production state & launch checklist (verified via Supabase MCP, 2026-11-15)
- Applied live: `042_korapay_cinetpay_billing`, `043_revoke_seed_demo_data`
  (SECURITY FIX: any signed-in user could call seed_demo_data with another
  org's id), `044_cron_secret_in_vault`, `045_reschedule_cron_and_keepalive`,
  `046_api_key_hash`, `047_ticket_sla`. Repo file names use the versions
  the live project recorded (list_migrations), so the two stay aligned.
- Deployed live: `run-scheduled-workflows` (reads the Vault secret; cron
  answers 200 every 5 min), `billing-initialize`, `billing-verify`,
  `billing-webhook` (verify_jwt=false), `public-api` (verify_jwt=false).
- Migrations 034_index_missing_org_id_fks and 039_enable_cron… existed only
  in production; reconstructed into the repo from schema_migrations.
- `stripe-webhook` is deployed in production but not in the repo: it has
  verify_jwt=true (Stripe can't call it) and writes columns that don't
  exist (stripe_customer_id…). Dead; delete it from the dashboard or bring
  it into the repo properly — Stripe is not a supported PSP in the app.
- Keep-alive: `.github/workflows/supabase-keepalive.yml` (every 2 days) +
  pg_cron job `supabase-keepalive` (every 6 h, migration 045).
- Launch blockers that only the owner can do in dashboards:
  custom SMTP for Auth emails (the built-in mailer is rate-limited and for
  testing only — signup confirmations and password resets will be dropped
  under real traffic; Resend is already used by the app), Auth URL config
  (Site URL + redirect URLs on atlas.liafrik.com), leaked-password
  protection, PSP secrets for at least one live payment method.

## Integrations: only real ones, placed where they are used (Nov 2026)
- `src/lib/appUsage.ts` (`APP_USAGE`, `APP_PURPOSE`) is the rule: the
  marketplace lists an app ONLY if it has a real place of use there.
  `ALL_APPS` in IntegrationPages.tsx keeps every definition (so an org that
  connected a now-hidden app still sees it on Connected Apps, flagged
  "Atlas does not use this app yet", and can disconnect it);
  `AVAILABLE_APPS = ALL_APPS.filter(isUsableApp)`. The ~45 OAuth apps and the
  stored-only API-key apps (Stripe, Calendly, Libooks, Sellia, PrestaShop…)
  are therefore not offered. To add one: implement the call in
  integration-action, add a quick action where the user needs it, then an
  APP_USAGE entry — never the other way round.
- Places of use: contact/lead header `QuickEmailButton` (Resend, falls back
  to mailto) + `QuickMessageButton` (WhatsApp/Twilio); contact/lead aside
  `RecordAppActions` (HubSpot, Mailchimp — audience id remembered locally —,
  Shopify, WooCommerce); quote/invoice "Send" (Resend, prefilled summary)
  and invoice payment link (CinetPay/CamPay/Wave/Chapa/Mollie, amount due,
  hidden on paid invoices); ticket row `FreshdeskEscalateButton` (note in
  internal_notes, status → in_progress); Ask Atlas (OpenAI/Anthropic/
  Gemini); Workflows (all of them + Telegram + custom apps). Successful
  record actions are written to the timeline via `src/lib/activityLog.ts`
  (`ACTIVITY_EVENT` makes the open Timeline reload).
- Zapier/Make/n8n are not "connect with a key" apps: the marketplace points
  them to API & Webhooks.

## Public REST API (`public-api` edge function) — real since Nov 2026
- API keys used to be generated in the browser with only a display prefix
  stored and no endpoint accepting them (a fake feature). Now the SHA-256
  of the key is stored in `api_keys.key_hash` (046) and `public-api`
  authenticates `Authorization: Bearer atlas_sk_…` by hash lookup with the
  service role. Resources: contacts, companies, leads, deals — GET list
  (limit ≤ 200, offset, q, updated_since), GET one, POST, PATCH, with a
  per-resource column whitelist; scopes read / read+write; plan must have
  `apiAccess` and `org_billing_ok`; creates/updates fire the org's webhooks
  (`contact.created`…). Keys created before 046 show "Legacy key, recreate
  it". Smoke-tested live (401 without/invalid key, 200 read, 403 write on a
  read-only key; the temporary test key was deleted).

## Ticket SLA (047) — the "SLA" matrix row is real
- Trigger `tickets_apply_sla`: on Pro/Enterprise orgs, `sla_due_at` = created
  + 4 h urgent / 24 h high / 48 h medium / 72 h low (recomputed when the
  priority changes on an open ticket); every plan gets `resolved_at`
  stamped/cleared on resolve/reopen. Support page shows an SLA column
  (time left, breached, met) when `hasFeature('sla')`. The demo seed sets
  `sla_due_at` with the same rule.
- Removed from the pricing matrix and Billing cards: "Custom AI training" /
  "IA personnalisée" (no code behind it). The About page no longer says
  "#1 agentic CRM".

## Landing page proof section
- "Jugez sur pièces": six concrete checks, each a deep link into the demo
  (`/demo?to=/app/pipelines`, validated against `^/app(/[a-z0-9-]+)*$` in
  App.tsx `demoTarget()`), plus pricing / data isolation / "real reviews
  later". The integrations section lists only the apps from APP_USAGE,
  grouped by where they are used — no "hundreds of apps" logo wall.

## Multi-tenant isolation (non-negotiable)
- Atlas is multi-tenant with strict isolation: every business row carries
  `org_id`, RLS restricts reads/writes to the caller's org
  (`user_org_id()`), and RESTRICTIVE plan/billing policies sit on top.
  Server-side code using the service role (edge functions, public-api,
  cron) must always pin queries to an explicit org_id. The service worker
  never caches cross-origin (Supabase) responses. Keep all of this true
  for anything new.

## PWA (Nov 2026)
- `public/manifest.webmanifest` (id `/app`, start `/app?source=pwa`,
  standalone, shortcuts, screenshots in `public/screenshots/`), icons in
  `public/icons/` (generated from `public/branding/atlas-logo.png`,
  maskable variant with 20 % padding), `public/offline.html` (standalone,
  FR/EN, reloads when back online).
- `public/sw.js`: only same-origin GET requests are handled; Supabase, PSPs
  and anything cross-origin are never intercepted, nothing with an
  Authorization header is cached. Navigations are network-first (fallback:
  cached shell for `/`, `/en` and the demo, otherwise `/offline.html`);
  `/assets/`, `/fonts/`, `/icons/`, `/branding/`, `/brand-logos/`,
  `/screenshots/` are cache-first (trimmed to 150 entries).
  `__BUILD_ID__` is replaced per build by the `atlas-sw-build-id` plugin
  in `vite.config.ts`, so each deploy gets fresh caches.
- `src/lib/pwa.ts` registers the worker in production builds only and
  exposes `useInstallPrompt()` / `useUpdateReady()`.
  `src/components/PwaPrompts.tsx`: `PwaUpdateToast` (global, "new version
  ready → Update") and `InstallAppButton` (account menu + final CTA on the
  landing; renders nothing when the browser can't install).
- `public/_headers`: `/sw.js` no-cache, manifest content type,
  `worker-src 'self'; manifest-src 'self'` in the CSP.

## Landing page motion (Nov 2026)
- `src/components/landing/HeroPreview.tsx`: animated Atlas window under the
  hero (deal travelling through the pipeline, Ask Atlas answer, Resend
  toast), CSS-only, labelled "animated preview of the demo, fictional
  data". `src/lib/landingMotion.ts` (`useLandingMotion`): scroll progress
  bar, compact header, count-up of real facts (`data-count`, triggered on
  scroll so it never stays at 0), cursor spotlight on `.lp-spot` cards for
  fine pointers only. CSS lives at the end of `src/index.css` (`lp-*`):
  hero grid + light beams (hidden < md), headline shine, staggered
  reveals (`.reveal.lp-stagger`), animated ring on the popular plan.
  Everything is transform/opacity and frozen under prefers-reduced-motion.
- `VideoBackground` shows the poster only on screens < 768 px, Save-Data
  and 2G/3G connections (the clips are multi-megabyte).
- Copy fixes: "16+ industry solutions" (8 listed) → "A CRM that fits your
  industry"; "join the teams…" → the tenant-isolation promise; FAQ entries
  on data isolation and installing the app.
- StatCard: icon hidden and value smaller below `sm` so large FCFA amounts
  no longer get truncated on phones.

## Landing motion, round 2 (Nov 2026, inspired by motionsites.ai)
- `src/components/landing/SplitReveal.tsx`: headings split into words that
  rise out of a blur one by one. `trigger="load"` for the hero h1 and blog
  h1s, otherwise on scroll (adds `.reveal`, so `useScrollReveal` drives it).
  Gradient accent words use `className: 'lp-accent'`. Text stays in the DOM
  (SEO, screen readers). Used on every single-string landing h2.
- HeroPreview v2: KPI strip (demo data: 51 M FCFA collected, 13 open deals,
  4 unpaid invoices) with a sparkline that draws, a cursor that grabs and
  drags the deal, a 3D stage `#lp-stage` (leans back at the top, flattens
  as you scroll, follows the mouse on desktop via `--lp-rx/--lp-ry`), glow
  behind the window, a sheen sweep, and two floating cards for real
  integrations (WhatsApp, Mobile Money payment link) shown from `xl` only.
- `.lp-badge` (light running around the hero badge border), `.lp-cta` (sheen
  on hover) + `.lp-magnetic` (pulled toward the cursor), `.lp-tilt` (3D tilt
  on proof/integration cards and blog product cards), `.lp-aurora` (moving
  glow on the blue pricing and final-CTA sections), `.lp-navlink`
  underline, smooth anchor scrolling. Pointer effects only on
  `(hover: hover) and (pointer: fine)`; `useLandingMotion` also runs in
  `BlogChrome`. No logo marquee: the integrations copy promises "no logo
  wall", keep it that way. All frozen in the reduced-motion block at the
  end of `src/index.css`.

## Platform keys in the super-admin dashboard (048, Nov 2026)
- `/super-admin/keys` (`src/pages/PlatformKeysPage.tsx`): PSP keys
  (Flutterwave, Paystack, Paddle, PayUnit, CinetPay, Korapay), Resend,
  Gemini, extra return origins and OAuth app credentials. Fields follow each
  provider's docs (format regex in `platform_setting_defs.pattern`, closed
  lists in `allowed`); each card links the doc, says where to find the key,
  and has "Test connection" (edge function `platform-keys`, super admin
  only, calls the provider's authenticated read endpoint and reports
  test/live mode and mismatches such as a sandbox key with production).
- Storage: scope `secret` → Supabase Vault (`vault.secrets`, name
  `platform.<KEY>`), never returned to a browser (only last 4 chars);
  `server` → clear text, super admins only; `public` → readable by anyone
  through `get_public_platform_config()`. RPCs: `admin_platform_settings_list`,
  `admin_platform_setting_set`, `admin_platform_setting_clear` (super admin
  only, audit-logged without the value); `platform_secrets(keys)` is
  service_role only. Adding a key = one row in `platform_setting_defs` +
  a field in `GROUPS` on the page.
- Edge functions read keys with `getSecret()/getSecrets()` from
  `supabase/functions/_shared/secrets.ts`: dashboard value first, env var
  fallback, 60 s cache. The browser reads public keys with
  `loadPublicConfig()/publicKey()` (`src/lib/platformConfig.ts`), build-time
  VITE_* (or Paddle's code defaults) as fallback — so changing a key no
  longer needs a Cloudflare rebuild.

## Payment hardening (049–051, Nov 2026) — found during the launch audit
- Replay: flutterwave/paystack/paddle/payunit verify re-activated a
  subscription each time they were called with the same successful
  transaction (one payment = unlimited periods). Now every payment
  reference goes through `claim_payment_receipt()` (`payment_receipts`,
  PK provider+reference): 'new' extends, 'same' answers ok without
  extending, 'other' (used by another org) is refused.
  `_shared/receipts.ts` also makes renewals start at the current period end
  (no lost days), like Korapay/CinetPay already did.
- Org binding is now mandatory: Flutterwave tx_ref must start with
  `atlas_<org8>_`, Paystack `metadata.org_id` and Paddle `custom_data.org_id`
  must equal the org (they were only checked when present).
- Paddle charges in the buyer's local currency: a transaction carrying the
  plan's Price ID is accepted (amount comes from the Paddle catalogue);
  before, any non-USD payment was rejected.
- PayUnit: `payunit-initialize` wrote a 'pending' subscription row over
  the org's active one, cutting a paying customer off as soon as they
  opened a checkout. Now it records a `billing_payment_intents` row
  (provider 'payunit', 050) and `_shared/payunit.ts` settles it from
  payunit-verify and payunit-webhook (the webhook used to force 1 month even
  for annual). No more guessed 600 XAF/USD fallback rate: no live rate →
  refused.
- `is_super_admin()` / `link_super_admin()` only honour an e-mail match
  once that e-mail is confirmed (051): a listed super-admin address with no
  account yet could otherwise be claimed by signing up with it.

## Workspace controls, call center, live events, reviews (052–058, Nov 2026)
- Plans: `reviews` Growth+, `workspaceControls` + `liveEvents` Pro+ — in
  `PLAN_FEATURES`, `org_plan_has_feature`, the pricing matrix ("Équipes &
  centres d'appels") and the Billing cards. Keep all four in step.
- **Contact masking** (`workspace_settings.mask_pii`, roles in `pii_roles`)
  and **portfolios** (`portfolio_mode`, `supervisor_roles`) are decided in
  SQL by `my_workspace()`; owner/admin always see everything (055). Reads of
  contacts/leads go through the definer views `contacts_v` / `leads_v`
  (`readTable()` in `src/lib/pii.ts`; embeds use `contacts_v(...)`). Since
  053 the `email/phone/whatsapp` columns of `contacts` and `email/phone` of
  `leads` are NOT selectable by `authenticated`: never `select('*')` or embed
  those columns from the base tables (count queries use `select('id')`).
  Writes still go to the base tables (`.select('id')` after insert/update).
- Masked records still work: quick actions send `_record: {table, id}` and
  `integration-action` resolves the real e-mail/phone server side after
  checking the caller can see the record (via the view), then scrubs those
  values from the reply. New actions: `paystack_payment_link`,
  `flutterwave_payment_link`, `stripe_payment_link`, `twilio_call` (bridge:
  rings the agent's profile phone, optional recording → signed callback to
  `events-ingest?provider=twilio`), `aircall_call`.
- SECURITY fixed: any user could update their own `profiles.role`/`org_id`
  (`guard_profile_changes` trigger, 055); any member could create API keys
  that bypass masking (owner/admin only, 057).
- `events-ingest` (verify_jwt=false): `atlas_ek_` keys (SHA-256 in
  `event_sources.key_hash`), adapters for generic JSON, Aircall, Ringover;
  writes `customer_events` (dedupe on source+external id, realtime) and call
  activities with `metadata.recording_url`. Smoke-tested live.
- `email-inbound` (verify_jwt=false, `INBOUND_EMAIL_SECRET`) + the Cloudflare
  Email Worker in `cloudflare/email-worker/`: mail to `<slug>@<INBOUND_EMAIL_DOMAIN>`
  (live value: `in.liafrik.com`; the secret was generated in Vault) lands on
  the sender's contact/lead timeline and notifies its owner. Catch-all rules
  only exist on apex domains, so each workspace gets a literal routing rule.
  `cloudflare-setup` (super admin, button on /super-admin/keys) deploys the
  Worker, enables Email Routing on the subdomain and creates the rules;
  `tenant-domain` also creates the rule when an org activates its address.
  liafrik.com already uses Cloudflare Email Routing on the apex — never touch
  the apex MX/catch-all from code.
- `tenant-domain`: adds `<slug>.<TENANT_ROOT_DOMAIN>` to the Pages project
  and a proxied CNAME (Cloudflare keys in /super-admin/keys). The front
  detects tenant hosts (`src/lib/tenantHost.ts`) and brands the sign-in.
  Supabase Auth redirect URLs must include `https://*.liafrik.com/**`.
- Pages: `/app/workspace`, `/app/live`, `/app/distribution`,
  `/app/performance`, `/app/reviews`, public `/r/:token`. Custom fields are
  `cf:<key>` form fields stored in `custom_fields` (ListPage handles both
  the form and file import).

## Landing round 3 + SEO pages (Nov 2026)
- `src/components/landing/GlobalSections.tsx`: pinned story (giant text
  behind glass, stacking fact cards), product showcase (auto-advancing list
  + preview, labelled fictional data), coverage, industries fan, outlined
  scroll-velocity marquee, 195-flag strip (`public/brand-flags/flags-strip.webp`,
  one image generated from flag-icons, MIT — see LICENSE file next to it),
  and the footer. CSS: `lp2-*` at the end of `src/index.css`, with mobile
  and reduced-motion fallbacks.
- Keyword pages in `src/lib/seoPages.ts` (`/crm-en-ligne`, `/crm-afrique`,
  `/crm-centre-appels` + `/en/...`), rendered by `SeoLandingPage`.
  `npm run build` runs `scripts/prerender.mjs`, which writes `dist/<path>.html`
  with its own title/description/canonical/hreflang/JSON-LD and real text
  for these pages, the blog and every article, and `/en`. Add new public
  pages there and to `public/sitemap.xml`.

## Language precedence & demo language (Dec 2026)
- `localStorage['atlas-lang']` (the language last chosen on this device) wins
  over `profiles.language` and is written back to the profile; `setLanguage`
  also persists to the profile. Public routes (`/`, `/auth`, `/legal/*`,
  `/contact-sales`) force the URL language for logged-out visitors ("/" = fr,
  "/en/…" = en).
- `/demo` and `/en/demo` set `atlas-lang` in `src/lib/demo/mode.ts` BEFORE the
  demo client seeds its data (the client reads it at module load). The seed is
  translated to English through `src/lib/demo/seedEn.ts` (`translateSeed`);
  add every new French seed string there. Audits: `tools/i18n_audit.py` and
  `tools/i18n_audit2.py` (outside the repo, Playwright on `vite preview`).

## Enterprise = "Contact sales" (059, Dec 2026)
- Enterprise has NO public price anywhere (landing card "Sur devis", matrix,
  Billing card, UpgradeGate, JSON-LD, llms.txt, legal pricing/terms, SEO pages,
  blog). CTA → `/contact-sales` (`ContactSalesPage`, `ContactSalesForm`) →
  edge function `sales-inquiry` (verify_jwt=false, honeypot, 5/h per IP hash,
  notifies sales@liafrik.com through the platform Resend key) →
  `sales_inquiries`. Super admins work them at `/super-admin/sales`
  (`SalesInquiriesPage`): status, negotiated price/cycle, notes, and
  "Activate Enterprise" = `admin_set_org_plan(enterprise)` +
  `admin_set_org_access_until`. Enterprise = every feature incl. `whiteLabel`;
  it never grants super admin. `PLAN_PRICES.enterprise` is kept only so the
  payment functions can settle a legacy renewal; `isContactSalesPlan()` hides
  any self-serve checkout.

## Shopify (client credentials, 059)
- `supabase/functions/shopify` (owner/admin) + `_shared/shopify.ts`.
  Modes: `client_credentials` (Dev Dashboard Client ID + secret → POST
  `https://{shop}/admin/oauth/access_token`, 24 h token cached in
  `integration_secrets`, renewed 10 min before expiry or on a 401) and
  `static` (shpat_ token). Legacy rows with `config.access_token` still work.
  Secrets live ONLY in `integration_secrets` (RLS on, no grants); `config`
  keeps shop, mode, client_id, scopes, token expiry. `integration_logs`
  records connect/renewal/sync without secrets. GraphQL Admin API
  `2026-10` (`SHOPIFY_API_VERSION`). Sync = customers→contacts (dedupe by
  external id, then e-mail), products (+stock with read_inventory), orders
  (+order_items); incremental on `updated_at` since `last_sync_at`, 1 000
  records/resource/run. `external_source/external_id` on contacts/orders/
  products (partial unique indexes → upsert manually, not `onConflict`).
  UI: `ShopifyModal` (`src/components/ShopifyConnection.tsx`).
- Other version bumps: Meta Graph v26.0 (WhatsApp, Facebook OAuth), Anthropic
  `claude-sonnet-5-5` → fallback `claude-sonnet-4-6`, OpenAI `gpt-5.4-mini` →
  `gpt-5-mini` → `gpt-4o-mini` (GPT-5 needs `max_completion_tokens`).

## Live feeds: trading & Zanldo (Dec 2026)
- `events-ingest` trading adapter understands MT5 Web/Manager API deal records
  (`Deal, Login, Action, Entry, Profit, Volume, Time…`), MT account records,
  cTrader deals, plus the generic shape; contacts are matched by
  `external_source='trading'` + login, `custom_fields.trading_login`, e-mail,
  phone. Contact `custom_fields` keep trading_login, first_deposit_at/amount
  (an `ftd` event is emitted once), net_deposits, last_deposit_at,
  last_trade_at, closed_trades → `TradingCard` on the contact page.
- Zanldo publishes no public API docs: Atlas defines the webhook format
  (`order.created|paid|shipped|delivered|cancelled`, `review.created`, shown on
  the Live page). Orders upsert into `orders` (`external_source='zanldo'`).
  Official logo: `public/brand-logos/zanldo.png` (from zanldo.com/brand).

## White label (Enterprise, 059)
- `org_white_label` (read by members, written only by edge function
  `white-label`, owner/admin + plan enterprise): branding (name, colour,
  favicon, support e-mail, hide platform mentions, sender name/local part,
  reply-to), own domain (added to the Cloudflare Pages project; customer adds a
  CNAME to `<project>.pages.dev`; subdomains only), own e-mail domain (Resend
  Domains API on the platform key; SPF/DKIM records shown; status verified →
  `integration-action` `send_email` falls back to the platform key FROM
  `<from_local>@<domain>` when the org has no Resend app; `useConnectedProviders`
  then reports `resend` as available).
- Front: `customDomainFromHost()` / `isTenantHost()` / `useTenantHost()` in
  `src/lib/tenantHost.ts` (`get_org_public_profile_by_host`), white-label
  sign-in (no Atlas logo/tagline/credits), `injectBrandColor()` re-colours the
  primary palette, `useWorkspaceBrand()` (AppLayout) applies colour, favicon
  and tab title in the app. Settings → "Marque blanche" (`WhiteLabelTab`).
- Owner tasks: each custom domain must be added to Supabase Auth redirect URLs
  for e-mail links / Google sign-in on that domain; Cloudflare token needs
  Pages: Edit; Resend key must be set in /super-admin/keys.

## Deploying edge functions from this sandbox (Dec 2026)
- Functions changed in commit 7dc3802 (shopify, white-label, integration-action,
  events-ingest, ai-assistant, oauth-exchange) were deployed through the
  Supabase MCP as a one-line `index.ts` that imports the file from
  `raw.githubusercontent.com/biedavinc-cloud/Atlas-237/<commit SHA>/supabase/functions/<name>/index.ts`.
  Supabase bundles remote imports at deploy time, so production runs exactly
  that commit and nothing is fetched at runtime. Push first, then deploy with
  the new SHA (never a branch name). `sales-inquiry` was deployed with its
  files inline. A CLI deploy (`supabase functions deploy`) replaces either.

## Brokerage suite (060–063, Dec 2026)
- `organizations.business_type` ('company' | 'brokerage'), changed only by
  `set_business_type()` (owner/admin, Workspace → "Type d’activité"); it also
  runs `seed_brokerage_roles()` (10 editable RBAC roles: Brokerage Owner …
  Read-only Auditor; Super Administrator stays the platform role). The
  "Courtage" nav section (`brokerageOnly` in navigation.ts, `visibleSections()`)
  and every brokerage page (`BrokerageGate`) need it, plus `liveEvents` (Pro+).
- Tables: `trader_profiles` (one per contact; KYC, agents, campaign, presence,
  FTD and totals), `trading_accounts`, `trading_transactions`,
  `trading_positions`, `trading_connections`, `connector_sync_runs`,
  `telephony_connections`, `whatsapp_numbers`, `agent_status`, `table_views`,
  `connector_secrets` (RLS on, no policy, no grant: service role only).
  Trading rows are written ONLY by edge functions (no insert/update policy);
  reads follow the contact's visibility (portfolio rules) like activities.
  `guard_trader_profile` keeps totals/presence server-owned, lets only
  owner/admin/manager reassign agents and only owner/admin/manager/qc change KYC.
- Totals are SQL: trigger on trading_transactions → `recompute_trader_totals()`.
  FTD = first deposit in status approved/completed (by processed date); pending
  / processing never count; replays update the same row (unique org+platform+
  external_id). Each transaction stores the agent assigned when it arrived
  (sales before FTD, retention after) — attribution is never recomputed.
- `trading-connector` (verify_jwt=false: it checks the session itself; pg_cron
  job `trading-sync` calls `{action:"sync_due"}` every 10 min with the Vault
  cron secret). Adapters in `_shared/trading_adapters.ts`, writes in
  `_shared/trading_store.ts` (shared with events-ingest):
  Match-Trader Broker API (offers, trading-accounts, trading-account
  financeInfo, ledgers, open/closed positions, POST /v1/accounts — some
  response fields are not shown in the public docs, so they are read
  defensively and the raw payload is kept), cTrader WebServices (token,
  traders, open/closed positions CSV, POST traders; no balance-history list →
  deposits via events), MT5 Web API (challenge auth on ONE keep-alive TLS
  socket via Deno.connectTls; user/account/position/deal batches; balance
  deals = completed deposits/withdrawals; user/add). MT4, DXtrade,
  TradingView, custom: signed event feed only. Account creation: random
  password never stored/shown; success only when the platform returns a login.
  Not verified against a live broker server yet (needs a real broker's
  credentials): MT5 servers with self-signed certificates will refuse TLS.
- `events-ingest`: when the source kind is `trading`, every event is also
  written to the trading tables (`writeTrading`): deposit/withdrawal (+
  `data.status`), `*_request` (always pending), credit, bonus,
  trade_opened/closed, account_opened/updated, login/logout (presence).
  Verified end to end live (pending ≠ executed, FTD, replay, isolation).
- `telephony-connector` (owner/admin): 20 dialers + 20 SIP carriers. A
  provider is "connected" only after a real authenticated 200 (VICIdial /
  GoAutoDial non-agent API, CloudTalk, JustCall, Aircall, Dialpad, Twilio,
  Telnyx, Plivo, DIDWW, Bandwidth); enterprise/OAuth ones are
  `api_access_required`, no public API → `development_required`, SIP trunks →
  `configured` (an edge function cannot speak SIP). Routing priority,
  countries, cost per minute. WhatsApp Cloud API numbers (`wa_*`): verified
  with Graph v26.0 `/{phone_number_id}`.
- UI: `src/pages/BrokeragePages.tsx` (overview per currency — never adds
  currencies together —, traders grid, 18-tab trader profile incl. KYC
  documents in the private `kyc-documents` bucket `<org>/<contact>/file`),
  `src/pages/ConnectorPages.tsx` (platforms + sync history, dialers & SIP,
  WhatsApp numbers, contact center), `src/components/DataGrid.tsx`
  (show/hide, drag reorder, resize, pin, sort, filters, saved views
  personal/team/org with default, CSV of visible columns),
  `src/lib/brokerage.ts` (catalogs and labels). Demo: switching to brokerage
  seeds a fictional sample (`buildBrokerageSeed`), no connection shown.
- Dialer webhooks, call results and extra custom-field types: see "Contact center, round 3" below.

## Brokerage, round 2 (064–069, Dec 2026)
- **Plan**: feature `brokerage` (Pro + Enterprise) in `PLAN_FEATURES`,
  `org_plan_has_feature`, the pricing matrix and Billing (065).
  `set_business_type` refuses without it; trader/agent writes and KYC uploads
  have RESTRICTIVE plan policies. Nav: `business_type==='brokerage' &&
  hasFeature('brokerage')`.
- **Fintex** (064, `_shared/fintex.ts`): Fintex → Atlas = signed webhook to
  `events-ingest?platform=fintex` (`X-Fintex-Signature = sha256=HMAC(whsec_,
  "<ts>.<raw>")`, 5 min window; Bearer = an Atlas event key). Atlas → Fintex =
  REST `/api/crm/v1` with an `fxc_<id>_<secret>` key (role Manager for
  deposits/withdrawals): sync every 10 min + note/task/message/call/account
  actions from the trader profile. Fintex shows three secrets: `whsec_` →
  Atlas "signing secret", `fxc_` → Atlas "API key", `whin_` is NOT used by
  Atlas (Fintex's own inbound-command secret). `trading-connector` save moves a
  pasted whsec_/fxc_ to the right field and drops whin_; the form warns inline
  (`keyMismatch`). Withdrawal "approved" in Fintex = processing, not executed.
- **Avatars** (066): public bucket `avatars`, `<uid>/avatar-<ts>.<ext>`, 2 MB
  images, policies on the user's own folder only (no public list policy).
  Settings → Profile (`AvatarField`), shown via `src/components/Avatar.tsx`.
- **Click-to-call**: `telephony-connector` `dial` (any member who can see the
  contact/lead) for 3CX V20 Call Control (client credentials → devices →
  makecall; needs an 8SC+ Enterprise licence), Voiso (click2call with the
  contact-center key), Squaretalk (click-to-call URL template from the portal:
  its API reference is not public), VICIdial/GoAutoDial (agent API
  external_dial). `config.agent_map` {user_id: extension}. `DialButton` on
  trader, contact and lead pages.
- **WhatsApp inbox** (067): `whatsapp-webhook` (verify_jwt=false; GET
  verify_token, POST signed with the number's app secret), `wa_conversations`
  / `wa_messages` (select-only RLS via `can_see_wa_conversation`), sending
  through `telephony-connector` wa_* actions with the 24 h window enforced
  (templates outside it). Page `/app/whatsapp`.
- **Automations** (068): FTD → welcome task + managers notified; withdrawal
  request → owner/admin/manager/finance notified once; missed call →
  call-back task (1/day); margin call / stop-out → agent notified; daily
  `brokerage_daily_rules()` (pg_cron `brokerage-daily`) → follow-up task for
  inactive traders. Rules editable in Workspace (`workspace_settings.brokerage_rules`).
- **FK indexes** (069): every foreign key has a covering index.

## Access model in the UI (Dec 2026)
- `src/lib/access.ts` `useAccess()`: owner/admin (and platform staff) see
  everything; other base roles get `ROLE_DEFAULTS` modules, plus the modules
  of the RBAC roles assigned to them (`rbac_user_roles → rbac_permissions`).
  Each nav item has `access` (a `PermissionModule`, or `'admin'`);
  `visibleSections(isBrokerage, can)` filters the sidebar and ⌘K, and
  AppLayout shows "Accès réservé" for a typed URL the role can't use
  (`accessForPath`). Settings: non-admins only get Profile + personal
  Security (2FA, sessions; SSO is admin-only). This mirrors the server rules
  (RLS / edge functions stay authoritative). New page → give it an `access`.

## Contact center, round 3 (070–072, Dec 2026)
- **Fintex refused deliveries** (070): `events-ingest` records why a Fintex delivery
  was refused (`trading_connections.rejected_count / last_rejected_at /
  last_rejection {reason: mismatch|stale_timestamp|missing_signature, event_type,
  delivery_id, endpoint}`); the connection card shows the reason and recovery steps
  (copy the current whsec_, save, redeliver failed deliveries from Fintex — a 401 is
  final for Fintex, it does not retry). `signing_secret` may hold several whsec_
  separated by spaces (two Fintex connections, or a rotation); managers see
  `whsec_…last4` fingerprints only.
- **Call results** (071): list per workspace in `workspace_settings.call_dispositions`
  (`org_call_dispositions(org)`, default `default_call_dispositions()` — same list as
  `src/lib/dispositionsData.ts`), edited by owner/admin with `set_call_dispositions()`.
  `log_call_outcome()` stores the result on the call activity (`metadata.disposition`),
  or creates a call activity for a call made outside Atlas (record must be visible via
  contacts_v/leads_v), optional call-back task, `dnc` → `custom_fields.do_not_call`,
  agent back to available. UI: `src/components/CallOutcome.tsx` (modal after a
  click-to-call, "Noter un appel" button, `DispositionBadge`), Workspace editor,
  contact-center breakdown. Demo client implements the three RPCs.
- **Dialer webhooks** (072): edge function `telephony-webhook` (verify_jwt=false),
  `POST ?c=<telephony connection id>&t=<token>`; token from `telephony-connector`
  action `webhook` (kept in connector_secrets.webhook_token, "rotate" replaces it;
  Voiso may send it in its `secret` field instead). Adapters: Voiso documented events
  (`{outbound|inbound|dialer}.call.{answered|hangup|ended}`, `agent.status.update`),
  3CX CRM-template call journaling (CallType/Number/Agent/Duration/…; 3CX has no agent
  state webhook), generic Atlas format for the others (Squaretalk publishes no webhook
  format). One activity per `metadata.call_id` (the click-to-call activity is completed),
  talk time only, missed inbound → `customer_events.call_missed` (068 call-back task),
  wrap-up code matching a call result becomes the result (never overwrites the agent's
  choice), agents matched by `agent_map` extension then e-mail. Verified live.
- **Custom fields**: types text, textarea, number, currency (+ ISO code, stored as a
  number), date, checkbox, select, multiselect (array), url, email, phone; ListPage
  form/import and `CustomFieldsCard` handle each.

## Speed, bulk assignment, unified inbox (073–076, Dec 2026)
- **RLS initplan** (073): every policy calling `auth.uid()`, `user_org_id()` or
  `is_super_admin(auth.uid())` directly now wraps it in a scalar sub-select, so it
  runs once per query instead of once per row. Visible rows were compared before and
  after as a real user and as anon (identical). Write new policies the same way:
  `org_id = (select public.user_org_id())`.
- **074**: trigger functions (`brokerage_on_*`) and `seed_brokerage_roles()` are not
  callable through /rest/v1/rpc; `set_business_type()` still seeds the roles.
- **Bundle**: the demo client + sample data load only in demo mode
  (`loadDemoClient()` in `src/lib/supabase.ts`, awaited by `main.tsx`; `supabase` is a
  `let` live binding — never read it at module load). Landing blog cards import the
  posts after first paint; legal pages are lazy. Main chunk 538 → 396 KB.
- **Updates**: `sw.js` registered with `updateViaCache: 'none'`, checked every 10 min
  and when the tab returns; a waiting version is applied silently when no input or
  dialog is open (hidden tab, or 30 s idle), otherwise the toast stays.
- **Mobile**: `.overflow-x-auto` contains absolutely positioned children (index.css):
  the sr-only label of table action columns made every list page scroll sideways.
- **Bulk assignment** (075): `BulkAssignBar` (`src/components/BulkAssignBar.tsx`) +
  `ListPage bulkAssign="leads|contacts|deals"` (row checkboxes, select a page or every
  match ≤ 5 000) and the traders `DataGrid selection` (sales / retention agent).
  `assign_records` / `distribute_records` (owner/admin/manager, Pro+, traders need
  `brokerage`) notify each assignee once via `notify_assignments()`.
- **Unified inbox** (076): `wa_conversations.channel` ('whatsapp'|'telegram'|'email'),
  `channel_id` → `messaging_channels` (telegram bots, the workspace e-mail inbox),
  `subject`. `telegram-webhook` (verify_jwt=false, `X-Telegram-Bot-Api-Secret-Token`,
  private chats, shared phone links the contact); `email-inbound` also writes the
  conversation; `telephony-connector` `wa_send` dispatches by channel (Telegram
  sendMessage; e-mail through `integration-action` send_email with the inbound
  address as `reply_to`), `wa_link_contact`, `tg_save` (getMe + setWebhook) /
  `tg_delete`. Page `/app/whatsapp` = "Boîte de réception", channels page lists
  WhatsApp numbers, Telegram bots and the e-mail inbox. The e-mail channel needs the
  inbound address live (Cloudflare Email Routing — owner task) and Resend or a
  white-label domain to reply.
- **Inbound e-mail is LIVE (077, 2026-12-15)**: two Cloudflare tokens in Vault —
  `CLOUDFLARE_API_TOKEN` (account token: Pages, DNS) and `CLOUDFLARE_EMAIL_TOKEN`
  (user token: Email Routing Rules + Workers Scripts edit). `cloudflare-setup`
  (verify_jwt=false; super admin session or `Bearer <get_cron_secret()>`) tries the
  main token then the e-mail token for the Worker upload; neither token may call
  `email/routing/dns` (needs Zone Settings), so it creates the subdomain's 3 MX + SPF
  records through the DNS API, refusing anything but a strict subdomain of the apex.
  Verified with a real Resend mail to fintex@in.liafrik.com → conversation, message,
  activity and notification (test rows deleted).
- **No platform name in anything a client receives** (078): a workspace's own sending
  addresses live in `email_senders` (unique address across the platform, one default,
  written only by `telephony-connector` `sender_save` / `sender_delete`, owner/admin; the
  inbound domain is refused). `integration-action` `send_email` uses `params.sender_id`
  (or the default sender) as From AND reply-to; `SenderSelect` (src/components/EmailSenders.tsx)
  appears in the inbox composer and QuickEmailButton when there are 2+ addresses. The
  domain must be verified in the Resend account behind the workspace's key (a domain can
  only be verified in one Resend account: same `resend._domainkey` selector).
  Receiving: forward the address to `<slug>@in.liafrik.com` (technical, never in an
  outgoing e-mail), or route it straight to the Atlas Worker with Cloudflare Email Routing
  on the customer's zone and set `email_senders.inbound_routed = true` (platform only —
  `email-inbound` maps a non-inbound-domain recipient ONLY through that flag). The public
  review page shows only the workspace name/logo.
- **Status after every exchange + e-mail templates (079)**: the workspace status list (071,
  `workspace_settings.call_dispositions`) now covers calls, e-mails, WhatsApp, SMS, Telegram,
  meetings and notes; an entry may have `scope` 'call' | 'message' (`appliesTo`,
  `suggestDispositions` in src/lib/dispositionsData.ts mirror the SQL check).
  `log_interaction_outcome(p_disposition, p_kind, p_activity_id | p_contact_id/p_lead_id, …)`
  stores it on the activity and sets `contacts/leads.last_outcome(_at/_by)` through
  `set_record_outcome()` only (trigger `guard_last_outcome` ignores direct writes);
  `log_call_outcome()` now wraps it. `contacts_v` / `leads_v` expose the three columns
  (appended at the end). `OutcomeModal` (CallOutcome.tsx) opens after QuickEmail /
  QuickMessage / QuickCall, a timeline entry (or marking one done), an inbox send
  (`wa_send` / `wa_send_template` return `activity_id`) and click-to-call; with
  `workspace_settings.require_outcome` (default on, toggle in Workspace) it cannot be
  dismissed without a status. "Dernier statut" column on Contacts and Leads, badge on the
  record header. `email_templates` (RLS: members read, owner/admin/manager write) with
  `{{first_name}}`-style variables (`fillTemplate`, `TEMPLATE_VARIABLES` in
  src/components/EmailTemplates.tsx); managed on the channels page, picked in
  QuickEmailButton and the inbox e-mail composer.
- **Trading sync**: `sync_due` also retries API connections in `error` every 30 min
  (one broker timeout used to stop the sync for good); Fintex GETs retry once.
