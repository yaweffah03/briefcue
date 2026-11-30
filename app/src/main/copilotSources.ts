import type { BriefSource } from '../shared/liveBrief'
import { terms } from './briefSearch'
import type { Embedder } from './library/embedder'
import type { Library } from './library/store'
import type { VectorIndex } from './library/vectors'

/**
 * Meaning matches for what was said, measured with EmbeddingGemma on made-up meetings: a question about a ~300-word
 * stretch of talk scored 0.35–0.66 against it (French included), other questions 0.31 or less. Small talk matches small
 * talk as well, which is why a question heard in a meeting looks here only when it looks back (looksBack).
 */
export const SAID_FLOOR = 0.35
export const SAID_MARGIN = 0.15
/** the last half minute is the question and what led up to it, not its answer */
export const RECENT_MS = 30_000
/** a stretch of this meeting's talk to quote: a few turns */
const CHUNK_CHARS = 600
/** at most this many from each: documents come first */
const EACH = 2
const QUOTE_CHARS = 600

type Line = { track: 'me' | 'them'; speaker?: string | null; startMs: number; endMs: number; text: string; hidden?: boolean }
type Chunk = { startMs: number; endMs: number; text: string }

const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]; return s }
const who = (line: Line) => line.track === 'me' ? 'You' : line.speaker?.trim() || 'Them'

/** This meeting's talk so far in stretches of a few turns, each line with who said it; the last half minute left out. */
export function transcriptChunks(lines: Line[]): Chunk[] {
  const said = lines.filter(line => !line.hidden && line.text.trim()).sort((a, b) => a.startMs - b.startMs)
  if (!said.length) return []
  const end = Math.max(...said.map(line => line.endMs))
  const chunks: Chunk[] = []
  let current: Chunk | undefined
  for (const line of said.filter(l => l.endMs <= end - RECENT_MS)) {
    const text = `${who(line)}: ${line.text.trim()}`
    if (current && current.text.length + text.length < CHUNK_CHARS) { current.text += `\n${text}`; current.endMs = line.endMs }
    else chunks.push(current = { startMs: line.startMs, endMs: line.endMs, text })
  }
  return chunks
}

/** close in meaning (near the best and over the floor), or sharing two of the question's words */
function pick<T>(items: T[], question: string, text: (item: T) => string, sims?: number[]): Array<{ item: T; score: number }> {
  const query = terms(question)
  const best = sims?.length ? Math.max(...sims) : 0
  const cutoff = Math.max(SAID_FLOOR, best - SAID_MARGIN)
  return items.map((item, i) => {
    const words = terms(text(item))
    const matches = [...query].filter(word => words.has(word)).length
    const meaning = sims?.[i] ?? 0
    const close = meaning >= cutoff
    return { item, close, matches, score: (close ? meaning * 10 : 0) + matches * 3 }
  }).filter(hit => hit.close || hit.matches >= 2).sort((a, b) => b.score - a.score).slice(0, EACH)
}

/** a long stretch cut to the part about the question: from a little before the first of its words */
function quote(text: string, question: string): string {
  if (text.length <= QUOTE_CHARS) return text
  const lower = text.toLowerCase()
  const at = Math.min(...[...terms(question)].map(word => lower.indexOf(word)).filter(i => i >= 0), Infinity)
  const from = Number.isFinite(at) ? Math.max(0, text.lastIndexOf(' ', Math.max(0, at - 120)) + 1) : 0
  const cut = text.slice(from, from + QUOTE_CHARS)
  return `${from ? '…' : ''}${cut.slice(0, cut.lastIndexOf(' ') > QUOTE_CHARS - 80 ? cut.lastIndexOf(' ') : cut.length)}…`
}

/**
 * Earlier in this meeting: its stretches embedded once each (cached while the meeting goes on), so a question only
 * compares. Without the embedding model, or when it is slow, shared words alone.
 */
export function createTranscriptSearch(o: { embedder?: Pick<Embedder, 'ready' | 'docs'>; waitMs?: number }) {
  let meetingId = ''
  const vectors = new Map<string, Float32Array>()
  const keyOf = (c: Chunk) => `${c.startMs}\u0000${c.text}`
  return async (id: string, lines: Line[], question: string, query?: Float32Array): Promise<BriefSource[]> => {
    if (id !== meetingId) { meetingId = id; vectors.clear() }
    const chunks = transcriptChunks(lines)
    if (!chunks.length) return []
    let sims: number[] | undefined
    if (query && o.embedder?.ready()) {
      const missing = chunks.filter(c => !vectors.has(keyOf(c)))
      if (missing.length) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), o.waitMs ?? 3000); timer?.unref?.() })
        const got = await Promise.race([o.embedder.docs(missing.map(c => ({ title: 'this meeting', text: c.text }))).catch(() => undefined), late])
        clearTimeout(timer)
        got?.forEach((v, i) => vectors.set(keyOf(missing[i]), v))
      }
      sims = chunks.map(c => { const v = vectors.get(keyOf(c)); return v ? dot(v, query) : 0 })
    }
    return pick(chunks, question, c => c.text, sims).map(({ item }) => ({ id: 0, kind: 'transcript', text: quote(item.text, question), atMs: item.startMs }))
  }
}

/**
 * Past meetings, from the library Ask uses (every finished meeting, chunked and embedded in the background): the
 * stretches closest in meaning to the question, one per meeting. The meeting being recorded is not finished, so it is
 * never among them. Without the embedding model there is no telling what matters, so none.
 */
export function findPastMeetings(d: { library: Pick<Library, 'chunks' | 'finished'>; vectors: () => Pick<VectorIndex, 'topScored'> }, question: string, query?: Float32Array): BriefSource[] {
  if (!query) return []
  const meetings = new Map(d.library.finished().map(m => [m.id, m]))
  if (!meetings.size) return []
  const hits = d.vectors().topScored(query, 24, new Set(meetings.keys()))
  const best = hits[0]?.s ?? 0
  const cutoff = Math.max(SAID_FLOOR, best - SAID_MARGIN)
  const chunks = new Map(d.library.chunks(hits.filter(h => h.s >= cutoff).map(h => h.id)).map(c => [c.id, c]))
  const seen = new Set<string>()
  const out: BriefSource[] = []
  for (const hit of hits) {
    const chunk = chunks.get(hit.id), meeting = chunk && meetings.get(chunk.meetingId)
    if (!chunk || !meeting || seen.has(meeting.id)) continue
    seen.add(meeting.id)
    out.push({ id: 0, kind: 'meeting', text: quote(chunk.text, question), title: meeting.title, startedAt: meeting.startedAt, atMs: chunk.startMs })
    if (out.length === EACH) break
  }
  return out
}

/** documents first, then this meeting, then past meetings, numbered [1]…[n] for the answer to cite */
export function combineSources(...lists: BriefSource[][]): BriefSource[] {
  return lists.flat().map((source, i) => ({ ...source, id: i + 1 }))
}
