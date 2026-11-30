import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { burst } from '../src/renderer/src/burst'

describe('burst', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('runs once, a moment after a burst of changes ends', () => {
    const run = vi.fn(), b = burst(run, 150, 600)
    b.changed(); vi.advanceTimersByTime(50); b.changed(); vi.advanceTimersByTime(50); b.changed()
    vi.advanceTimersByTime(149)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps running while changes never pause, so the list is never held back for good', () => {
    const run = vi.fn(), b = burst(run, 150, 600)
    // a change every 90 ms for five seconds: closer together than the quiet moment a burst waits for
    for (let at = 0; at < 5000; at += 90) { b.changed(); vi.advanceTimersByTime(90) }
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(7)
    expect(run.mock.calls.length).toBeLessThanOrEqual(9)
    // and the last change is still followed by a run
    vi.advanceTimersByTime(600)
    const before = run.mock.calls.length
    b.changed()
    vi.advanceTimersByTime(150)
    expect(run).toHaveBeenCalledTimes(before + 1)
  })

  it('runs nothing after it is stopped', () => {
    const run = vi.fn(), b = burst(run, 150, 600)
    b.changed(); b.stop()
    vi.advanceTimersByTime(1000)
    expect(run).not.toHaveBeenCalled()
  })
})
