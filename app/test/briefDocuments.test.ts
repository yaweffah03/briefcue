import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { docxXmlText, MAX_DOCUMENT_CHARS, pdfLinesText, readBriefFile } from '../src/main/briefFiles'
import { findBriefSources, indexBriefs } from '../src/main/briefSearch'
import { openStore, type Store } from '../src/main/store'

const fixture = (name: string) => join(import.meta.dirname, 'fixtures', name)
const dirs: string[] = [], stores: Store[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-brief-docs-')); dirs.push(d); return d }
afterEach(() => { stores.splice(0).forEach(s => s.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })

describe('reading meeting documents on this computer', () => {
  it('reads the text of PDF and Word files', async () => {
    expect(await readBriefFile(fixture('brief-pricing.pdf'))).toEqual({ text: 'Pricing\n\nThe annual licence costs 4,800 euros per team, billed each January.' })
    expect(await readBriefFile(fixture('brief-team.docx'))).toEqual({ text: 'Team\n\nAma Owusu leads delivery and Paul Martin owns quality assurance.' })
  })

  it('says why a file was not read', async () => {
    const dir = tmp()
    const file = (name: string, content: string | Buffer) => { const path = join(dir, name); writeFileSync(path, content); return path }
    expect(await readBriefFile(file('notes.rtf', 'hello'))).toEqual({ error: 'unsupported' })
    expect(await readBriefFile(file('empty.md', '  \n\n '))).toEqual({ error: 'empty' })
    expect(await readBriefFile(file('broken.pdf', 'not really a pdf'))).toEqual({ error: 'unsupported' })
    expect(await readBriefFile(file('broken.docx', 'not a zip'))).toEqual({ error: 'unsupported' })
    expect(await readBriefFile(file('binary.txt', Buffer.from([0x68, 0, 0x69])))).toEqual({ error: 'unsupported' })
    expect(await readBriefFile(file('long.txt', 'word '.repeat(MAX_DOCUMENT_CHARS / 5 + 10)))).toEqual({ error: 'too-large' })
  })

  it("keeps a Word document's paragraphs and turns its headings into labels", () => {
    const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
    const xml = `<w:document><w:body>${p('Pilot proposal', 'Title')}<w:p/>${p('Pilot budget', 'Heading2')}`
      + `<w:p><w:r><w:t>Budget:</w:t><w:tab/><w:t>€12,500 &amp; VAT</w:t></w:r><w:del><w:r><w:delText>€9,000</w:delText></w:r></w:del></w:p>`
      + `<w:p><w:r><w:t>First line</w:t><w:br/><w:t>second line</w:t></w:r></w:p></w:body></w:document>`
    expect(docxXmlText(xml)).toBe('# Pilot proposal\n\n## Pilot budget\n\nBudget:\t€12,500 & VAT\n\nFirst line\nsecond line')
  })

  it("finds a PDF's paragraphs from its line spacing and joins words split over two lines", () => {
    const at = (str: string, y: number, hasEOL = true) => ({ str, hasEOL, transform: [1, 0, 0, 1, 72, y], height: 12 })
    expect(pdfLinesText([
      [at('Pilot budget', 700), at('The pilot costs €12,500, paid in two instal-', 670), at('ments next year.', 656), at('Timeline', 620)],
      [at('Kick-off is in March.', 700)],
    ])).toBe('Pilot budget\n\nThe pilot costs €12,500, paid in two instalments next year.\n\nTimeline\n\nKick-off is in March.')
  })
})

describe('searching several documents', () => {
  const docs = [
    { name: 'launch.md', text: '## Launch\n\nThe site goes live on Tuesday.' },
    { name: 'pricing-2026.pdf', text: 'The annual licence costs 4,800 euros per team.\n\nDiscounts need approval.' },
    { name: 'team.docx', text: 'Ama Owusu leads delivery.' },
  ]

  it('numbers passages across the documents and says which document each is from', () => {
    const index = indexBriefs(docs)
    expect(index.map(({ id, doc }) => ({ id, doc }))).toEqual([
      { id: 1, doc: 'launch.md' }, { id: 2, doc: 'pricing-2026.pdf' }, { id: 3, doc: 'pricing-2026.pdf' }, { id: 4, doc: 'team.docx' },
    ])
    expect(findBriefSources(index, 'Who leads delivery?', '')).toEqual([{ id: 4, text: 'Ama Owusu leads delivery.', doc: 'team.docx' }])
    expect(findBriefSources(index, 'When does the site go live?', '')[0]).toMatchObject({ id: 1, heading: 'Launch', doc: 'launch.md' })
  })

  it("ranks a document's passages first when the question names it, without matching on the name alone", () => {
    const both = [...docs, { name: 'contract.md', text: 'Discounts need approval from legal.' }]
    // both say "discounts"; only one is in the document named "pricing"
    expect(findBriefSources(indexBriefs(both), 'What does the pricing say about discounts?', '').map(s => s.doc)).toEqual(['pricing-2026.pdf', 'contract.md'])
    // the name alone is not a match: the licence passage says nothing about holidays
    expect(findBriefSources(indexBriefs(docs), 'What does the pricing say about holidays?', '')).toEqual([])
  })
})

describe('storing meeting documents', () => {
  it('adds and removes documents, and moves a brief saved before into the list', () => {
    const store = openStore(join(tmp(), 'yogurt.db'))
    stores.push(store)
    const m = store.createMeeting({ title: 'Pilot', startedAt: 1000, endedAt: 2000, eventId: null, app: null, attendees: [], state: 'done' })
    // how a brief was kept before several documents
    store.db.prepare('INSERT INTO live_briefs (meeting_id, name, text, zone) VALUES (?, ?, ?, ?)').run(m.id, 'old.md', 'Old brief.', 'Africa/Accra')
    const added = store.addBriefDocument(m.id, 'new.pdf', 'New document.')
    expect(store.briefDocuments(m.id)).toEqual([
      { id: expect.any(Number), name: 'old.md', text: 'Old brief.', fromFolder: false, mtime: null },
      { id: added, name: 'new.pdf', text: 'New document.', fromFolder: false, mtime: null },
    ])
    // moved once, and the time zone stays
    expect(store.briefDocuments(m.id)).toHaveLength(2)
    expect(store.briefZone(m.id)).toBe('Africa/Accra')
    expect(store.removeBriefDocument(m.id, added)).toBe(true)
    expect(store.removeBriefDocument(m.id, added)).toBe(false)
    expect(store.briefDocuments(m.id).map(d => d.name)).toEqual(['old.md'])
  })
})
