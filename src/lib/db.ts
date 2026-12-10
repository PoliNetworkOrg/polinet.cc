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

/**
 * Applies src/sql/init.sql. Called once from `register()` in
 * src/instrumentation.ts, which Next.js awaits before serving requests: no
 * query runs against a schema that is still being upgraded, and a failed
 * upgrade stops the server instead of leaving it to answer 500s.
 */
export async function initDatabase(): Promise<void> {
  const initSqlPath = path.join(process.cwd(), "src/sql/init.sql")
  const initQuery = await fs.readFile(initSqlPath, "utf-8")
  await getPool().query(initQuery)
}
