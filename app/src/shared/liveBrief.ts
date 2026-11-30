export type BriefSettings = { name: string | null; zone: string | null }
/** heading: the Markdown headings above the passage, as a plain label (" › " between levels); never part of the quote */
export type BriefSource = { id: number; text: string; heading?: string }
export type BriefAnswer = { question: string; name: string; sources: BriefSource[]; entryId: number | null; canDraft: boolean }
export type BriefDraft = { text: string; citations: number[] }
export type SavedBriefAnswer = Pick<BriefAnswer, 'question' | 'name' | 'sources'> & { id: number; draft: BriefDraft | null }
export type BriefUpload = 'saved' | 'cancelled' | 'unsupported' | 'empty' | 'too-large' | 'failed'

export const MAX_BRIEF_QUESTION = 500

const HEADING_LINE = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u
/** A Markdown ATX heading line as its level and plain text ("## Pilot budget ##" → 2, "Pilot budget"), or undefined. */
export function headingLine(line: string): { level: number; text: string } | undefined {
  const match = HEADING_LINE.exec(line)
  return match ? { level: match[1].length, text: match[2].trim() } : undefined
}

/** The label and the quote of a source. Answers saved before headings became labels kept them as leading "#" lines. */
export function sourceParts(source: BriefSource): { heading: string; text: string } {
  const lines = source.text.split(/\r?\n/u)
  const legacy: string[] = []
  while (lines.length > 1 && headingLine(lines[0])) legacy.push(headingLine(lines.shift()!)!.text)
  return { heading: [source.heading, ...legacy].filter(Boolean).join(' › '), text: lines.join('\n').trim() }
}

/** Wait for punctuation in volatile speech before treating it as a question. */
export function spokenQuestion(text: string): string | undefined {
  const question = text.match(/[^.!?。！？]+[?？](?=\s|$)/gu)?.at(-1)?.trim()
  return question && question.length >= 8 ? question.slice(0, MAX_BRIEF_QUESTION) : undefined
}

export function validMeetingZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100 || !/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}
