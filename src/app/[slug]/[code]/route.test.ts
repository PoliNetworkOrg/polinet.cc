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

const PROTECTED_HEADERS = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
}

/** `/<slug>/<code>`, as a browser that identifies itself would ask for it. */
async function get(slug: string, code: string): Promise<Response> {
  const { GET } = await import("./route")
  const request = new Request(`http://localhost/${slug}/${code}`, {
    headers: {
      "User-Agent": "test-agent",
      "X-Forwarded-For": "192.0.2.1",
      "CF-IPCountry": "IT",
    },
  })
  return GET(request, { params: Promise.resolve({ slug, code }) })
}

async function dump(response: Response) {
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.text(),
  }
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
             ('https://root.example/', 'ABC01', NULL, TRUE),
             ('javascript:alert(1)', 'BAD', 'g', TRUE),
             ('https://example.com/università', 'UNI', 'g', TRUE);
      INSERT INTO url_aliases (url_id, alias_code, namespace)
      VALUES (1, 'ALIAS', 'g');
    `)
  })

  it("answers a bare 302 with the protected headers, whatever the case of the code", async () => {
    for (const code of ["ABC01", "abc01", "ALIAS"]) {
      expect(await dump(await get("g", code))).toEqual({
        status: 302,
        headers: { ...PROTECTED_HEADERS, location: "https://t.me/+group" },
        body: "",
      })
    }
  })

  it("redirects to destinations with non-ASCII characters", async () => {
    const response = await get("g", "UNI")
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(
      "https://example.com/universit%C3%A0"
    )
  })

  it("answers the same 404 for an unknown code, an unknown or upper-case namespace, and non-http targets", async () => {
    const unknownCode = await dump(await get("g", "NOPE"))
    expect(unknownCode).toEqual({
      status: 404,
      headers: {
        ...PROTECTED_HEADERS,
        "content-type": "text/html; charset=utf-8",
      },
      body: expect.stringContaining("Short URL Not Found"),
    })

    for (const [slug, code] of [
      ["x", "ABC01"],
      ["G", "ABC01"],
      ["not-a-namespace", "ABC01"],
      ["g", "BAD"],
      ["g", "NUL\0"],
    ]) {
      expect(await dump(await get(slug, code))).toEqual(unknownCode)
    }
  })

  it("answers GET only: HEAD says nothing about the code", async () => {
    const route = await import("./route")
    for (const handler of [
      route.HEAD,
      route.OPTIONS,
      route.POST,
      route.PUT,
      route.PATCH,
      route.DELETE,
    ]) {
      expect(await dump(handler())).toEqual({
        status: 405,
        headers: { ...PROTECTED_HEADERS, allow: "GET" },
        body: "",
      })
    }
  })

  it("keeps the headers when the lookup fails, and doesn't pass it off as a miss", async () => {
    const { urlService } = await import("@/lib/url-service")
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(urlService, "resolveClickTarget").mockRejectedValueOnce(
      new Error("no database")
    )
    expect(await dump(await get("g", "ABC01"))).toEqual({
      status: 500,
      headers: PROTECTED_HEADERS,
      body: "",
    })
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })

  it("changes only the counters and the last-click days", async () => {
    const urls = "SELECT * FROM urls ORDER BY id"
    const aliases = "SELECT * FROM url_aliases ORDER BY id"
    const urlsBefore = (await pool.query(urls)).rows
    const aliasesBefore = (await pool.query(aliases)).rows

    await get("g", "ABC01")
    // counting isn't awaited by the redirect
    await vi.waitFor(async () => {
      const { rows } = await pool.query("SELECT * FROM url_daily_clicks")
      expect(rows).toEqual([{ url_id: 1, day: expect.any(Date), clicks: 1 }])
    })
    await get("g", "ALIAS")
    await vi.waitFor(async () => {
      const { rows } = await pool.query("SELECT * FROM url_daily_clicks")
      expect(rows).toEqual([{ url_id: 1, day: expect.any(Date), clicks: 2 }])
    })

    const [clicked, ...others] = urlsBefore
    expect((await pool.query(urls)).rows).toEqual([
      {
        ...clicked,
        click_count: 2,
        last_clicked_at: expect.any(Date),
        primary_last_clicked_at: expect.any(Date),
      },
      ...others,
    ])
    expect((await pool.query(aliases)).rows).toEqual([
      {
        ...aliasesBefore[0],
        click_count: 1,
        last_clicked_at: expect.any(Date),
      },
    ])
  })

  it("redirects without waiting for the click, even if counting fails", async () => {
    const { urlService } = await import("@/lib/url-service")
    const recordClick = vi.spyOn(urlService, "recordClick")

    recordClick.mockReturnValueOnce(new Promise(() => {}))
    expect((await get("g", "ABC01")).status).toBe(302)

    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    recordClick.mockRejectedValueOnce(new Error("no database"))
    expect((await get("g", "ABC01")).status).toBe(302)
    await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce())
    logged.mockRestore()
  })

  it("leaves root codes to the root redirect", async () => {
    const { default: RootPage } = await import("../page")

    // Next signals redirects of pages with errors
    await expect(
      RootPage({ params: Promise.resolve({ slug: "ABC01" }) })
    ).rejects.toMatchObject({
      digest: expect.stringMatching(
        /^NEXT_REDIRECT;push;https:\/\/root\.example\/;/
      ),
    })
  })
})

describe("public namespace", () => {
  const PUBLIC_HEADERS = {
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, nofollow",
  }

  async function head(slug: string, code: string): Promise<Response> {
    const { HEAD } = await import("./route")
    return HEAD(
      new Request(`http://localhost/${slug}/${code}`, { method: "HEAD" }),
      { params: Promise.resolve({ slug, code }) }
    )
  }

  beforeEach(async () => {
    vi.resetModules()
    const pg = newTestDb().adapters.createPg()
    pool = new pg.Pool() as unknown as Pool
    await pool.query(SCHEMA_SQL)
    await pool.query(`
      INSERT INTO namespaces (name, public) VALUES ('b', TRUE), ('g', FALSE);
      INSERT INTO urls (original_url, short_code, namespace, is_custom)
      VALUES ('https://blog.example/università', 'ART01', 'b', TRUE),
             ('javascript:alert(1)', 'BAD', 'b', TRUE),
             ('https://t.me/+group', 'ABC01', 'g', TRUE);
      INSERT INTO url_aliases (url_id, alias_code, namespace)
      VALUES (1, 'ALIAS', 'b');
    `)
  })

  it("answers GET and HEAD with the same 302, without a referrer policy", async () => {
    for (const code of ["ART01", "art01", "ALIAS"]) {
      for (const request of [get, head]) {
        expect(await dump(await request("b", code))).toEqual({
          status: 302,
          headers: {
            ...PUBLIC_HEADERS,
            location: "https://blog.example/universit%C3%A0",
          },
          body: "",
        })
      }
    }
  })

  it("answers misses as a protected or unknown namespace does, HEAD without the body", async () => {
    const miss = await dump(await get("g", "NOPE"))
    expect(miss.status).toBe(404)
    expect(await dump(await get("x", "NOPE"))).toEqual(miss)

    for (const code of ["NOPE", "BAD", "NUL\0"]) {
      expect(await dump(await get("b", code))).toEqual(miss)
      expect(await dump(await head("b", code))).toEqual({ ...miss, body: "" })
    }
  })

  it("counts a click for GET, never for HEAD", async () => {
    const { urlService } = await import("@/lib/url-service")
    const recordClick = vi.spyOn(urlService, "recordClick")

    await head("b", "ART01")
    await head("b", "ALIAS")
    expect(recordClick).not.toHaveBeenCalled()

    await get("b", "ART01")
    expect(recordClick).toHaveBeenCalledOnce()
    await recordClick.mock.results[0].value
    const { rows } = await pool.query(
      "SELECT click_count FROM urls WHERE id = 1"
    )
    expect(rows).toEqual([{ click_count: 1 }])
  })

  it("refuses HEAD in any other namespace, without looking at the code", async () => {
    const { urlService } = await import("@/lib/url-service")
    const resolve = vi.spyOn(urlService, "resolveClickTarget")

    for (const [slug, code] of [
      ["g", "ABC01"],
      ["g", "NOPE"],
      ["x", "ABC01"],
      ["B", "ART01"],
    ]) {
      expect(await dump(await head(slug, code))).toEqual({
        status: 405,
        headers: { ...PROTECTED_HEADERS, allow: "GET" },
        body: "",
      })
    }
    expect(resolve).not.toHaveBeenCalled()
  })

  it("answers HEAD with a 500 when the lookup fails", async () => {
    const { urlService } = await import("@/lib/url-service")
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(urlService, "resolveClickTarget").mockRejectedValueOnce(
      new Error("no database")
    )
    expect(await dump(await head("b", "ART01"))).toEqual({
      status: 500,
      headers: PROTECTED_HEADERS,
      body: "",
    })
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })
})
