"use client"

import type { DailyClicks } from "@polinetwork/polinet.cc"
import { useState } from "react"
import { formatDay } from "@/lib/click-days"

const clicks = (count: number) => `${count} ${count === 1 ? "click" : "clicks"}`

/** One bar per day, oldest first; the caption reads out the day pointed at. */
export function DailyClicksChart({ days }: { days: DailyClicks[] }) {
  const [active, setActive] = useState<DailyClicks | null>(null)
  if (days.length === 0) return null
  const total = days.reduce((sum, day) => sum + day.clicks, 0)
  const max = Math.max(1, ...days.map((day) => day.clicks))

  return (
    <figure className="rounded-md border px-3 py-2">
      <figcaption className="flex justify-between gap-2 text-sm">
        <span>
          {active ? formatDay(active.day) : `Last ${days.length} days`}
        </span>
        <span className="tabular-nums">
          {clicks(active ? active.clicks : total)}
        </span>
      </figcaption>
      <div
        aria-hidden
        className="mt-2 flex h-20 border-b"
        onPointerLeave={() => setActive(null)}
      >
        {days.map((day) => (
          // the whole column is the target, not just its bar
          <div
            key={day.day}
            className="flex h-full flex-1 items-end px-px hover:bg-muted"
            onPointerEnter={() => setActive(day)}
          >
            {day.clicks > 0 && (
              <div
                className="w-full rounded-t-[3px] bg-chart-1"
                style={{ height: `max(2px, ${(day.clicks / max) * 100}%)` }}
              />
            )}
          </div>
        ))}
      </div>
      <div
        aria-hidden
        className="mt-1 flex justify-between text-xs text-muted-foreground"
      >
        <span>{formatDay(days[0].day)}</span>
        <span>{formatDay(days[days.length - 1].day)}</span>
      </div>
      <table className="sr-only">
        <caption>Clicks per day</caption>
        <tbody>
          {days.map((day) => (
            <tr key={day.day}>
              <th scope="row">{formatDay(day.day)}</th>
              <td>{clicks(day.clicks)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
