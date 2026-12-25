import type { Pool } from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { newTestDb } from "@/test/pg-mem"

const SCHEMA_SQL = `
  CREATE TABLE namespaces (
    name VARCHAR(8) PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE urls (
    id SERIAL PRIMARY KEY,
    is_custom BOOLEAN NOT NULL DEFAULT FALSE,
    original_url TEXT NOT NULL,
    short_code VARCHAR(25) NOT NULL,
    namespace VARCHAR(8) REFERENCES namespaces(name),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    click_count INTEGER DEFAULT 0,
    last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    primary_last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    removed_alias_click_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE url_aliases (
    id SERIAL PRIMARY KEY,
    url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
    alias_code VARCHAR(25) NOT NULL,
    namespace VARCHAR(8) REFERENCES namespaces(name),
    click_count INTEGER NOT NULL DEFAULT 0,
    last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE url_daily_clicks (
    url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    clicks INTEGER NOT NULL,
    PRIMARY KEY (url_id, day)
  );

  -- see url-service.test.ts: pg-mem mishandles the partial indexes
  CREATE UNIQUE INDEX idx_urls_namespace_short_code ON urls(namespace, short_code);
  CREATE UNIQUE INDEX idx_aliases_namespace_alias_code ON url_aliases(namespace, alias_code);
`

let pool: Pool

vi.mock("@/lib/db", () => ({
  getPool: () => pool,
}))

/** What the page threw: Next signals redirects and 404s with errors. */
async function render<P>(
  page: (props: { params: Promise<P> }) => Promise<unknown>,
  params: P
): Promise<string> {
  try {
    await page({ params: Promise.resolve(params) })
  } catch (error) {
    return (error as { digest: string }).digest
  }
  throw new Error("the page rendered instead of redirecting")
}

describe("namespaced redirect", () => {
  beforeEach(async () => {
    vi.resetModules()
    const mem = newTestDb()
    const pg = mem.adapters.createPg()
    pool = new pg.Pool() as unknown as Pool
    await pool.query(SCHEMA_SQL)
    await pool.query(`
      INSERT INTO namespaces (name) VALUES ('g');
      INSERT INTO urls (original_url, short_code, namespace, is_custom)
      VALUES ('https://t.me/+group', 'ABC01', 'g', TRUE),
             ('https://root.example', 'ABC01', NULL, TRUE),
             ('javascript:alert(1)', 'BAD', 'g', TRUE);
    `)
  })

  it("redirects whatever the case of the code", async () => {
    const { default: Page } = await import("./page")

    for (const code of ["ABC01", "abc01"]) {
      expect(await render(Page, { slug: "g", code })).toMatch(
        /^NEXT_REDIRECT;push;https:\/\/t\.me\/\+group;/
      )
    }
    // counting isn't awaited by the redirect
    await vi.waitFor(async () => {
      const { rows } = await pool.query("SELECT clicks FROM url_daily_clicks")
      expect(rows).toEqual([{ clicks: 2 }])
    })
  })

  it("answers 404 for an upper-case namespace, an unknown namespace or code, and non-http targets", async () => {
    const { default: Page } = await import("./page")

    for (const params of [
      { slug: "G", code: "ABC01" },
      { slug: "x", code: "ABC01" },
      { slug: "g", code: "NOPE" },
      { slug: "g", code: "BAD" },
    ]) {
      expect(await render(Page, params)).toBe("NEXT_HTTP_ERROR_FALLBACK;404")
    }
  })

  it("leaves root codes to the root redirect", async () => {
    const { default: RootPage } = await import("../page")

    expect(await render(RootPage, { slug: "ABC01" })).toMatch(
      /^NEXT_REDIRECT;push;https:\/\/root\.example;/
    )
  })
})
