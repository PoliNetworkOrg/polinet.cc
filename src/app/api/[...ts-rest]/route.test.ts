import { NextRequest } from "next/server"
import type { Pool } from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { newTestDb } from "@/test/pg-mem"

const SCHEMA_SQL = `
  CREATE TABLE namespaces (
    name VARCHAR(8) PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    public BOOLEAN NOT NULL DEFAULT FALSE,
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

  -- init.sql uses partial unique indexes (one for the root, one per
  -- namespace). pg-mem answers lookups from a partial index without checking
  -- its WHERE, hiding namespaced rows, so the tests settle for these.
  CREATE UNIQUE INDEX idx_urls_namespace_short_code ON urls(namespace, short_code);
  CREATE UNIQUE INDEX idx_aliases_namespace_alias_code ON url_aliases(namespace, alias_code);

  CREATE TABLE url_daily_clicks (
    url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    clicks INTEGER NOT NULL,
    PRIMARY KEY (url_id, day)
  );

  CREATE TABLE url_tags (
    url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
    tag_name VARCHAR(50) NOT NULL,
    PRIMARY KEY (url_id, tag_name)
  );
`

let pool: Pool

vi.mock("@/lib/db", () => ({
  getPool: () => pool,
}))

// This test covers route decoding, not authorization. Keep authentication
// disabled regardless of which OIDC variables CI provides.
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>()
  return { ...actual, isAuthEnabled: () => false }
})

describe("DELETE /api/urls/:shortCode/tags/:tagName", () => {
  beforeEach(async () => {
    vi.resetModules()
    const mem = newTestDb()
    const pg = mem.adapters.createPg()
    pool = new pg.Pool() as unknown as Pool
    await pool.query(SCHEMA_SQL)
    await pool.query(
      `
        INSERT INTO urls (original_url, short_code, is_custom)
        VALUES ('https://example.com', 'abc', TRUE);
        INSERT INTO url_tags (url_id, tag_name)
        SELECT id, 'a/b' FROM urls WHERE short_code = 'abc';
      `
    )
  })

  it("removes a tag whose encoded name contains a slash", async () => {
    const { DELETE } = await import("./route")
    const request = new NextRequest(
      "http://localhost/api/urls/abc/tags/a%2Fb",
      { method: "DELETE" }
    )

    const response = await DELETE(request)

    expect(response.status).toBe(204)
    const remainingTags = await pool.query(
      "SELECT tag_name FROM url_tags ORDER BY tag_name"
    )
    expect(remainingTags.rows).toEqual([])
  })
})
