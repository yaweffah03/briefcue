import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { BriefUpload, MeetingPrep } from '../shared/liveBrief'
import { BRIEF_EXTENSIONS, readBriefFile, type BriefFileResult } from './briefFiles'
import type { Meeting, Store } from './store'

/** documents per meeting (the same limit as adding them by hand) */
export const MAX_DOCUMENTS = 10

/**
 * The series an event belongs to: its id without the start time. A Mac's calendar gives every occurrence of a repeating
 * event the same identifier ("<identifier>:<start>"), a calendar added by link the same UID ("<uid>|<start>"). An event
 * without a start in its id is a series of one.
 */
export function eventSeries(eventId: string | null | undefined): string | null {
  if (!eventId) return null
  const series = eventId.replace(/[:|]\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?$/u, '')
  return series && series !== eventId ? series : null
}

/**
 * The "Next steps" of a meeting's notes, as "Name: what they will do". The notes write them last, under a heading in
 * their own language, one "- **Name:** what they will do" bullet each, and leave the section out when nobody is to do
 * anything: so only the last section counts, and only when its bullets are written that way.
 */
export function nextSteps(markdown: string): string[] {
  const last = markdown.split(/^#{1,6}\s+.*$/mu).at(-1) ?? ''
  const bullets = [...last.matchAll(/^\s*[-*]\s+(.+)$/gmu)].map(m => m[1])
  const steps = bullets.map(b => /^\*\*([^*\n]+?):?\*\*:?\s*(.+)$/u.exec(b)).filter((m): m is RegExpExecArray => !!m)
  // a summary section with a bolded word here and there is not a list of who does what
  if (!steps.length || steps.length < bullets.length) return []
  return steps.slice(0, 8).map(m => `${m[1].trim()}: ${m[2].replace(/\*\*/gu, '').trim()}`)
}

const emailsOf = (m: Pick<Meeting, 'attendees'>, own: Set<string>) =>
  new Set(m.attendees.map(p => p.email?.trim().toLowerCase()).filter((e): e is string => !!e && !own.has(e)))

/** the meeting that came before: the series' last one, else the latest with any of the same people */
export function previousMeeting(meeting: Meeting, series: Meeting[], recent: Meeting[], own: Set<string>): { meeting: Meeting; how: 'series' | 'people' } | null {
  const key = eventSeries(meeting.eventId)
  const done = (m: Meeting) => m.id !== meeting.id && m.startedAt < meeting.startedAt && (m.state === 'done' || m.state === 'stopped')
  const same = key ? series.find(m => done(m) && eventSeries(m.eventId) === key) : undefined
  if (same) return { meeting: same, how: 'series' }
  const people = emailsOf(meeting, own)
  const shared = people.size ? recent.find(m => done(m) && [...emailsOf(m, own)].some(e => people.has(e))) : undefined
  return shared ? { meeting: shared, how: 'people' } : null
}

/**
 * Before a meeting: who is coming (and when each was last met), what the meeting before it came to, and where its
 * documents came from. Read from what is on this computer, at once, without the notes model.
 */
export function buildPrep(d: {
  meeting: Meeting
  series: Meeting[]
  recent: Meeting[]
  own: Set<string>
  notes: (id: string) => string
  carriedFrom: Meeting | null
  folder: string | null
}): MeetingPrep {
  const own = d.own
  const done = d.recent.filter(m => m.id !== d.meeting.id && m.startedAt < d.meeting.startedAt && (m.state === 'done' || m.state === 'stopped'))
  const people = d.meeting.attendees.filter(p => !(p.email && own.has(p.email.trim().toLowerCase()))).map(p => {
    const email = p.email?.trim().toLowerCase()
    const met = email ? done.find(m => emailsOf(m, own).has(email)) : undefined
    return { name: p.name || p.email || '', email: p.email, lastMet: met?.startedAt ?? null }
  }).filter(p => p.name)
  const before = previousMeeting(d.meeting, d.series, d.recent, own)
  return {
    people,
    last: before && { meetingId: before.meeting.id, title: before.meeting.title, startedAt: before.meeting.startedAt, how: before.how, nextSteps: nextSteps(d.notes(before.meeting.id)) },
    carriedFrom: d.carriedFrom && { meetingId: d.carriedFrom.id, title: d.carriedFrom.title, startedAt: d.carriedFrom.startedAt },
    folder: d.folder,
  }
}

type DocStore = Pick<Store, 'briefDocuments' | 'addBriefDocument' | 'removeBriefDocument' | 'briefFolder' | 'setBriefFolder' | 'briefCarriedFrom' | 'setBriefCarriedFrom'>

/**
 * A meeting of a series still to come starts with the documents of the series' last meeting that had any (and its
 * folder): once, so documents removed by hand stay removed.
 */
export function carryOver(store: DocStore, meeting: Meeting, series: Meeting[]): Meeting | null {
  const key = eventSeries(meeting.eventId)
  if (!key || meeting.state === 'done' || meeting.state === 'stopped' || store.briefCarriedFrom(meeting.id)) return null
  if (store.briefDocuments(meeting.id).length || store.briefFolder(meeting.id)) return null
  const from = series.find(m => m.id !== meeting.id && eventSeries(m.eventId) === key && m.startedAt < meeting.startedAt
    && (store.briefDocuments(m.id).length > 0 || !!store.briefFolder(m.id)))
  if (!from) return null
  for (const doc of store.briefDocuments(from.id)) if (!doc.fromFolder) store.addBriefDocument(meeting.id, doc.name, doc.text)
  const folder = store.briefFolder(from.id)
  if (folder) store.setBriefFolder(meeting.id, folder)
  store.setBriefCarriedFrom(meeting.id, from.id)
  return from
}

export type FolderSync = { added: string[]; updated: string[]; removed: string[]; failed: Array<{ name: string; error: BriefUpload }>; missing?: boolean }

/**
 * Keep a meeting's documents in step with its folder: files there (not in its subfolders) that the copilot reads come
 * in, changed ones are read again, and ones gone from the folder go. Documents added by hand are left alone. A folder
 * that can't be read (moved, or a drive not plugged in) leaves the documents as they were.
 */
export async function syncFolder(store: DocStore, meetingId: string, read: (path: string) => Promise<BriefFileResult> = readBriefFile): Promise<FolderSync> {
  const result: FolderSync = { added: [], updated: [], removed: [], failed: [] }
  const folder = store.briefFolder(meetingId)
  if (!folder) return result
  let names: string[]
  try {
    names = (await readdir(folder, { withFileTypes: true }))
      .filter(e => e.isFile() && !e.name.startsWith('.') && (BRIEF_EXTENSIONS as readonly string[]).includes(extname(e.name).slice(1).toLowerCase()))
      .map(e => e.name).sort((a, b) => a.localeCompare(b))
  } catch { return { ...result, missing: true } }
  const docs = store.briefDocuments(meetingId)
  const byName = new Map(docs.filter(d => d.fromFolder).map(d => [d.name, d]))
  for (const doc of byName.values()) if (!names.includes(doc.name)) { store.removeBriefDocument(meetingId, doc.id); result.removed.push(doc.name) }
  let room = MAX_DOCUMENTS - store.briefDocuments(meetingId).length
  for (const name of names) {
    const path = join(folder, name)
    const mtime = await stat(path).then(s => Math.round(s.mtimeMs), () => null)
    if (mtime === null) continue
    const had = byName.get(name)
    if (had && had.mtime === mtime) continue
    // a file added by hand under the same name stays the one used
    if (!had && docs.some(d => !d.fromFolder && d.name === name)) continue
    if (!had && room <= 0) { result.failed.push({ name, error: 'too-many' }); continue }
    const got = await read(path).catch((): BriefFileResult => ({ error: 'failed' }))
    if ('error' in got) { result.failed.push({ name, error: got.error }); continue }
    if (had) store.removeBriefDocument(meetingId, had.id)
    else room--
    store.addBriefDocument(meetingId, name, got.text, { fromFolder: true, mtime })
    ;(had ? result.updated : result.added).push(name)
  }
  return result
}
