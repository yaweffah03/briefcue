import { describe, expect, it } from 'vitest'
import { DRAFT_START_MS, DRAFT_WRITE_MS, describeDraft, draftBriefAnswer } from '../src/main/briefDraft'
import { createQueue } from '../src/main/notes/queue'
import type { NotesModel } from '../src/main/notes/model'

const sources = [{ id: 1, heading: 'Pilot budget', text: 'The pilot budget is €12,500.' }]
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** a notes model that takes loadMs to load and writes reply over writeMs, stopping where it is when its signal fires */
function model(o: { loadMs?: number; writeMs?: number; reply?: string; error?: Error } = {}): Pick<NotesModel, 'llm'> {
  return {
    llm: async (signal?: AbortSignal) => {
      await wait(o.loadMs ?? 0)
      return {
        contextSize: 16_384, count: async () => [], readAhead: async () => {},
        chat: async () => {
          if (o.error) throw o.error
          const end = Date.now() + (o.writeMs ?? 0)
          while (Date.now() < end && !signal?.aborted) await wait(2)
          return signal?.aborted ? '€12,' : (o.reply ?? 'The pilot budget is €12,500 [1].')
        },
      }
    },
  }
}
const draft = (o: { model: Pick<NotesModel, 'llm'>; queue?: ReturnType<typeof createQueue>; startMs?: number; writeMs?: number; active?: () => boolean }) =>
  draftBriefAnswer({ queue: o.queue ?? createQueue({ recording: () => true, smallMac: false }), model: o.model, active: o.active ?? (() => true),
    meetingId: 'm', question: 'What is the pilot budget?', recent: '', sources, startMs: o.startMs, writeMs: o.writeMs })

describe('live brief drafts', () => {
  it('gives a cold model load its own time, apart from writing', async () => {
    expect(DRAFT_START_MS).toBeGreaterThanOrEqual(45_000) // 30 s measured for a cold gemma-4-E4B load
    expect(DRAFT_WRITE_MS).toBeGreaterThanOrEqual(15_000)
    // scaled down: a load longer than the writing budget still gets its draft
    const result = await draft({ model: model({ loadMs: 60, writeMs: 5 }), startMs: 200, writeMs: 30 })
    expect(result).toMatchObject({ draft: { text: 'The pilot budget is €12,500 [1].', citations: [1] } })
    expect(result.timings.loadMs).toBeGreaterThanOrEqual(50)
    expect(describeDraft(result)).toMatch(/^Live brief draft ready \(queue \d\.\d s, load 0\.\d s, write 0\.\d s\)$/)
  })

  it('says the model load ran out the time, instead of returning nothing silently', async () => {
    const result = await draft({ model: model({ loadMs: 60 }), startMs: 20 })
    expect(result).toMatchObject({ failure: 'start-timeout', detail: 'loading the notes model' })
    expect(describeDraft(result)).toMatch(/^Live brief draft failed: start-timeout – loading the notes model \(queue .*, load 0\.\d s\)$/)
  })

  it('stops a slow answer and says so, with what it had written', async () => {
    const result = await draft({ model: model({ writeMs: 500 }), writeMs: 20 })
    expect(result).toMatchObject({ failure: 'write-timeout', detail: 'partial: €12,' })
  })

  it('names the reason when the model answers without usable citations', async () => {
    expect(await draft({ model: model({ reply: 'UNKNOWN' }) })).toMatchObject({ failure: 'unknown', detail: 'UNKNOWN' })
    expect(await draft({ model: model({ reply: 'It is €12,500.' }) })).toMatchObject({ failure: 'uncited', detail: 'It is €12,500.' })
    expect(await draft({ model: model({ reply: 'It is €12,500 [4].' }) })).toMatchObject({ failure: 'uncited' })
    expect(await draft({ model: model({ error: new Error('engine crashed') }) })).toMatchObject({ failure: 'error', detail: 'engine crashed' })
  })

  it('reports work the queue never ran or stopped, and a meeting that ended', async () => {
    const noModel = createQueue({ recording: () => true, smallMac: false, modelReady: () => false })
    expect(await draft({ model: model(), queue: noModel })).toMatchObject({ failure: 'not-started' })
    // a small Mac runs no model work while it records
    expect(await draft({ model: model(), queue: createQueue({ recording: () => true, smallMac: true }) })).toMatchObject({ failure: 'not-started' })

    const queue = createQueue({ recording: () => true, smallMac: false })
    const running = draft({ model: model({ writeMs: 500 }), queue })
    await wait(20)
    queue.stopLive('m')
    expect(await running).toMatchObject({ failure: 'stopped' })

    expect(await draft({ model: model(), active: () => false })).toMatchObject({ failure: 'meeting-ended' })
  })
})
