import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// under 28 GB a draft needs the memory for it; YOGURT_FAKE_AVAILABLE_GB plays the free memory
for (const { smallMac, lowMemory } of [{ smallMac: false, lowMemory: false }, { smallMac: true, lowMemory: false }, { smallMac: true, lowMemory: true }]) {
  const drafts = !lowMemory
  test(`save a spoken answer in the summary (${smallMac ? 'under 28 GB, ' : ''}${drafts ? 'model draft' : 'low memory, immediate excerpts'})`, async ({}, info) => {
    const profile = mkdtempSync(join(tmpdir(), 'yogurt-live-brief-'))
    const briefPath = join(profile, 'launch.md')
    const fact = 'Launch plan for next week: the site goes live on Tuesday.'
    writeFileSync(briefPath, fact + '\n\nRelease notes will be drafted by Bo Park.')
    const pricingPath = join(import.meta.dirname, '../test/fixtures/brief-pricing.pdf')
    const teamPath = join(import.meta.dirname, '../test/fixtures/brief-team.docx')
    const app = await electron.launch({
      args: [join(import.meta.dirname, '../out/main/index.js')],
      env: { ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_SPEECH: '1', YOGURT_FAKE_SMALL_MAC: smallMac ? '1' : '0', YOGURT_FAKE_AVAILABLE_GB: lowMemory ? '1' : '8', YOGURT_FAKE_LLM_MS: '10', YOGURT_USER_DATA: profile },
    })
    try {
      const page = await app.firstWindow()
      await expect(page.getByTestId('home')).toBeVisible()
      const soon = Date.now() + 240_000
      await app.evaluate(({ dialog }, { briefPath, pricingPath, teamPath, soon }) => {
        // three documents at once: Markdown, PDF and Word, each read on this computer
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [briefPath, pricingPath, teamPath] })
        ;(globalThis as any).__fake__.calendarEvents([{
          id: 'launch', title: 'Launch review', calendar: 'Work', start: new Date(soon).toISOString(),
          end: new Date(soon + 1_800_000).toISOString(), attendees: [],
        }])
      }, { briefPath, pricingPath, teamPath, soon })
      const meeting = await page.evaluate(soon => window.yogurt.meetings.prepare('launch', soon), soon)
      expect(meeting).toHaveProperty('id')
      await page.getByRole('button', { name: 'Meeting copilot' }).click()
      await page.getByRole('button', { name: 'Add documents' }).click()
      const documents = page.getByRole('list', { name: 'Meeting documents' })
      await expect(documents.getByRole('listitem')).toHaveText(['launch.mdRemove', 'brief-pricing.pdfRemove', 'brief-team.docxRemove'])
      await page.getByLabel('Guest time zone').selectOption('Africa/Accra')
      await expect(page.getByTestId('meeting-clocks')).toContainText('Ghana (Accra)')
      await page.reload()
      await expect(page.getByTestId('meeting-clocks')).toContainText('Your time')
      await page.getByTestId('note-start').click()
      const answer = page.getByTestId('live-brief-answer')
      await expect(answer).toContainText('Can we go over the launch plan for next week?', { timeout: 15_000 })
      await expect(answer.locator('blockquote').first()).toContainText(fact)
      await expect(answer).toContainText('launch.md [1]')
      if (drafts) await expect(answer.getByText(fact + ' [1]', { exact: true })).toBeVisible({ timeout: 10_000 })
      // a meeting with documents loads the notes model when it starts, before the first question, where there is the memory
      const log = () => { try { return readFileSync(join(profile, 'logs', 'main.log'), 'utf8') } catch { return '' } }
      await expect.poll(log, { timeout: 20_000 }).toMatch(lowMemory ? /notes model not loaded ahead – low-memory/ : /notes model (loaded for the meeting's questions|not loaded ahead – loaded)/)
      // the floating recorder shows the same answer, whatever window is in front
      await expect.poll(() => app.windows().some(p => p.url().includes('#widget'))).toBe(true)
      const widget = app.windows().find(p => p.url().includes('#widget'))!
      const card = widget.getByTestId('widget-answer')
      await expect(card).toContainText('Can we go over the launch plan for next week?', { timeout: 10_000 })
      await expect(card).toContainText('launch.md [1]')
      if (drafts) await expect(card.getByTestId('widget-answer-text')).toHaveText(fact + ' [1]', { timeout: 10_000 })
      else await expect(card).toContainText(fact)
      await widget.locator('.widget-morph').screenshot({ path: info.outputPath('widget-answer.png') })
      await page.locator('.live-brief').screenshot({ path: info.outputPath('meeting-copilot.png') })
      const question = page.getByRole('textbox', { name: 'Ask the copilot' })
      // the answer comes from the document that has it, and says which
      await question.fill('How much is the annual licence?')
      await question.press('Enter')
      await expect(answer).toContainText('brief-pricing.pdf [')
      await expect(answer.locator('blockquote').first()).toContainText('The annual licence costs 4,800 euros per team')
      await question.fill('What does it say about the weather?')
      await question.press('Enter')
      await expect(answer).toContainText('Nothing found for this question.')
      await page.getByTestId('note-stop').click()
      await expect(page.getByTestId('note-summary-tab')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('note-summary-tab')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('note-enhanced-editor')).toContainText('The site goes live on Tuesday.', { timeout: 30_000 })
      const id = 'id' in meeting ? meeting.id : ''
      await expect.poll(() => page.evaluate(id => window.yogurt.notes.get(id).then(note => note.status), id)).toBe('done')
      const summary = await page.evaluate(id => window.yogurt.notes.get(id), id)
      expect(summary.status).toBe('done')
      expect(summary.enhanced).toContain('## Answers from the meeting copilot')
      const source = drafts ? '**Source:** launch.md' : '**From launch.md'
      expect(summary.enhanced).toContain(source)
      expect(summary.enhanced).toContain(fact)
      expect(summary.enhanced).not.toContain('weather')

      // The source snapshot stays with the answer when the attachment is removed.
      const copilot = page.getByRole('button', { name: 'Meeting copilot' })
      if (await copilot.getAttribute('aria-expanded') === 'false') await copilot.click()
      await page.getByRole('button', { name: 'Remove launch.md' }).click()
      await expect.poll(() => page.evaluate(id => window.yogurt.liveBrief.get(id).then(brief => brief?.docs.map(doc => doc.name)), id))
        .toEqual(['brief-pricing.pdf', 'brief-team.docx'])
      await page.evaluate(id => window.yogurt.notes.writeAgain(id), id)
      const rewritten = await page.evaluate(id => window.yogurt.notes.get(id), id)
      expect(rewritten.enhanced!.match(/## Answers from the meeting copilot/g)).toHaveLength(1)
      expect(rewritten.enhanced).toContain(source)
      expect(rewritten.enhanced).toContain(fact)
    } finally { await app.close() }
  })
}
