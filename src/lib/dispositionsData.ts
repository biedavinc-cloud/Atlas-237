/** Statuses after an interaction. Same default list as SQL `default_call_dispositions()` (migrations 071, 079). No imports: also used by the demo client. */
export type DispositionKind = 'positive' | 'neutral' | 'negative';
/** 'call' = calls only, 'message' = written messages only, none = any interaction. */
export type DispositionScope = 'call' | 'message';
export interface Disposition { key: string; fr: string; en: string; kind: DispositionKind; scope?: DispositionScope; callback?: boolean; dnc?: boolean }
export type InteractionKind = 'call' | 'email' | 'whatsapp' | 'sms' | 'telegram' | 'meeting' | 'note';

export const DEFAULT_DISPOSITIONS: Disposition[] = [
  { key: 'interested', fr: 'Intéressé', en: 'Interested', kind: 'positive' },
  { key: 'deposit_promised', fr: 'Dépôt promis', en: 'Deposit promised', kind: 'positive', callback: true },
  { key: 'meeting_booked', fr: 'Rendez-vous fixé', en: 'Meeting booked', kind: 'positive', callback: true },
  { key: 'callback', fr: 'À rappeler', en: 'Call back', kind: 'neutral', callback: true },
  { key: 'awaiting_reply', fr: 'En attente de réponse', en: 'Awaiting reply', kind: 'neutral', scope: 'message' },
  { key: 'no_answer', fr: 'Pas de réponse', en: 'No answer', kind: 'neutral', scope: 'call' },
  { key: 'voicemail', fr: 'Messagerie', en: 'Voicemail', kind: 'neutral', scope: 'call' },
  { key: 'busy', fr: 'Occupé', en: 'Busy', kind: 'neutral', scope: 'call' },
  { key: 'not_interested', fr: 'Pas intéressé', en: 'Not interested', kind: 'negative' },
  { key: 'wrong_number', fr: 'Mauvais numéro', en: 'Wrong number', kind: 'negative', scope: 'call' },
  { key: 'do_not_call', fr: 'Ne plus contacter', en: 'Do not contact', kind: 'negative', dnc: true },
];

const MESSAGE_KINDS: InteractionKind[] = ['email', 'whatsapp', 'sms', 'telegram'];

/** Whether a status can be chosen for this kind of interaction (mirrors log_interaction_outcome). */
export function appliesTo(d: Disposition, kind: InteractionKind): boolean {
  if (d.scope === 'call') return kind === 'call';
  if (d.scope === 'message') return MESSAGE_KINDS.includes(kind);
  return true;
}

/**
 * Statuses offered for an interaction, in the workspace's own order, split into suggestions (the
 * ones made for this kind of interaction, plus the record's current status) and the other choices.
 */
export function suggestDispositions(list: Disposition[], kind: InteractionKind, previous?: string | null): { suggested: Disposition[]; others: Disposition[] } {
  const ok = list.filter((d) => appliesTo(d, kind));
  const isSuggested = (d: Disposition) => Boolean(d.scope) || d.key === previous || (kind !== 'call' && d.callback === true);
  return { suggested: ok.filter(isSuggested), others: ok.filter((d) => !isSuggested(d)) };
}
