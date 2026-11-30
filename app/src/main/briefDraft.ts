import type { BriefDraft, BriefSource } from '../shared/liveBrief'
import { briefPrompt, citedBriefDraft } from './briefSearch'
import type { NotesModel } from './notes/model'
import type { Queue } from './notes/queue'

/**
 * Waiting for the queue and loading the notes model. The old single 15 s limit covered this too, and loading
 * gemma-4-E4B took 30 s cold on an M3 Pro (9.5 s when the file was cached), so a draft asked for before the model was
 * in never came.
 */
export const DRAFT_START_MS = 60_000
/** Writing, once the model is in: 120 tokens took about 4 s on the same Mac. */
export const DRAFT_WRITE_MS = 20_000

export type DraftTimings = { waitMs?: number; loadMs?: number; writeMs?: number }
export type DraftFailure =
  | 'not-started' // the queue declined it: no notes model yet, or transcription is behind, or a small Mac records
  | 'start-timeout' // the queue or the model load took longer than DRAFT_START_MS
  | 'write-timeout' // the model took longer than DRAFT_WRITE_MS to write
  | 'stopped' // the queue stopped it (transcription fell behind, or the meeting stopped)
  | 'meeting-ended'
  | 'superseded' // a newer question came in: its draft replaces this one
  | 'low-memory' // a computer under 28 GB: not enough free memory to load or run the notes model beside the recording
  | 'unknown' // the model said the excerpts do not answer it
  | 'uncited' // the answer had no valid [n] citation, so it was not shown
  | 'error'
export type DraftResult = { draft: BriefDraft; timings: DraftTimings } | { failure: DraftFailure; detail?: string; timings: DraftTimings }

const clip = (text: string) => { const flat = text.replace(/\s+/gu, ' ').trim(); return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export async function draftBriefAnswer(d: {
  queue: Pick<Queue, 'enqueue'>
  model: Pick<NotesModel, 'llm'>
  active: () => boolean
  meetingId: string
  question: string
  recent: string
  sources: BriefSource[]
  /** why there is no room for the model now (checked once the queue runs it, before it loads), or undefined */
  room?: () => Promise<string | undefined>
  /** aborted when a newer question replaces this one, waiting or writing */
  cancel?: AbortSignal
  /** the reply as the model writes it, piece by piece */
  onToken?: (text: string) => void
  startMs?: number
  writeMs?: number
  now?: () => number
}): Promise<DraftResult> {
  const now = d.now ?? Date.now
  const startMs = d.startMs ?? DRAFT_START_MS, writeMs = d.writeMs ?? DRAFT_WRITE_MS
  const asked = now()
  const timings: DraftTimings = {}
  let result: DraftResult | undefined
  const fail = (failure: DraftFailure, detail?: string) => { result = { failure, ...(detail ? { detail } : {}), timings } }
  const late = () => now() - asked > startMs
  try {
    await d.queue.enqueue(async (signal) => {
      timings.waitMs = now() - asked
      if (signal.aborted) return fail('stopped')
      if (d.cancel?.aborted) return fail('superseded')
      if (late()) return fail('start-timeout', 'waiting for other model work')
      if (!d.active()) return fail('meeting-ended')
      const noRoom = await d.room?.()
      if (noRoom) return fail('low-memory', noRoom)
      if (signal.aborted) return fail('stopped')
      const writing = new AbortController()
      const stop = () => writing.abort()
      signal.addEventListener('abort', stop, { once: true })
      d.cancel?.addEventListener('abort', stop, { once: true })
      const why = (): DraftFailure => signal.aborted ? 'stopped' : d.cancel?.aborted ? 'superseded' : 'write-timeout'
      let timer: NodeJS.Timeout | undefined
      try {
        const loading = now()
        const llm = await d.model.llm(writing.signal)
        timings.loadMs = now() - loading
        if (signal.aborted || d.cancel?.aborted) return fail(why())
        if (late()) return fail('start-timeout', 'loading the notes model')
        if (!d.active()) return fail('meeting-ended')
        timer = setTimeout(stop, writeMs)
        const started = now()
        let text: string
        try { text = await llm.chat(briefPrompt(d.question, d.recent, d.sources), (token) => { if (!writing.signal.aborted) d.onToken?.(token) }, { maxTokens: 120, temperature: 0 }) }
        finally { timings.writeMs = now() - started }
        if (writing.signal.aborted) return fail(why(), text ? `partial: ${clip(text)}` : undefined)
        if (!d.active()) return fail('meeting-ended')
        const draft = citedBriefDraft(text, d.sources)
        if (!draft) return fail(/\bUNKNOWN\b/i.test(text) ? 'unknown' : 'uncited', clip(text) || 'empty reply')
        result = { draft, timings }
      } catch (error) {
        // the engine rejects a stopped request; anything else is a real error
        fail(writing.signal.aborted ? why() : 'error', message(error))
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        d.cancel?.removeEventListener('abort', stop)
      }
    }, 'live', d.meetingId)
  } catch (error) { fail('error', message(error)) }
  return result ?? { failure: 'not-started', timings }
}

const seconds = (ms?: number) => ms === undefined ? undefined : `${(ms / 1000).toFixed(1)} s`

/** One log line: what happened, and where the time went. */
export function describeDraft(result: DraftResult): string {
  const { timings: t } = result
  const time = [['queue', t.waitMs], ['load', t.loadMs], ['write', t.writeMs]]
    .filter(([, ms]) => ms !== undefined).map(([name, ms]) => `${name} ${seconds(ms as number)}`).join(', ')
  if ('draft' in result) return `Live brief draft ready${time ? ` (${time})` : ''}`
  return `Live brief draft failed: ${result.failure}${result.detail ? ` – ${result.detail}` : ''}${time ? ` (${time})` : ''}`
}
