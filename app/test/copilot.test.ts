import { describe, expect, it } from 'vitest'
import { createCopilot } from '../src/main/copilot'
import { draftBriefAnswer, type DraftResult } from '../src/main/briefDraft'
import { createQueue } from '../src/main/notes/queue'
import { detectQuestion, type BriefDraft, type BriefSource, type CopilotSources, type CopilotState } from '../src/shared/liveBrief'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const BUDGET: BriefSource = { id: 1, heading: 'Pilot budget', text: 'The pilot budget is €12,500.' }

describe('hearing a question', () => {
  it('takes questions without a question mark, in English and French, and leaves statements and orders', () => {
    expect(detectQuestion('How much does it cost')).toBe('How much does it cost')
    expect(detectQuestion('OK thanks. Walk me through the pricing')).toBe('Walk me through the pricing')
    expect(detectQuestion('Is there a discount for nonprofits')).toBe('Is there a discount for nonprofits')
    expect(detectQuestion('Tell me about the security model')).toBe('Tell me about the security model')
    expect(detectQuestion('Combien coûte le pilote')).toBe('Combien coûte le pilote')
    expect(detectQuestion('Qui est responsable de la livraison')).toBe('Qui est responsable de la livraison')
    expect(detectQuestion('It went well. How long is the trial? We can also')).toBe('How long is the trial?')
    expect(detectQuestion('Okay, so what about the budget')).toBe('Okay, so what about the budget')
    expect(detectQuestion('Et combien de temps dure le pilote')).toBe('Et combien de temps dure le pilote')
    // cut off mid-phrase: the rest is still coming
    expect(detectQuestion('And what about the')).toBeUndefined()
    for (const statement of ['What I mean is we need more time', 'Do it now please', "The budget is fine. We're done.", 'Yes', 'How so'])
      expect(detectQuestion(statement)).toBeUndefined()
  })
})

/** a copilot over stubs; drafts run through draft() so a test controls them */
function setup(o: { draft?: (x: Parameters<Parameters<typeof createCopilot>[0]['draft']>[0]) => Promise<DraftResult>; off?: string; found?: BriefSource[]; saved?: BriefDraft | null; docs?: Array<{ name: string; text: string }> } = {}) {
  const sent: CopilotState[] = []
  const finds: Array<{ question: string; use: CopilotSources }> = []
  let chosen: CopilotSources = { transcript: true, meetings: true }
  const saved: Array<{ question: string }> = []
  const drafts = new Map<number, BriefDraft>()
  let clock = 0
  const copilot = createCopilot({
    docs: () => o.docs ?? [{ name: 'pilot.md', text: 'brief' }],
    find: async (_id, _text, question, _recent, use) => { finds.push({ question, use }); return o.found ?? (/budget|cost|coûte|pilot/i.test(question) ? [BUDGET] : []) },
    sources: () => chosen,
    setSources: next => { chosen = next },
    save: (_id, answer) => { saved.push(answer); return saved.length },
    savedDraft: (_id, entryId) => o.saved ?? drafts.get(entryId) ?? null,
    saveDraft: (_id, entryId, draft) => { drafts.set(entryId, draft) },
    active: () => true,
    recent: () => '',
    draftsOff: () => o.off,
    draft: o.draft ?? (async x => { x.onToken('€12,500 '); x.onToken('[1].'); return { draft: { text: '€12,500 [1].', citations: [1] }, timings: {} } }),
    send: state => { sent.push(structuredClone(state)) },
    now: () => clock,
  })
  const line = (track: 'me' | 'them', text: string, startMs = clock) => ({ meetingId: 'm', track, startMs, endMs: startMs + 1000, text })
  return { copilot, sent, saved, drafts, finds, line, advance: (ms: number) => { clock += ms }, last: () => sent.at(-1)! }
}

describe('the meeting copilot', () => {
  it("answers the other side's question, quotes first and the drafted answer after", async () => {
    const { copilot, sent, line, last } = setup()
    copilot.onSegment(line('them', 'How much does the pilot cost'))
    await wait(150)
    const states = sent.filter(s => s.answer)
    expect(states[0].answer).toMatchObject({ question: 'How much does the pilot cost', status: 'drafting', sources: [BUDGET], draft: null })
    expect(last().answer).toMatchObject({ status: 'done', draft: { text: '€12,500 [1].', citations: [1] }, writing: '' })
  })

  it("leaves my own questions in a call, and answers them when there is no call audio (in person)", async () => {
    const inPerson = setup()
    inPerson.copilot.onSegment(inPerson.line('me', 'What is the pilot budget'))
    await wait(20)
    expect(inPerson.saved.map(s => s.question)).toEqual(['What is the pilot budget'])

    const call = setup()
    call.copilot.onSegment(call.line('them', 'Thanks for joining.'))
    call.advance(5000)
    call.copilot.onSegment(call.line('me', 'What is the pilot budget'))
    await wait(20)
    expect(call.saved).toEqual([])
    // asked by typing, it is answered
    await call.copilot.ask('m', 'What is the pilot budget')
    expect(call.saved).toHaveLength(1)
  })

  it('asks once for a question heard early and then in its final line, and joins a question split over two lines', async () => {
    const { copilot, saved, line, advance } = setup()
    copilot.onPartial({ meetingId: 'm', track: 'them', text: 'So how much does the pilot cost?' })
    advance(3000)
    copilot.onSegment(line('them', 'So how much does the pilot cost?'))
    await wait(20)
    expect(saved.map(s => s.question)).toEqual(['So how much does the pilot cost?'])

    advance(20_000)
    copilot.onSegment(line('them', 'And what about the', 40_000))
    copilot.onSegment(line('them', 'pilot budget for next year', 41_200))
    await wait(20)
    expect(saved.at(-1)!.question).toBe('And what about the pilot budget for next year')
  })

  it('keeps the current answer when a heard question has nothing in the brief; a typed one says so', async () => {
    const { copilot, line, advance, last } = setup()
    copilot.onSegment(line('them', 'What is the pilot budget'))
    await wait(20)
    advance(5000)
    copilot.onSegment(line('them', 'How was your weekend'))
    await wait(20)
    expect(last().answer?.question).toBe('What is the pilot budget')
    await copilot.ask('m', 'How was your weekend')
    expect(last().answer).toMatchObject({ question: 'How was your weekend', sources: [], status: 'done' })
    // the question with no passage didn't hold back the next one
    advance(500)
    copilot.onSegment(line('them', 'What is the pilot budget again', 60_000))
    await wait(20)
    expect(last().answer?.question).toBe('What is the pilot budget again')
  })

  it('streams the answer as it is written, and never shows UNKNOWN', async () => {
    let release!: () => void
    const { copilot, sent } = setup({ draft: async x => {
      x.onToken('The pilot ')
      await wait(120)
      x.onToken('budget is €12,500 [1].')
      await new Promise<void>(r => { release = r })
      return { draft: { text: 'The pilot budget is €12,500 [1].', citations: [1] }, timings: {} }
    } })
    void copilot.ask('m', 'What is the pilot budget?')
    await wait(300)
    const written = sent.map(s => s.answer?.writing).filter(Boolean)
    expect(written).toEqual(['The pilot ', 'The pilot budget is €12,500 [1].'])
    release()
    await wait(10)

    const unknown = setup({ draft: async x => { x.onToken('UNK'); x.onToken('NOWN'); await wait(150); return { failure: 'unknown', detail: 'UNKNOWN', timings: {} } } })
    await unknown.copilot.ask('m', 'What is the pilot budget?')
    await wait(200)
    expect(unknown.sent.every(s => !s.answer?.writing)).toBe(true)
    expect(unknown.last().answer).toMatchObject({ status: 'done', draft: null })
  })

  it('lets the newest question win: the older draft is cancelled and never overwrites the newer answer', async () => {
    const cancelled: boolean[] = []
    const { copilot, last } = setup({ draft: async x => {
      await new Promise(r => setTimeout(r, x.question.includes('first') ? 200 : 20))
      cancelled.push(x.cancel.aborted)
      return x.cancel.aborted ? { failure: 'superseded', timings: {} } : { draft: { text: `${x.question} [1]`, citations: [1] }, timings: {} }
    } })
    void copilot.ask('m', 'The first pilot question?')
    await wait(10)
    void copilot.ask('m', 'The second pilot question?')
    await wait(300)
    expect(cancelled.sort()).toEqual([false, true])
    expect(last().answer).toMatchObject({ question: 'The second pilot question?', draft: { text: 'The second pilot question? [1]' } })
  })

  it('shows quotes only when drafts are off, reuses a saved draft, and stops with the meeting', async () => {
    const off = setup({ off: 'the notes model is not downloaded yet' })
    await off.copilot.ask('m', 'Pilot budget?')
    expect(off.last().answer).toMatchObject({ status: 'done', draft: null })

    const again = setup({ saved: { text: 'Saved [1].', citations: [1] }, draft: async () => { throw new Error('should not draft') } })
    await again.copilot.ask('m', 'Pilot budget?')
    expect(again.last().answer).toMatchObject({ status: 'done', draft: { text: 'Saved [1].' } })

    const stopping = setup({ draft: async x => { await wait(100); return { draft: { text: 'Late [1].', citations: [1] }, timings: {} } } })
    void stopping.copilot.ask('m', 'Pilot budget?')
    await wait(10)
    stopping.copilot.stop('m')
    await wait(150)
    expect(stopping.last().answer).toMatchObject({ status: 'done', draft: null })
  })

  it('notes questions with answering off, and keeps that choice when the brief changes', async () => {
    const { copilot, saved, line, last } = setup()
    copilot.setAuto('m', false)
    copilot.onSegment(line('them', 'What is the pilot budget'))
    await wait(20)
    expect(saved).toEqual([])
    expect(last()).toMatchObject({ auto: false, detected: 'What is the pilot budget', answer: null })
    copilot.reset('m')
    expect(last()).toMatchObject({ auto: false, detected: '', answer: null })
  })
})

describe('what the copilot answers from', () => {
  it('looks in this meeting and past meetings for a typed question, and for a heard one only when it looks back', async () => {
    const { copilot, finds, line, advance } = setup()
    await copilot.ask('m', 'What is the pilot budget?')
    copilot.onSegment(line('them', 'What is the pilot budget for next year'))
    advance(5000)
    copilot.onSegment(line('them', 'What did we decide last time about the pilot', 10_000))
    await wait(20)
    expect(finds).toEqual([
      { question: 'What is the pilot budget?', use: { transcript: true, meetings: true } },
      { question: 'What is the pilot budget for next year', use: { transcript: false, meetings: false } },
      { question: 'What did we decide last time about the pilot', use: { transcript: true, meetings: true } },
    ])
  })

  it('answers without documents from what was said, and keeps the choice of sources', async () => {
    const { copilot, finds, line, advance, last } = setup({ docs: [] })
    // heard small talk with no documents: nothing to look in
    copilot.onSegment(line('them', 'What is the pilot budget for next year'))
    await wait(20)
    expect(finds).toEqual([])
    advance(5000)
    copilot.onSegment(line('them', 'Remind me what we agreed for the pilot', 10_000))
    await wait(20)
    expect(finds.map(f => f.question)).toEqual(['Remind me what we agreed for the pilot'])
    copilot.setSources('m', { transcript: true, meetings: false })
    expect(last().sources).toEqual({ transcript: true, meetings: false })
    await copilot.ask('m', 'What did Ama say about the pilot?')
    expect(finds.at(-1)!.use).toEqual({ transcript: true, meetings: false })
    copilot.setSources('m', { transcript: false, meetings: false })
    expect(await copilot.ask('m', 'What did Ama say about the pilot?')).toBeNull()
  })

  it('names an answer for where its best passage is from', async () => {
    const said = setup({ found: [{ id: 1, kind: 'transcript', text: 'Ama: the pilot is €12,500', atMs: 754_000 }] })
    expect(await said.copilot.ask('m', 'What did Ama say?')).toMatchObject({ name: 'This meeting · 12:34' })
  })
})

describe('a draft replaced by a newer question', () => {
  it('stops waiting or writing and says it was superseded, passing on what it wrote', async () => {
    const tokens: string[] = []
    const cancel = new AbortController()
    const model = { llm: async (signal?: AbortSignal) => ({
      contextSize: 1, count: async () => [], readAhead: async () => {},
      chat: async (_p: string, onToken: (t: string) => void) => {
        onToken('€12,')
        while (!signal?.aborted) await wait(2)
        return '€12,'
      },
    }) }
    const running = draftBriefAnswer({ queue: createQueue({ recording: () => true, smallMac: false }), model, active: () => true,
      meetingId: 'm', question: 'Budget?', recent: '', sources: [BUDGET], cancel: cancel.signal, onToken: t => tokens.push(t) })
    await wait(20)
    cancel.abort()
    expect(await running).toMatchObject({ failure: 'superseded', detail: 'partial: €12,' })
    expect(tokens).toEqual(['€12,'])

    const waiting = new AbortController()
    waiting.abort()
    expect(await draftBriefAnswer({ queue: createQueue({ recording: () => true, smallMac: false }), model, active: () => true,
      meetingId: 'm', question: 'Budget?', recent: '', sources: [BUDGET], cancel: waiting.signal })).toMatchObject({ failure: 'superseded' })
  })
})
