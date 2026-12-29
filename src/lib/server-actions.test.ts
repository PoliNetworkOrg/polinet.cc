import type { Pool } from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { newTestDb } from "@/test/pg-mem"
import { sameNamespace } from "./code-locks"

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

// who is signed in, as the server actions see it through ./auth
const caller: {
  authEnabled: boolean
  role: "admin" | "viewer" | null
  user?: { sub: string; name: string; email: string }
} = { authEnabled: true, role: null }

vi.mock("./auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth")>()
  return {
    ...actual,
    isAuthEnabled: () => caller.authEnabled,
    getRole: async () => (caller.authEnabled ? caller.role : "admin"),
    getSession: async () => ({ userInfo: caller.user }),
  }
})

const ADA = { sub: "user-1", name: "Ada Lovelace", email: "ada@example.com" }
const BOB = { sub: "user-2", name: "Bob", email: "bob@example.com" }

function signIn(role: "admin" | "viewer" | null, user = ADA) {
  caller.authEnabled = true
  caller.role = role
  caller.user = role ? user : undefined
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

const EMPTY = { error: null, lastResult: null, createdToken: null }

beforeEach(async () => {
  vi.resetModules()
  const mem = newTestDb()
  const pg = mem.adapters.createPg()
  pool = new pg.Pool() as unknown as Pool
  await pool.query(SCHEMA_SQL)
  await pool.query("INSERT INTO namespaces (name) VALUES ('g')")
})

describe("service token actions", () => {
  it("let any admin create, list and revoke service tokens", async () => {
    const actions = await import("./token-actions")
    signIn("admin", ADA)

    const created = await actions.createServiceToken(
      EMPTY,
      form({ name: "backend", namespace: "g" })
    )
    expect(created.error).toBeNull()
    expect(created.createdToken?.token).toMatch(/^pns_/)
    expect(created.createdToken).toMatchObject({
      namespace: "g",
      createdBy: { name: ADA.name },
    })

    // another admin sees and revokes it
    signIn("admin", BOB)
    const listed = await actions.listServiceTokens()
    expect(listed.map((t) => t.name)).toEqual(["backend"])
    expect(listed[0]).not.toHaveProperty("token")
    expect(await actions.revokeServiceToken(listed[0].id)).toEqual({
      error: null,
    })
    expect(await actions.listServiceTokens()).toEqual([])
  })

  it("refuse viewers, signed-out users and deployments without login", async () => {
    const actions = await import("./token-actions")
    signIn("admin")
    const { createdToken } = await actions.createServiceToken(
      EMPTY,
      form({ name: "backend", namespace: "g" })
    )
    const id = createdToken?.id ?? 0

    const refused = [
      () => signIn("viewer"),
      () => signIn(null),
      () => {
        caller.authEnabled = false
        caller.user = undefined
      },
    ]
    for (const as of refused) {
      as()
      expect(await actions.listServiceTokens()).toEqual([])
      const create = await actions.createServiceToken(
        EMPTY,
        form({ name: "sneaky", namespace: "g" })
      )
      expect(create.createdToken).toBeNull()
      expect(create.error).toMatch(/admins/)
      expect((await actions.revokeServiceToken(id)).error).toMatch(/admins/)
    }

    signIn("admin")
    expect((await actions.listServiceTokens()).map((t) => t.name)).toEqual([
      "backend",
    ])
  })

  it("need an existing namespace and a valid name", async () => {
    const actions = await import("./token-actions")
    signIn("admin")

    const missing = await actions.createServiceToken(
      EMPTY,
      form({ name: "backend", namespace: "nope" })
    )
    expect(missing.error).toMatch(/does not exist/)

    const invalid = await actions.createServiceToken(
      EMPTY,
      form({ name: "", namespace: "G!" })
    )
    expect(invalid.createdToken).toBeNull()
    expect(invalid.lastResult?.status).toBe("error")
    expect(await actions.listServiceTokens()).toEqual([])
  })
})

describe("alias actions", () => {
  async function namespacedUrl() {
    const { urlService } = await import("./url-service")
    return urlService.createShortUrl("https://g.org", "main", [], ["wiki"], "g")
  }

  it("refuse links of a managed namespace", async () => {
    const actions = await import("./actions")
    const { apiTokenService } = await import("./api-tokens")
    const record = await namespacedUrl()
    await apiTokenService.createServiceToken(ADA, "backend", "g")
    signIn("admin")

    for (const result of [
      await actions.addAlias(record.id, "docs"),
      await actions.removeAlias(record.id, "wiki"),
      await actions.promoteAlias(record.id, "wiki"),
    ]) {
      expect(result.error).toMatch(/managed/)
    }
    const { urlService } = await import("./url-service")
    expect((await urlService.getUrlByShortCode("MAIN", "g"))?.aliases).toEqual([
      "WIKI",
    ])
  })

  it("still change links of other namespaces, and any link without login", async () => {
    const actions = await import("./actions")
    const record = await namespacedUrl()
    signIn("admin")
    expect(await actions.addAlias(record.id, "docs")).toEqual({
      error: null,
      data: null,
    })

    const { apiTokenService } = await import("./api-tokens")
    await apiTokenService.createServiceToken(ADA, "backend", "g")
    caller.authEnabled = false
    expect((await actions.removeAlias(record.id, "docs")).error).toBeNull()
  })
})

describe("URL actions in namespaces", () => {
  const NO_STATE = { error: null, lastResult: null }

  async function codesIn(namespace: string | null) {
    const { rows } = await pool.query(
      `SELECT short_code, original_url FROM urls
       WHERE ${sameNamespace("namespace", "$1")} ORDER BY short_code`,
      [namespace]
    )
    return rows.map((row) => `${row.short_code}=${row.original_url}`)
  }

  function editForm(fields: Record<string, string>) {
    return form({ url: "https://g.org/edited", ...fields })
  }

  it("create, edit and delete links of an unmanaged namespace", async () => {
    const actions = await import("./actions")
    signIn("admin")

    const created = await actions.createUrl(
      NO_STATE,
      form({ url: "https://g.org", shortCode: "abc", namespace: "g" })
    )
    expect(created).toMatchObject({ error: null, createdNamespace: "g" })
    expect(await codesIn("g")).toEqual(["ABC=https://g.org"])
    expect(await codesIn(null)).toEqual([])

    const edited = await actions.editUrl(
      NO_STATE,
      editForm({ currentShortCode: "ABC", shortCode: "abc", namespace: "g" })
    )
    expect(edited.error).toBeNull()
    expect(await codesIn("g")).toEqual(["ABC=https://g.org/edited"])

    const stats = await actions.getAliasStats("abc", "g")
    expect(stats.error).toBeNull()

    expect(await actions.deleteUrl("abc", "g")).toEqual({ error: null })
    expect(await codesIn("g")).toEqual([])
  })

  it.each([
    { namespace: "g", expectedAlias: "WIKI" },
    { namespace: null, expectedAlias: "wiki" },
  ])(
    "uses the namespace's alias identity when editing ($namespace)",
    async ({ namespace, expectedAlias }) => {
      const { editUrl } = await import("./actions")
      const { urlService } = await import("./url-service")
      signIn("admin")
      await urlService.createShortUrl(
        "https://g.org",
        "MAIN",
        [],
        ["WIKI"],
        namespace
      )

      const fields = editForm({
        currentShortCode: "MAIN",
        shortCode: "MAIN",
        "initialAliases[0]": "WIKI",
        "aliases[0]": "wiki",
      })
      if (namespace) fields.set("namespace", namespace)

      expect((await editUrl(NO_STATE, fields)).error).toBeNull()
      expect(
        (await urlService.getUrlByShortCode("MAIN", namespace))?.aliases
      ).toEqual([expectedAlias])
    }
  )

  it("returns action errors when the managed status lookup fails", async () => {
    const actions = await import("./actions")
    const { namespaceService } = await import("./namespace-service")
    const lookup = vi
      .spyOn(namespaceService, "isManaged")
      .mockRejectedValue(new Error("Database unavailable"))
    const logError = vi.spyOn(console, "error").mockImplementation(() => {})
    signIn("admin")

    try {
      const [created, deleted] = await Promise.all([
        actions.createUrl(
          NO_STATE,
          form({ url: "https://g.org", shortCode: "abc", namespace: "g" })
        ),
        actions.deleteUrl("abc", "g"),
      ])

      expect(created).toMatchObject({
        error: "Failed to create URL",
        lastResult: { status: "error" },
      })
      expect(deleted).toEqual({ error: "Failed to delete URL" })
      expect(await codesIn("g")).toEqual([])
    } finally {
      lookup.mockRestore()
      logError.mockRestore()
    }
  })

  it("refuse links of a managed namespace, also when called directly", async () => {
    const actions = await import("./actions")
    const { urlService } = await import("./url-service")
    const { apiTokenService } = await import("./api-tokens")
    await urlService.createShortUrl("https://g.org", "main", [], [], "g")
    await apiTokenService.createServiceToken(ADA, "backend", "g")
    signIn("admin")

    const created = await actions.createUrl(
      NO_STATE,
      form({ url: "https://g.org/new", shortCode: "new", namespace: "g" })
    )
    const edited = await actions.editUrl(
      NO_STATE,
      editForm({ currentShortCode: "MAIN", shortCode: "MAIN", namespace: "g" })
    )
    const deleted = await actions.deleteUrl("main", "g")
    for (const result of [created, edited, deleted]) {
      expect(result.error).toMatch(/managed/)
    }
    expect(await codesIn("g")).toEqual(["MAIN=https://g.org"])

    // the root is not affected, and without login nothing is managed
    expect(
      await actions.createUrl(
        NO_STATE,
        form({ url: "https://example.com", shortCode: "root" })
      )
    ).toMatchObject({ error: null, createdNamespace: null })
    caller.authEnabled = false
    expect(await actions.deleteUrl("main", "g")).toEqual({ error: null })
  })

  it("report unknown namespaces and ignore malformed ones", async () => {
    const actions = await import("./actions")
    signIn("admin")

    const created = await actions.createUrl(
      NO_STATE,
      form({ url: "https://x.org", shortCode: "abc", namespace: "nope" })
    )
    expect(created.error).toMatch(/"nope" does not exist/)

    const invalid = await actions.createUrl(
      NO_STATE,
      form({ url: "https://x.org", shortCode: "abc", namespace: "NOPE!" })
    )
    expect(invalid.lastResult?.status).toBe("error")
    expect(await codesIn(null)).toEqual([])

    for (const namespace of ["../g", { name: "g" }] as unknown as string[]) {
      expect(await actions.deleteUrl("abc", namespace)).toEqual({
        error: "URL not found",
      })
      expect(await actions.getAliasStats("abc", namespace)).toEqual({
        error: "URL not found",
      })
    }
  })

  it("keep viewers out", async () => {
    const actions = await import("./actions")
    signIn("viewer")

    const created = await actions.createUrl(
      NO_STATE,
      form({ url: "https://g.org", shortCode: "abc", namespace: "g" })
    )
    expect(created.error).toMatch(/permission/)
    expect((await actions.deleteUrl("abc", "g")).error).toMatch(/permission/)
    expect(await codesIn("g")).toEqual([])
  })
})

describe("createNamespace", () => {
  const NO_STATE = { error: null, lastResult: null, created: null }

  it("lets admins create namespaces", async () => {
    const actions = await import("./actions")
    signIn("admin")

    const result = await actions.createNamespace(
      NO_STATE,
      form({ name: "docs", description: "Documentation" })
    )
    expect(result.error).toBeNull()
    expect(result.created).toMatchObject({
      name: "docs",
      description: "Documentation",
      managed: false,
    })
  })

  it("creates a public namespace only when the box is checked", async () => {
    const actions = await import("./actions")
    signIn("admin")

    const unchecked = await actions.createNamespace(
      NO_STATE,
      form({ name: "docs" })
    )
    expect(unchecked.created?.public).toBe(false)
    const checked = await actions.createNamespace(
      NO_STATE,
      form({ name: "b", public: "on" })
    )
    expect(checked.created?.public).toBe(true)
  })

  it("refuses viewers, and names that are invalid, reserved or taken", async () => {
    const actions = await import("./actions")
    signIn("viewer")
    const denied = await actions.createNamespace(NO_STATE, form({ name: "x" }))
    expect(denied.error).toMatch(/admins/)
    expect(denied.created).toBeNull()

    signIn("admin")
    const invalid = await actions.createNamespace(
      NO_STATE,
      form({ name: "Bad!" })
    )
    expect(invalid.lastResult?.status).toBe("error")
    for (const name of ["admin", "g"]) {
      const result = await actions.createNamespace(NO_STATE, form({ name }))
      expect(result.error).toMatch(/reserved|exists/)
      expect(result.created).toBeNull()
    }
    const { rows } = await pool.query("SELECT name FROM namespaces")
    expect(rows.map((row) => row.name)).toEqual(["g"])
  })
})
