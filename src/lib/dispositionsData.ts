/** Call results (dispositions). Same default list as SQL `default_call_dispositions()` (migration 071). No imports: also used by the demo client. */
export type DispositionKind = 'positive' | 'neutral' | 'negative';
export interface Disposition { key: string; fr: string; en: string; kind: DispositionKind; callback?: boolean; dnc?: boolean }

export const DEFAULT_DISPOSITIONS: Disposition[] = [
  { key: 'interested', fr: 'Intéressé', en: 'Interested', kind: 'positive' },
  { key: 'deposit_promised', fr: 'Dépôt promis', en: 'Deposit promised', kind: 'positive', callback: true },
  { key: 'callback', fr: 'À rappeler', en: 'Call back', kind: 'neutral', callback: true },
  { key: 'no_answer', fr: 'Pas de réponse', en: 'No answer', kind: 'neutral' },
  { key: 'voicemail', fr: 'Messagerie', en: 'Voicemail', kind: 'neutral' },
  { key: 'busy', fr: 'Occupé', en: 'Busy', kind: 'neutral' },
  { key: 'not_interested', fr: 'Pas intéressé', en: 'Not interested', kind: 'negative' },
  { key: 'wrong_number', fr: 'Mauvais numéro', en: 'Wrong number', kind: 'negative' },
  { key: 'do_not_call', fr: 'Ne plus appeler', en: 'Do not call', kind: 'negative', dnc: true },
];
