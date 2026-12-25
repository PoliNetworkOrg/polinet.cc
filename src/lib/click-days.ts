const DAY_MS = 86_400_000

/** How many days `getAliasStats` returns, today included. */
export const STATS_DAYS = 30

/** The longest range one request for daily clicks may ask for. */
export const MAX_CLICK_DAYS = 92

/** The calendar day of `date` in `timeZone`, as "2026-12-25". */
export function calendarDay(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const part = (type: string) => parts.find((p) => p.type === type)?.value
  return `${part("year")}-${part("month")}-${part("day")}`
}

/** `day` plus `days`, which may be negative. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10)
}

/** Days from `from` to `to`, both included; below 1 when `to` comes first. */
export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
}

/** Days are formatted in UTC, as they are stored: no zone can shift them. */
export function formatDay(day: string | Date): string {
  return new Date(day).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  })
}

/**
 * The day of a last click, which is all that is stored of it (midnight UTC of
 * that day): never "3h ago", which would describe that midnight. `today` is
 * the server's, as the days are: the browser may already be in another one.
 */
export function lastClickDay(date: Date | null, today: string): string {
  if (!date) return "never"
  const days = daysBetween(date.toISOString().slice(0, 10), today) - 1
  if (days <= 0) return "today"
  if (days === 1) return "yesterday"
  if (days < 30) return `${days}d ago`
  return formatDay(date)
}
