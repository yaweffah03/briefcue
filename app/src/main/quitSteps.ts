/** once the latest edits are saved, quitting gets this long to finish shutting down before it closes anyway */
export const QUIT_DEADLINE_MS = 90_000

/**
 * The steps of quitting, each logged with how long it took, so a quit that hangs shows where. Once the person's edits
 * are saved (or they chose to quit without saving), arm() starts a deadline: past it, the steps still running are logged
 * and the app closes anyway. Nothing left to save by then: the library is SQLite, safe to close mid-way.
 */
export function createQuitSteps(d: {
  log?: (line: string) => void
  warn?: (line: string) => void
  /** close now, skipping what is still running */
  exit: () => void
  now?: () => number
  deadlineMs?: number
}) {
  const now = d.now ?? Date.now
  const log = d.log ?? ((line: string) => console.info(line))
  const warn = d.warn ?? ((line: string) => console.warn(line))
  const started = now()
  const running = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    /** a step of the quit: logged when it ends (or fails), and named if the deadline passes while it runs */
    async step<T>(name: string, work: Promise<T> | (() => Promise<T>)): Promise<T> {
      const at = now()
      running.set(name, at)
      try {
        const result = await (typeof work === 'function' ? work() : work)
        log(`APP quit: ${name} done in ${now() - at} ms`)
        return result
      } catch (err) {
        warn(`APP quit: ${name} failed after ${now() - at} ms: ${(err as Error)?.message ?? err}`)
        throw err
      } finally { running.delete(name) }
    },
    /** the edits are safe: from here, quitting finishes within the deadline whatever hangs */
    arm() {
      if (timer) return
      const ms = d.deadlineMs ?? QUIT_DEADLINE_MS
      timer = setTimeout(() => {
        const waiting = [...running].map(([name, at]) => `${name} (${Math.round((now() - at) / 1000)} s)`)
        warn(`APP quit took over ${Math.round(ms / 1000)} s; closing anyway. Still waiting for: ${waiting.join(', ') || 'the last step of closing'}`)
        d.exit()
      }, ms)
    },
    /** the quit was called off (the person went back to their notes): no deadline */
    disarm() { clearTimeout(timer); timer = undefined },
    /** the quit is handed to Electron to finish */
    closing() { log(`APP quit: closing after ${now() - started} ms`) },
  }
}
