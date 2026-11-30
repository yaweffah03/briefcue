import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { MAX_BRIEF_QUESTION, validMeetingZone, type BriefAnswer, type BriefDraft, type BriefUpload } from '../shared/liveBrief'
import { draftBriefAnswer, describeDraft } from './briefDraft'
import { createBriefSearch } from './briefSearch'
import type { Embedder } from './library/embedder'
import { isId } from './ipcArgs'
import type { Store } from './store'
import type { NotesModel } from './notes/model'
import type { Queue } from './notes/queue'

const MAX_BRIEF_BYTES = 256 * 1024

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
  /** why drafted answers are off on this computer (quotes only), or undefined when they are on */
  draftsOff: () => string | undefined
  /** a computer under 28 GB: why there is no memory to draft right now, or undefined when there is */
  draftRoom?: () => Promise<string | undefined>
  queue: Queue
  model: NotesModel
  embedder?: Pick<Embedder, 'ready' | 'model' | 'query' | 'docs'>
}) {
  const { store } = d
  const search = createBriefSearch({ embedder: d.embedder })
  /** meetings whose log already says why there are no drafts */
  const toldOff = new Set<string>()
  let choosing = false
  let drafting = false
  const known = (id: unknown): id is string => {
    const meeting = isId(id) ? store.meeting(id) : undefined
    return !!meeting && meeting.trashedAt == null
  }
  const recentSpeech = (id: string, live: unknown) => {
    const partial = typeof live === 'string' ? live.slice(-700) : ''
    const recent = store.segments(id, { last: 8 }).map(segment => segment.text).join('\n').slice(-1800)
    return [recent, partial].filter(Boolean).join('\n')
  }
  ipcMain.handle('live-brief:get', (event, id: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id)) return null
    const row = store.liveBrief(id)
    if (row?.text) search.prepare(id, row.text)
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
      store.setBriefDocument(id, basename(path), text)
      search.prepare(id, text)
      return 'saved'
    } catch { return 'failed' }
    finally { choosing = false }
  })
  ipcMain.handle('live-brief:remove', (event, id: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id)) return false
    store.setBriefDocument(id, null, null)
    search.forget(id)
    return true
  })
  ipcMain.handle('live-brief:zone', (event, id: unknown, zone: unknown) => {
    if (event.sender !== d.window()?.webContents || !known(id) || (zone !== null && !validMeetingZone(zone))) return false
    store.setBriefZone(id, zone)
    return true
  })
  ipcMain.handle('live-brief:ask', async (event, id: unknown, raw: unknown, live: unknown): Promise<BriefAnswer | null> => {
    if (event.sender !== d.window()?.webContents || !known(id) || !d.active(id) ||
      typeof raw !== 'string' || !raw.trim() || raw.length > MAX_BRIEF_QUESTION) return null
    const row = store.liveBrief(id)
    if (!row?.name || !row.text) return null
    const question = raw.trim()
    const sources = await search.find(id, row.text, question, recentSpeech(id, live))
    if (!known(id) || !d.active(id)) return null
    const entryId = sources.length ? store.saveBriefAnswer(id, { name: row.name, question, sources }) : null
    const off = d.draftsOff()
    if (entryId != null && off && !toldOff.has(id)) { toldOff.add(id); console.info(`Live brief: quotes only, no drafted answers – ${off}`) }
    return { name: row.name, question, sources, entryId, canDraft: entryId != null && !off }
  })
  ipcMain.handle('live-brief:draft', async (event, id: unknown, answerId: unknown, live: unknown): Promise<BriefDraft | null> => {
    if (event.sender !== d.window()?.webContents || !known(id) || !d.active(id) ||
      typeof answerId !== 'number' || !Number.isSafeInteger(answerId)) return null
    const off = d.draftsOff()
    if (off) { console.info(`Live brief draft skipped – ${off}`); return null }
    if (drafting) { console.info('Live brief draft skipped – the previous draft is still being written'); return null }
    const [saved] = store.briefAnswers(id, answerId)
    if (!saved) return null
    if (saved.draft) return saved.draft
    drafting = true
    try {
      const result = await draftBriefAnswer({
        queue: d.queue, model: d.model, active: () => d.active(id), meetingId: id,
        question: saved.question, recent: recentSpeech(id, live), sources: saved.sources, room: d.draftRoom,
      })
      if ('draft' in result) {
        console.info(describeDraft(result))
        store.setBriefAnswerDraft(id, answerId, result.draft)
        return result.draft
      }
      console.warn(describeDraft(result))
      return null
    } finally { drafting = false }
  })
}
