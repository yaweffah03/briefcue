import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('quitting logs each step and closes; starting adds no warning about quit listeners', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'yogurt-quit-steps-'))
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: profile } })
  let out = ''
  const proc = app.process()
  proc.stdout?.on('data', d => { out += d }); proc.stderr?.on('data', d => { out += d })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  const exited = new Promise<void>(r => proc.once('exit', () => r()))
  await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 10) }).catch(() => {})
  await exited
  expect(out).toContain('APP quitting')
  for (const step of ['saving the latest edits', 'resuming paused music', 'finishing the recording', 'finishing the transcript', 'saying goodbye to the phone'])
    expect(out).toMatch(new RegExp(`APP quit: ${step} done in \\d+ ms`))
  expect(out).toMatch(/APP quit: closing after \d+ ms/)
  expect(out).not.toContain('closing anyway')
  expect(out).not.toContain('MaxListenersExceededWarning')
})
