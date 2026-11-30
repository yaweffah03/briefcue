import { eventIds, type CalEvent } from './calendar'

export const CALENDAR_ALERT_LEAD = 5 * 60_000

/** One alert per occurrence while the app is open, even if the chosen calendar copy changes. */
export function createCalendarAlerts(d: {
  now: () => number
  enabled: () => boolean
  read: (from: number, to: number) => Promise<CalEvent[]>
  show: (event: CalEvent) => void
}) {
  const shown = new Map<string, number>()
  let pending = false
  return async () => {
    if (pending || !d.enabled()) return
    pending = true
    try {
      const from = d.now()
      const events = await d.read(from, from + CALENDAR_ALERT_LEAD)
      if (!d.enabled()) return
      const now = d.now()
      for (const [id, start] of shown) if (start <= now) shown.delete(id)
      for (const event of events) {
        if (event.declined || event.start <= now || event.start > now + CALENDAR_ALERT_LEAD ||
            event.end - event.start >= 23 * 60 * 60_000) continue
        const keys = eventIds(event).map(id => JSON.stringify([id, event.start]))
        if (keys.some(key => shown.has(key))) {
          for (const key of keys) shown.set(key, event.start)
          continue
        }
        d.show(event)
        for (const key of keys) shown.set(key, event.start)
      }
    } finally { pending = false }
  }
}
