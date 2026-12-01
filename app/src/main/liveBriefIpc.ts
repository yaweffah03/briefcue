import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { basename } from 'node:path'
import { MAX_BRIEF_QUESTION, validMeetingZone, type BriefSettings, type BriefSource, type BriefUploadResult, type CopilotAnswer, type CopilotSources, type CopilotState, type MeetingPrep } from '../shared/liveBrief'
import { BRIEF_EXTENSIONS, readBriefFile } from './briefFiles'
import { buildPrep, carryOver, eventSeries, syncFolder } from './meetingPrep'
import { draftBriefAnswer, describeDraft, describeWarm, warmModel } from './briefDraft'
import { createBriefSearch, MEANING_WAIT_MS, type BriefDoc } from './briefSearch'
import { combineSources, createTranscriptSearch } from './copilotSources'
import { createCopilot } from './copilot'
import type { Embedder } from './library/embedder'
import { isId } from './ipcArgs'
import type { Store } from './store'
import type { NotesModel } from './notes/model'
import type { Queue } from './notes/queue'

/** a warm-up the queue turned away is tried again this long after (each wait after the one before) */
export const WARM_RETRY_MS = [5_000, 15_000, 30_000]

/** documents per meeting: more is more than anyone reads during a call */
export const MAX_BRIEF_DOCUMENTS = 10

export function hookLiveBrief(d: {
  window: () => BrowserWindow | null | undefined
  /** the floating widget's page: it shows answers and can close them */
  isWidget: (sender: Electron.WebContents) => boolean
  /** every window that shows the copilot */
  send: (state: CopilotState) => void
  store: Store
  active: (id: string) => boolean
  /** why drafted answers are off on this computer (quotes only), or undefined when they are on */
  draftsOff: () => string | undefined
  /** a computer under 28 GB: why there is no memory to draft right now, or undefined when there is */
  draftRoom?: () => Promise<string | undefined>
  queue: Queue
  model: NotesModel
  embedder?: Pick<Embedder, 'ready' | 'model' | 'query' | 'docs'>
  /** past meetings closest to a question (the library's finished meetings) */
  pastMeetings?: (question: string, query?: Float32Array) => BriefSource[]
  /** the person's choice of sources, kept in their settings */
  sources: () => CopilotSources
  setSources: (sources: CopilotSources) => void
  /** the notes model is loaded and is the one drafts use */
  modelLoaded?: () => boolean
}) {
  const { store } = d
  const search = createBriefSearch({ embedder: d.embedder })
  const transcript = createTranscriptSearch({ embedder: d.embedder })
  /** the question's meaning, once for all three searches; undefined without the model or when it is slow */
  const meaning = async (question: string) => {
    if (!d.embedder?.ready()) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), MEANING_WAIT_MS); timer?.unref?.() })
    try { return await Promise.race([d.embedder.query(question), late]) } catch { return undefined } finally { clearTimeout(timer) }
  }
  /** the log already says why there are no drafts */
  let toldOff = false
  let choosing = false
  const known = (id: unknown): id is string => {
    const meeting = isId(id) ? store.meeting(id) : undefined
    return !!meeting && meeting.trashedAt == null
  }
  const main = (sender: Electron.WebContents) => sender === d.window()?.webContents
  /** each line of speech asks whether there is anything to answer from: read from the database once per change */
  const docsCache = new Map<string, Array<BriefDoc & { id: number; fromFolder: boolean }>>()
  const docs = (id: string) => {
    let list = docsCache.get(id)
    if (!list) docsCache.set(id, list = store.briefDocuments(id))
    return list
  }
  const changed = (id: string) => { docsCache.delete(id); search.prepare(id, docs(id)) }
  const seriesOf = (meeting: NonNullable<ReturnType<Store['meeting']>>) => {
    const key = eventSeries(meeting.eventId)
    return key ? store.meetingsOfEventSeries(key, meeting.startedAt) : []
  }
  /** a meeting being opened or starting: documents carried over from its series, and its folder read again */
  const preparing = new Map<string, Promise<void>>()
  const prepareDocs = (id: string) => {
    const running = preparing.get(id)
    if (running) return running
    const work = (async () => {
      const meeting = store.meeting(id)
      if (!meeting) return
      const carried = carryOver(store, meeting, seriesOf(meeting))
      const synced = await syncFolder(store, id)
      if (carried) console.info(`Live brief: documents carried over from the series' meeting of ${new Date(carried.startedAt).toISOString().slice(0, 10)}`)
      if (synced.missing) console.warn("Live brief: the meeting's folder can't be read; its documents are kept as they were")
      if (carried || synced.added.length || synced.updated.length || synced.removed.length) changed(id)
    })().catch(error => console.warn('Live brief: preparing documents failed', error)).finally(() => preparing.delete(id))
    preparing.set(id, work)
    return work
  }
  /**
   * A meeting with documents is recording: its documents embedded and the notes model loaded now, before the first
   * question, where drafts are on (and, on a small Mac, there is the memory). Once per meeting.
   */
  const warmed = new Set<string>()
  const getReady = async (id: string) => {
    if (!d.active(id) || warmed.has(id)) return
    const list = docs(id)
    if (!list.length) return
    warmed.add(id)
    search.prepare(id, list)
    const off = d.draftsOff()
    if (off) { console.info(`Live brief: notes model not loaded ahead – ${off}`); return }
    const warm = () => warmModel({ queue: d.queue, model: d.model, loaded: d.modelLoaded ?? (() => false), active: () => d.active(id), meetingId: id, room: d.draftRoom })
    let result = await warm()
    // the queue turned it away: on a small Mac the start of a recording first lets the models go for speech, and
    // transcription can be behind for a moment; so again a little later, while the meeting goes on
    for (const ms of WARM_RETRY_MS) {
      if (result.warmed || result.why !== 'not-started' || !d.active(id)) break
      await new Promise(resolve => setTimeout(resolve, ms).unref())
      if (d.active(id)) result = await warm()
    }
    if (result.warmed || result.why === 'loaded') console.info(describeWarm(result))
    else console.warn(describeWarm(result))
    // not loaded for a reason that may pass (memory, the queue): a document added later tries again
    if (!result.warmed && result.why !== 'loaded') warmed.delete(id)
  }
  const settingsOf = (id: string): BriefSettings => {
    const zone = store.briefZone(id)
    return { docs: docs(id).map(doc => ({ id: doc.id, name: doc.name, ...(doc.fromFolder ? { fromFolder: true } : {}) })), zone: validMeetingZone(zone) ? zone : null, folder: store.briefFolder(id) }
  }
  const recentSpeech = (id: string, live: string) => {
    const recent = store.segments(id, { last: 8 }).map(segment => segment.text).join('\n').slice(-1800)
    return [recent, live.slice(-700)].filter(Boolean).join('\n')
  }
  const copilot = createCopilot({
    docs,
    find: async (id, list, question, recent, use) => {
      const query = await meaning(question)
      const [fromDocs, said] = await Promise.all([
        search.find(id, list, question, recent, query),
        use.transcript ? transcript(id, store.segments(id), question, query) : [],
      ])
      return combineSources(fromDocs, said, use.meetings && d.pastMeetings ? d.pastMeetings(question, query) : [])
    },
    sources: d.sources,
    setSources: d.setSources,
    save: (id, answer) => store.saveBriefAnswer(id, answer),
    savedDraft: (id, entryId) => store.briefAnswers(id, entryId)[0]?.draft ?? null,
    saveDraft: (id, entryId, draft) => store.setBriefAnswerDraft(id, entryId, draft),
    active: d.active,
    recent: recentSpeech,
    draftsOff: () => {
      const off = d.draftsOff()
      if (off && !toldOff) { toldOff = true; console.info(`Live brief: quotes only, no drafted answers – ${off}`) }
      return off
    },
    draft: async (o) => {
      const result = await draftBriefAnswer({ queue: d.queue, model: d.model, active: () => d.active(o.meetingId), room: d.draftRoom, ...o })
      if ('draft' in result || result.failure === 'superseded') console.info(describeDraft(result))
      else console.warn(describeDraft(result))
      return result
    },
    send: d.send,
  })
  ipcMain.handle('live-brief:get', async (event, id: unknown): Promise<BriefSettings | null> => {
    if (!main(event.sender) || !known(id)) return null
    await prepareDocs(id)
    const list = docs(id)
    if (list.length) search.prepare(id, list)
    return settingsOf(id)
  })
  ipcMain.handle('live-brief:prep', (event, id: unknown): MeetingPrep | null => {
    if (!main(event.sender) || !known(id)) return null
    const meeting = store.meeting(id)!
    const carried = store.briefCarriedFrom(id)
    const notes = (mid: string) => { const n = store.notes(mid); return n.enhanced?.trim() || n.mine.trim() }
    return buildPrep({
      meeting, series: seriesOf(meeting), recent: store.meetings({ before: meeting.startedAt, limit: 300 }),
      own: new Set(store.ownEmails().map(e => e.toLowerCase())), notes,
      carriedFrom: carried ? store.meeting(carried) ?? null : null, folder: store.briefFolder(id),
    })
  })
  ipcMain.handle('live-brief:folder', async (event, id: unknown): Promise<BriefUploadResult> => {
    const window = d.window()
    const result: BriefUploadResult = { status: 'failed', saved: [], failed: [] }
    if (event.sender !== window?.webContents || !known(id) || choosing) return result
    choosing = true
    try {
      const { canceled, filePaths: [folder] } = await dialog.showOpenDialog(window, { title: 'Keep documents in step with a folder', properties: ['openDirectory'] })
      if (canceled || !folder) return { ...result, status: 'cancelled' }
      store.setBriefFolder(id, folder)
      const synced = await syncFolder(store, id)
      changed(id)
      void getReady(id)
      return { status: 'done', saved: [...synced.added, ...synced.updated], failed: synced.failed }
    } catch { return result }
    finally { choosing = false }
  })
  ipcMain.handle('live-brief:unfolder', (event, id: unknown) => {
    if (!main(event.sender) || !known(id)) return false
    store.setBriefFolder(id, null)
    for (const doc of store.briefDocuments(id)) if (doc.fromFolder) store.removeBriefDocument(id, doc.id)
    changed(id)
    copilot.reset(id)
    return true
  })
  ipcMain.handle('live-brief:upload', async (event, id: unknown): Promise<BriefUploadResult> => {
    const window = d.window()
    const result: BriefUploadResult = { status: 'failed', saved: [], failed: [] }
    if (event.sender !== window?.webContents || !known(id) || choosing) return result
    choosing = true
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Add meeting documents', properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Documents', extensions: [...BRIEF_EXTENSIONS] }],
      })
      if (canceled || !filePaths.length) return { ...result, status: 'cancelled' }
      for (const path of filePaths) {
        const name = basename(path)
        // the same name again is a newer version: it replaces the one there
        const same = docs(id).find(doc => doc.name === name)
        if (!same && docs(id).length >= MAX_BRIEF_DOCUMENTS) { result.failed.push({ name, error: 'too-many' }); continue }
        const read = await readBriefFile(path).catch(() => ({ error: 'failed' as const }))
        if ('error' in read) { result.failed.push({ name, error: read.error }); continue }
        if (!known(id)) break
        if (same) store.removeBriefDocument(id, same.id)
        store.addBriefDocument(id, name, read.text)
        docsCache.delete(id)
        result.saved.push(name)
      }
      if (result.saved.length) { changed(id); void getReady(id) }
      return { ...result, status: 'done' }
    } catch { return result }
    finally { choosing = false }
  })
  ipcMain.handle('live-brief:remove', (event, id: unknown, docId: unknown) => {
    if (!main(event.sender) || !known(id) || typeof docId !== 'number' || !Number.isSafeInteger(docId)) return false
    if (!store.removeBriefDocument(id, docId)) return false
    changed(id)
    // an answer on screen may quote the document that went
    copilot.reset(id)
    return true
  })
  ipcMain.handle('live-brief:zone', (event, id: unknown, zone: unknown) => {
    if (!main(event.sender) || !known(id) || (zone !== null && !validMeetingZone(zone))) return false
    store.setBriefZone(id, zone)
    return true
  })
  ipcMain.handle('live-brief:state', (event, id: unknown): CopilotState | null =>
    (main(event.sender) || d.isWidget(event.sender)) && known(id) ? copilot.state(id) : null)
  ipcMain.handle('live-brief:sources', (event, id: unknown, value: unknown) => {
    const v = value as Partial<CopilotSources> | null
    if (!main(event.sender) || !known(id) || !v || typeof v.transcript !== 'boolean' || typeof v.meetings !== 'boolean') return false
    copilot.setSources(id, { transcript: v.transcript, meetings: v.meetings })
    return true
  })
  ipcMain.handle('live-brief:auto', (event, id: unknown, on: unknown) => {
    if (!main(event.sender) || !known(id) || typeof on !== 'boolean') return false
    copilot.setAuto(id, on)
    return true
  })
  ipcMain.handle('live-brief:ask', async (event, id: unknown, raw: unknown, live: unknown): Promise<CopilotAnswer | null> => {
    if (!main(event.sender) || !known(id) || !d.active(id) ||
      typeof raw !== 'string' || !raw.trim() || raw.length > MAX_BRIEF_QUESTION) return null
    return copilot.ask(id, raw, typeof live === 'string' ? { live } : {})
  })
  return { onSegment: copilot.onSegment, onPartial: copilot.onPartial, stop: copilot.stop,
    /** a meeting starts: its folder is read again, so the documents are the latest */
    started: (id: string) => { void prepareDocs(id).then(() => getReady(id)) },
    stopped: (id: string) => { warmed.delete(id) } }
}
