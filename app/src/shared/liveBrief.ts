export type BriefSettings = { name: string | null; zone: string | null }
export type BriefSource = { id: number; text: string }
export type BriefAnswer = { question: string; name: string; sources: BriefSource[]; entryId: number | null; canDraft: boolean }
export type BriefDraft = { text: string; citations: number[] }
export type SavedBriefAnswer = Pick<BriefAnswer, 'question' | 'name' | 'sources'> & { id: number; draft: BriefDraft | null }
export type BriefUpload = 'saved' | 'cancelled' | 'unsupported' | 'empty' | 'too-large' | 'failed'

export const MAX_BRIEF_QUESTION = 500

/** Wait for punctuation in volatile speech before treating it as a question. */
export function spokenQuestion(text: string): string | undefined {
  const question = text.match(/[^.!?。！？]+[?？](?=\s|$)/gu)?.at(-1)?.trim()
  return question && question.length >= 8 ? question.slice(0, MAX_BRIEF_QUESTION) : undefined
}

export function validMeetingZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100 || !/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}
