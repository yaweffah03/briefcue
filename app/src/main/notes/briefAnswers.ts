import type { SavedBriefAnswer } from '../../shared/liveBrief'
import { escapeText } from '../../shared/markdown'

const inline = (text: string) => escapeText(text.replace(/\s+/gu, ' ').trim())

/** Add the saved evidence directly so the summary model cannot misquote it or attribute it to the call. */
export function withBriefAnswers(summary: string, answers: SavedBriefAnswer[]): string {
  const entries = answers.flatMap(answer => {
    const first = answer.sources[0]
    if (!first) return []
    const draft = answer.draft
    const cited = draft ? answer.sources.filter(source => draft.citations.includes(source.id)) : []
    const lines = draft && cited.length ? [
      `**Answer:** ${inline(draft.text)}`,
      ...cited.map(source => `**Source:** ${inline(answer.name)} ${inline(`[${source.id}]`)} · “${inline(source.text)}”`),
    ] : [`**From ${inline(answer.name)} ${inline(`[${first.id}]`)}:** “${inline(first.text)}”`]
    return [[`**${inline(answer.question)}**`, ...lines].join('\n')]
  })
  return entries.length ? [summary.trimEnd(), '## Answers from the meeting brief', ...entries].filter(Boolean).join('\n\n') : summary
}
