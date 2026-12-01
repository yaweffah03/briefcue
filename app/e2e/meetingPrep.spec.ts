import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('before a meeting: who is coming, and documents kept in step with a folder', async ({}, info) => {
  const profile = mkdtempSync(join(tmpdir(), 'yogurt-meeting-prep-'))
  const folder = join(profile, 'Pilot docs')
  mkdirSync(folder)
  writeFileSync(join(folder, 'budget.md'), '## Pilot budget\n\nThe pilot budget is €12,500.')
  writeFileSync(join(folder, 'notes.png'), 'not a document')
  const app = await electron.launch({
    args: [join(import.meta.dirname, '../out/main/index.js')],
    env: { ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_SPEECH: '1', YOGURT_USER_DATA: profile },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    const soon = Date.now() + 240_000
    await app.evaluate(({ dialog }, { folder, soon }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      ;(globalThis as any).__fake__.calendarEvents([{
        id: `pilot-weekly:${new Date(soon).toISOString()}`, title: 'Pilot weekly', calendar: 'Work', start: new Date(soon).toISOString(),
        end: new Date(soon + 1_800_000).toISOString(), attendees: [{ name: 'Ama Owusu', email: 'ama@example.com' }],
      }])
    }, { folder, soon })
    const meeting = await page.evaluate(soon => window.yogurt.meetings.prepare(`pilot-weekly:${new Date(soon).toISOString()}`, soon), soon)
    expect(meeting).toHaveProperty('id')
    const id = 'id' in meeting ? meeting.id : ''

    // a prepared meeting opens its copilot with the prep: Ama has never been met here
    const prep = page.getByTestId('meeting-prep')
    await expect(prep).toContainText("Who's coming Ama Owusu (first meeting)")

    await page.getByRole('button', { name: 'Use a folder' }).click()
    const documents = page.getByRole('list', { name: 'Meeting documents' })
    await expect(documents.getByRole('listitem')).toHaveText(['budget.mdfrom folder'])
    await expect(page.getByText('Folder: Pilot docs')).toBeVisible()

    // a file added to the folder comes in the next time the meeting is opened
    writeFileSync(join(folder, 'agenda.txt'), '1. Budget\n2. Timeline')
    await page.reload()
    await expect(documents.getByRole('listitem')).toHaveText(['budget.mdfrom folder', 'agenda.txtfrom folder'])
    await page.locator('.live-brief').screenshot({ path: info.outputPath('meeting-prep.png') })

    await page.getByRole('button', { name: 'Stop syncing' }).click()
    await expect.poll(() => page.evaluate(id => window.yogurt.liveBrief.get(id).then(s => s && { docs: s.docs.length, folder: s.folder }), id)).toEqual({ docs: 0, folder: null })
    await expect(page.getByRole('button', { name: 'Use a folder' })).toBeVisible()
  } finally { await app.close() }
})
