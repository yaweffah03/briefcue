import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { MAX_BRIEF_QUESTION, validMeetingZone, type BriefUpload, type CopilotAnswer, type CopilotState } from '../shared/liveBrief'
import { draftBriefAnswer, describeDraft } from './briefDraft'
import { createBriefSearch } from './briefSearch'
import { createCopilot } from './copilot'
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
}) {
  const { store } = d
  const search = createBriefSearch({ embedder: d.embedder })
  /** the log already says why there are no drafts */
  let toldOff = false
  let choosing = false
  const known = (id: unknown): id is string => {
    const meeting = isId(id) ? store.meeting(id) : undefined
    return !!meeting && meeting.trashedAt == null
  }
  const main = (sender: Electron.WebContents) => sender === d.window()?.webContents
  const recentSpeech = (id: string, live: string) => {
    const recent = store.segments(id, { last: 8 }).map(segment => segment.text).join('\n').slice(-1800)
    return [recent, live.slice(-700)].filter(Boolean).join('\n')
  }
  const copilot = createCopilot({
    brief: id => { const row = store.liveBrief(id); return row?.name && row.text ? { name: row.name, text: row.text } : undefined },
    find: (id, text, question, recent) => search.find(id, text, question, recent),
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
  ipcMain.handle('live-brief:get', (event, id: unknown) => {
    if (!main(event.sender) || !known(id)) return null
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
      copilot.reset(id)
      return 'saved'
    } catch { return 'failed' }
    finally { choosing = false }
  })
  ipcMain.handle('live-brief:remove', (event, id: unknown) => {
    if (!main(event.sender) || !known(id)) return false
    store.setBriefDocument(id, null, null)
    search.forget(id)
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
  return { onSegment: copilot.onSegment, onPartial: copilot.onPartial, stop: copilot.stop }
}
