import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQuitSteps, QUIT_DEADLINE_MS } from '../src/main/quitSteps'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const make = () => {
  const lines: string[] = [], exit = vi.fn()
  const steps = createQuitSteps({ log: l => lines.push(l), warn: l => lines.push(`WARN ${l}`), exit, now: () => Date.now() })
  return { lines, exit, steps }
}
const after = <T>(ms: number, value?: T) => new Promise<T | undefined>(r => setTimeout(() => r(value), ms))

describe('quitting', () => {
  it('logs each step with how long it took, and closing', async () => {
    const { lines, exit, steps } = make()
    const saved = steps.step('saving the latest edits', after(1200, true))
    await vi.advanceTimersByTimeAsync(1200)
    expect(await saved).toBe(true)
    steps.arm()
    const music = steps.step('resuming paused music', after(300))
    await vi.advanceTimersByTimeAsync(300)
    await music
    steps.closing()
    expect(lines).toEqual(['APP quit: saving the latest edits done in 1200 ms', 'APP quit: resuming paused music done in 300 ms', 'APP quit: closing after 1500 ms'])
    expect(exit).not.toHaveBeenCalled()
  })

  it('closes anyway once the deadline passes after the edits are safe, naming what it was still waiting for', async () => {
    const { lines, exit, steps } = make()
    steps.arm()
    void steps.step('finishing the transcript', new Promise(() => {}))
    void steps.step('resuming paused music', after(1000))
    await vi.advanceTimersByTimeAsync(QUIT_DEADLINE_MS - 1)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(lines.at(-1)).toBe('WARN APP quit took over 90 s; closing anyway. Still waiting for: finishing the transcript (90 s)')
  })

  it('never closes on its own before the edits are safe, nor after the person goes back to their notes', async () => {
    const { exit, steps } = make()
    // the "couldn't finish saving" question is waiting for an answer: no deadline yet
    void steps.step('saving the latest edits', new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(10 * QUIT_DEADLINE_MS)
    expect(exit).not.toHaveBeenCalled()
    steps.arm(); steps.disarm()
    await vi.advanceTimersByTimeAsync(10 * QUIT_DEADLINE_MS)
    expect(exit).not.toHaveBeenCalled()
  })

  it('says when a step failed, and still lets the error through', async () => {
    const { lines, steps } = make()
    await expect(steps.step('finishing the recording', Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
    expect(lines).toEqual(['WARN APP quit: finishing the recording failed after 0 ms: disk full'])
  })
})
