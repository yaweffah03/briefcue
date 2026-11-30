import { describe, expect, it } from 'vitest'
import { draftBriefAnswer } from '../src/main/briefDraft'
import { HEADROOM_BYTES, noRoomToDraft, tooBigToDraft } from '../src/main/draftRoom'
import { createQueue } from '../src/main/notes/queue'

const GB = 1e9
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('live brief drafts on a computer under 28 GB', () => {
  it('allows the small notes model only', () => {
    expect(tooBigToDraft(4.8 * GB)).toBeUndefined() // gemma-4-E4B
    expect(tooBigToDraft(17 * GB)).toMatch(/too large to run beside transcription/)
    expect(tooBigToDraft(undefined)).toMatch(/could not be read/)
  })

  it('drafts only with memory to load the model and keep headroom', async () => {
    const available = (gb: number | undefined) => async () => gb === undefined ? undefined : gb * GB
    // 18 GB Mac at 51% available, as measured: about 9.4 GB
    expect(await noRoomToDraft({ available: available(9.4), loaded: false, modelBytes: 4.8 * GB })).toBeUndefined()
    expect(await noRoomToDraft({ available: available(5), loaded: false, modelBytes: 4.8 * GB }))
      .toBe('memory is low (5.0 GB available, 7.9 GB needed to load the notes model)')
    // already loaded: only the headroom
    expect(await noRoomToDraft({ available: available(2), loaded: true, modelBytes: 4.8 * GB })).toBeUndefined()
    expect(await noRoomToDraft({ available: available(HEADROOM_BYTES / GB - 0.1), loaded: true, modelBytes: 4.8 * GB })).toMatch(/^memory is low/)
    expect(await noRoomToDraft({ available: available(undefined), loaded: false, modelBytes: 4.8 * GB })).toBe('free memory could not be read')
  })

  it('reports low memory without loading the model', async () => {
    let loads = 0
    const result = await draftBriefAnswer({
      queue: createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => true }),
      model: { llm: async () => { loads++; throw new Error('should not load') } },
      active: () => true, meetingId: 'm', question: 'Budget?', recent: '', sources: [{ id: 1, text: '€12,500.' }],
      room: async () => 'memory is low (5.0 GB available, 7.9 GB needed to load the notes model)',
    })
    expect(result).toMatchObject({ failure: 'low-memory', detail: expect.stringContaining('memory is low') })
    expect(loads).toBe(0)
  })

  it('runs drafts while recording, never other model work, and stops them when transcription falls behind', async () => {
    let backlog = 0
    const queue = createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => true, backlogMs: () => backlog })
    const ran: string[] = []
    void queue.enqueue(async () => { ran.push('chat') }, 'chat')
    await queue.enqueue(async () => { ran.push('live') }, 'live', 'm')
    expect(ran).toEqual(['live'])

    // behind before it starts: not run
    backlog = 31_000
    await queue.enqueue(async () => { ran.push('late') }, 'live', 'm')
    expect(ran).toEqual(['live'])

    // behind while it runs: stopped
    backlog = 0
    let stopped = false
    const running = queue.enqueue(async signal => { while (!signal.aborted) await wait(5); stopped = true }, 'live', 'm')
    await wait(20)
    backlog = 31_000
    await running
    expect(stopped).toBe(true)

    // and without the small model, nothing runs while recording
    const off = createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => false })
    let offRan = false
    await off.enqueue(async () => { offRan = true }, 'live', 'm')
    expect(offRan).toBe(false)
  })

  it('lets the model go after the last draft, though the meeting goes on', async () => {
    let unloads = 0
    const queue = createQueue({ recording: () => true, smallMac: true, liveWhileRecording: () => true, idleMs: 40, onIdle: () => { unloads++ } })
    await queue.enqueue(async () => {}, 'live', 'm')
    await wait(20)
    // another draft before the idle time: the model stays
    await queue.enqueue(async () => {}, 'live', 'm')
    await wait(25)
    expect(unloads).toBe(0)
    await wait(40)
    expect(unloads).toBe(1)
    // no further unloads with nothing drafted
    await wait(60)
    expect(unloads).toBe(1)
  })
})
