import type { Pool } from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { newTestDb } from "../test/pg-mem"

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

  CREATE TABLE api_tokens (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    token_hash CHAR(64) UNIQUE NOT NULL,
    token_prefix VARCHAR(16) NOT NULL,
    -- as init.sql, but pg-mem fails a CHECK that evaluates to NULL where
    -- Postgres passes it: hence the explicit NULL for service tokens
    role VARCHAR(10) CHECK (role IS NULL OR role IN ('admin', 'viewer')),
    kind VARCHAR(10) NOT NULL DEFAULT 'personal' CHECK (kind IN ('personal', 'session', 'service')),
    namespace VARCHAR(8) REFERENCES namespaces(name),
    owner_sub VARCHAR(255) NOT NULL,
    owner_name VARCHAR(255) NOT NULL,
    owner_email VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT api_tokens_service_namespace CHECK ((kind = 'service') = (namespace IS NOT NULL)),
    CONSTRAINT api_tokens_service_role CHECK ((kind = 'service') = (role IS NULL))
  );
`

let pool: Pool

vi.mock("./db", () => ({
  getPool: () => pool,
}))

async function freshPool() {
  const mem = newTestDb()
  const pg = mem.adapters.createPg()
  const p = new pg.Pool() as unknown as Pool
  await p.query(SCHEMA_SQL)
  return p
}

describe("UrlService", () => {
  beforeEach(async () => {
    pool = await freshPool()
  })

  it("creates a short URL with a random code when none is given", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl("https://example.com")

    expect(record.original_url).toBe("https://example.com")
    expect(record.is_custom).toBe(false)
    expect(record.short_code).toHaveLength(8)
  })

  it("creates a short URL with a custom code and rejects a duplicate", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl(
      "https://example.com",
      "my-code"
    )
    expect(record.short_code).toBe("my-code")
    expect(record.is_custom).toBe(true)

    await expect(
      service.createShortUrl("https://other.com", "my-code")
    ).rejects.toThrow(/already exists/)
  })

  it("looks up a URL by short code", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")

    const found = await service.getUrlByShortCode("abc")
    expect(found?.original_url).toBe("https://example.com")

    const missing = await service.getUrlByShortCode("nope")
    expect(missing).toBeNull()
  })

  it("updates the destination URL", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")

    const updated = await service.updateUrl("abc", "https://updated.com")
    expect(updated?.original_url).toBe("https://updated.com")
  })

  it("deletes a URL", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")

    expect(await service.deleteUrl("abc")).toBe(true)
    expect(await service.getUrlByShortCode("abc")).toBeNull()
    expect(await service.deleteUrl("abc")).toBe(false)
  })

  it("increments the click count", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")

    await service.incrementClickCount("abc")
    await service.incrementClickCount("abc")

    const found = await service.getUrlByShortCode("abc")
    expect(found?.click_count).toBe(2)
  })

  it("paginates, searches and sorts results", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com/one", "one")
    await service.createShortUrl("https://example.com/two", "two")
    await service.createShortUrl("https://other.com", "three")

    const bySearch = await service.getAllUrls({ search: "example" })
    expect(bySearch.pagination.total).toBe(2)

    const page1 = await service.getAllUrls({
      limit: 2,
      sortBy: "short_code",
      sortOrder: "asc",
    })
    expect(page1.urls.map((u) => u.short_code)).toEqual(["one", "three"])
    expect(page1.pagination.totalPages).toBe(2)
  })

  it("creates a URL with aliases and resolves them for redirects", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki", "docs"]
    )
    expect(record.aliases).toEqual(["wiki", "docs"])

    const viaAlias = await service.resolveClickTarget("wiki")
    expect(viaAlias).toEqual({
      urlId: record.id,
      originalUrl: "https://example.com",
      aliasId: expect.any(Number),
    })
    expect(await service.resolveClickTarget("abc")).toEqual({
      urlId: record.id,
      originalUrl: "https://example.com",
      aliasId: null,
    })
    expect(await service.resolveClickTarget("nope")).toBeNull()
  })

  it("addresses URLs by primary code only outside the redirect", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", [], ["wiki"])

    // GET, PUT and DELETE /urls/:shortCode must agree on what they address
    expect(await service.getUrlByShortCode("wiki")).toBeNull()
    expect(await service.updateUrl("wiki", "https://other.com")).toBeNull()
    expect(await service.deleteUrl("wiki")).toBe(false)
  })

  it("rejects an alias that collides with an existing short code or alias", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const a = await service.createShortUrl("https://a.com", "abc", [], ["wiki"])
    await service.createShortUrl("https://b.com", "def")

    await expect(service.addAlias(a.id, "def")).rejects.toThrow(/already/)
    await expect(service.addAlias(a.id, "wiki")).rejects.toThrow(/already/)
  })

  it("rejects a new short code that is already another URL's alias", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://a.com", "abc", [], ["wiki"])

    await expect(
      service.createShortUrl("https://b.com", "wiki")
    ).rejects.toThrow(/already exists/)
    expect((await service.getAllUrls({})).pagination.total).toBe(1)
  })

  it("removes an alias", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )

    expect(await service.removeAlias(record.id, "wiki")).toBe(true)
    expect(await service.getAliasesForUrl(record.id)).toEqual([])
  })

  it("reconciles aliases to an explicit list on update", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", [], ["wiki"])

    const updated = await service.updateUrl("abc", "https://example.com", [], {
      aliases: ["docs"],
    })
    expect(updated?.aliases).toEqual(["docs"])
  })

  it("keeps aliases when an update leaves them out", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", [], ["wiki"])

    // the pre-alias signature, as API clients written before aliases call it
    const updated = await service.updateUrl("abc", "https://updated.com", [
      "work",
    ])
    expect(updated?.aliases).toEqual(["wiki"])
    expect(updated?.tags).toEqual(["work"])
  })

  it("renames the primary short code, rejecting collisions", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")
    await service.createShortUrl("https://other.com", "taken", [], ["alias"])

    const renamed = await service.renameShortCode("abc", "xyz")
    expect(renamed?.short_code).toBe("xyz")
    expect(await service.getUrlByShortCode("abc")).toBeNull()

    await expect(service.renameShortCode("xyz", "taken")).rejects.toThrow(
      /already exists/
    )
    await expect(service.renameShortCode("xyz", "alias")).rejects.toThrow(
      /already exists/
    )
    expect(await service.renameShortCode("missing", "other")).toBeNull()
  })

  it("renames and updates in one transaction", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc")
    await service.createShortUrl("https://other.com", "taken")

    const updated = await service.updateUrl("abc", "https://new.com", [], {
      newShortCode: "xyz",
      aliases: ["wiki"],
    })
    expect(updated).toMatchObject({
      short_code: "xyz",
      original_url: "https://new.com",
      aliases: ["wiki"],
    })

    // The alias collides, so the rename must be rolled back with it. pg-mem
    // ignores ROLLBACK, so check that both ran in the same transaction.
    const statements: string[] = []
    const connect = pool.connect.bind(pool)
    vi.spyOn(pool, "connect").mockImplementation((async () => {
      const client = await connect()
      const query = client.query.bind(client) as (...args: unknown[]) => unknown
      client.query = ((sql: string, ...rest: unknown[]) => {
        statements.push(sql.trim().split(/\s+/).slice(0, 3).join(" "))
        return query(sql, ...rest)
      }) as typeof client.query
      return client
    }) as never)

    await expect(
      service.updateUrl("xyz", "https://newer.com", [], {
        newShortCode: "renamed",
        aliases: ["taken"],
      })
    ).rejects.toThrow(/already exists/)
    expect(statements[0]).toBe("BEGIN")
    expect(statements).toContain("UPDATE urls SET")
    expect(statements.at(-1)).toBe("ROLLBACK")
    expect(statements).not.toContain("COMMIT")
  })

  it("suggests promotion when renaming to one of the URL's own aliases", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", [], ["wiki"])

    await expect(service.renameShortCode("abc", "wiki")).rejects.toThrow(
      /set as primary/
    )
  })

  it("tracks aggregate and per-alias click counts, and derives direct clicks", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )

    await service.incrementClickCount("abc")
    await service.incrementClickCount("abc")
    await service.incrementClickCount("wiki")

    const url = await service.getUrlByShortCode("abc")
    expect(url?.click_count).toBe(3)

    const stats = await service.getAliasStats("abc")
    expect(stats?.urlClickCount).toBe(2) // direct clicks = 3 total - 1 alias
    expect(stats?.aliases[0]).toMatchObject({
      alias_code: "wiki",
      click_count: 1,
    })
    expect(record.id).toBe(url?.id)
  })

  it("promotes an alias to become the primary code, preserving click history", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )
    await service.incrementClickCount("abc") // 1 direct click on primary
    await service.incrementClickCount("wiki") // 1 click on alias

    const promoted = await service.promoteAlias(record.id, "wiki")
    expect(promoted?.short_code).toBe("wiki")
    expect(promoted?.aliases).toEqual(["abc"])
    expect(promoted?.click_count).toBe(2)

    const stats = await service.getAliasStats("wiki")
    expect(stats?.urlClickCount).toBe(1) // wiki's own direct clicks
    expect(stats?.aliases[0]).toMatchObject({
      alias_code: "abc",
      click_count: 1, // abc's prior direct clicks, carried over
    })
  })

  it("keeps a removed alias's clicks out of the primary code's count", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki", "docs"]
    )
    await service.incrementClickCount("abc")
    await service.incrementClickCount("wiki")
    await service.incrementClickCount("wiki")
    await service.incrementClickCount("docs")

    expect(await service.removeAlias(record.id, "wiki")).toBe(true)
    // reconciling on update removes "docs" the same way
    await service.updateUrl("abc", "https://example.com", [], { aliases: [] })

    const stats = await service.getAliasStats("abc")
    expect(stats).toMatchObject({
      urlClickCount: 1,
      removedAliasClickCount: 3,
      aliases: [],
    })
    expect((await service.getUrlByShortCode("abc"))?.click_count).toBe(4)

    // promoting afterwards must not hand the removed clicks to the old primary
    await service.addAlias(record.id, "new")
    const promoted = await service.promoteAlias(record.id, "new")
    expect(promoted?.short_code).toBe("new")
    const after = await service.getAliasStats("new")
    expect(after?.aliases).toMatchObject([
      { alias_code: "abc", click_count: 1 },
    ])
    expect(after?.urlClickCount).toBe(0)
  })

  it("tracks the primary code's last click apart from its aliases", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )

    await service.incrementClickCount("wiki")
    let stats = await service.getAliasStats("abc")
    expect(stats?.urlLastClickedAt).toBeNull()
    expect(stats?.aliases[0].last_clicked_at).not.toBeNull()
    expect(
      (await service.getUrlByShortCode("abc"))?.last_clicked_at
    ).not.toBeNull()

    // promotion swaps the timestamps along with the codes
    await service.promoteAlias(record.id, "wiki")
    stats = await service.getAliasStats("wiki")
    expect(stats?.urlLastClickedAt).not.toBeNull()
    expect(stats?.aliases).toMatchObject([
      { alias_code: "abc", last_clicked_at: null },
    ])
  })

  it("counts clicks per Rome day, over every code, and never their time", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-23T22:59:59Z"))
      await service.incrementClickCount("abc")
      await service.incrementClickCount("wiki")
      // midnight in Rome
      vi.setSystemTime(new Date("2026-12-23T23:00:00Z"))
      await service.incrementClickCount("wiki")
      vi.setSystemTime(new Date("2026-12-25T10:20:30Z"))

      const stats = await service.getAliasStats("abc")
      expect(stats?.dailyClicks).toHaveLength(30)
      expect(stats?.dailyClicks?.[0]).toEqual({ day: "2026-11-26", clicks: 0 })
      expect(stats?.dailyClicks?.slice(-3)).toEqual([
        { day: "2026-12-23", clicks: 2 },
        { day: "2026-12-24", clicks: 1 },
        { day: "2026-12-25", clicks: 0 },
      ])
      expect(stats?.urlLastClickedAt).toEqual(new Date("2026-12-23T00:00:00Z"))
      expect(stats?.aliases[0].last_clicked_at).toEqual(
        new Date("2026-12-24T00:00:00Z")
      )
      expect((await service.getUrlByShortCode("abc"))?.last_clicked_at).toEqual(
        new Date("2026-12-24T00:00:00Z")
      )
    } finally {
      vi.useRealTimers()
    }

    const { rows } = await pool.query("SELECT * FROM url_daily_clicks")
    expect(Object.keys(rows[0]).sort()).toEqual(["clicks", "day", "url_id"])

    // one statement, so a primary click counts everywhere or nowhere
    const primary = await service.resolveClickTarget("abc")
    const query = vi.spyOn(pool, "query")
    if (primary) await service.recordClick(primary)
    expect(query).toHaveBeenCalledTimes(1)
    query.mockRestore()

    // a click on a URL deleted meanwhile counts nowhere and doesn't fail
    const target = await service.resolveClickTarget("abc")
    await service.deleteUrl("abc")
    if (target) await service.recordClick(target)
    expect(
      (
        await pool.query("SELECT * FROM url_daily_clicks WHERE url_id = $1", [
          record.id,
        ])
      ).rows
    ).toEqual([])
  })

  it("claims an alias under a code lock inside the URL's transaction", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl("https://example.com", "abc")

    const statements: string[] = []
    const connect = pool.connect.bind(pool)
    vi.spyOn(pool, "connect").mockImplementation((async () => {
      const client = await connect()
      const query = client.query.bind(client) as (...args: unknown[]) => unknown
      client.query = ((sql: string, ...rest: unknown[]) => {
        statements.push(sql.trim().split(/\s+/).slice(0, 2).join(" "))
        return query(sql, ...rest)
      }) as typeof client.query
      return client
    }) as never)

    expect(await service.addAlias(record.id, "wiki")).toBe(true)
    expect(statements[0]).toBe("BEGIN")
    const lock = statements.indexOf("SELECT pg_advisory_xact_lock($1,")
    expect(lock).toBeGreaterThan(0)
    expect(statements.indexOf("INSERT INTO")).toBeGreaterThan(lock)
    expect(statements.at(-1)).toBe("COMMIT")

    expect(await service.addAlias(9999, "docs")).toBe(false)
  })

  it("only reports code collisions as CodeConflictError", async () => {
    const { CodeConflictError, UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", [], ["wiki"])

    await expect(
      service.createShortUrl("https://other.com", "wiki")
    ).rejects.toBeInstanceOf(CodeConflictError)
    await expect(service.renameShortCode("abc", "wiki")).rejects.toBeInstanceOf(
      CodeConflictError
    )
  })

  it("prefers a primary code when a code is also another URL's alias", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const a = await service.createShortUrl("https://a.com", "abc")
    const b = await service.createShortUrl("https://b.com", "wiki")
    // only reachable by bypassing the service, e.g. an older release
    await pool.query(
      "INSERT INTO url_aliases (url_id, alias_code) VALUES ($1, 'wiki')",
      [a.id]
    )

    expect(await service.resolveClickTarget("wiki")).toMatchObject({
      urlId: b.id,
      aliasId: null,
    })
  })

  it("applies alias additions and removals on top of the current aliases", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      [],
      ["wiki"]
    )
    // added elsewhere after the edit form loaded ["wiki"]
    await service.addAlias(record.id, "docs")

    const updated = await service.updateUrl("abc", "https://example.com", [], {
      addAliases: ["new"],
      removeAliases: ["wiki"],
    })
    expect(updated?.aliases.toSorted()).toEqual(["docs", "new"])
  })

  it("marks a URL as custom once its code is renamed or promoted", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const random = await service.createShortUrl("https://a.com")
    expect(random.is_custom).toBe(false)
    expect(
      (await service.renameShortCode(random.short_code, "hello"))?.is_custom
    ).toBe(true)

    const other = await service.createShortUrl("https://b.com")
    await service.addAlias(other.id, "world")
    expect((await service.promoteAlias(other.id, "world"))?.is_custom).toBe(
      true
    )
  })

  it("creates a URL with tags and lists all distinct tags", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl("https://example.com", "abc", [
      "work",
      "personal",
    ])
    expect(record.tags).toEqual(["personal", "work"])
    expect(record.aliases).toEqual([])
    expect(await service.getAllTags()).toEqual(["personal", "work"])
  })

  it("adds and removes tags from an existing URL", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl("https://example.com", "abc")

    await service.addTag(record.id, "work")
    expect(await service.getTagsForUrl(record.id)).toEqual(["work"])

    expect(await service.removeTag(record.id, "work")).toBe(true)
    expect(await service.getTagsForUrl(record.id)).toEqual([])
  })

  it("reconciles tags to an explicit list on update, including clearing them", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "abc", ["work"])

    const updated = await service.updateUrl("abc", "https://example.com", [
      "personal",
    ])
    expect(updated?.tags).toEqual(["personal"])

    const cleared = await service.updateUrl("abc", "https://example.com", [])
    expect(cleared?.tags).toEqual([])
  })

  it("filters URLs by tag", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com/one", "one", ["work"])
    await service.createShortUrl("https://example.com/two", "two", ["personal"])

    const filtered = await service.getAllUrls({ tag: "work" })
    expect(filtered.urls.map((u) => u.short_code)).toEqual(["one"])
  })

  it("finds URLs by alias when searching", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com/one", "one", [], ["wiki"])
    await service.createShortUrl("https://example.com/two", "two")

    const found = await service.getAllUrls({ search: "wik" })
    expect(found.urls.map((u) => u.short_code)).toEqual(["one"])
    expect(found.pagination.total).toBe(1)
  })

  it("keeps aliases and tags independent when both are set on the same URL", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl(
      "https://example.com",
      "abc",
      ["work"],
      ["wiki"]
    )
    expect(record.aliases).toEqual(["wiki"])
    expect(record.tags).toEqual(["work"])

    const found = await service.getUrlByShortCode("abc")
    expect(found?.aliases).toEqual(["wiki"])
    expect(found?.tags).toEqual(["work"])
  })
})

describe("namespaces", () => {
  beforeEach(async () => {
    pool = await freshPool()
    await pool.query("INSERT INTO namespaces (name) VALUES ('g'), ('x')")
  })

  it("serves a namespaced code case-insensitively, stored upper-case", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()

    const record = await service.createShortUrl(
      "https://t.me/+abc",
      "abc01",
      [],
      [],
      "g"
    )
    expect(record.short_code).toBe("ABC01")
    expect(record.namespace).toBe("g")

    for (const code of ["ABC01", "abc01", "aBc01"]) {
      expect(await service.resolveClickTarget(code, "g")).toMatchObject({
        urlId: record.id,
        originalUrl: "https://t.me/+abc",
      })
      expect((await service.getUrlByShortCode(code, "g"))?.id).toBe(record.id)
    }
    // not at the root, nor in another namespace
    expect(await service.resolveClickTarget("ABC01")).toBeNull()
    expect(await service.resolveClickTarget("ABC01", "x")).toBeNull()
  })

  it("adds an alias given twice in different cases once", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://g.org", "abc", [], [], "g")

    const updated = await service.updateUrl("abc", "https://g.org", [], {
      addAliases: ["docs", "DOCS", "docs"],
      namespace: "g",
    })
    expect(updated?.aliases).toEqual(["DOCS"])
  })

  it("keeps root codes case-sensitive", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://example.com", "Abc")

    expect(await service.resolveClickTarget("Abc")).not.toBeNull()
    expect(await service.resolveClickTarget("abc")).toBeNull()
  })

  it("lets the same code live at the root and in namespaces", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const root = await service.createShortUrl("https://root.org", "ABC")
    const g = await service.createShortUrl("https://g.org", "ABC", [], [], "g")
    const x = await service.createShortUrl("https://x.org", "abc", [], [], "x")

    expect((await service.resolveClickTarget("ABC"))?.urlId).toBe(root.id)
    expect((await service.resolveClickTarget("abc", "g"))?.urlId).toBe(g.id)
    expect((await service.resolveClickTarget("ABC", "x"))?.urlId).toBe(x.id)

    const { CodeConflictError } = await import("./url-service")
    await expect(
      service.createShortUrl("https://dup.org", "abc", [], [], "g")
    ).rejects.toBeInstanceOf(CodeConflictError)
    await expect(
      service.createShortUrl("https://dup.org", "ABC")
    ).rejects.toBeInstanceOf(CodeConflictError)
  })

  it("lists one namespace at a time, the root by default", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://root.org", "root")
    await service.createShortUrl("https://g.org/1", "G1", [], [], "g")
    await service.createShortUrl("https://g.org/2", "G2", [], [], "g")

    const root = await service.getAllUrls({})
    expect(root.urls.map((u) => u.short_code)).toEqual(["root"])
    expect(root.pagination.total).toBe(1)

    const g = await service.getAllUrls({
      namespace: "g",
      sortBy: "short_code",
      sortOrder: "asc",
    })
    expect(g.urls.map((u) => u.short_code)).toEqual(["G1", "G2"])
    expect(g.pagination.total).toBe(2)

    expect((await service.getAllUrls({ search: "G1" })).urls).toEqual([])
  })

  it("updates, renames and deletes only within the namespace", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://root.org", "ABC")
    await service.createShortUrl("https://g.org", "ABC", [], [], "g")

    expect(await service.updateUrl("abc", "https://new.org", [])).toBeNull()
    const updated = await service.updateUrl("abc", "https://new.org", ["t"], {
      namespace: "g",
    })
    expect(updated).toMatchObject({ original_url: "https://new.org" })
    expect((await service.getUrlByShortCode("ABC"))?.original_url).toBe(
      "https://root.org"
    )

    const renamed = await service.renameShortCode("abc", "def", "g")
    expect(renamed?.short_code).toBe("DEF")

    expect(await service.deleteUrl("def")).toBe(false)
    expect(await service.deleteUrl("def", "g")).toBe(true)
    expect(await service.getUrlByShortCode("ABC")).not.toBeNull()
  })

  it("takes the sync namespace lock before row or code locks for namespaced writes", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const url = await service.createShortUrl(
      "https://g.org",
      "abc",
      [],
      ["wiki"],
      "g"
    )

    const statements: string[] = []
    const connect = pool.connect.bind(pool)
    vi.spyOn(pool, "connect").mockImplementation((async () => {
      const client = await connect()
      const query = client.query.bind(client) as (...args: unknown[]) => unknown
      client.query = ((sql: string, ...rest: unknown[]) => {
        statements.push(sql.trim())
        return query(sql, ...rest)
      }) as typeof client.query
      return client
    }) as never)

    const writes = {
      create: () =>
        service.createShortUrl("https://g.org/new", "other", [], [], "g"),
      edit: () =>
        service.updateUrl("abc", "https://g.org/edit", [], {
          namespace: "g",
          newShortCode: "edited",
        }),
      rename: () => service.renameShortCode("edited", "renamed", "g"),
      addAlias: () => service.addAlias(url.id, "docs"),
      removeAlias: () => service.removeAlias(url.id, "docs"),
      promoteAlias: () => service.promoteAlias(url.id, "wiki"),
      delete: () => service.deleteUrl("wiki", "g"),
    }

    for (const [name, write] of Object.entries(writes)) {
      statements.length = 0
      expect(await write(), name).toBeTruthy()
      const namespaceLock = statements.indexOf(
        "SELECT pg_advisory_xact_lock($1, $2)"
      )
      const firstLockOrWrite = statements.findIndex(
        (sql) =>
          sql.includes("FOR UPDATE") ||
          sql.startsWith("SELECT pg_advisory_xact_lock($1, v.k)") ||
          /^(INSERT|UPDATE|DELETE)\b/.test(sql)
      )
      expect(statements.at(0), name).toBe("BEGIN")
      expect(namespaceLock, name).toBeGreaterThan(0)
      expect(firstLockOrWrite, name).toBeGreaterThan(namespaceLock)
      expect(statements.at(-1), name).toBe("COMMIT")
    }
    expect(await service.getUrlByShortCode("wiki", "g")).toBeNull()
  })

  it("rejects a URL in a namespace that does not exist", async () => {
    const { NamespaceNotFoundError, UrlService } = await import("./url-service")
    const service = new UrlService()

    await expect(
      service.createShortUrl("https://g.org", "ABC", [], [], "nope")
    ).rejects.toBeInstanceOf(NamespaceNotFoundError)
  })

  it("keeps aliases in their URL's namespace", async () => {
    const { CodeConflictError, UrlService } = await import("./url-service")
    const service = new UrlService()
    const root = await service.createShortUrl(
      "https://root.org",
      "root",
      [],
      ["WIKI"]
    )
    const g = await service.createShortUrl(
      "https://g.org",
      "main",
      [],
      ["wiki"],
      "g"
    )
    expect(g.aliases).toEqual(["WIKI"])

    expect((await service.resolveClickTarget("WIKI"))?.urlId).toBe(root.id)
    expect((await service.resolveClickTarget("wiki", "g"))?.urlId).toBe(g.id)

    expect(await service.addAlias(g.id, "docs")).toBe(true)
    expect((await service.getUrlByShortCode("MAIN", "g"))?.aliases).toEqual([
      "WIKI",
      "DOCS",
    ])
    // the alias is taken in g, whatever its case
    await expect(
      service.createShortUrl("https://other.org", "Docs", [], [], "g")
    ).rejects.toBeInstanceOf(CodeConflictError)
    // but free at the root
    await service.createShortUrl("https://other.org", "DOCS")

    expect(await service.removeAlias(g.id, "docs")).toBe(true)
    expect(await service.resolveClickTarget("DOCS", "g")).toBeNull()
  })

  it("promotes an alias inside its namespace", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    const g = await service.createShortUrl(
      "https://g.org",
      "main",
      [],
      ["wiki"],
      "g"
    )

    const promoted = await service.promoteAlias(g.id, "wiki")
    expect(promoted).toMatchObject({
      short_code: "WIKI",
      namespace: "g",
      aliases: ["MAIN"],
    })
    expect((await service.resolveClickTarget("main", "g"))?.aliasId).not.toBe(
      null
    )
    expect(await service.resolveClickTarget("MAIN")).toBeNull()
  })

  it("counts clicks on namespaced codes and their aliases", async () => {
    const { UrlService } = await import("./url-service")
    const service = new UrlService()
    await service.createShortUrl("https://g.org", "main", [], ["wiki"], "g")

    await service.incrementClickCount("main", "g")
    await service.incrementClickCount("WIKI", "g")
    await service.incrementClickCount("main")

    const stats = await service.getAliasStats("MAIN", "g")
    expect(stats).toMatchObject({ urlClickCount: 1 })
    expect(stats?.aliases[0]).toMatchObject({ click_count: 1 })
    expect((await service.getUrlByShortCode("main", "g"))?.click_count).toBe(2)
  })

  it("rejects reserved names and namespace names as root codes", async () => {
    const { CodeConflictError, UrlService } = await import("./url-service")
    const service = new UrlService()
    const record = await service.createShortUrl("https://example.com", "abc")

    for (const code of ["admin", "API", "auth", "session", "privacy", "G"]) {
      await expect(
        service.createShortUrl("https://example.com", code)
      ).rejects.toThrow(CodeConflictError)
    }
    await expect(service.addAlias(record.id, "admin")).rejects.toThrow(
      /reserved/
    )
    await expect(service.renameShortCode("abc", "x")).rejects.toThrow(
      /namespace/
    )
    // inside a namespace, those names are plain codes
    await service.createShortUrl("https://example.com", "admin", [], [], "g")
  })
})

describe("NamespaceService", () => {
  beforeEach(async () => {
    pool = await freshPool()
  })

  it("creates, lists and gets namespaces", async () => {
    const { NamespaceService } = await import("./namespace-service")
    const service = new NamespaceService()

    const created = await service.createNamespace("g", "Group join links")
    expect(created).toMatchObject({
      name: "g",
      description: "Group join links",
    })
    await service.createNamespace("a1")

    expect((await service.listNamespaces()).map((n) => n.name)).toEqual([
      "a1",
      "g",
    ])
    expect(await service.getNamespace("g")).toMatchObject({ name: "g" })
    expect(await service.getNamespace("nope")).toBeNull()
  })

  it("rejects invalid, reserved, duplicate and clashing names", async () => {
    const { NamespaceService } = await import("./namespace-service")
    const { CodeConflictError, UrlService } = await import("./url-service")
    const service = new NamespaceService()
    const urls = new UrlService()
    await service.createNamespace("g")
    await urls.createShortUrl("https://example.com", "Docs", [], ["wiki"])

    for (const name of ["G", "toolong12", "a-b", "", "admin", "api", "g"]) {
      await expect(service.createNamespace(name)).rejects.toBeInstanceOf(
        CodeConflictError
      )
    }
    // a root code or alias with that name, in any case
    await expect(service.createNamespace("docs")).rejects.toThrow(/root/)
    await expect(service.createNamespace("wiki")).rejects.toThrow(/root/)
  })
})
