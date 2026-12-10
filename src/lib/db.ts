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
 * query runs against a schema that is still being upgraded.
 */
export async function initDatabaseOrExit(): Promise<void> {
  try {
    const initSqlPath = path.join(process.cwd(), "src/sql/init.sql")
    const initQuery = await fs.readFile(initSqlPath, "utf-8")
    await getPool().query(initQuery)
    console.log("Database initialized successfully")
  } catch (error) {
    // Next.js would keep serving and answer every request with a 500: exit,
    // so the orchestrator restarts the server and the failure shows
    console.error("Error initializing database:", error)
    process.exit(1)
  }
}
