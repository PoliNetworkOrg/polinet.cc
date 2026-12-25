import fs from "node:fs"
import path from "node:path"
import type { IMemoryDb } from "pg-mem"
import { describe, expect, it } from "vitest"
import { newTestDb } from "@/test/pg-mem"

const INIT_SQL = fs.readFileSync(path.join(__dirname, "init.sql"), "utf-8")

// urls as created by init.sql before aliases existed
const PREVIOUS_URLS_SQL = `
  CREATE TABLE urls (
    id SERIAL PRIMARY KEY,
    is_custom BOOLEAN NOT NULL DEFAULT FALSE,
    original_url TEXT NOT NULL,
    short_code VARCHAR(25) UNIQUE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    click_count INTEGER DEFAULT 0
  );
`

// urls and url_aliases as created by init.sql before namespaces
const PRE_NAMESPACE_SQL = `
  CREATE TABLE urls (
    id SERIAL PRIMARY KEY,
    is_custom BOOLEAN NOT NULL DEFAULT FALSE,
    original_url TEXT NOT NULL,
    short_code VARCHAR(25) UNIQUE NOT NULL,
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
    alias_code VARCHAR(25) UNIQUE NOT NULL,
    click_count INTEGER NOT NULL DEFAULT 0,
    last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
  );
`

/**
 * Runs init.sql on pg-mem, which has no PL/pgSQL: DO blocks are run here
 * instead, supporting the only shape init.sql uses,
 * `IF [NOT] EXISTS (<query>) THEN <statements> END IF;`. Returns the guarded
 * statements that ran. It has no AT TIME ZONE either: the tests'
 * date_trunc works in UTC.
 */
function runInitSql(db: IMemoryDb, sql: string): string[] {
  const ran: string[] = []
  const parts = sql.split(/DO \$\$([\s\S]*?)\$\$;/)
  parts.forEach((part, i) => {
    if (i % 2 === 0) {
      // pg-mem can't parse a chunk made of comments only
      if (part.replace(/^\s*--.*$/gm, "").trim()) db.public.none(part)
      return
    }
    const guards = part.matchAll(
      /IF (NOT )?EXISTS \(([\s\S]*?)\)\s+THEN([\s\S]*?)END IF;/g
    )
    for (const [, not, condition, guarded] of guards) {
      const statement = guarded.replaceAll(" AT TIME ZONE 'UTC'", "")
      // assertions on the system catalogs, which pg-mem leaves empty: they
      // are checked against a real Postgres instead
      if (statement.trim().startsWith("RAISE")) continue
      if ((db.public.many(condition).length === 0) === Boolean(not)) {
        db.public.none(statement)
        ran.push(statement.trim())
      }
    }
  })
  return ran
}

describe("init.sql", () => {
  it("upgrades a database created before aliases, keeping its rows", async () => {
    // pg-mem flags the constraints of a CREATE TABLE IF NOT EXISTS that it
    // skips because the table exists; Postgres skips them silently too
    const db = newTestDb({ noAstCoverageCheck: true })
    db.public.none(PREVIOUS_URLS_SQL)
    db.public.none(
      "INSERT INTO urls (original_url, short_code, click_count) VALUES ('https://example.com', 'abc', 7)"
    )

    // the three click columns, the namespace migration of urls (url_aliases is
    // created with its namespace column), then the last-click days
    expect(runInitSql(db, INIT_SQL)).toHaveLength(5)
    // runs on every start: idempotent, and without ALTER TABLE (and its
    // exclusive lock) once the columns exist
    expect(runInitSql(db, INIT_SQL)).toEqual([])

    expect(
      db.public.many(
        "SELECT short_code, click_count, last_clicked_at FROM urls"
      )
    ).toEqual([{ short_code: "abc", click_count: 7, last_clicked_at: null }])

    db.public.none(
      "INSERT INTO url_aliases (url_id, alias_code) SELECT id, 'wiki' FROM urls"
    )
    expect(
      db.public.many("SELECT alias_code, click_count FROM url_aliases")
    ).toEqual([{ alias_code: "wiki", click_count: 0 }])
  })

  it("upgrades a database created before namespaces, keeping its rows", () => {
    const db = newTestDb({ noAstCoverageCheck: true })
    db.public.none(PRE_NAMESPACE_SQL)
    db.public.none(`
      INSERT INTO urls (original_url, short_code, click_count)
      VALUES ('https://example.com', 'abc', 7);
      INSERT INTO url_aliases (url_id, alias_code) SELECT id, 'wiki' FROM urls;
    `)

    expect(runInitSql(db, INIT_SQL)).toHaveLength(3)
    expect(runInitSql(db, INIT_SQL)).toEqual([])

    expect(
      db.public.many("SELECT short_code, namespace, click_count FROM urls")
    ).toEqual([{ short_code: "abc", namespace: null, click_count: 7 }])
    expect(
      db.public.many("SELECT alias_code, namespace FROM url_aliases")
    ).toEqual([{ alias_code: "wiki", namespace: null }])

    // the global UNIQUE constraints are gone: the same codes fit in a
    // namespace, and stay unique within the root and the namespace
    db.public.none(`
      INSERT INTO namespaces (name) VALUES ('g');
      INSERT INTO urls (original_url, short_code, namespace)
      VALUES ('https://example.org', 'abc', 'g');
      INSERT INTO url_aliases (url_id, alias_code, namespace)
      SELECT id, 'wiki', 'g' FROM urls WHERE namespace = 'g';
    `)
    expect(() =>
      db.public.none(
        "INSERT INTO urls (original_url, short_code) VALUES ('https://x.org', 'abc')"
      )
    ).toThrow()
    expect(() =>
      db.public.none(
        "INSERT INTO urls (original_url, short_code, namespace) VALUES ('https://x.org', 'abc', 'g')"
      )
    ).toThrow()
    expect(() =>
      db.public.none(
        "INSERT INTO url_aliases (url_id, alias_code) SELECT id, 'wiki' FROM urls WHERE namespace IS NULL"
      )
    ).toThrow()
    expect(() =>
      db.public.none(
        "INSERT INTO urls (original_url, short_code, namespace) VALUES ('https://x.org', 'new', 'nope')"
      )
    ).toThrow()
  })

  it("keeps only the day of the last clicks stored before daily clicks", () => {
    const db = newTestDb({ noAstCoverageCheck: true })
    db.public.none(PRE_NAMESPACE_SQL)
    db.public.none(`
      INSERT INTO urls (original_url, short_code, click_count, last_clicked_at, primary_last_clicked_at)
      VALUES ('https://example.com', 'abc', 7, '2026-12-24T18:31:07Z', '2026-12-20T09:12:44Z'),
             ('https://example.org', 'new', 0, NULL, NULL);
      INSERT INTO url_aliases (url_id, alias_code, click_count, last_clicked_at)
      SELECT id, 'wiki', 3, last_clicked_at FROM urls WHERE short_code = 'abc';
    `)
    runInitSql(db, INIT_SQL)

    expect(
      db.public.many(
        "SELECT click_count, last_clicked_at, primary_last_clicked_at FROM urls ORDER BY id"
      )
    ).toEqual([
      {
        click_count: 7,
        last_clicked_at: new Date("2026-12-24T00:00:00Z"),
        primary_last_clicked_at: new Date("2026-12-20T00:00:00Z"),
      },
      {
        click_count: 0,
        last_clicked_at: null,
        primary_last_clicked_at: null,
      },
    ])
    expect(
      db.public.many("SELECT click_count, last_clicked_at FROM url_aliases")
    ).toEqual([
      { click_count: 3, last_clicked_at: new Date("2026-12-24T00:00:00Z") },
    ])
    expect(db.public.many("SELECT * FROM url_daily_clicks")).toEqual([])
  })

  it("creates a fresh database and leaves it alone afterwards", () => {
    const db = newTestDb({ noAstCoverageCheck: true })
    // only the click columns, which the urls CREATE TABLE still leaves out,
    // and the last-click days, on no rows
    expect(runInitSql(db, INIT_SQL)).toHaveLength(4)
    expect(runInitSql(db, INIT_SQL)).toEqual([])
    db.public.none(`
      INSERT INTO namespaces (name) VALUES ('g');
      INSERT INTO urls (original_url, short_code) VALUES ('https://a.org', 'abc');
      INSERT INTO urls (original_url, short_code, namespace)
      VALUES ('https://b.org', 'abc', 'g');
    `)
    expect(() =>
      db.public.none(
        "INSERT INTO urls (original_url, short_code) VALUES ('https://x.org', 'abc')"
      )
    ).toThrow()
  })

  it("replaces is_session with a token kind, keeping every token", () => {
    const db = newTestDb({ noAstCoverageCheck: true })
    db.public.none(`
      CREATE TABLE api_tokens (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        token_hash CHAR(64) UNIQUE NOT NULL,
        token_prefix VARCHAR(16) NOT NULL,
        role VARCHAR(10) NOT NULL CHECK (role IN ('admin', 'viewer')),
        is_session BOOLEAN NOT NULL DEFAULT FALSE,
        owner_sub VARCHAR(255) NOT NULL,
        owner_name VARCHAR(255) NOT NULL,
        owner_email VARCHAR(255) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        last_used_at TIMESTAMP WITH TIME ZONE
      );
      INSERT INTO api_tokens
        (name, token_hash, token_prefix, role, is_session, owner_sub, owner_name, owner_email)
      VALUES
        ('CI', '${"a".repeat(64)}', 'pn_aaaaaa', 'admin', FALSE, 'u1', 'Ada', 'ada@example.com'),
        ('Dashboard session', '${"b".repeat(64)}', 'pn_bbbbbb', 'viewer', TRUE, 'u1', 'Ada', 'ada@example.com');
    `)

    // the click columns (urls is created here), the last-click days, then kind
    // and is_session
    expect(runInitSql(db, INIT_SQL)).toHaveLength(6)
    expect(runInitSql(db, INIT_SQL)).toEqual([])

    expect(
      db.public.many(
        "SELECT name, role, kind, namespace FROM api_tokens ORDER BY id"
      )
    ).toEqual([
      { name: "CI", role: "admin", kind: "personal", namespace: null },
      {
        name: "Dashboard session",
        role: "viewer",
        kind: "session",
        namespace: null,
      },
    ])
    expect(() => db.public.many("SELECT is_session FROM api_tokens")).toThrow()

    // a service token has a namespace and no role
    const service = (role: string, namespace: string) =>
      db.public.none(`
        INSERT INTO api_tokens
          (name, token_hash, token_prefix, role, kind, namespace, owner_sub, owner_name, owner_email)
        VALUES ('svc', '${"c".repeat(64)}', 'pns_cccccc', ${role}, 'service', ${namespace}, 'u1', 'Ada', 'ada@example.com')
      `)
    db.public.none("INSERT INTO namespaces (name) VALUES ('g')")
    expect(() => service("'admin'", "'g'")).toThrow()
    expect(() => service("NULL", "NULL")).toThrow()
    // the valid row (NULL role, a namespace) is checked on a real Postgres:
    // pg-mem fails a CHECK that evaluates to NULL, Postgres passes it
  })
})
