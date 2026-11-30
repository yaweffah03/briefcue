import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { MAX_BRIEF_QUESTION, validMeetingZone, type BriefAnswer, type BriefDraft, type BriefUpload } from '../shared/liveBrief'
import { briefPrompt, citedBriefDraft, findBriefSources, indexBrief } from './briefSearch'
import { isId } from './ipcArgs'
import type { Store } from './store'
import type { NotesModel } from './notes/model'
import type { Queue } from './notes/queue'

const MAX_BRIEF_BYTES = 256 * 1024
const DRAFT_TIMEOUT = 15_000

async function readBrief(path: string) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile()) return { error: 'unsupported' } as const
    if (stat.size > MAX_BRIEF_BYTES) return { error: 'too-large' } as const
    const buffer = Buffer.alloc(MAX_BRIEF_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_BRIEF_BYTES) return { error: 'too-large' } as const
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)).trim()
      if (text.includes('\0')) return { error: 'unsupported' } as const
      return text ? { text } : { error: 'empty' } as const
    } catch { return { error: 'unsupported' } as const }
  } finally { await file.close() }
}

export function hookLiveBrief(d: {
  window: () => BrowserWindow | null | undefined
  store: Store
  active: (id: string) => boolean
  mayDraft: () => boolean
  queue: Queue
  model: NotesModel
}) {
  const { store } = d
  let cached: { id: string; text: string; index: ReturnType<typeof indexBrief> } | undefined
  let choosing = false
  let drafting = false
  const known = (id: unknown): id is string => {
    const meeting = isId(id) ? store.meeting(id) : undefined
    return !!meeting && meeting.trashedAt == null
  }
  const prepared = (id: string, text: string) => {
    if (cached?.id !== id || cached.text !== text) cached = { id, text, index: indexBrief(text) }
    return cached.index
  }
  const recentSpeech = (id: string, live: unknown) => {
    const partial = typeof live === 'string' ? live.slice(-700) : ''
    const recent = store.segments(id, { last: 8 }).map(segment => segment.text).join('\n').slice(-1800)
    return [recent, partial].filter(Boolean).join('\n')
  }
  ipcMain.handle('live-brief:get', (event, id: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id)) return null
    const row = store.liveBrief(id)
    if (row?.text) prepared(id, row.text)
    return { name: row?.name ?? null, zone: validMeetingZone(row?.zone) ? row.zone : null }
  })
  ipcMain.handle('live-brief:upload', async (event, id: unknown): Promise<BriefUpload> => {
    const window = d.window()
    if (event.sender !== window?.webContents || !known(id) || choosing) return 'failed'
    choosing = true
    try {
      const { canceled, filePaths: [path] } = await dialog.showOpenDialog(window, {
        title: 'Choose a meeting brief', properties: ['openFile'],
        filters: [{ name: 'Text and Markdown', extensions: ['txt', 'md', 'markdown'] }],
      })
      if (canceled || !path) return 'cancelled'
      if (!['.md', '.markdown', '.txt'].includes(extname(path).toLowerCase())) return 'unsupported'
      const result = await readBrief(path)
      if (result.error) return result.error
      if (!known(id)) return 'failed'
      const text = result.text
      const index = indexBrief(text)
      store.setBriefDocument(id, basename(path), text)
      cached = { id, text, index }
      return 'saved'
    } catch { return 'failed' }
    finally { choosing = false }
  })
  ipcMain.handle('live-brief:remove', (event, id: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id)) return false
    store.setBriefDocument(id, null, null)
    if (cached?.id === id) cached = undefined
    return true
  })
  ipcMain.handle('live-brief:zone', (event, id: unknown, zone: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id) || (zone !== null && !validMeetingZone(zone))) return false
    store.setBriefZone(id, zone)
    return true
  })
  ipcMain.handle('live-brief:ask', (event, id: unknown, raw: unknown, live: unknown): BriefAnswer | null => {
    if (event.sender !== d.window()?.webContents || !known(id) || !d.active(id) ||
      typeof raw !== 'string' || !raw.trim() || raw.length > MAX_BRIEF_QUESTION) return null
    const row = store.liveBrief(id)
    if (!row?.name || !row.text) return null
    const question = raw.trim()
    const sources = findBriefSources(prepared(id, row.text), question, recentSpeech(id, live))
    const entryId = sources.length ? store.saveBriefAnswer(id, { name: row.name, question, sources }) : null
    return { name: row.name, question, sources, entryId, canDraft: entryId != null && d.mayDraft() }
  })
  ipcMain.handle('live-brief:draft', async (event, id: unknown, answerId: unknown, live: unknown): Promise<BriefDraft | null> => {
    if (event.sender !== d.window()?.webContents || !known(id) || !d.active(id) ||
      typeof answerId !== 'number' || !Number.isSafeInteger(answerId) || drafting || !d.mayDraft()) return null
    const [saved] = store.briefAnswers(id, answerId)
    if (!saved) return null
    if (saved.draft) return saved.draft
    const recent = recentSpeech(id, live)
    drafting = true
    let answer: BriefDraft | null = null
    const deadline = AbortSignal.timeout(DRAFT_TIMEOUT)
    try {
      await d.queue.enqueue(async (signal) => {
        const stop = AbortSignal.any([signal, deadline])
        if (stop.aborted || !d.active(id)) return
        const llm = await d.model.llm(stop)
        if (stop.aborted || !d.active(id)) return
        const text = await llm.chat(briefPrompt(saved.question, recent, saved.sources), () => {}, { maxTokens: 120, temperature: 0 })
        if (stop.aborted || !d.active(id)) return
        const draft = citedBriefDraft(text, saved.sources)
        if (!draft) return
        store.setBriefAnswerDraft(id, answerId, draft)
        answer = draft
      }, 'live', id)
    } catch (error) { console.warn('Live brief draft failed', error) }
    finally { drafting = false }
    return answer
  })
}
