import { sourceLabel, sourceParts, type BriefSource, type SavedBriefAnswer } from '../../shared/liveBrief'
import { escapeText } from '../../shared/markdown'

const inline = (text: string) => escapeText(text.replace(/\s+/gu, ' ').trim())
/** "pilot.md [1] · Pilot budget": the heading is a label beside the reference, never inside the quote */
const reference = (name: string, source: BriefSource) => {
  const { heading } = sourceParts(source)
  return `${inline(sourceLabel(source, name))} ${inline(`[${source.id}]`)}${heading ? ` · ${inline(heading)}` : ''}`
}
const quote = (source: BriefSource) => `“${inline(sourceParts(source).text)}”`

/** Add the saved evidence directly so the summary model cannot misquote it or attribute it to the call. */
export function withBriefAnswers(summary: string, answers: SavedBriefAnswer[]): string {
  const entries = answers.flatMap(answer => {
    const first = answer.sources[0]
    if (!first) return []
    const draft = answer.draft
    const cited = draft ? answer.sources.filter(source => draft.citations.includes(source.id)) : []
    const lines = draft && cited.length ? [
      `**Answer:** ${inline(draft.text)}`,
      ...cited.map(source => `**Source:** ${reference(answer.name, source)} · ${quote(source)}`),
    ] : [`**From ${reference(answer.name, first)}:** ${quote(first)}`]
    return [[`**${inline(answer.question)}**`, ...lines].join('\n')]
  })
  return entries.length ? [summary.trimEnd(), '## Answers from the meeting copilot', ...entries].filter(Boolean).join('\n\n') : summary
}
