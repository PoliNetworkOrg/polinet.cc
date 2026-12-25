import fs from "node:fs/promises"
import path from "node:path"
import { Pool, type PoolConfig } from "pg"
import { env } from "@/env"

let pool: Pool | null = null

const DB_CONNECTION: PoolConfig = env.DB_URL
  ? {
      connectionString: env.DB_URL,
    }
  : {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASS,
      database: env.DB_NAME,
    }

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ ...DB_CONNECTION })
  }
  return pool
}

/** Long enough for a rollout to stop the pods of the earlier release. */
const SECOND_CLEANUP_MS = 5 * 60_000

const CLICK_TIME_COLUMNS = [
  ["urls", "last_clicked_at"],
  ["urls", "primary_last_clicked_at"],
  ["url_aliases", "last_clicked_at"],
] as const

/**
 * Cuts the last-click times stored by earlier releases to their day in
 * `timeZone`, kept as midnight UTC like new ones. It runs on every start and
 * again once the rollout is over, as pods of an earlier release write times
 * until then, and in batches, so no lock is held for long and an interrupted
 * run just resumes.
 */
export async function dropClickTimes(
  db: Pool,
  timeZone: string,
  batchSize = 1000
): Promise<void> {
  for (const [table, column] of CLICK_TIME_COLUMNS) {
    // timezone(z, t) is t AT TIME ZONE z, which pg-mem can't parse
    const hasTime = `date_trunc('day', timezone('UTC', ${column})) <> timezone('UTC', ${column})`
    const { rows } = await db.query(`SELECT max(id) AS last FROM ${table}`)
    const last: number = rows[0].last ?? 0
    // by ranges of ids, so that no batch reads the whole table
    for (let from = 0; from < last; from += batchSize) {
      // skipping rows that are being written rules out deadlocks; the next
      // run gets the ones that keep a time
      await db.query(
        `UPDATE ${table}
         SET ${column} = timezone('UTC', date_trunc('day', timezone($1::text, ${column})))
         WHERE id > $2 AND id <= $3 AND id IN (
           SELECT id FROM ${table}
           WHERE id > $2 AND id <= $3 AND ${hasTime}
           FOR UPDATE SKIP LOCKED
         )`,
        [timeZone, from, from + batchSize]
      )
    }
  }
}

/**
 * Applies src/sql/init.sql. Called once from `register()` in
 * src/instrumentation.ts, which Next.js awaits before serving requests: no
 * query runs against a schema that is still being upgraded.
 */
export async function initDatabaseOrExit(): Promise<void> {
  try {
    const initSqlPath = path.join(process.cwd(), "src/sql/init.sql")
    const initQuery = await fs.readFile(initSqlPath, "utf-8")
    await getPool().query(initQuery)
    await dropClickTimes(getPool(), env.TIME_ZONE)
    // unlike the first run, a failure here is no reason to stop serving
    setTimeout(() => {
      dropClickTimes(getPool(), env.TIME_ZONE).catch(console.error)
    }, SECOND_CLEANUP_MS).unref()
    console.log("Database initialized successfully")
  } catch (error) {
    // Next.js would keep serving and answer every request with a 500: exit,
    // so the orchestrator restarts the server and the failure shows
    console.error("Error initializing database:", error)
    process.exit(1)
  }
}
