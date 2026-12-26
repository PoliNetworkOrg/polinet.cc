import type { Pool } from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { newTestDb } from "@/test/pg-mem"

const SCHEMA_SQL = `
  CREATE TABLE namespaces (
    name VARCHAR(8) PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE api_tokens (
    id SERIAL PRIMARY KEY,
    kind VARCHAR(10) NOT NULL DEFAULT 'personal',
    namespace VARCHAR(8) REFERENCES namespaces(name)
  );
`

let pool: Pool

vi.mock("@/lib/db", () => ({
  getPool: () => pool,
}))

async function rules() {
  const { default: robots } = await import("./robots")
  return (await robots()).rules
}

describe("robots.txt", () => {
  beforeEach(async () => {
    vi.resetModules()
    const pg = newTestDb().adapters.createPg()
    pool = new pg.Pool() as unknown as Pool
    await pool.query(SCHEMA_SQL)
  })

  it("disallows nothing without namespaces", async () => {
    expect(await rules()).toEqual({ userAgent: "*", disallow: [] })
  })

  it("disallows every namespace of the registry, as it changes", async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g'), ('docs')")
    expect(await rules()).toEqual({
      userAgent: "*",
      disallow: ["/docs/", "/g/"],
    })

    await pool.query("INSERT INTO namespaces (name) VALUES ('ev')")
    expect(await rules()).toEqual({
      userAgent: "*",
      disallow: ["/docs/", "/ev/", "/g/"],
    })
  })
})
