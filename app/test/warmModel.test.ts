import { describe, expect, it } from 'vitest'
import { describeWarm, draftBriefAnswer, warmModel } from '../src/main/briefDraft'
import { createQueue } from '../src/main/notes/queue'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** a notes model that takes loadMs to load the first time, then is there */
function model(loadMs: number) {
  let loaded = false, loads = 0
  return {
    loads: () => loads,
    loaded: () => loaded,
    llm: async () => {
      if (!loaded) { loads++; await wait(loadMs); loaded = true }
      return { contextSize: 1, count: async () => [], readAhead: async () => {}, chat: async () => 'The pilot budget is €12,500 [1].' }
    },
  }
}

describe("loading the notes model before the meeting's first question", () => {
  it('loads it once, so the first drafted answer no longer waits for the load', async () => {
    const m = model(60)
    const queue = createQueue({ recording: () => true, smallMac: false })
    const warm = await warmModel({ queue, model: m, loaded: m.loaded, active: () => true, meetingId: 'm' })
    expect(warm).toMatchObject({ warmed: true })
    expect(warm.warmed && warm.loadMs).toBeGreaterThanOrEqual(50)
    expect(describeWarm(warm)).toMatch(/^Live brief: notes model loaded for the meeting's questions \(queue 0\.\d s, load 0\.\d s\)$/)
    const draft = await draftBriefAnswer({ queue, model: m, active: () => true, meetingId: 'm', question: 'Budget?', recent: '', sources: [{ id: 1, text: '€12,500' }] })
    expect(draft).toMatchObject({ draft: { citations: [1] } })
    expect(draft.timings.loadMs).toBeLessThan(20)
    expect(m.loads()).toBe(1)
    // already in: nothing to do
    expect(await warmModel({ queue, model: m, loaded: m.loaded, active: () => true, meetingId: 'm' })).toEqual({ warmed: false, why: 'loaded' })
  })

  it('leaves it unloaded without the memory, when the queue declines, or when the meeting has ended', async () => {
    const m = model(10)
    const queue = createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => true })
    expect(await warmModel({ queue, model: m, loaded: m.loaded, active: () => true, meetingId: 'm', room: async () => 'memory is low (5.0 GB available, 7.9 GB needed to load the notes model)' }))
      .toEqual({ warmed: false, why: 'low-memory', detail: 'memory is low (5.0 GB available, 7.9 GB needed to load the notes model)' })
    // a small Mac whose notes model is too big for drafts while it records
    expect(await warmModel({ queue: createQueue({ recording: () => true, smallMac: true }), model: m, loaded: m.loaded, active: () => true, meetingId: 'm' }))
      .toEqual({ warmed: false, why: 'not-started' })
    expect(await warmModel({ queue, model: m, loaded: m.loaded, active: () => false, meetingId: 'm' })).toEqual({ warmed: false, why: 'meeting-ended' })
    expect(m.loads()).toBe(0)
  })
})

describe('a small Mac holding the model for the copilot', () => {
  it('keeps it for its own time after the last answer while recording, and lets it go at once when memory is short', async () => {
    let unloads = 0
    const queue = createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => true, idleMs: 20, liveIdleMs: 80, onIdle: async () => { unloads++ } })
    await queue.enqueue(async () => {}, 'live', 'm')
    await wait(40)
    expect(unloads).toBe(0)
    await wait(70)
    expect(unloads).toBe(1)

    // memory short while a draft writes: it waits for the draft; then it goes without waiting for the idle time
    let finish!: () => void
    const writing = queue.enqueue(() => new Promise<void>(r => { finish = r }), 'live', 'm')
    await wait(5)
    expect(queue.letGo()).toBe(false)
    finish()
    await writing
    expect(queue.letGo()).toBe(true)
    await wait(5)
    expect(unloads).toBe(2)
    // and nothing more is let go later for that answer
    await wait(100)
    expect(unloads).toBe(2)
  })
})
