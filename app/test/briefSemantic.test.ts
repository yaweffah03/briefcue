import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBriefSearch, findBriefSources, indexBrief } from '../src/main/briefSearch'
import { toVector } from '../src/main/library/vectors'

const BRIEF = [
  '# Test brief',
  '## Pilot budget', 'The pilot budget is €12,500, paid in two instalments.',
  '## Timeline', 'Kick-off is on 3 March; the site goes live on Tuesday 14 April.',
  '## Team', 'Ama Owusu leads delivery and Paul Martin owns QA.',
].join('\n\n')
const DOCS = [{ name: 'pilot.md', text: BRIEF }]

/**
 * A stand-in for EmbeddingGemma: each concept is an axis, named in English and French, so texts about the same thing
 * point the same way whatever their words or language. Everything shares a little of one more axis, as real
 * embeddings of unrelated texts are slightly similar.
 */
const CONCEPTS = [['budget', 'cost', 'coûte', 'prix'], ['kick', 'lancement', 'démarrage'], ['delivery', 'livraison', 'responsable']]
const vector = (text: string) => {
  const lower = text.toLowerCase()
  return toVector([...CONCEPTS.map(words => words.some(word => lower.includes(word)) ? 1 : 0), 0.2], 4)
}
const embedder = (o: { query?: (q: string) => Promise<Float32Array | undefined>; docs?: () => Promise<Float32Array[]> } = {}) => {
  const calls = { docs: 0, query: 0 }
  return {
    calls,
    ready: () => true,
    model: () => 'stub@4',
    query: async (q: string) => { calls.query++; return o.query ? o.query(q) : vector(q) },
    docs: async (items: Array<{ title: string; text: string }>) => { calls.docs++; return o.docs ? o.docs() : items.map(i => vector(`${i.title} ${i.text}`)) },
  }
}

afterEach(() => { vi.restoreAllMocks() })

describe('brief search by meaning', () => {
  it('finds the passage for questions that share no keyword with it, in English and in French', async () => {
    const keywordsOnly = createBriefSearch({})
    expect(await keywordsOnly.find('m', DOCS, 'How much does it cost?', '')).toEqual([])
    expect(await keywordsOnly.find('m', DOCS, 'Combien coûte le pilote ?', '')).toEqual([])

    const search = createBriefSearch({ embedder: embedder() })
    const budget = { id: 1, heading: 'Test brief › Pilot budget', text: 'The pilot budget is €12,500, paid in two instalments.', doc: 'pilot.md' }
    expect(await search.find('m', DOCS, 'How much does it cost?', '')).toEqual([budget])
    expect(await search.find('m', DOCS, 'Combien coûte le pilote ?', '')).toEqual([budget])
    expect((await search.find('m', DOCS, 'Qui est responsable de la livraison ?', '')).map(s => s.heading)).toEqual(['Test brief › Team'])
    // small talk stays unanswered
    expect(await search.find('m', DOCS, 'Can you hear me okay?', 'the pilot')).toEqual([])
  })

  it('matches hyphenated words written together without the embedding model', async () => {
    const search = createBriefSearch({})
    expect((await search.find('m', DOCS, 'When is the kickoff?', '')).map(s => s.heading)).toEqual(['Test brief › Timeline'])
    expect((await search.find('m', DOCS, 'When is the kick-off?', '')).map(s => s.heading)).toEqual(['Test brief › Timeline'])
  })

  it('keeps keyword matches, ranks close meanings first, and drops weak meanings far behind the best', () => {
    const index = indexBrief('Payment terms are net 30 days.\n\nThe pilot budget is €12,500.\n\nThe office has a garden.')
    // measured shape: the right passage 0.57, a related one 0.30, unrelated 0.10
    expect(findBriefSources(index, 'What are the payment terms?', '', [0.57, 0.3, 0.1]).map(s => s.id)).toEqual([1])
    expect(findBriefSources(index, 'How long until we pay?', '', [0.57, 0.3, 0.1]).map(s => s.id)).toEqual([1])
    // below the floor nothing is close, however it ranks
    expect(findBriefSources(index, 'Nice weather?', '', [0.17, 0.12, 0.1])).toEqual([])
    // a keyword match stays even when meaning search disagrees, behind the close one
    expect(findBriefSources(index, 'Does the garden cost much?', '', [0.1, 0.5, 0.05]).map(s => s.id)).toEqual([2, 3])
  })

  it('embeds the brief once, before the first question', async () => {
    const stub = embedder()
    const search = createBriefSearch({ embedder: stub })
    search.prepare('m', DOCS)
    expect(stub.calls.docs).toBe(1)
    await search.find('m', DOCS, 'How much does it cost?', '')
    await search.find('m', DOCS, 'When is the kickoff?', '')
    expect(stub.calls).toEqual({ docs: 1, query: 2 })
    // a changed brief is embedded again
    await search.find('m', [{ name: 'pilot.md', text: `${BRIEF}\n\nNew line.` }], 'Budget?', '')
    expect(stub.calls.docs).toBe(2)
  })

  it('falls back to keywords when meaning search is slow or fails, and tries again on the next question', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slow = createBriefSearch({ embedder: embedder({ query: () => new Promise(() => {}) }), waitMs: 20 })
    const started = Date.now()
    expect((await slow.find('m', DOCS, 'What is the pilot budget?', '')).map(s => s.id)).toEqual([1])
    expect(Date.now() - started).toBeLessThan(1000)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('meaning search took over'))

    let fail = true
    const flaky = embedder({ docs: async () => { if (fail) throw new Error('worker gone'); return indexBrief(BRIEF).map(s => vector(`${s.heading} ${s.text}`)) } })
    const search = createBriefSearch({ embedder: flaky })
    expect(await search.find('m', DOCS, 'How much does it cost?', '')).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('embedding the brief failed'), expect.any(Error))
    fail = false
    expect((await search.find('m', DOCS, 'How much does it cost?', '')).map(s => s.id)).toEqual([1])
    expect(flaky.calls.docs).toBe(2)
  })
})
