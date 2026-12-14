import { useAuth } from '@/context/AuthContext';

/**
 * Brokerage suite (migration 060): catalogs and labels shared by the pages.
 * What each platform can do comes from the trading-connector function
 * (`capabilities`), never from this file: here are only names, docs links
 * and the fields each connection needs.
 */

export type L = { fr: string; en: string };
export const tr = (l: L, fr: boolean) => (fr ? l.fr : l.en);

export function useIsBrokerage() {
  const { organization } = useAuth();
  return organization?.business_type === 'brokerage';
}

export interface FieldDef { key: string; label: L; secret?: boolean; placeholder?: string; help?: L }

export interface PlatformDef {
  id: 'fintex' | 'mt4' | 'mt5' | 'ctrader' | 'dxtrade' | 'matchtrader' | 'tradingview' | 'custom';
  name: string;
  vendor: string;
  docs: string;
  how: L;
  baseUrl?: { label: L; placeholder: string };
  fields: FieldDef[];
}

export const PLATFORMS: PlatformDef[] = [
  {
    id: 'fintex', name: 'Fintex Capital', vendor: 'Liafrik', docs: 'https://fintexcapital.vip/admin/crm',
    how: { fr: 'Connexion dans les deux sens. Fintex pousse chaque événement signé (clients, KYC, dépôts, retraits, trades, présence, messages) ; Atlas lit clients, comptes, positions, paiements et agit (notes, tâches, messages, appels, ouverture de compte) par l’API REST Fintex.', en: 'Two-way connection. Fintex pushes every signed event (clients, KYC, deposits, withdrawals, trades, presence, messages); Atlas reads clients, accounts, positions, payments and acts (notes, tasks, messages, calls, account opening) through the Fintex REST API.' },
    baseUrl: { label: { fr: 'Adresse de la plateforme Fintex', en: 'Fintex platform address' }, placeholder: 'https://fintexcapital.vip' },
    fields: [
      { key: 'api_key', label: { fr: 'Clé API Fintex (fxc_…)', en: 'Fintex API key (fxc_…)' }, secret: true, help: { fr: 'Fintex > CRM connectors > Create key. Rôle Manager conseillé (lecture des dépôts/retraits).', en: 'Fintex > CRM connectors > Create key. Manager role recommended (reads deposits/withdrawals).' } },
      { key: 'signing_secret', label: { fr: 'Secret de signature webhook (whsec_…)', en: 'Webhook signing secret (whsec_…)' }, secret: true, help: { fr: 'Fintex > CRM connectors > « Signing secret ». Plusieurs connexions Fintex ? Collez leurs secrets séparés par un espace. Le nouveau remplace l’ancien.', en: 'Fintex > CRM connectors > “Signing secret”. Several Fintex connections? Paste their secrets separated by a space. The new value replaces the old one.' } },
    ],
  },
  {
    id: 'mt5', name: 'MetaTrader 5', vendor: 'MetaQuotes', docs: 'https://support.metaquotes.net/en/docs/mt5/api/webapi',
    how: { fr: 'MT5 Web API (accès manager). Session authentifiée par défi, sur une connexion persistante. Comptes, soldes, dépôts/retraits (opérations de solde), positions, ouverture de compte.', en: 'MT5 Web API (manager access). Challenge-authenticated session over a persistent connection. Accounts, balances, deposits/withdrawals (balance deals), positions, account opening.' },
    baseUrl: { label: { fr: 'Adresse du serveur Web API', en: 'Web API server address' }, placeholder: 'https://mt5.votre-courtier.com:443' },
    fields: [
      { key: 'manager_login', label: { fr: 'Login manager', en: 'Manager login' }, secret: true },
      { key: 'manager_password', label: { fr: 'Mot de passe manager', en: 'Manager password' }, secret: true },
      { key: 'group_mask', label: { fr: 'Groupes à synchroniser', en: 'Groups to sync' }, placeholder: 'real\\*', help: { fr: 'Masque MT5, * pour tout.', en: 'MT5 mask, * for all.' } },
      { key: 'default_group', label: { fr: 'Groupe des nouveaux comptes', en: 'Group for new accounts' }, placeholder: 'real\\standard' },
      { key: 'default_leverage', label: { fr: 'Effet de levier par défaut', en: 'Default leverage' }, placeholder: '100' },
    ],
  },
  {
    id: 'matchtrader', name: 'Match-Trader', vendor: 'Match-Trade Technologies', docs: 'https://app.theneo.io/match-trade/broker-api',
    how: { fr: 'Broker API REST avec la clé fournie par Match-Trade. Offres, comptes, solde/équité/marge, ledgers (dépôts, retraits, crédits), positions ouvertes et clôturées, ouverture de compte sur une offre.', en: 'REST Broker API with the key issued by Match-Trade. Offers, accounts, balance/equity/margin, ledgers (deposits, withdrawals, credits), open and closed positions, account opening on an offer.' },
    baseUrl: { label: { fr: 'Adresse de la Broker API', en: 'Broker API address' }, placeholder: 'https://broker-api-demo.match-trader.com' },
    fields: [{ key: 'api_key', label: { fr: 'Clé Broker API', en: 'Broker API key' }, secret: true }],
  },
  {
    id: 'ctrader', name: 'cTrader', vendor: 'Spotware', docs: 'https://docs.spotware.com/webservices-api',
    how: { fr: 'cTrader WebServices API (REST). Hôte et port fournis par Spotware. Comptes, soldes, positions ouvertes et clôturées, ouverture de compte. Les dépôts arrivent par le flux d’événements.', en: 'cTrader WebServices API (REST). Host and port supplied by Spotware. Accounts, balances, open and closed positions, account opening. Deposits come through the event feed.' },
    baseUrl: { label: { fr: 'Adresse WebServices', en: 'WebServices address' }, placeholder: 'https://HOST:PORT/v2' },
    fields: [
      { key: 'manager_login', label: { fr: 'Login manager', en: 'Manager login' }, secret: true },
      { key: 'manager_password', label: { fr: 'Mot de passe manager', en: 'Manager password' }, secret: true },
      { key: 'broker_name', label: { fr: 'Nom du courtier (brokerName)', en: 'Broker name (brokerName)' } },
      { key: 'default_group', label: { fr: 'Groupe des nouveaux comptes', en: 'Group for new accounts' } },
      { key: 'default_currency', label: { fr: 'Devise des nouveaux comptes', en: 'Currency for new accounts' }, placeholder: 'USD' },
      { key: 'default_leverage', label: { fr: 'Effet de levier par défaut', en: 'Default leverage' }, placeholder: '100' },
    ],
  },
  { id: 'mt4', name: 'MetaTrader 4', vendor: 'MetaQuotes', docs: 'https://www.metatrader4.com/', how: { fr: 'Le Manager API MT4 est une DLL Windows, sans API web : un pont (bridge) installé chez vous envoie les événements signés à Atlas.', en: 'The MT4 Manager API is a Windows DLL with no web API: a bridge on your side sends signed events to Atlas.' }, fields: [] },
  { id: 'dxtrade', name: 'DXtrade', vendor: 'Devexperts', docs: 'https://devexperts.com/dxtrade/', how: { fr: 'L’API d’administration est fournie au courtier sous contrat par Devexperts. En attendant sa spécification, votre back-office envoie les événements signés à Atlas.', en: 'The admin API is supplied to the broker under contract by Devexperts. Until its specification is available, your back office sends signed events to Atlas.' }, fields: [] },
  { id: 'tradingview', name: 'TradingView', vendor: 'TradingView', docs: 'https://www.tradingview.com/broker-api-docs/', how: { fr: 'TradingView n’est pas une source de comptes : c’est vous qui implémentez son API courtier. Atlas reçoit les événements de votre back-office.', en: 'TradingView is not an account source: you implement its broker API. Atlas receives the events from your back office.' }, fields: [] },
  { id: 'custom', name: 'Plateforme maison / Custom', vendor: '—', docs: '', how: { fr: 'Toute plateforme : envoyez vos événements signés (format ci-dessous).', en: 'Any platform: send your signed events (format below).' }, fields: [] },
];
export const platformName = (id: string) => PLATFORMS.find((p) => p.id === id)?.name || id.toUpperCase();

export interface ProviderDef { id: string; name: string; kind: 'dialer' | 'sip'; docs?: string; note: L; fields: FieldDef[] }

const F = {
  apiUser: { key: 'api_user', label: { fr: 'Utilisateur API', en: 'API user' }, secret: true },
  apiPass: { key: 'api_pass', label: { fr: 'Mot de passe API', en: 'API password' }, secret: true },
  server: { key: 'server_url', label: { fr: 'Adresse du serveur', en: 'Server address' }, placeholder: 'https://dialer.votre-domaine.com' },
  apiKey: { key: 'api_key', label: { fr: 'Clé API', en: 'API key' }, secret: true },
  clientId: { key: 'client_id', label: { fr: 'Client ID', en: 'Client ID' }, secret: true },
  clientSecret: { key: 'client_secret', label: { fr: 'Client secret', en: 'Client secret' }, secret: true },
  callerId: { key: 'caller_id', label: { fr: 'Numéro présenté', en: 'Caller ID' }, placeholder: '+33…' },
  sipHost: { key: 'sip_host', label: { fr: 'Hôte SIP', en: 'SIP host' }, placeholder: 'sip.operateur.com' },
  sipPort: { key: 'sip_port', label: { fr: 'Port SIP', en: 'SIP port' }, placeholder: '5060' },
  transport: { key: 'transport', label: { fr: 'Transport', en: 'Transport' }, placeholder: 'UDP / TCP / TLS' },
  sipUser: { key: 'sip_username', label: { fr: 'Utilisateur SIP', en: 'SIP username' }, secret: true },
  sipPass: { key: 'sip_password', label: { fr: 'Mot de passe SIP', en: 'SIP password' }, secret: true },
  prefix: { key: 'tech_prefix', label: { fr: 'Préfixe technique', en: 'Tech prefix' } },
} satisfies Record<string, FieldDef>;

const ENTERPRISE: L = { fr: 'Accès API entreprise requis (application OAuth ou contrat) : les identifiants sont gardés chiffrés pour ce moment.', en: 'Enterprise API access required (OAuth app or contract): credentials are kept encrypted until then.' };
const NO_PUBLIC_API: L = { fr: 'Pas d’API publique documentée : intégration à développer avec l’éditeur.', en: 'No documented public API: integration to be built with the vendor.' };
const TESTED: L = { fr: 'Test réel : un appel authentifié à l’API de l’éditeur doit répondre 200.', en: 'Real test: an authenticated call to the vendor API must answer 200.' };
const TRUNK: L = { fr: 'Trunk SIP : paramètres gardés chiffrés pour votre dialer/PBX. L’enregistrement SIP se vérifie depuis le PBX (une fonction web ne parle pas SIP).', en: 'SIP trunk: parameters kept encrypted for your dialer/PBX. SIP registration is checked from the PBX (a web function cannot speak SIP).' };
const trunk = (id: string, name: string, docs?: string): ProviderDef => ({ id, name, kind: 'sip', docs, note: TRUNK, fields: [F.sipHost, F.sipPort, F.transport, F.sipUser, F.sipPass, F.callerId, F.prefix] });

const PHONE_CODE: FieldDef = { key: 'phone_code', label: { fr: 'Indicatif par défaut', en: 'Default country code' }, placeholder: '1', help: { fr: 'Utilisé par external_dial pour l’appel en un clic.', en: 'Used by external_dial for click-to-call.' } };

export const DIALERS: ProviderDef[] = [
  { id: 'threecx', name: '3CX', kind: 'dialer', docs: 'https://www.3cx.com/docs/call-control-api/', note: { fr: 'API Call Control (V20) : test réel du jeton, appel en un clic depuis le poste de l’agent. Licence 8SC+ Enterprise requise par 3CX.', en: 'Call Control API (V20): real token test, click-to-call from the agent’s extension. 3CX requires an 8SC+ Enterprise licence.' }, fields: [{ key: 'pbx_url', label: { fr: 'Adresse du PBX', en: 'PBX address' }, placeholder: 'https://votre-pbx.3cx.fr' }, { key: 'client_id', label: { fr: 'Client ID (application API)', en: 'Client ID (API application)' }, secret: true, help: { fr: '3CX > Intégrations > API > Ajouter, cochez « Call Control API ».', en: '3CX > Integrations > API > Add, tick “Call Control API”.' } }, { key: 'client_secret', label: { fr: 'Clé secrète', en: 'Secret key' }, secret: true }] },
  { id: 'voiso', name: 'Voiso', kind: 'dialer', docs: 'https://developers.voiso.com/rest/api-endpoints/click-2-call/startcall', note: { fr: 'Appel en un clic par l’API click2call (clé du centre de contact) : l’appel part dans le panneau agent Voiso. Voiso n’offre pas de test sans appeler : la clé est vérifiée au premier appel.', en: 'Click-to-call through the click2call API (contact center key): the call starts in the Voiso agent panel. Voiso has no test without calling: the key is checked on the first call.' }, fields: [{ key: 'cluster', label: { fr: 'Cluster', en: 'Cluster' }, placeholder: 'cluster1' }, { key: 'api_key', label: { fr: 'Clé API du centre de contact', en: 'Contact center API key' }, secret: true }] },
  { id: 'squaretalk', name: 'Squaretalk', kind: 'dialer', docs: 'https://support.squaretalk.com/portal/en/kb/articles/squaretalk-api', note: { fr: 'Collez l’URL de click-to-call Axiom fournie dans votre portail Squaretalk, avec {extension} et {number} (et {token} si besoin). Vérifiée au premier appel.', en: 'Paste the Axiom click-to-call URL from your Squaretalk portal, with {extension} and {number} (and {token} if needed). Checked on the first call.' }, fields: [{ key: 'c2c_url', label: { fr: 'URL de click-to-call', en: 'Click-to-call URL' }, placeholder: 'https://…?ext={extension}&dest={number}' }, { key: 'c2c_method', label: { fr: 'Méthode (GET ou POST)', en: 'Method (GET or POST)' }, placeholder: 'GET' }, { key: 'api_token', label: { fr: 'Jeton API utilisateur', en: 'User API token' }, secret: true }] },
  { id: 'vicidial', name: 'VICIdial', kind: 'dialer', docs: 'https://vicidial.org/docs/NON-AGENT_API.txt', note: { fr: 'Test réel par l’API non-agent (function=version) ; appel en un clic par l’API agent (external_dial).', en: 'Real test through the non-agent API (function=version); click-to-call through the agent API (external_dial).' }, fields: [F.server, F.apiUser, F.apiPass, PHONE_CODE] },
  { id: 'convoso', name: 'Convoso', kind: 'dialer', note: ENTERPRISE, fields: [{ key: 'auth_token', label: { fr: 'Jeton API', en: 'API token' }, secret: true }] },
  { id: 'five9', name: 'Five9', kind: 'dialer', note: ENTERPRISE, fields: [{ key: 'domain', label: { fr: 'Domaine', en: 'Domain' } }, { key: 'username', label: { fr: 'Utilisateur', en: 'Username' }, secret: true }, { key: 'password', label: { fr: 'Mot de passe', en: 'Password' }, secret: true }] },
  { id: 'genesys', name: 'Genesys Cloud CX', kind: 'dialer', note: ENTERPRISE, fields: [{ key: 'region', label: { fr: 'Région', en: 'Region' }, placeholder: 'mypurecloud.de' }, F.clientId, F.clientSecret] },
  { id: 'nice_cxone', name: 'NICE CXone', kind: 'dialer', note: ENTERPRISE, fields: [F.clientId, F.clientSecret, { key: 'access_key_id', label: { fr: 'Access key ID', en: 'Access key ID' }, secret: true }, { key: 'access_key_secret', label: { fr: 'Access key secret', en: 'Access key secret' }, secret: true }] },
  { id: 'talkdesk', name: 'Talkdesk', kind: 'dialer', note: ENTERPRISE, fields: [{ key: 'account_name', label: { fr: 'Compte', en: 'Account' } }, F.clientId, F.clientSecret] },
  { id: 'ringcx', name: 'RingCentral RingCX', kind: 'dialer', note: ENTERPRISE, fields: [F.clientId, F.clientSecret, { key: 'jwt', label: { fr: 'JWT', en: 'JWT' }, secret: true }] },
  { id: 'cloudtalk', name: 'CloudTalk', kind: 'dialer', docs: 'https://developers.cloudtalk.io/', note: TESTED, fields: [{ key: 'api_key_id', label: { fr: 'API key ID', en: 'API key ID' }, secret: true }, { key: 'api_key_secret', label: { fr: 'API key secret', en: 'API key secret' }, secret: true }] },
  { id: 'justcall', name: 'JustCall', kind: 'dialer', docs: 'https://developer.justcall.io/', note: TESTED, fields: [F.apiKey, { key: 'api_secret', label: { fr: 'API secret', en: 'API secret' }, secret: true }] },
  { id: 'aircall', name: 'Aircall', kind: 'dialer', docs: 'https://developer.aircall.io/', note: TESTED, fields: [{ key: 'api_id', label: { fr: 'API ID', en: 'API ID' }, secret: true }, { key: 'api_token', label: { fr: 'API token', en: 'API token' }, secret: true }] },
  { id: 'dialpad', name: 'Dialpad', kind: 'dialer', docs: 'https://developers.dialpad.com/', note: TESTED, fields: [F.apiKey] },
  { id: 'kixie', name: 'Kixie', kind: 'dialer', note: NO_PUBLIC_API, fields: [{ key: 'business_id', label: { fr: 'Business ID', en: 'Business ID' } }, F.apiKey] },
  { id: 'phoneburner', name: 'PhoneBurner', kind: 'dialer', note: ENTERPRISE, fields: [F.clientId, F.clientSecret] },
  { id: 'alvaria', name: 'Alvaria', kind: 'dialer', note: ENTERPRISE, fields: [{ key: 'tenant', label: { fr: 'Tenant', en: 'Tenant' } }, F.clientId, F.clientSecret] },
  { id: 'vocalcom', name: 'Vocalcom', kind: 'dialer', note: ENTERPRISE, fields: [F.server, { key: 'username', label: { fr: 'Utilisateur', en: 'Username' }, secret: true }, { key: 'password', label: { fr: 'Mot de passe', en: 'Password' }, secret: true }] },
  { id: 'eightxeight', name: '8x8', kind: 'dialer', note: ENTERPRISE, fields: [F.apiKey] },
  { id: 'ictbroadcast', name: 'ICTBroadcast', kind: 'dialer', note: NO_PUBLIC_API, fields: [F.server, F.apiUser, F.apiPass] },
  { id: 'osdial', name: 'OSDial', kind: 'dialer', note: NO_PUBLIC_API, fields: [F.server, F.apiUser, F.apiPass] },
  { id: 'goautodial', name: 'GoAutoDial', kind: 'dialer', note: { fr: 'Basé sur VICIdial : test réel par l’API non-agent, appel en un clic (external_dial).', en: 'VICIdial-based: real test through the non-agent API, click-to-call (external_dial).' }, fields: [F.server, F.apiUser, F.apiPass, PHONE_CODE] },
  { id: 'aavaz', name: 'Aavaz', kind: 'dialer', note: NO_PUBLIC_API, fields: [F.apiKey] },
];

export const SIP_PROVIDERS: ProviderDef[] = [
  { id: 'telnyx', name: 'Telnyx', kind: 'sip', docs: 'https://developers.telnyx.com/', note: TESTED, fields: [F.apiKey, { key: 'connection_id', label: { fr: 'ID de connexion SIP', en: 'SIP connection ID' } }, F.callerId] },
  { id: 'plivo', name: 'Plivo', kind: 'sip', docs: 'https://www.plivo.com/docs/', note: TESTED, fields: [{ key: 'auth_id', label: { fr: 'Auth ID', en: 'Auth ID' }, secret: true }, { key: 'auth_token', label: { fr: 'Auth token', en: 'Auth token' }, secret: true }, F.callerId] },
  trunk('idt_express', 'IDT Express'),
  { id: 'didww', name: 'DIDWW', kind: 'sip', docs: 'https://doc.didww.com/api3/', note: TESTED, fields: [F.apiKey, F.sipHost, F.callerId] },
  trunk('didlogic', 'DID Logic'),
  { id: 'twilio', name: 'Twilio', kind: 'sip', docs: 'https://www.twilio.com/docs/voice', note: TESTED, fields: [{ key: 'account_sid', label: { fr: 'Account SID', en: 'Account SID' }, secret: true }, { key: 'auth_token', label: { fr: 'Auth token', en: 'Auth token' }, secret: true }, { key: 'sip_domain', label: { fr: 'Domaine SIP', en: 'SIP domain' } }, F.callerId] },
  { id: 'bandwidth', name: 'Bandwidth', kind: 'sip', docs: 'https://dev.bandwidth.com/', note: TESTED, fields: [{ key: 'account_id', label: { fr: 'Account ID', en: 'Account ID' } }, { key: 'username', label: { fr: 'Utilisateur API', en: 'API user' }, secret: true }, { key: 'password', label: { fr: 'Mot de passe API', en: 'API password' }, secret: true }, F.callerId] },
  { id: 'sinch', name: 'Sinch', kind: 'sip', note: TRUNK, fields: [{ key: 'project_id', label: { fr: 'Project ID', en: 'Project ID' } }, { key: 'key_id', label: { fr: 'Key ID', en: 'Key ID' }, secret: true }, { key: 'key_secret', label: { fr: 'Key secret', en: 'Key secret' }, secret: true }, F.sipHost, F.callerId] },
  trunk('bics', 'BICS'), trunk('ibasis', 'iBASIS'), trunk('tata', 'Tata Communications'), trunk('orange_wholesale', 'Orange Wholesale'),
  trunk('avoxi', 'AVOXI'), trunk('mycountrymobile', 'My Country Mobile'), trunk('commio', 'Commio'), trunk('voip_innovations', 'VoIP Innovations'),
  trunk('ajoxi', 'Ajoxi'), trunk('commpeak', 'CommPeak'), trunk('acepeak', 'Ace Peak'), trunk('colt', 'Colt'),
];

export const CONN_STATUS: Record<string, { fr: string; en: string; variant: 'success' | 'warning' | 'error' | 'neutral' | 'primary' }> = {
  connected: { fr: 'Connecté', en: 'Connected', variant: 'success' },
  configured: { fr: 'Configuré (non vérifiable par API)', en: 'Configured (not API-verifiable)', variant: 'primary' },
  not_connected: { fr: 'Non connecté', en: 'Not connected', variant: 'neutral' },
  configuration_required: { fr: 'Configuration requise', en: 'Configuration required', variant: 'warning' },
  api_access_required: { fr: 'Accès API requis', en: 'API access required', variant: 'warning' },
  development_required: { fr: 'Développement requis', en: 'Development required', variant: 'neutral' },
  error: { fr: 'Erreur de connexion', en: 'Connection error', variant: 'error' },
  disabled: { fr: 'Désactivé', en: 'Disabled', variant: 'neutral' },
  available: { fr: 'Disponible', en: 'Available', variant: 'neutral' },
};

export const LIFECYCLE: Record<string, L> = {
  lead: { fr: 'Lead', en: 'Lead' }, registered: { fr: 'Inscrit', en: 'Registered' }, ftd: { fr: 'FTD', en: 'FTD' },
  active: { fr: 'Actif', en: 'Active' }, inactive: { fr: 'Inactif', en: 'Inactive' }, dormant: { fr: 'Dormant', en: 'Dormant' }, closed: { fr: 'Clôturé', en: 'Closed' },
};
export const KYC: Record<string, L> = {
  not_started: { fr: 'Non commencé', en: 'Not started' }, pending: { fr: 'En attente', en: 'Pending' }, approved: { fr: 'Validé', en: 'Approved' },
  rejected: { fr: 'Refusé', en: 'Rejected' }, expired: { fr: 'Expiré', en: 'Expired' },
};
export const TX_STATUS: Record<string, L & { variant: 'success' | 'warning' | 'error' | 'neutral' | 'primary' }> = {
  pending: { fr: 'En attente', en: 'Pending', variant: 'warning' }, processing: { fr: 'En traitement', en: 'Processing', variant: 'primary' },
  approved: { fr: 'Approuvé', en: 'Approved', variant: 'success' }, completed: { fr: 'Exécuté', en: 'Completed', variant: 'success' },
  rejected: { fr: 'Refusé', en: 'Rejected', variant: 'error' }, cancelled: { fr: 'Annulé', en: 'Cancelled', variant: 'neutral' },
};
export const TX_KIND: Record<string, L> = {
  deposit: { fr: 'Dépôt', en: 'Deposit' }, withdrawal: { fr: 'Retrait', en: 'Withdrawal' }, credit: { fr: 'Crédit', en: 'Credit' },
  bonus: { fr: 'Bonus', en: 'Bonus' }, adjustment: { fr: 'Ajustement', en: 'Adjustment' }, transfer: { fr: 'Transfert', en: 'Transfer' },
};
export const AGENT_STATUS: Record<string, L & { dot: string }> = {
  available: { fr: 'Disponible', en: 'Available', dot: 'bg-success-500' }, on_call: { fr: 'En appel', en: 'On a call', dot: 'bg-primary-500' },
  wrap_up: { fr: 'Post-appel', en: 'Wrap-up', dot: 'bg-warning-500' }, break: { fr: 'En pause', en: 'On break', dot: 'bg-ink-400' },
  offline: { fr: 'Hors ligne', en: 'Offline', dot: 'bg-ink-200' },
};

/** Money with the currency the platform reported; '—' when unknown (never 0 by default). */
export function money(v: number | null | undefined, currency?: string | null, lang = 'fr') {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  try {
    if (currency && /^[A-Z]{3}$/.test(currency)) return new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
  } catch { /* unknown currency code */ }
  return `${new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 2 }).format(n)}${currency ? ` ${currency}` : ''}`;
}

export function ago(iso: string | null | undefined, fr: boolean) {
  if (!iso) return fr ? 'jamais' : 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return fr ? 'à l’instant' : 'just now';
  const m = Math.round(s / 60); if (m < 60) return fr ? `il y a ${m} min` : `${m} min ago`;
  const h = Math.round(m / 60); if (h < 48) return fr ? `il y a ${h} h` : `${h} h ago`;
  const d = Math.round(h / 24); return fr ? `il y a ${d} j` : `${d} d ago`;
}

export function downloadCsv(name: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(['﻿' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
