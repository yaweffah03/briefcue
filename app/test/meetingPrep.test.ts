import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPrep, carryOver, eventSeries, nextSteps, previousMeeting, syncFolder } from '../src/main/meetingPrep'
import { openStore, type Meeting, type Store } from '../src/main/store'

const dirs: string[] = [], stores: Store[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-prep-')); dirs.push(d); return d }
const fresh = () => { const s = openStore(join(tmp(), 'yogurt.db')); stores.push(s); return s }
afterEach(() => { stores.splice(0).forEach(s => s.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })

const DAY = 86_400_000
const meeting = (o: Partial<Meeting> & { id: string; startedAt: number }): Meeting => ({
  title: o.id, endedAt: o.startedAt + 1000, eventId: null, app: null, attendees: [], state: 'done', language: null, titleSource: 'user', ...o,
})

describe('a meeting series', () => {
  it("is an event's id without its start time", () => {
    expect(eventSeries('5A1F-77:B2C9:2026-11-30T10:00:00Z')).toBe('5A1F-77:B2C9')
    expect(eventSeries('abc123@google.com|2026-11-30T10:00:00.000Z')).toBe('abc123@google.com')
    expect(eventSeries('launch')).toBeNull()
    expect(eventSeries(null)).toBeNull()
  })

  it('finds earlier meetings of the series in the database, even with characters SQL treats specially', () => {
    const store = fresh()
    const make = (eventId: string, startedAt: number) => store.createMeeting({ title: eventId, startedAt, endedAt: startedAt + 1000, eventId, app: null, attendees: [], state: 'done' })
    make('weekly_100%:2026-11-16T10:00:00Z', 1 * DAY)
    make('weekly_100%:2026-11-23T10:00:00Z', 8 * DAY)
    make('weeklyX100X:2026-11-23T10:00:00Z', 8 * DAY)
    make('other:2026-11-23T10:00:00Z', 8 * DAY)
    expect(store.meetingsOfEventSeries('weekly_100%', 20 * DAY).map(m => m.eventId))
      .toEqual(['weekly_100%:2026-11-23T10:00:00Z', 'weekly_100%:2026-11-16T10:00:00Z'])
  })
})

describe('next steps from last time', () => {
  it('are the bullets that name who will do what, whatever the language of the heading', () => {
    expect(nextSteps('## Summary\n- We talked.\n\n## Next steps\n- **Ama Owusu:** Send the contract, by Friday.\n- **You:** Book the room.')).toEqual(['Ama Owusu: Send the contract, by Friday.', 'You: Book the room.'])
    expect(nextSteps('## Résumé\n- On a parlé.\n\n## Prochaines étapes\n- **Paul:** Envoyer le devis.')).toEqual(['Paul: Envoyer le devis.'])
    // no next steps section: a summary that bolds a word is not one
    expect(nextSteps('## Summary\n- **Budget:** €12,500.\n- The launch moved to April.')).toEqual([])
    expect(nextSteps('## Summary\n- We agreed on the budget.\n\n## Decisions\n- Nothing was decided.')).toEqual([])
    expect(nextSteps('## Next steps\n- **Ama:** Send it.\n\n## Summary\n- We talked.')).toEqual([])
  })
})

describe('the meeting before this one', () => {
  const own = new Set(['me@example.com'])
  const ama = { name: 'Ama Owusu', email: 'ama@example.com' }, me = { name: 'Me', email: 'me@example.com' }
  const now = meeting({ id: 'now', startedAt: 30 * DAY, eventId: 'weekly:2026-12-01T10:00:00Z', attendees: [ama, me], state: 'prepared' })

  it("is the series' last finished meeting, else the latest with the same people (not counting me)", () => {
    const series = [meeting({ id: 'week-3', startedAt: 23 * DAY, eventId: 'weekly:2026-11-24T10:00:00Z' })]
    const recent = [meeting({ id: 'lunch', startedAt: 28 * DAY, attendees: [ama] }), meeting({ id: 'all-hands', startedAt: 29 * DAY, attendees: [me] })]
    expect(previousMeeting(now, series, recent, own)).toMatchObject({ meeting: { id: 'week-3' }, how: 'series' })
    expect(previousMeeting(now, [], recent, own)).toMatchObject({ meeting: { id: 'lunch' }, how: 'people' })
    // still recording, or later: not before
    expect(previousMeeting(now, [], [meeting({ id: 'live', startedAt: 29 * DAY, attendees: [ama], state: 'recording' })], own)).toBeNull()
  })

  it("says who is coming, when each was last met, and what last time came to", () => {
    const recent = [meeting({ id: 'lunch', title: 'Lunch', startedAt: 28 * DAY, attendees: [ama] })]
    const prep = buildPrep({
      meeting: { ...now, attendees: [ama, me, { name: 'New Person', email: 'new@example.com' }] }, series: [], recent, own,
      notes: id => id === 'lunch' ? '## Next steps\n- **Ama Owusu:** Share the deck.' : '', carriedFrom: null, folder: null,
    })
    expect(prep).toEqual({
      people: [{ name: 'Ama Owusu', email: 'ama@example.com', lastMet: 28 * DAY }, { name: 'New Person', email: 'new@example.com', lastMet: null }],
      last: { meetingId: 'lunch', title: 'Lunch', startedAt: 28 * DAY, how: 'people', nextSteps: ['Ama Owusu: Share the deck.'] },
      carriedFrom: null, folder: null,
    })
  })
})

describe('documents for a series', () => {
  it("carry over from the series' last meeting once, with its folder, but never into a finished meeting", () => {
    const store = fresh()
    const make = (startedAt: number, state: Meeting['state']) => store.createMeeting({ title: 'Weekly', startedAt, endedAt: null, eventId: `weekly:${new Date(startedAt).toISOString()}`, app: null, attendees: [], state })
    const before = make(Date.UTC(2026, 10, 24, 10), 'done')
    store.addBriefDocument(before.id, 'pilot.pdf', 'The pilot budget is €12,500.')
    store.addBriefDocument(before.id, 'from-folder.md', 'kept by the folder', { fromFolder: true, mtime: 1 })
    store.setBriefFolder(before.id, '/Users/someone/Pilot')
    const next = make(Date.UTC(2026, 11, 1, 10), 'prepared')
    const series = store.meetingsOfEventSeries('weekly', next.startedAt)
    expect(carryOver(store, next, series)?.id).toBe(before.id)
    // the folder brings its own documents when it is read; the ones added by hand are copied
    expect(store.briefDocuments(next.id).map(d => d.name)).toEqual(['pilot.pdf'])
    expect(store.briefFolder(next.id)).toBe('/Users/someone/Pilot')
    expect(store.briefCarriedFrom(next.id)).toBe(before.id)
    // removed by hand: not brought back
    store.removeBriefDocument(next.id, store.briefDocuments(next.id)[0].id)
    store.setBriefFolder(next.id, null)
    expect(carryOver(store, next, series)).toBeNull()
    expect(store.briefDocuments(next.id)).toEqual([])
    const old = make(Date.UTC(2026, 11, 2, 10), 'done')
    expect(carryOver(store, old, store.meetingsOfEventSeries('weekly', old.startedAt))).toBeNull()
  })
})

describe('a folder of documents', () => {
  it('stays in step: new files come in, changed ones are read again, gone ones go, documents added by hand stay', async () => {
    const store = fresh(), folder = join(tmp(), 'Pilot')
    mkdirSync(folder)
    const m = store.createMeeting({ title: 'Pilot', startedAt: 1000, endedAt: null, eventId: null, app: null, attendees: [], state: 'prepared' })
    writeFileSync(join(folder, 'budget.md'), 'The budget is €12,500.')
    writeFileSync(join(folder, 'team.txt'), 'Ama leads delivery.')
    writeFileSync(join(folder, 'photo.png'), 'not a document')
    writeFileSync(join(folder, '.hidden.md'), 'hidden')
    mkdirSync(join(folder, 'old'))
    writeFileSync(join(folder, 'old', 'archive.md'), 'in a subfolder')
    store.addBriefDocument(m.id, 'team.txt', 'My own copy of the team page.')
    store.setBriefFolder(m.id, folder)
    expect(await syncFolder(store, m.id)).toEqual({ added: ['budget.md'], updated: [], removed: [], failed: [] })
    expect(store.briefDocuments(m.id).map(d => [d.name, d.fromFolder])).toEqual([['team.txt', false], ['budget.md', true]])

    // nothing changed: nothing read
    expect(await syncFolder(store, m.id)).toEqual({ added: [], updated: [], removed: [], failed: [] })
    writeFileSync(join(folder, 'budget.md'), 'The budget is €15,000.')
    utimesSync(join(folder, 'budget.md'), new Date(), new Date(Date.now() + 5000))
    writeFileSync(join(folder, 'agenda.md'), '1. Budget')
    const second = await syncFolder(store, m.id)
    expect(second).toMatchObject({ added: ['agenda.md'], updated: ['budget.md'] })
    expect(store.briefDocuments(m.id).find(d => d.name === 'budget.md')?.text).toBe('The budget is €15,000.')
    unlinkSync(join(folder, 'agenda.md'))
    expect(await syncFolder(store, m.id)).toMatchObject({ removed: ['agenda.md'] })

    // moved or unplugged: the documents stay as they were
    rmSync(folder, { recursive: true })
    expect(await syncFolder(store, m.id)).toMatchObject({ missing: true })
    expect(store.briefDocuments(m.id).map(d => d.name)).toEqual(['team.txt', 'budget.md'])
  })

  it('keeps to ten documents in all', async () => {
    const store = fresh(), folder = tmp()
    const m = store.createMeeting({ title: 'Big', startedAt: 1000, endedAt: null, eventId: null, app: null, attendees: [], state: 'prepared' })
    for (let i = 0; i < 12; i++) writeFileSync(join(folder, `doc-${String(i).padStart(2, '0')}.md`), `Document ${i}`)
    store.setBriefFolder(m.id, folder)
    const result = await syncFolder(store, m.id)
    expect(result.added).toHaveLength(10)
    expect(result.failed.map(f => f.error)).toEqual(['too-many', 'too-many'])
  })
})
