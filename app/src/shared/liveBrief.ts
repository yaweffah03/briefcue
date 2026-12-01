export type BriefSettings = { docs: BriefDocument[]; zone: string | null; folder: string | null }
/**
 * heading: the headings above the passage, as a plain label (" › " between levels); never part of the quote.
 * doc: the document it is from, when the meeting has documents (answers saved before have the brief's name instead).
 */
export type BriefSource = {
  id: number
  text: string
  heading?: string
  doc?: string
  /** where it is from: a document (the default), earlier in this meeting, or a past meeting */
  kind?: 'doc' | 'transcript' | 'meeting'
  /** a past meeting's title and when it was */
  title?: string
  startedAt?: number
  /** where in the meeting it was said, from its start */
  atMs?: number
}
/** what the copilot answers from besides the meeting's documents */
export type CopilotSources = { transcript: boolean; meetings: boolean }
/** a document attached to a meeting; fromFolder: kept in step with the meeting's folder */
export type BriefDocument = { id: number; name: string; fromFolder?: boolean }
/**
 * Before a meeting: who is coming (and when each was last met), the meeting before it (same series, else the same
 * people) with its next steps, and where its documents came from.
 */
export type MeetingPrep = {
  people: Array<{ name: string; email: string | null; lastMet: number | null }>
  last: { meetingId: string; title: string; startedAt: number; how: 'series' | 'people'; nextSteps: string[] } | null
  carriedFrom: { meetingId: string; title: string; startedAt: number } | null
  folder: string | null
}
export type BriefAnswer = { question: string; name: string; sources: BriefSource[]; entryId: number | null; canDraft: boolean }
export type BriefDraft = { text: string; citations: number[] }
export type SavedBriefAnswer = Pick<BriefAnswer, 'question' | 'name' | 'sources'> & { id: number; draft: BriefDraft | null }
/** adding documents: which were added, and why any were not */
export type BriefUploadResult = { status: 'done' | 'cancelled' | 'failed'; saved: string[]; failed: Array<{ name: string; error: BriefUpload }> }
export type BriefUpload = 'saved' | 'cancelled' | 'unsupported' | 'empty' | 'too-large' | 'failed' | 'protected' | 'no-text' | 'too-many'

/**
 * The copilot's latest answer in a meeting, as the main window and the floating widget show it. writing: the draft as
 * the model writes it (not yet checked for citations); draft: the checked answer, once done.
 */
export type CopilotAnswer = Pick<BriefAnswer, 'question' | 'name' | 'sources' | 'entryId'> & {
  seq: number
  status: 'drafting' | 'done'
  writing: string
  draft: BriefDraft | null
}
/** detected: the latest question heard, answered or not (auto off) */
export type CopilotState = { meetingId: string; auto: boolean; detected: string; answer: CopilotAnswer | null; sources: CopilotSources }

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

const SENTENCE = /[^.!?。！？]+[.!?。！？]*/gu
// English and French: a question word, an auxiliary before who it asks about, or a request for information
const ASKS = new RegExp('^(?:' + [
  "what(?:'s|s)?", 'when', 'where', 'who(?:se|m)?', 'why', 'how', 'which',
  "(?:is|are|was|were|do|does|did|can|could|would|will|should|shall|may|have|has|isn't|aren't|don't|doesn't|didn't|won't|can't)\\s+(?:you|we|they|i|it|he|she|there|this|that|these|those|the|our|your|my|a|an|any|anyone|someone|everyone)",
  'tell\\s+(?:me|us)', '(?:walk|talk|take)\\s+(?:me|us)\\s+through', 'explain', 'remind\\s+(?:me|us)', 'give\\s+(?:me|us)', 'any\\s+(?:update|news|idea)',
  "qu['’]est-ce", 'que\\s+(?:faut|sont|font|pensez|veut)', 'quel(?:le)?s?', 'comment', 'combien', 'pourquoi', 'quand', 'où', 'qui',
  'est-ce\\s+que', '(?:pouvez|pourriez|avez|êtes|savez|voulez)-vous', '(?:peux|as|es|sais|veux)-tu', 'y\\s+a-t-il', 'parlez-moi', 'dites-moi', 'expliquez',
].join('|') + ')(?=[\\s,]|$)', 'iu')
// "What I mean is…", "How we did it was…": a question word opening a statement
// …and "Do it now", "Do this first": an order
const STATEMENT = /^(?:(?:what|how|why|when|where)\s+(?:i|we)\s+(?:mean|meant|think|thought|said|say|want|did|do)\b|do\s+(?:it|this|that)(?:\s+(?:now|first|again|later|today|please))*[.!]?$)/iu

/** a sentence ending on one of these was cut off mid-phrase ("And what about the"): its end is still coming */
const UNFINISHED = /\b(?:the|a|an|of|to|for|and|or|with|about|in|on|at|from|our|your|my|is|are|de|la|le|les|du|des|et|ou|pour|à|avec|sur|un|une)$/iu
/** "And", "So", "Okay, so": how spoken questions often start */
const FILLER = /^(?:(?:and|so|but|ok|okay|well|also|alright|right|now|then|et|alors|mais|donc|bon|d'accord)[\s,]+)+/iu

/**
 * The question in a finished line of speech, even without a question mark (speech-to-text often leaves it out): the
 * last sentence that ends in one, or opens like a question or a request for information.
 */
export function detectQuestion(text: string): string | undefined {
  const sentences = (text.match(SENTENCE) ?? []).map(s => s.trim()).filter(Boolean)
  for (const sentence of sentences.reverse()) {
    const words = sentence.replace(/[.!?。！？]+$/u, '').split(/\s+/u)
    if (sentence.length < 8 || words.length < 3 || UNFINISHED.test(sentence)) continue
    const opening = sentence.replace(FILLER, '')
    if (/[?？]$/u.test(sentence) || (ASKS.test(opening) && !STATEMENT.test(opening))) return sentence.slice(0, MAX_BRIEF_QUESTION)
  }
  return undefined
}

// "last time", "what did we decide", "la dernière fois": a question about what was said before
const LOOKS_BACK = new RegExp('(?<![\\p{L}\\p{N}])(?:' + [
  'last\\s+(?:time|week|month|meeting|call|quarter)', 'earlier', 'before', 'previous(?:ly)?', 'again', 'remind\\s+(?:me|us)', 'recap',
  '(?:did|have|had)\\s+we', 'we\\s+(?:agreed|decided|said|discussed|talked|mentioned|promised)', '(?:you|they|he|she)\\s+(?:said|mentioned|promised)',
  'la\\s+dernière\\s+fois', 'tout\\s+à\\s+l[\'’]heure', 'avant', 'précédent(?:e)?', 'semaine\\s+dernière', 'on\\s+(?:avait|a)\\s+(?:dit|décidé|convenu)',
  'nous\\s+avions', 'rappel(?:le|ez)', 'déjà',
].join('|') + ')(?![\\p{L}\\p{N}])', 'iu')
/** A question about what was said before: heard in a meeting, it is also looked up in the transcript and past meetings. */
export const looksBack = (question: string) => LOOKS_BACK.test(question)

const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}` }
/**
 * Where a source is from, said in a few words: the document's name; "This meeting · 12:04" (minutes into it); or a past
 * meeting's title and day, "Pilot kickoff · 3 Nov". fallback: an answer's name, for sources saved before there were kinds.
 */
export function sourceLabel(source: BriefSource, fallback: string, locale = 'en'): string {
  if (source.kind === 'transcript') return source.atMs === undefined ? 'This meeting' : `This meeting · ${clock(source.atMs)}`
  if (source.kind === 'meeting') {
    const day = source.startedAt === undefined ? '' : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(source.startedAt)
    return [source.title?.trim() || 'Past meeting', day].filter(Boolean).join(' · ')
  }
  return source.doc ?? fallback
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
