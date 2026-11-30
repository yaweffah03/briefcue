/**
 * One run for a burst of changes, a quiet moment after the last one. Changes that never pause (closer together than
 * `quiet`) still get a run every `most` ms, so whatever keeps them coming never holds the run back for good.
 */
export function burst(run: () => void, quiet: number, most: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let first: number | undefined
  return {
    changed() {
      const now = Date.now()
      first ??= now
      clearTimeout(timer)
      timer = setTimeout(() => { first = undefined; run() }, Math.max(0, Math.min(quiet, first + most - now)))
    },
    stop() { clearTimeout(timer); first = undefined },
  }
}
