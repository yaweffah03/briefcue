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

async function launchApp() {
  const profile = mkdtempSync(join(tmpdir(), 'yogurt-quit-page-'))
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: profile } })
  const log = { out: '' }
  const proc = app.process()
  proc.stdout?.on('data', d => { log.out += d }); proc.stderr?.on('data', d => { log.out += d })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, proc, log }
}
const stopPage = (app: Awaited<ReturnType<typeof launchApp>>['app']) => app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#'))!
  w.hide(); w.webContents.forcefullyCrashRenderer()
})

test("the window's page stopping while hidden is logged and loaded again, so the window never opens blank", async () => {
  const { app, proc, log } = await launchApp()
  await stopPage(app)
  await expect.poll(() => log.out).toMatch(/APP the window's page stopped: \w+/)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => !w.webContents.getURL().includes('#') && !w.webContents.isCrashed() && !w.webContents.isLoading()))).toBe(true)
  const exited = new Promise<void>(r => proc.once('exit', () => r()))
  await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 10) }).catch(() => {})
  await exited
  expect(log.out).not.toContain('edits not saved')
})

test("a page that stays stopped doesn't hold up quitting: nothing is left there to save, so nothing is asked", async () => {
  const { app, proc, log } = await launchApp()
  // it is loaded again three times; the fourth time it stays stopped
  for (let i = 1; i <= 4; i++) {
    await stopPage(app)
    await expect.poll(() => (log.out.match(/APP the window's page stopped/g) ?? []).length).toBe(i)
    if (i < 4) await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => !w.webContents.getURL().includes('#') && !w.webContents.isCrashed() && !w.webContents.isLoading()))).toBe(true)
  }
  const exited = new Promise<number>(r => proc.once('exit', () => r(Date.now())))
  const started = Date.now()
  await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 10) }).catch(() => {})
  expect(await exited - started).toBeLessThan(4000)
  expect(log.out).toContain("the window's page had stopped; nothing of it to save")
  expect(log.out).not.toContain('edits not saved')
})

test('a quit the window calls off is over: its deadline goes with it, and Briefcue carries on', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'yogurt-quit-off-'))
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: profile, YOGURT_FAKE_QUIT_DEADLINE_MS: '1500' } })
  let out = ''
  const proc = app.process()
  proc.stdout?.on('data', d => { out += d }); proc.stderr?.on('data', d => { out += d })
  let exited = false
  proc.once('exit', () => { exited = true })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    // the page refuses to unload once, as a page with unsaved work does: the quit is called off
    await page.evaluate(() => { let once = true; window.addEventListener('beforeunload', e => { if (once) { once = false; e.preventDefault(); e.returnValue = '' } }) })
    await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 10) })
    await expect.poll(() => out).toMatch(/APP quit: closing after \d+ ms/)
    await new Promise(r => setTimeout(r, 4000))
    expect(out).not.toContain('closing anyway')
    expect(exited).toBe(false)
    await expect(page.getByTestId('home')).toBeVisible()
  } finally { if (!exited) await app.close() }
})
