import { detectQuestion, looksBack, MAX_BRIEF_QUESTION, sourceLabel, spokenQuestion, type BriefDraft, type BriefSource, type CopilotAnswer, type CopilotSources, type CopilotState } from '../shared/liveBrief'
import type { DraftResult } from './briefDraft'
import type { BriefDoc } from './briefSearch'

/** the same question again within this is the same question (a partial, then its final line) */
export const REPEAT_MS = 15_000
/** questions closer together than this are one exchange: the first is answered */
export const GAP_MS = 2200
/** how often the answer being written is sent to the windows */
export const STREAM_MS = 80

type Track = 'me' | 'them'
type Line = { meetingId: string; track: Track; startMs: number; endMs: number; text: string; hidden?: boolean }
type Meeting = {
  auto: boolean
  detected: string
  answer: CopilotAnswer | null
  seq: number
  /** call audio was heard: the questions to answer are the other side's */
  heardThem: boolean
  last: Partial<Record<Track, Line>>
  asked: { key: string; at: number }
  live: string
  cancel?: AbortController
}

const key = (question: string) => question.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** the model's "UNKNOWN" (no answer in the brief) is not shown while it is written */
const mayBeUnknown = (text: string) => { const t = text.trim().toUpperCase(); return !t || 'UNKNOWN'.startsWith(t) || /\bUNKNOWN\b/u.test(t) }

/**
 * The meeting copilot, in the main process so it listens whatever window is open: it hears questions in the live
 * transcript, finds the brief's passages at once and drafts a short cited answer, sending each step to the windows.
 * The newest question wins: its draft replaces one still waiting or being written.
 */
export function createCopilot(d: {
  /** the meeting's documents; none: nothing to answer from */
  docs: (id: string) => BriefDoc[]
  /** use: besides the documents, whether to look in this meeting's transcript and in past meetings */
  find: (id: string, docs: BriefDoc[], question: string, recent: string, use: CopilotSources) => Promise<BriefSource[]>
  /** the person's choice of sources (kept in their settings) */
  sources: () => CopilotSources
  setSources: (sources: CopilotSources) => void
  save: (id: string, answer: { name: string; question: string; sources: BriefSource[] }) => number
  savedDraft: (id: string, entryId: number) => BriefDraft | null
  saveDraft: (id: string, entryId: number, draft: BriefDraft) => void
  active: (id: string) => boolean
  recent: (id: string, live: string) => string
  draftsOff: () => string | undefined
  draft: (o: { meetingId: string; question: string; recent: string; sources: BriefSource[]; cancel: AbortSignal; onToken: (text: string) => void }) => Promise<DraftResult>
  send: (state: CopilotState) => void
  now?: () => number
}) {
  const now = d.now ?? Date.now
  const meetings = new Map<string, Meeting>()
  const meeting = (id: string) => {
    let m = meetings.get(id)
    if (!m) meetings.set(id, m = { auto: true, detected: '', answer: null, seq: 0, heardThem: false, last: {}, asked: { key: '', at: -Infinity }, live: '' })
    return m
  }
  const state = (id: string): CopilotState => {
    const m = meeting(id)
    return { meetingId: id, auto: m.auto, detected: m.detected, answer: m.answer && { ...m.answer, sources: [...m.answer.sources] }, sources: d.sources() }
  }
  const push = (id: string) => d.send(state(id))

  const draft = async (id: string, m: Meeting, answer: CopilotAnswer, live: string) => {
    const cancel = new AbortController()
    m.cancel = cancel
    let written = '', timer: NodeJS.Timeout | undefined
    const flush = () => { timer = undefined; if (m.answer === answer && answer.writing !== written) { answer.writing = written; push(id) } }
    const result = await d.draft({
      meetingId: id, question: answer.question, recent: d.recent(id, live), sources: answer.sources, cancel: cancel.signal,
      onToken: (token) => {
        const next = written + token
        if (mayBeUnknown(next)) { written = next; return }
        written = next
        timer ??= setTimeout(flush, STREAM_MS)
      },
    }).catch((error): DraftResult => ({ failure: 'error', detail: String(error), timings: {} }))
    clearTimeout(timer)
    if (m.cancel === cancel) m.cancel = undefined
    if (m.answer !== answer) return
    if ('draft' in result && answer.entryId != null) {
      d.saveDraft(id, answer.entryId, result.draft)
      answer.draft = result.draft
    }
    answer.writing = ''
    answer.status = 'done'
    push(id)
  }

  /**
   * What a question is looked up in: a typed one in everything the person chose; a heard one in the documents, and in
   * the transcript and past meetings only when it looks back ("what did we decide last time?"), so small talk heard in
   * a call never brings up an old meeting's small talk.
   */
  const usedFor = (question: string, heard: boolean): CopilotSources => {
    const chosen = d.sources(), wide = !heard || looksBack(question)
    return { transcript: chosen.transcript && wide, meetings: chosen.meetings && wide }
  }

  /** auto: a question heard in the meeting, not asked: one nothing is found for leaves the current answer */
  const ask = async (id: string, raw: string, o: { live?: string; auto?: boolean } = {}): Promise<CopilotAnswer | null> => {
    const docs = d.docs(id)
    const question = raw.trim().slice(0, MAX_BRIEF_QUESTION)
    const use = usedFor(question, !!o.auto)
    if ((!docs.length && !use.transcript && !use.meetings) || !question || !d.active(id)) return null
    const m = meeting(id)
    const seq = ++m.seq
    const live = o.live ?? m.live
    const sources = await d.find(id, docs, question, d.recent(id, live), use)
    if (seq !== m.seq || !d.active(id)) return null
    if (o.auto && !sources.length) return null
    // the answer is named for where its best passage is from
    const name = sources[0] ? sourceLabel(sources[0], docs[0]?.name ?? 'Meeting copilot') : docs[0]?.name ?? 'Meeting copilot'
    const entryId = sources.length ? d.save(id, { name, question, sources }) : null
    const saved = entryId == null ? null : d.savedDraft(id, entryId)
    const drafts = entryId != null && !saved && !d.draftsOff()
    m.cancel?.abort()
    m.cancel = undefined
    const answer: CopilotAnswer = { seq, question, name, sources, entryId, draft: saved, writing: '', status: drafts ? 'drafting' : 'done' }
    m.answer = answer
    push(id)
    if (drafts) void draft(id, m, answer, live)
    return { ...answer }
  }

  const consider = (id: string, m: Meeting, question: string | undefined, track: Track) => {
    if (!question || (m.heardThem && track === 'me')) return
    if (question !== m.detected) { m.detected = question; push(id) }
    if (!m.auto || !d.active(id)) return
    const use = usedFor(question, true)
    if (!d.docs(id).length && !use.transcript && !use.meetings) return
    const at = now(), k = key(question)
    if ((k === m.asked.key && at - m.asked.at < REPEAT_MS) || at - m.asked.at < GAP_MS) return
    const before = m.asked
    m.asked = { key: k, at }
    // nothing in the brief for it: it doesn't hold back the next question
    void ask(id, question, { auto: true }).then(answer => { if (!answer && m.asked.at === at && m.asked.key === k) m.asked = before })
  }

  return {
    ask,
    state,
    /** a finished line of speech: a question in it (or in it and the unfinished line before) is answered */
    onSegment(line: Line) {
      if (line.hidden || !line.text.trim() || !d.active(line.meetingId)) return
      const m = meeting(line.meetingId)
      if (line.track === 'them') m.heardThem = true
      const before = m.last[line.track]
      m.last[line.track] = line
      m.live = line.text.slice(-700)
      const continues = before && line.startMs - before.endMs < 1500 && line.startMs >= before.endMs - 500 && !/[.!?。！？]\s*$/u.test(before.text)
      consider(line.meetingId, m, detectQuestion(continues ? `${before.text.slice(-500)} ${line.text}` : line.text), line.track)
    },
    /** words still being heard: a question is taken early once it ends with a question mark */
    onPartial(part: { meetingId: string; track: Track; text: string }) {
      if (!part.text.trim() || !d.active(part.meetingId)) return
      const m = meeting(part.meetingId)
      m.live = part.text.slice(-700)
      consider(part.meetingId, m, spokenQuestion(part.text), part.track)
    },
    setAuto(id: string, on: boolean) { meeting(id).auto = on; push(id) },
    setSources(id: string, sources: CopilotSources) { d.setSources(sources); push(id) },
    /** the meeting stopped: a draft still coming is dropped, the last answer stays */
    stop(id: string) {
      const m = meetings.get(id)
      if (!m) return
      m.cancel?.abort()
      m.cancel = undefined
      if (m.answer?.status === 'drafting') { m.answer = { ...m.answer, status: 'done', writing: '' }; push(id) }
    },
    /** the brief changed or went: its answers go with it */
    reset(id: string) {
      const m = meetings.get(id)
      if (!m) return
      m.cancel?.abort()
      meetings.delete(id)
      meeting(id).auto = m.auto
      push(id)
    },
  }
}
export type Copilot = ReturnType<typeof createCopilot>
