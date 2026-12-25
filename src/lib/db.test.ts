import type { Pool } from "pg"
import { describe, expect, it, vi } from "vitest"
import { newTestDb } from "@/test/pg-mem"
import { dropClickTimes, initDatabaseOrExit } from "./db"

const query = vi.hoisted(() => vi.fn())

// the pool of initDatabaseOrExit; dropClickTimes is given one of pg-mem's
vi.mock("pg", () => ({
  Pool: class {
    query = query
  },
}))

describe("dropClickTimes", () => {
  it("cuts stored last clicks to their day in the time zone, in batches", async () => {
    // pg-mem flags SKIP LOCKED, which it ignores: it runs one query at a time
    const db = newTestDb({ noAstCoverageCheck: true })
    const pool = new (db.adapters.createPg().Pool)() as unknown as Pool
    await pool.query(`
      CREATE TABLE urls (
        id SERIAL PRIMARY KEY,
        last_clicked_at TIMESTAMP WITH TIME ZONE,
        primary_last_clicked_at TIMESTAMP WITH TIME ZONE
      );
      CREATE TABLE url_aliases (
        id SERIAL PRIMARY KEY,
        last_clicked_at TIMESTAMP WITH TIME ZONE
      );
      INSERT INTO urls (last_clicked_at, primary_last_clicked_at) VALUES
        ('2026-12-24T23:30:00Z', '2026-12-20T09:12:44Z'),
        -- already a day, but the primary code's click came from an old pod
        ('2026-12-24T00:00:00Z', '2026-12-23T18:31:07Z'),
        ('2026-07-01T22:00:00Z', NULL),
        (NULL, NULL);
      INSERT INTO url_aliases (last_clicked_at) VALUES ('2026-12-24T18:31:07Z');
    `)
    const stored = async () => [
      ...(
        await pool.query(
          "SELECT last_clicked_at AS a, primary_last_clicked_at AS b FROM urls ORDER BY id"
        )
      ).rows,
      ...(await pool.query("SELECT last_clicked_at AS a FROM url_aliases"))
        .rows,
    ]
    const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
    const days = [
      // half past midnight in Rome
      { a: day("2026-12-25"), b: day("2026-12-20") },
      { a: day("2026-12-24"), b: day("2026-12-23") },
      { a: day("2026-07-02"), b: null },
      { a: null, b: null },
      { a: day("2026-12-24") },
    ]

    await dropClickTimes(pool, "Europe/Rome", 1)
    expect(await stored()).toEqual(days)
    // days are left alone, also where midnight UTC is the day before
    await dropClickTimes(pool, "America/New_York")
    expect(await stored()).toEqual(days)
  })
})

describe("initDatabaseOrExit", () => {
  it("cleans up again after the rollout, and survives a failure of that run", async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => {}) as never)
    try {
      query.mockResolvedValue({ rows: [{ last: null }] })
      await initDatabaseOrExit()
      // init.sql, then one statement per column of the empty tables
      expect(query).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(query).toHaveBeenCalledTimes(7)

      await initDatabaseOrExit()
      query.mockRejectedValue(new Error("connection lost"))
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(error).toHaveBeenCalledTimes(1)
      expect(exit).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      for (const spy of [log, error, exit]) spy.mockRestore()
    }
  })
})
