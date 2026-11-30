import { describe, expect, it } from 'vitest'
import { citedBriefDraft, findBriefSources, indexBrief } from '../src/main/briefSearch'
import { withBriefAnswers } from '../src/main/notes/briefAnswers'
import { createCalendarAlerts } from '../src/main/calendarAlerts'
import type { CalEvent } from '../src/main/calendar'
import { spokenQuestion, validMeetingZone } from '../src/shared/liveBrief'

describe('live brief', () => {
  it('returns a bounded list of traceable excerpts and ignores unrelated conversational words', () => {
    const index = indexBrief('Early payment discounts are 2 percent.\n\nAcme payment terms are net 30 days.\n\nBeta payment terms are net 60 days.')
    expect(findBriefSources(index, 'What are the payment terms?', 'We are reviewing Acme.')[0])
      .toEqual({ id: 2, text: 'Acme payment terms are net 30 days.' })
    expect(findBriefSources(index, 'What is the weather?', 'Acme payment terms')).toEqual([])
    expect(indexBrief('a '.repeat(1000)).every(source => source.text.length <= 720)).toBe(true)
  })

  it('returns the amount with its Markdown heading and saves the quoted evidence without a model draft', () => {
    const index = indexBrief('# Brief\n\n## Pilot budget\n\nThe pilot budget is €12,500.')
    const question = 'What is the pilot budget?'
    const sources = findBriefSources(index, question, '')
    expect(sources).toEqual([{ id: 1, text: '## Pilot budget\nThe pilot budget is €12,500.' }])
    expect(withBriefAnswers('Call summary', [{ id: 1, name: 'pilot.md', question, sources, draft: null }]))
      .toContain('**From pilot.md \\[1\\]:** “## Pilot budget The pilot budget is €12,500.”')
  })

  it('finds a completed question and requires valid excerpt citations in the draft', () => {
    expect(spokenQuestion('Okay. How long is the trial? We can also')).toBe('How long is the trial?')
    expect(spokenQuestion('How long is the trial')).toBeUndefined()
    const sources = [{ id: 7, text: 'The trial lasts two weeks.' }]
    expect(citedBriefDraft('Two weeks [7].', sources)).toEqual({ text: 'Two weeks [7].', citations: [7] })
    expect(citedBriefDraft('One week [1].', sources)).toBeNull()
    expect(citedBriefDraft('Two weeks.', sources)).toBeNull()
    expect(validMeetingZone('Africa/Accra')).toBe(true)
    expect(validMeetingZone('Europe/Paris')).toBe(true)
    expect(validMeetingZone('Europe/Ghana')).toBe(false)
  })
})

it('alerts once per upcoming occurrence, skipping declined, started, disabled and all-day events', async () => {
  const now = Date.UTC(2026, 10, 24, 12)
  let enabled = false
  const event = (id: string, start: number, extra: Partial<CalEvent> = {}): CalEvent => ({
    id, title: id, start, end: start + 30 * 60_000, attendees: [], url: null, ...extra,
  })
  const start = now + 4 * 60_000
  let events = [event('work', start, { aliases: ['copy'] }), event('declined', start, { declined: true }),
    event('started', now), event('later', now + 600_000), event('all-day', start, { end: start + 86_400_000 })]
  const notices: CalEvent[] = []
  const check = createCalendarAlerts({ now: () => now, enabled: () => enabled, read: async () => events, show: e => notices.push(e) })
  await check()
  expect(notices).toEqual([])
  enabled = true
  await check()
  events = [event('copy', start)]
  await check()
  expect(notices.map(e => e.id)).toEqual(['work'])
})
