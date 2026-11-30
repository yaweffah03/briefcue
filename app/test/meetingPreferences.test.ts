import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hookPreferences } from '../src/main/preferences'
import { loadSettings, updateSettings } from '../src/main/settings'

const handlers = vi.hoisted(() => new Map<string, Function>())
vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['en-US'] },
  ipcMain: { handle: (channel: string, fn: Function) => handlers.set(channel, fn) }, BrowserWindow: {}, nativeTheme: {} }))
let dir: string
afterEach(() => { rmSync(dir, { recursive: true, force: true }); handlers.clear() })

it('defaults to detection on, persists off across launches and only signals successful changes', () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json')
  const deps = { file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false }
  const changed = vi.fn()
  const { read } = hookPreferences({ ...deps, detectionChanged: changed })
  const set = (on: unknown) => handlers.get('settings:detect-meetings')!({}, on)
  expect(read().detectMeetingsAutomatically).toBe(true)
  set('false')
  set(true)
  expect(changed).not.toHaveBeenCalled()
  set(false)
  expect(changed).toHaveBeenCalledWith(false)
  expect(loadSettings(file)).toEqual({ detectMeetingsAutomatically: false })
  const reopened = hookPreferences({ ...deps, detectionChanged: changed })
  expect(reopened.read().detectMeetingsAutomatically).toBe(false)
  set(true)
  expect(changed.mock.calls).toEqual([[false], [true]])
  expect(loadSettings(file)).toEqual({})
})

it('migrates the boolean, validates timing values and keeps the old settings API working', () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json')
  const deps = { file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false }
  const prefs = hookPreferences(deps)
  expect(prefs.read()).toMatchObject({ liveTranscript: true, transcriptionTiming: 'live', summaryTiming: 'after-call' })
  updateSettings(file, { liveTranscript: false })
  expect(prefs.read()).toMatchObject({ liveTranscript: false, transcriptionTiming: 'after-call' })
  for (const value of [null, true, 'later', {}]) {
    expect(prefs.setTranscriptionTiming(value)).toBe(false)
    expect(prefs.setSummaryTiming(value)).toBe(false)
  }
  prefs.setTranscriptionTiming('manual');prefs.setSummaryTiming('manual')
  expect(hookPreferences(deps).read()).toMatchObject({ liveTranscript: false, transcriptionTiming: 'manual', summaryTiming: 'manual' })
  expect(loadSettings(file).liveTranscript).toBe(false)
  handlers.get('settings:live-transcript')!({}, true)
  expect(prefs.read()).toMatchObject({ liveTranscript: true, transcriptionTiming: 'live', summaryTiming: 'manual' })
  handlers.get('settings:live-transcript')!({}, false)
  expect(prefs.read().transcriptionTiming).toBe('after-call')
})
