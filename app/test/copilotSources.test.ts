import { describe, expect, it } from 'vitest'
import { briefPrompt } from '../src/main/briefSearch'
import { combineSources, createTranscriptSearch, findPastMeetings, RECENT_MS, transcriptChunks } from '../src/main/copilotSources'
import { withBriefAnswers } from '../src/main/notes/briefAnswers'
import { toVector, VectorIndex } from '../src/main/library/vectors'
import { looksBack, sourceLabel } from '../src/shared/liveBrief'

/** a stand-in for EmbeddingGemma: one axis per subject, so talk about the same thing points the same way */
const SUBJECTS = [['budget', 'cost', 'euros', 'coûte'], ['launch', 'release'], ['weekend', 'hiking', 'game'], ['standup', 'retro'], ['rain', 'weather']]
const vector = (text: string) => toVector([...SUBJECTS.map(words => words.some(w => text.toLowerCase().includes(w)) ? 1 : 0), 0.15], 6)

const line = (track: 'me' | 'them', startMs: number, text: string, speaker: string | null = null) => ({ track, speaker, startMs, endMs: startMs + 4000, text })

describe('this meeting so far', () => {
  it("quotes stretches of talk with who said them, leaving out the last half minute (the question itself)", () => {
    const lines = [
      line('them', 0, 'The pilot budget is twelve thousand euros.', 'Ama Owusu'),
      line('me', 5000, 'Great, and in two payments?'),
      line('them', 120_000, 'What did we say about the budget?', 'Ama Owusu'),
    ]
    expect(transcriptChunks(lines)).toEqual([{ startMs: 0, endMs: 9000, text: 'Ama Owusu: The pilot budget is twelve thousand euros.\nYou: Great, and in two payments?' }])
    expect(RECENT_MS).toBe(30_000)
    // long talk becomes several stretches
    const many = Array.from({ length: 20 }, (_, i) => line('them', i * 10_000, `Point number ${i} about the launch plan and what comes next.`))
    expect(transcriptChunks([...many, line('me', 400_000, 'ok')]).length).toBeGreaterThan(2)
  })

  it('finds what was said by meaning, embeds each stretch once, and falls back to shared words', async () => {
    const lines = [
      line('them', 0, 'We agreed the pilot costs twelve thousand euros.', 'Ama'),
      ...Array.from({ length: 12 }, (_, i) => line('them', 10_000 + i * 6000, `Small talk ${i}: the weekend hiking trip was lovely and long.`, 'Paul')),
      line('them', 200_000, 'So how much is it again?', 'Paul'),
    ]
    let embedded = 0
    const search = createTranscriptSearch({ embedder: { ready: () => true, docs: async items => { embedded += items.length; return items.map(i => vector(i.text)) } } })
    const found = await search('m', lines, 'How much does it cost?', vector('cost'))
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'transcript', atMs: 0, text: expect.stringContaining('Ama: We agreed the pilot costs twelve thousand euros.') })
    const first = embedded
    await search('m', lines, 'What was the budget?', vector('budget'))
    expect(embedded).toBe(first)
    // no model: two shared words are needed
    const words = createTranscriptSearch({})
    expect((await words('m', lines, 'What did Ama say the pilot costs?'))[0]?.atMs).toBe(0)
    expect(await words('m', lines, 'Is it raining?')).toEqual([])
  })
})

describe('past meetings', () => {
  const meetings = [
    { id: 'kickoff', title: 'Pilot kickoff', startedAt: Date.UTC(2026, 10, 3, 12), attendees: [] },
    { id: 'retro', title: 'Team retro', startedAt: Date.UTC(2026, 10, 10, 12), attendees: [] },
  ]
  const chunks = [
    { id: 1, meetingId: 'kickoff', startMs: 60_000, endMs: 90_000, text: 'Ama: the pilot budget is twelve thousand euros, in two payments.', speakers: ['Ama'] },
    { id: 2, meetingId: 'kickoff', startMs: 90_000, endMs: 120_000, text: 'Paul: and the budget needs sign-off from finance.', speakers: ['Paul'] },
    { id: 3, meetingId: 'retro', startMs: 0, endMs: 30_000, text: 'Ama: standups ran long, we cap them at fifteen minutes.', speakers: ['Ama'] },
    { id: 4, meetingId: 'live-now', startMs: 0, endMs: 30_000, text: 'Ama: the budget is what we discuss today.', speakers: ['Ama'] },
  ]
  const index = new VectorIndex()
  for (const id of ['kickoff', 'retro', 'live-now']) index.set(id, chunks.filter(c => c.meetingId === id).map(c => ({ id: c.id, vector: vector(c.text) })))
  const library = { finished: () => meetings, chunks: (ids: number[]) => chunks.filter(c => ids.includes(c.id)) }

  it('gives the closest stretch of each finished meeting, with its title and day', () => {
    const found = findPastMeetings({ library, vectors: () => index }, 'What budget did we agree?', vector('budget'))
    expect(found).toEqual([{ id: 0, kind: 'meeting', text: 'Ama: the pilot budget is twelve thousand euros, in two payments.', title: 'Pilot kickoff', startedAt: meetings[0].startedAt, atMs: 60_000 }])
    expect(sourceLabel(found[0], '', 'en-GB')).toBe('Pilot kickoff · 3 Nov')
    // nothing close, or no model: none
    expect(findPastMeetings({ library, vectors: () => index }, 'Is it raining?', vector('rain'))).toEqual([])
    expect(findPastMeetings({ library, vectors: () => index }, 'What budget?', undefined)).toEqual([])
  })

  it('scores closeness so weak matches can be left out', () => {
    const scored = index.topScored(vector('budget'), 4)
    expect(scored[0].s).toBeCloseTo(1, 5)
    expect(scored.at(-1)!.s).toBeLessThan(0.1)
  })
})

describe('putting the sources together', () => {
  it('numbers documents, this meeting and past meetings in one list, and tells the model where each is from', () => {
    const sources = combineSources(
      [{ id: 7, text: 'The pilot budget is €12,500.', doc: 'pilot.pdf', heading: 'Budget' }],
      [{ id: 0, kind: 'transcript', text: 'Ama: in two payments', atMs: 65_000 }],
      [{ id: 0, kind: 'meeting', text: 'Finance signed off.', title: 'Pilot kickoff', startedAt: Date.UTC(2026, 10, 3, 12) }],
    )
    expect(sources.map(s => s.id)).toEqual([1, 2, 3])
    const prompt = JSON.parse(briefPrompt('What is the budget?', '', sources).split('\n').at(-1)!)
    expect(prompt.excerpts.map((e: { from: string }) => e.from)).toEqual(['pilot.pdf', 'This meeting · 1:05', 'Pilot kickoff · Nov 3'])
    const summary = withBriefAnswers('', [{ id: 1, name: 'pilot.pdf', question: 'What is the budget?', sources, draft: { text: '€12,500, in two payments [1][2].', citations: [1, 2] } }])
    expect(summary).toContain('## Answers from the meeting copilot')
    expect(summary).toContain('**Source:** pilot.pdf \\[1\\] · Budget · “The pilot budget is €12,500.”')
    expect(summary).toContain('**Source:** This meeting · 1:05 \\[2\\] · “Ama: in two payments”')
  })

  it('knows a question about what was said before, in English and French', () => {
    for (const q of ['What did we decide last time?', 'Remind me what Ama said', 'Did we agree on the date?', "Qu'est-ce qu'on avait décidé la dernière fois ?", 'On en a déjà parlé ?'])
      expect(looksBack(q)).toBe(true)
    for (const q of ['How much does it cost?', 'How was your weekend?', 'Il y avait un avantage ?'])
      expect(looksBack(q)).toBe(false)
  })
})
