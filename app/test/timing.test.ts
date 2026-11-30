import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/main/store'
import { initMeetings, startMeeting, stopMeeting, resumeMeeting, onMeetingStart, onMeetingStopSaved, activeMeeting } from '../src/main/meeting'
import { createSavedTranscriptions } from '../src/main/savedTranscription'
import { hookNotes } from '../src/main/notes'
import { createQueue } from '../src/main/notes/queue'
import type { Settings } from '../src/main/settings'

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).reverse().forEach(fn => fn()))
const modes = (['live', 'after-call', 'manual'] as const).flatMap(transcriptionTiming =>
  (['after-call', 'manual'] as const).map(summaryTiming => ({ transcriptionTiming, summaryTiming })))

it.each(modes)('$transcriptionTiming transcription and $summaryTiming summary only run the requested work', async settings => {
  const store = openStore(':memory:'); cleanup.push(() => store.close())
  initMeetings(store, () => settings)
  const queue = createQueue({ recording: () => !!activeMeeting(), smallMac: true })
  const chat = vi.fn(async (_prompt: string, token: (text: string) => void) => { const text = '## Decisions\n- Ship on Tuesday.'; token(text); return text })
  const notes = hookNotes({ store, queue, model: { llm: async () => ({ contextSize: 32000, count: async texts => texts.map(text => text.length), chat }) },
    transcribed: async () => {}, language: () => 'english', onStop: fn => { cleanup.push(onMeetingStopSaved(fn)) }, send: () => {}, changed: () => {} })
  const transcribe = vi.fn(async (id: string) => { store.addSegments([{ meetingId: id, track: 'them', startMs: 0, endMs: 1000, text: 'Ship on Tuesday.', speaker: null }]); return true })
  const jobs = createSavedTranscriptions({ store, ready: () => true, recording: () => !!activeMeeting(), tracks: async () => ({ them: (async function* () { yield new Float32Array(1600) })() }),
    transcribe, changed: () => {}, summarize: id => { void notes.writeAgain(id) } })
  cleanup.push(() => jobs.shutdown())
  cleanup.push(onMeetingStart(m => { store.clearTranscriptionState(m.id); jobs.pause() }))
  const m = startMeeting({ title: 'Meeting', app: null, event: null })
  expect(store.meeting(m.id)?.transcriptionState).toBe(settings.transcriptionTiming === 'manual' ? 'manual' : undefined)
  expect(!!m.transcriptionDeferred).toBe(settings.transcriptionTiming !== 'live')
  if (!m.transcriptionDeferred) store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 1000, text: 'Ship on Tuesday.', speaker: null }])
  await jobs.pump()
  expect(transcribe).not.toHaveBeenCalled();expect(chat).not.toHaveBeenCalled()
  stopMeeting(m.id);queue.recordingChanged()
  await notes.written(m.id);await jobs.pump()
  if (settings.transcriptionTiming === 'manual') {
    expect(transcribe).not.toHaveBeenCalled();expect(chat).not.toHaveBeenCalled()
    expect(store.meeting(m.id)).toMatchObject({ transcriptionState: 'manual', transcriptionPending: true })
    jobs.resume();await jobs.pump();notes.recover()
    expect(transcribe).not.toHaveBeenCalled();expect(chat).not.toHaveBeenCalled()
    await jobs.start(m.id)
    await vi.waitFor(() => expect(store.meeting(m.id)?.transcriptionState).toBe('done'))
  } else expect(transcribe).toHaveBeenCalledTimes(settings.transcriptionTiming === 'live' ? 0 : 1)
  if (settings.summaryTiming === 'manual') {
    notes.recover();await Promise.resolve()
    expect(chat).not.toHaveBeenCalled()
    expect(store.meeting(m.id)?.title).toBe('Meeting')
    await notes.writeAgain(m.id)
  }
  await vi.waitFor(() => expect(store.notes(m.id).enhanced).toContain('Ship on Tuesday'))
  expect(chat).toHaveBeenCalled()
  // Explicit transcription replacement works even when both defaults are manual.
  await jobs.start(m.id, true)
  await vi.waitFor(() => expect(jobs.owns(m.id)).toBe(false))
  expect(store.notes(m.id).enhanced).toContain('Ship on Tuesday')
})

it('persists manual choices through restart and keeps untranscribed audio together on Resume', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-timing-'));cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'notes.db')
  let store = openStore(file);cleanup.push(() => store.close())
  cleanup.push(onMeetingStart(m => store.clearTranscriptionState(m.id)))
  let settings: Settings = { transcriptionTiming: 'manual', summaryTiming: 'manual' }
  initMeetings(store, () => settings)
  const m = startMeeting({ title: 'Meeting', app: null, event: null });stopMeeting(m.id)
  store.close();store = openStore(file);initMeetings(store, () => settings)
  expect(store.meeting(m.id)).toMatchObject({ summaryManual: true, transcriptionState: 'manual', transcriptionPending: true })
  expect(store.untranscribedMeetings()).toEqual([])
  settings = { transcriptionTiming: 'live', summaryTiming: 'after-call' }
  expect(resumeMeeting(m.id, { part: 1, startMs: 1000 })).toMatchObject({ transcriptionDeferred: true, transcriptionState: 'manual' })
  stopMeeting(m.id)
  expect(store.untranscribedMeetings()).toEqual([])
})
