import { contract } from "@polinetwork/polinet.cc"
import { initClient } from "@ts-rest/core"
import { NextRequest } from "next/server"
import type { Pool } from "pg"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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

vi.mock("@/lib/db", () => ({
  getPool: () => pool,
}))

// OIDC configured: every call needs a token, and managed namespaces apply
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>()
  return { ...actual, isAuthEnabled: () => true }
})

const OWNER = { sub: "user-1", name: "Ada Lovelace", email: "ada@example.com" }

async function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  token?: string,
  body?: unknown
) {
  const route = await import("./route")
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers["content-type"] = "application/json"
  return route[method](
    new NextRequest(`http://localhost/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

async function tokens() {
  const { apiTokenService } = await import("@/lib/api-tokens")
  const admin = await apiTokenService.create(OWNER, "admin key", "admin")
  const viewer = await apiTokenService.create(OWNER, "viewer key", "viewer")
  return { admin: admin.token, viewer: viewer.token }
}

async function serviceToken(namespace: string) {
  const { apiTokenService } = await import("@/lib/api-tokens")
  return (await apiTokenService.createServiceToken(OWNER, "svc", namespace))
    .token
}

async function codes(namespace: string) {
  const { rows } = await pool.query(
    "SELECT short_code, original_url FROM urls WHERE namespace = $1 ORDER BY short_code",
    [namespace]
  )
  return rows.map((row) => `${row.short_code}=${row.original_url}`)
}

beforeEach(async () => {
  vi.resetModules()
  const mem = newTestDb()
  const pg = mem.adapters.createPg()
  pool = new pg.Pool() as unknown as Pool
  await pool.query(SCHEMA_SQL)

  // pg-mem ignores ROLLBACK: restore a snapshot instead, so the tests see
  // what Postgres leaves behind after a failed transaction
  const connect = pool.connect.bind(pool)
  pool.connect = (async () => {
    const client = await connect()
    const query = client.query.bind(client) as (...args: unknown[]) => unknown
    let snapshot: ReturnType<typeof mem.backup> | null = null
    client.query = ((sql: unknown, ...rest: unknown[]) => {
      if (sql === "BEGIN") snapshot = mem.backup()
      if (sql === "ROLLBACK") snapshot?.restore()
      return query(sql, ...rest)
    }) as typeof client.query
    return client
  }) as typeof pool.connect
})

describe("/namespaces", () => {
  it("lets admins create namespaces and everyone with a token list them", async () => {
    const { admin, viewer } = await tokens()

    const created = await call("POST", "/namespaces", admin, {
      name: "g",
      description: "Group join links",
    })
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({
      name: "g",
      description: "Group join links",
      managed: false,
    })

    const listed = await call("GET", "/namespaces", viewer)
    expect(listed.status).toBe(200)
    expect((await listed.json()).map((n: { name: string }) => n.name)).toEqual([
      "g",
    ])
  })

  it("creates protected namespaces unless asked for a public one", async () => {
    const { admin, viewer } = await tokens()

    for (const [body, expected] of [
      [{ name: "g" }, false],
      [{ name: "ev", public: false }, false],
      [{ name: "b", public: true }, true],
    ] as const) {
      const created = await call("POST", "/namespaces", admin, body)
      expect(created.status).toBe(201)
      expect((await created.json()).public).toBe(expected)
    }
    const invalid = await call("POST", "/namespaces", admin, {
      name: "x",
      public: "yes",
    })
    expect(invalid.status).toBe(400)

    const listed = await call("GET", "/namespaces", viewer)
    expect(
      (await listed.json()).map((n: { name: string; public: boolean }) => [
        n.name,
        n.public,
      ])
    ).toEqual([
      ["b", true],
      ["ev", false],
      ["g", false],
    ])
  })

  it("rejects invalid, reserved and taken names", async () => {
    const { admin } = await tokens()
    await pool.query(
      "INSERT INTO urls (original_url, short_code) VALUES ('https://example.com', 'docs')"
    )
    await call("POST", "/namespaces", admin, { name: "g" })

    for (const name of ["G", "toolong12", "a-b"]) {
      const response = await call("POST", "/namespaces", admin, { name })
      expect(response.status).toBe(400)
    }
    for (const name of ["admin", "docs", "g"]) {
      const response = await call("POST", "/namespaces", admin, { name })
      expect(response.status).toBe(400)
      expect((await response.json()).error).toMatch(/reserved|root|exists/)
    }
  })

  it("needs a token, a personal admin one to create", async () => {
    const { viewer } = await tokens()
    await pool.query("INSERT INTO namespaces (name) VALUES ('g')")
    const service = await serviceToken("g")

    expect((await call("GET", "/namespaces")).status).toBe(401)
    expect((await call("GET", "/namespaces", service)).status).toBe(403)
    for (const token of [viewer, service]) {
      expect(
        (await call("POST", "/namespaces", token, { name: "x" })).status
      ).toBe(403)
    }
  })
})

describe("/namespaces/:namespace/urls/:shortCode", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g'), ('x')")
  })

  it("upserts idempotently, keeping clicks and creation time", async () => {
    const service = await serviceToken("g")
    const body = { url: "https://t.me/+one", tags: ["telegram"] }

    const created = await call("PUT", "/namespaces/g/urls/abc01", service, body)
    expect(created.status).toBe(201)
    const first = await created.json()
    expect(first).toMatchObject({
      short_code: "ABC01",
      namespace: "g",
      original_url: "https://t.me/+one",
      tags: ["telegram"],
    })

    await pool.query("UPDATE urls SET click_count = 5 WHERE id = $1", [
      first.id,
    ])
    const again = await call("PUT", "/namespaces/g/urls/ABC01", service, body)
    expect(again.status).toBe(200)
    const second = await again.json()
    expect(second).toMatchObject({ id: first.id, click_count: 5 })
    expect(second.updated_at).toBe(first.updated_at)

    const changed = await call("PUT", "/namespaces/g/urls/abc01", service, {
      url: "https://t.me/+two",
    })
    expect(changed.status).toBe(200)
    expect(await changed.json()).toMatchObject({
      id: first.id,
      original_url: "https://t.me/+two",
      tags: [],
      click_count: 5,
      created_at: first.created_at,
    })

    const read = await call("GET", "/namespaces/g/urls/Abc01", service)
    expect(read.status).toBe(200)
    expect((await read.json()).original_url).toBe("https://t.me/+two")
  })

  it("deletes idempotently", async () => {
    const service = await serviceToken("g")
    await call("PUT", "/namespaces/g/urls/abc01", service, {
      url: "https://t.me/+one",
    })

    expect(
      (await call("DELETE", "/namespaces/g/urls/abc01", service)).status
    ).toBe(204)
    expect(
      (await call("DELETE", "/namespaces/g/urls/abc01", service)).status
    ).toBe(204)
    expect(
      (await call("GET", "/namespaces/g/urls/abc01", service)).status
    ).toBe(404)
  })

  it("answers 404 for an unknown namespace", async () => {
    const { admin } = await tokens()

    for (const [method, body] of [
      ["PUT", { url: "https://example.com" }],
      ["DELETE", undefined],
      ["GET", undefined],
    ] as const) {
      const response = await call(
        method,
        "/namespaces/nope/urls/abc",
        admin,
        body
      )
      expect(response.status).toBe(404)
    }
    expect((await call("GET", "/namespaces/nope/urls", admin)).status).toBe(404)
  })

  it("only redirects to http and https", async () => {
    const service = await serviceToken("g")

    for (const url of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "ftp://example.com",
      "not a url",
    ]) {
      const response = await call("PUT", "/namespaces/g/urls/abc01", service, {
        url,
      })
      expect(response.status).toBe(400)
    }
    expect(await codes("g")).toEqual([])
  })

  it("rejects invalid codes and codes taken by an alias", async () => {
    const service = await serviceToken("g")
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl("https://g.org", "main", [], ["wiki"], "g")

    const invalid = await call(
      "PUT",
      "/namespaces/g/urls/not%20valid",
      service,
      {
        url: "https://example.com",
      }
    )
    expect(invalid.status).toBe(400)

    const alias = await call("PUT", "/namespaces/g/urls/wiki", service, {
      url: "https://example.com",
    })
    expect(alias.status).toBe(400)
    expect((await alias.json()).error).toMatch(/alias/)
  })

  it("authorizes service tokens per namespace, and people per role", async () => {
    const { admin, viewer } = await tokens()
    const body = { url: "https://example.com" }

    expect(
      (await call("PUT", "/namespaces/g/urls/abc", undefined, body)).status
    ).toBe(401)
    expect(
      (await call("PUT", "/namespaces/g/urls/abc", viewer, body)).status
    ).toBe(403)
    expect((await call("DELETE", "/namespaces/g/urls/abc")).status).toBe(401)
    expect(
      (await call("DELETE", "/namespaces/g/urls/abc", viewer)).status
    ).toBe(403)
    expect(
      (await call("POST", "/namespaces/g/sync", undefined, { urls: [] })).status
    ).toBe(401)
    expect(
      (await call("POST", "/namespaces/g/sync", viewer, { urls: [] })).status
    ).toBe(403)
    for (const path of ["/namespaces/g/urls", "/namespaces/g/urls/abc"]) {
      expect((await call("GET", path)).status).toBe(401)
    }
    expect((await call("GET", "/namespaces/g/urls/abc", viewer)).status).toBe(
      404
    )
    // not managed yet: admins write
    expect(
      (await call("PUT", "/namespaces/g/urls/abc", admin, body)).status
    ).toBe(201)

    const service = await serviceToken("g")
    // managed now: admins read only
    expect(
      (await call("PUT", "/namespaces/g/urls/abc", admin, body)).status
    ).toBe(403)
    expect((await call("DELETE", "/namespaces/g/urls/abc", admin)).status).toBe(
      403
    )
    expect((await call("GET", "/namespaces/g/urls/abc", admin)).status).toBe(
      200
    )
    expect(
      (await call("POST", "/namespaces/g/sync", admin, { urls: [] })).status
    ).toBe(403)

    // a service token of g can't touch x
    expect(
      (await call("PUT", "/namespaces/x/urls/abc", service, body)).status
    ).toBe(403)
    expect((await call("GET", "/namespaces/x/urls", service)).status).toBe(403)
    expect(
      (await call("PUT", "/namespaces/g/urls/abc", service, body)).status
    ).toBe(200)
  })

  it("lists a namespace with the filters of GET /urls", async () => {
    const service = await serviceToken("g")
    const { viewer } = await tokens()
    for (const code of ["b2", "a1", "c3"]) {
      await call("PUT", `/namespaces/g/urls/${code}`, service, {
        url: `https://example.com/${code}`,
        tags: code === "a1" ? ["first"] : [],
      })
    }
    await pool.query(
      "INSERT INTO urls (original_url, short_code) VALUES ('https://root.org', 'root')"
    )

    const page = await call(
      "GET",
      "/namespaces/g/urls?sortBy=short_code&sortOrder=asc&limit=2",
      viewer
    )
    expect(page.status).toBe(200)
    const body = await page.json()
    expect(body.urls.map((u: { short_code: string }) => u.short_code)).toEqual([
      "A1",
      "B2",
    ])
    expect(body.pagination).toMatchObject({ total: 3, totalPages: 2 })

    const tagged = await call("GET", "/namespaces/g/urls?tag=first", service)
    expect(
      (await tagged.json()).urls.map(
        (u: { short_code: string }) => u.short_code
      )
    ).toEqual(["A1"])
  })

  it("lists aggregate, root and namespace tags separately", async () => {
    const { viewer } = await tokens()
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl(
      "https://g.org",
      "a1",
      ["chat", "ing"],
      [],
      "g"
    )
    await urlService.createShortUrl("https://x.org", "b1", ["other"], [], "x")
    await urlService.createShortUrl("https://root.org", "r1", ["root"])
    const service = await serviceToken("g")

    for (const token of [viewer, service]) {
      const response = await call("GET", "/namespaces/g/tags", token)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(["chat", "ing"])
    }
    const all = await call("GET", "/tags", viewer)
    expect(all.status).toBe(200)
    expect(await all.json()).toEqual(["chat", "ing", "other", "root"])

    const root = await call("GET", "/tags/root", viewer)
    expect(root.status).toBe(200)
    expect(await root.json()).toEqual(["root"])

    expect((await call("GET", "/tags/root")).status).toBe(401)
    expect((await call("GET", "/tags/root", service)).status).toBe(403)
    expect((await call("GET", "/namespaces/g/tags")).status).toBe(401)
    expect((await call("GET", "/namespaces/x/tags", service)).status).toBe(403)
    expect((await call("GET", "/namespaces/nope/tags", viewer)).status).toBe(
      404
    )
  })
})

describe("/namespaces/:namespace/sync", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g'), ('x')")
  })

  it("creates, updates and keeps entries without pruning", async () => {
    const service = await serviceToken("g")
    await call("PUT", "/namespaces/g/urls/keep", service, {
      url: "https://t.me/+keep",
    })
    await call("PUT", "/namespaces/g/urls/change", service, {
      url: "https://t.me/+old",
    })
    await call("PUT", "/namespaces/g/urls/other", service, {
      url: "https://t.me/+other",
    })

    const response = await call("POST", "/namespaces/g/sync", service, {
      urls: [
        { shortCode: "keep", url: "https://t.me/+keep" },
        { shortCode: "CHANGE", url: "https://t.me/+new", tags: ["wa"] },
        { shortCode: "new", url: "https://t.me/+fresh", tags: ["tg"] },
      ],
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      created: 1,
      updated: 1,
      unchanged: 1,
      deleted: 0,
    })
    expect(await codes("g")).toEqual([
      "CHANGE=https://t.me/+new",
      "KEEP=https://t.me/+keep",
      "NEW=https://t.me/+fresh",
      "OTHER=https://t.me/+other",
    ])
    const fresh = await call("GET", "/namespaces/g/urls/new", service)
    expect((await fresh.json()).tags).toEqual(["tg"])
  })

  it("leaves the namespace equal to the request with prune", async () => {
    const service = await serviceToken("g")
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl("https://root.org", "OTHER")
    await urlService.createShortUrl("https://x.org", "OTHER", [], [], "x")
    for (const code of ["a", "b", "c"]) {
      await call("PUT", `/namespaces/g/urls/${code}1`, service, {
        url: `https://t.me/+${code}`,
      })
    }

    const response = await call("POST", "/namespaces/g/sync", service, {
      urls: [
        { shortCode: "a1", url: "https://t.me/+a" },
        { shortCode: "d1", url: "https://t.me/+d" },
      ],
      prune: true,
    })
    expect(await response.json()).toEqual({
      created: 1,
      updated: 0,
      unchanged: 1,
      deleted: 2,
    })
    expect(await codes("g")).toEqual([
      "A1=https://t.me/+a",
      "D1=https://t.me/+d",
    ])
    // other namespaces and the root are untouched
    expect(await codes("x")).toEqual(["OTHER=https://x.org"])
    const { rows } = await pool.query(
      "SELECT short_code FROM urls WHERE namespace IS NULL"
    )
    expect(rows).toEqual([{ short_code: "OTHER" }])
  })

  it("changes nothing when an entry fails", async () => {
    const service = await serviceToken("g")
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl("https://g.org", "main", [], ["wiki"], "g")
    const before = await codes("g")

    // fails after main is updated: the update is rolled back too
    const aliasClash = await call("POST", "/namespaces/g/sync", service, {
      urls: [
        { shortCode: "main", url: "https://g.org/changed" },
        { shortCode: "new", url: "https://t.me/+new" },
        { shortCode: "wiki", url: "https://t.me/+wiki" },
      ],
      prune: true,
    })
    expect(aliasClash.status).toBe(400)
    expect((await aliasClash.json()).error).toMatch(/WIKI/)

    const duplicate = await call("POST", "/namespaces/g/sync", service, {
      urls: [
        { shortCode: "dup", url: "https://t.me/+1" },
        { shortCode: "DUP", url: "https://t.me/+2" },
      ],
    })
    expect(duplicate.status).toBe(400)
    expect((await duplicate.json()).error).toMatch(/DUP/)

    const invalid = await call("POST", "/namespaces/g/sync", service, {
      urls: [
        { shortCode: "ok", url: "https://t.me/+ok" },
        { shortCode: "bad code", url: "javascript:alert(1)" },
      ],
    })
    expect(invalid.status).toBe(400)
    // the offending entry is pointed out by its index
    const issues: { path: (string | number)[] }[] = (await invalid.json())
      .bodyErrors.issues
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        ["urls", 1, "shortCode"],
        ["urls", 1, "url"],
      ])
    )

    expect(await codes("g")).toEqual(before)
  })

  it("accepts 5000 entries and rejects more before checking them", async () => {
    const service = await serviceToken("g")
    const urls = Array.from({ length: 5001 }, (_, i) => ({
      shortCode: `C${i}`,
      url: `https://t.me/+${i}`,
    }))

    const tooMany = await call("POST", "/namespaces/g/sync", service, { urls })
    expect(tooMany.status).toBe(400)
    expect(await codes("g")).toEqual([])

    // one issue for the list, none per entry
    const invalid = await call("POST", "/namespaces/g/sync", service, {
      urls: Array.from({ length: 100_000 }, () => ({})),
    })
    expect(invalid.status).toBe(400)
    const issues: { path: (string | number)[]; code: string }[] = (
      await invalid.json()
    ).bodyErrors.issues
    expect(issues).toMatchObject([{ path: ["urls"], code: "too_big" }])

    const fits = await call("POST", "/namespaces/g/sync", service, {
      urls: urls.slice(0, 5000),
    })
    expect(fits.status).toBe(200)
    expect((await fits.json()).created).toBe(5000)
  }, 60_000)

  it("answers 404 for an unknown namespace", async () => {
    const { admin } = await tokens()
    const response = await call("POST", "/namespaces/nope/sync", admin, {
      urls: [],
    })
    expect(response.status).toBe(404)
  })
})

describe("sync failures", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g')")
  })

  /** Makes the first statement starting with `prefix` throw `error`. */
  function failOn(prefix: string, error: Error) {
    const connect = pool.connect.bind(pool)
    vi.spyOn(pool, "connect").mockImplementation((async () => {
      const client = await connect()
      const query = client.query.bind(client)
      client.query = ((sql: unknown, ...rest: unknown[]) => {
        if (typeof sql === "string" && sql.trim().startsWith(prefix)) {
          return Promise.reject(error)
        }
        return (query as (...args: unknown[]) => unknown)(sql, ...rest)
      }) as typeof client.query
      return client
    }) as typeof pool.connect)
  }

  async function seeded() {
    const service = await serviceToken("g")
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl("https://g.org", "main", ["a"], [], "g")
    await urlService.createShortUrl("https://g.org/old", "old", [], [], "g")
    return { service, before: await codes("g") }
  }

  const payload = {
    urls: [
      { shortCode: "main", url: "https://g.org/changed", tags: ["b"] },
      { shortCode: "new", url: "https://t.me/+new", tags: ["c"] },
    ],
    prune: true,
  }

  it("rolls everything back when a late statement fails", async () => {
    const { service, before } = await seeded()
    // the tags go in last, after the update, the prune and the insert
    failOn("INSERT INTO url_tags", new Error("connection lost"))
    vi.spyOn(console, "error").mockImplementation(() => {})

    const response = await call("POST", "/namespaces/g/sync", service, payload)
    expect(response.status).toBe(500)
    expect(JSON.stringify(await response.json())).not.toMatch(/connection/)
    vi.restoreAllMocks()
    expect(await codes("g")).toEqual(before)
    const { rows } = await pool.query("SELECT tag_name FROM url_tags")
    expect(rows.map((row) => row.tag_name)).toEqual(["a"])
  })

  it("answers 400 when a code is claimed concurrently", async () => {
    const { service, before } = await seeded()
    failOn(
      "INSERT INTO urls",
      Object.assign(new Error("duplicate key"), { code: "23505" })
    )

    const response = await call("POST", "/namespaces/g/sync", service, payload)
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/retry/)
    vi.restoreAllMocks()
    expect(await codes("g")).toEqual(before)
  })

  it("frees the aliases of pruned links", async () => {
    const service = await serviceToken("g")
    const { urlService } = await import("@/lib/url-service")
    await urlService.createShortUrl("https://g.org", "main", [], ["wiki"], "g")

    const response = await call("POST", "/namespaces/g/sync", service, {
      urls: [{ shortCode: "wiki", url: "https://t.me/+wiki" }],
      prune: true,
    })
    expect(response.status).toBe(200)
    expect(await codes("g")).toEqual(["WIKI=https://t.me/+wiki"])
  })
})

describe("request bodies", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g')")
  })

  const oversized = {
    urls: [{ shortCode: "abc", url: "https://example.com" }],
    padding: "x".repeat(8 * 1024 * 1024),
  }

  it("are limited in size", async () => {
    const service = await serviceToken("g")
    const response = await call(
      "POST",
      "/namespaces/g/sync",
      service,
      oversized
    )
    expect(response.status).toBe(413)
    expect((await response.json()).error).toMatch(/limited/)
    expect(await codes("g")).toEqual([])
  })

  it("are not read without a valid token", async () => {
    for (const token of [undefined, "pn_not-a-token"]) {
      const response = await call(
        "POST",
        "/namespaces/g/sync",
        token,
        oversized
      )
      expect(response.status).toBe(401)
    }

    // a body that counts its reads, invalid JSON so a read can't go unnoticed
    const route = await import("./route")
    const post = async (token?: string) => {
      let reads = 0
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            reads++
            controller.enqueue(new TextEncoder().encode("{not json"))
            controller.close()
          },
        },
        { highWaterMark: 0 }
      )
      const response = await route.POST(
        new NextRequest("http://localhost/api/namespaces/g/sync", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token && { authorization: `Bearer ${token}` }),
          },
          body,
          // required for a stream body, missing from Next's RequestInit type
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1])
      )
      return { status: response.status, reads }
    }

    expect(await post()).toEqual({ status: 401, reads: 0 })
    expect(await post("pn_not-a-token")).toEqual({ status: 401, reads: 0 })
    const valid = await post(await serviceToken("g"))
    expect(valid.status).toBe(400)
    expect(valid.reads).toBeGreaterThan(0)
  })

  it("are still parsed and validated within the limit", async () => {
    const service = await serviceToken("g")
    const route = await import("./route")
    const invalid = await route.POST(
      new NextRequest("http://localhost/api/namespaces/g/sync", {
        method: "POST",
        headers: {
          authorization: `Bearer ${service}`,
          "content-type": "application/json",
        },
        body: "{not json",
      })
    )
    expect(invalid.status).toBe(400)

    const tooManyTags = await call("PUT", "/namespaces/g/urls/abc", service, {
      url: "https://example.com",
      tags: Array.from({ length: 51 }, (_, i) => `t${i}`),
    })
    expect(tooManyTags.status).toBe(400)
  })
})

describe("/namespaces/:namespace/clicks", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g'), ('x')")
    await pool.query(`
      INSERT INTO urls (id, original_url, short_code, namespace) VALUES
        (101, 'https://t.me/+one', 'ABC01', 'g'),
        (102, 'https://t.me/+two', 'ABC02', 'g'),
        (103, 'https://x.org', 'ABC01', 'x'),
        (104, 'https://root.org', 'root', NULL)`)
    await pool.query(`
      INSERT INTO url_daily_clicks (url_id, day, clicks) VALUES
        (101, '2026-12-23', 9), (101, '2026-12-24', 4), (101, '2026-12-25', 1),
        (102, '2026-12-24', 2), (103, '2026-12-24', 7), (104, '2026-12-24', 8)`)
  })

  const path = (from: string, to: string, namespace = "g") =>
    `/namespaces/${namespace}/clicks?from=${from}&to=${to}`

  it("returns the namespace's clicks per link and day, both ends included", async () => {
    const service = await serviceToken("g")
    const response = await call(
      "GET",
      path("2026-12-24", "2026-12-25"),
      service
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([
      { short_code: "ABC01", day: "2026-12-24", clicks: 4 },
      { short_code: "ABC02", day: "2026-12-24", clicks: 2 },
      { short_code: "ABC01", day: "2026-12-25", clicks: 1 },
    ])
    const empty = await call("GET", path("2026-12-01", "2026-12-01"), service)
    expect(await empty.json()).toEqual([])
  })

  it("rejects missing, invalid, reversed and too long ranges", async () => {
    const service = await serviceToken("g")
    for (const bad of [
      "/namespaces/g/clicks",
      "/namespaces/g/clicks?from=2026-12-24",
      path("2026-02-30", "2026-03-01"),
      path("24-12-2026", "2026-12-24"),
      path("2026-12-25", "2026-12-24"),
      path("2026-09-24", "2026-12-25"),
    ]) {
      const response = await call("GET", bad, service)
      expect(response.status).toBe(400)
      expect(
        contract.getNamespacedDailyClicks.responses[400].safeParse(
          await response.json()
        ).success
      ).toBe(true)
    }
    const longest = await call("GET", path("2026-09-25", "2026-12-25"), service)
    expect(longest.status).toBe(200)
  })

  it("needs a reader's token or the namespace's own", async () => {
    const { viewer } = await tokens()
    const other = await serviceToken("x")
    const day = path("2026-12-24", "2026-12-24")
    expect((await call("GET", day)).status).toBe(401)
    expect((await call("GET", day, other)).status).toBe(403)
    expect((await call("GET", day, viewer)).status).toBe(200)
    const missing = path("2026-12-24", "2026-12-24", "nope")
    expect((await call("GET", missing, viewer)).status).toBe(404)
  })
})

// how the backend uses the published package
describe("typed client", () => {
  async function client(token: string) {
    const route = await import("./route")
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      route[init.method as "GET" | "POST" | "PUT" | "DELETE"](
        new NextRequest(url, { ...init, signal: init.signal ?? undefined })
      )
    )
    return initClient(contract, {
      baseUrl: "http://localhost/api",
      baseHeaders: { authorization: `Bearer ${token}` },
      validateResponse: true,
    })
  }

  beforeEach(async () => {
    await pool.query("INSERT INTO namespaces (name) VALUES ('g')")
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("upserts, lists, syncs and deletes with a service token", async () => {
    const api = await client(await serviceToken("g"))
    const params = { namespace: "g", shortCode: "abc01" }

    const created = await api.upsertNamespacedUrl({
      params,
      body: { url: "https://t.me/+one", tags: ["telegram"] },
    })
    expect(created.status).toBe(201)
    if (created.status !== 201) return
    expect(created.body.short_code).toBe("ABC01")
    // JSON carries strings: `validateResponse` makes them what the types say
    expect(created.body.created_at).toBeInstanceOf(Date)

    const list = await api.getNamespacedUrls({ params: { namespace: "g" } })
    expect(list.status === 200 && list.body.pagination.total).toBe(1)

    // answers without a body must not make the client throw
    const deleted = await api.deleteNamespacedUrl({ params })
    expect(deleted.status).toBe(204)
    expect(deleted.headers.get("content-type")).toBeNull()

    const synced = await api.syncNamespace({
      params: { namespace: "g" },
      body: { urls: [{ shortCode: "ABC02", url: "https://t.me/+two" }] },
    })
    expect(synced).toMatchObject({ status: 200, body: { created: 1 } })
  })

  it("returns errors as typed responses", async () => {
    const api = await client("pns_wrong")
    const denied = await api.upsertNamespacedUrl({
      params: { namespace: "g", shortCode: "ABC01" },
      body: { url: "https://t.me/+one" },
    })
    expect(denied.status).toBe(401)
    expect(denied.status === 401 && denied.body.error).toEqual(
      expect.any(String)
    )
  })
})
