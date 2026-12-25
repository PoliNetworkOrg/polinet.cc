import { describe, expect, it } from "vitest"
import { addDays, calendarDay, daysBetween, lastClickDay } from "./click-days"

describe("click days", () => {
  it("takes the day from the time zone, across daylight saving time", () => {
    const at = (iso: string) => calendarDay(new Date(iso), "Europe/Rome")
    expect(at("2026-12-24T22:59:59Z")).toBe("2026-12-24")
    expect(at("2026-12-24T23:00:00Z")).toBe("2026-12-25")
    expect(at("2026-07-01T21:59:59Z")).toBe("2026-07-01")
    expect(at("2026-07-01T22:00:00Z")).toBe("2026-07-02")
    expect(calendarDay(new Date("2026-12-24T23:00:00Z"), "UTC")).toBe(
      "2026-12-24"
    )
  })

  it("adds and counts days", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(daysBetween("2026-12-25", "2026-12-25")).toBe(1)
    expect(daysBetween("2026-12-01", "2026-12-31")).toBe(31)
    expect(daysBetween("2026-12-25", "2026-12-24")).toBe(0)
  })

  it("shows a last click as a day, never as a time", () => {
    const now = new Date(2026, 11, 25, 15, 30)
    const day = (iso: string) => lastClickDay(new Date(iso), now)
    expect(day("2026-12-25T00:00:00Z")).toBe("today")
    expect(day("2026-12-24T00:00:00Z")).toBe("yesterday")
    expect(day("2026-12-15T00:00:00Z")).toBe("10d ago")
    expect(day("2026-10-02T00:00:00Z")).toBe("2 Oct 2026")
    expect(lastClickDay(null, now)).toBe("never")
  })
})
