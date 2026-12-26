import {
  type AliasRecord,
  type AliasStatsResult,
  type DailyClicks,
  type GetUrlsQueryParams,
  type NamespaceDailyClicks,
  type PaginatedUrlsResponse,
  type SyncResult,
  URLRecord,
  URLRecords,
  type UrlRecord,
} from "@polinetwork/polinet.cc"
import { nanoid } from "nanoid"
import type { PoolClient } from "pg"
import { env } from "@/env"
import { addDays, calendarDay, STATS_DAYS } from "./click-days"
import {
  lockCodes,
  lockNamespace,
  type QueryClient,
  sameNamespace,
} from "./code-locks"
import { isReservedName, normalizeCode } from "./codes"
import { getPool } from "./db"

/** A code is taken or reserved: the caller's fault, shown to them as is. */
export class CodeConflictError extends Error {
  name = "CodeConflictError"
}

/** The namespace a URL was addressed in doesn't exist. */
export class NamespaceNotFoundError extends Error {
  name = "NamespaceNotFoundError"
  constructor(namespace: string) {
    super(`Namespace "${namespace}" does not exist`)
  }
}

/** One link of a namespace, as an idempotent write describes it. */
export type NamespacedUrlInput = {
  shortCode: string
  url: string
  tags: string[]
}

export type UpsertResult = {
  record: UrlRecord
  status: "created" | "updated" | "unchanged"
}

/** Postgres' unique_violation, raised when a code is claimed concurrently. */
const UNIQUE_VIOLATION = "23505"

function sameTags(a: Iterable<string>, b: Iterable<string>): boolean {
  const left = new Set(a)
  const right = new Set(b)
  return left.size === right.size && [...left].every((tag) => right.has(tag))
}

function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim()).filter(Boolean))]
}

/** Where a code points: the URL, and the alias row when it isn't the primary. */
export type ClickTarget = {
  urlId: number
  originalUrl: string
  aliasId: number | null
}

/*
 * Lock order, to keep concurrent writers from deadlocking: the namespace lock
 * when applicable, then the urls row (FOR UPDATE), then code locks (sorted),
 * then url_aliases rows.
 *
 * Every method takes an optional namespace, null being the root. Codes are
 * unique per namespace, and an alias lives in its URL's namespace.
 */

export class UrlService {
  private pool = getPool()

  async createShortUrl(
    originalUrl: string,
    customShortCode?: string,
    tags?: string[],
    aliases?: string[],
    namespace: string | null = null
  ): Promise<UrlRecord> {
    const client = await this.pool.connect()

    try {
      await client.query("BEGIN")

      const isCustom = Boolean(customShortCode)
      const shortCode = normalizeCode(customShortCode || nanoid(8), namespace)
      const aliasCodes = (aliases ?? []).map((a) => normalizeCode(a, namespace))

      if (namespace !== null) {
        await this.assertNamespaceExists(client, namespace)
        await lockNamespace(client, namespace)
      }
      await lockCodes(client, namespace, [shortCode, ...aliasCodes])
      // also for a random code: urls.short_code is UNIQUE, but nothing in the
      // database stops it from matching an existing alias
      await this.assertCodeAvailable(client, namespace, shortCode)

      const result = await client.query(
        `
          INSERT INTO urls (original_url, short_code, is_custom, namespace)
          VALUES ($1, $2, $3, $4)
          RETURNING *
        `,
        [originalUrl, shortCode, isCustom, namespace]
      )
      const urlRecord = result.rows[0]

      await this.syncTags(client, urlRecord.id, tags ?? [])
      await this.syncAliases(client, urlRecord.id, namespace, aliasCodes)
      const fullRecord = await this.attachAll(client, urlRecord)

      await client.query("COMMIT")
      return fullRecord
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  /**
   * Looks up a URL by its primary short code only. The API and the dashboard
   * address URLs by primary code, so that GET, PUT and DELETE agree on which
   * record `/urls/:shortCode` is; aliases only resolve in the redirect
   * (`resolveClickTarget`).
   */
  async getUrlByShortCode(
    shortCode: string,
    namespace: string | null = null
  ): Promise<UrlRecord | null> {
    const result = await this.pool.query(
      `SELECT * FROM urls
       WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}`,
      [normalizeCode(shortCode, namespace), namespace]
    )
    if (!result.rows[0]) return null
    return this.attachAll(this.pool, result.rows[0])
  }

  /**
   * Resolves a code (primary or alias) to the destination for a redirect.
   * A primary code wins if a code ever ends up in both tables.
   */
  async resolveClickTarget(
    code: string,
    namespace: string | null = null
  ): Promise<ClickTarget | null> {
    const result = await this.pool.query(
      `SELECT * FROM (
         SELECT id AS url_id, original_url, NULL::int AS alias_id, 0 AS rank
         FROM urls
         WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}
         UNION ALL
         SELECT u.id, u.original_url, a.id, 1
         FROM url_aliases a JOIN urls u ON u.id = a.url_id
         WHERE a.alias_code = $1 AND ${sameNamespace("a.namespace", "$2")}
       ) matches
       ORDER BY rank
       LIMIT 1`,
      [normalizeCode(code, namespace), namespace]
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      urlId: row.url_id,
      originalUrl: row.original_url,
      aliasId: row.alias_id,
    }
  }

  /** Lists one namespace only, the root unless `namespace` is given. */
  async getAllUrls(
    options: Partial<GetUrlsQueryParams> & { namespace?: string | null }
  ): Promise<PaginatedUrlsResponse> {
    const {
      namespace = null,
      page = 1,
      limit = 10,
      search,
      sortBy = "created_at",
      customOnly = false,
      sortOrder = "desc",
      tag,
    } = options

    const sb = [
      "created_at",
      "updated_at",
      "click_count",
      "short_code",
    ].includes(sortBy)
      ? sortBy
      : "created_at"

    const offset = (page - 1) * limit
    // $1 = no-search flag, $2 = search pattern, $3 = no-customOnly flag,
    // $4 = tag filter (null = all), $5 = namespace (null = root),
    // $6 = limit, $7 = offset
    const queryParams = [
      !search,
      `%${search}%`,
      !customOnly,
      tag ?? null,
      namespace,
      limit,
      offset,
    ]

    // Filtering by tag uses a plain LEFT JOIN restricted to the requested tag
    // name (not a correlated subquery), since (url_id, tag_name) is unique so
    // it can't multiply rows.
    const fromAndWhere = `
      FROM urls u
      LEFT JOIN url_tags mt ON mt.url_id = u.id AND mt.tag_name = $4
      WHERE ($1 OR (
          u.original_url ILIKE $2
          OR u.short_code ILIKE $2
          OR u.id IN (
            SELECT url_id FROM url_aliases WHERE alias_code ILIKE $2
          )
        ))
        AND ($3 OR u.is_custom = TRUE)
        AND ($4::text IS NULL OR mt.tag_name IS NOT NULL)
        AND ${sameNamespace("u.namespace", "$5")}
    `

    const [dataResult, totals] = await Promise.all([
      this.pool.query(
        `
          SELECT u.* ${fromAndWhere}
          ORDER BY ${sb} ${sortOrder === "asc" ? "ASC" : "DESC"}
          LIMIT $6 OFFSET $7
        `,
        queryParams
      ),
      this.pool.query(
        `SELECT COUNT(*) ${fromAndWhere}`,
        queryParams.slice(0, 5)
      ),
    ])

    const total = parseInt(totals.rows[0].count, 10)
    const urls = URLRecords.parse(await this.attachAllToMany(dataResult.rows))

    return {
      urls,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    }
  }

  /**
   * Updates the destination URL and reconciles tags to exactly match `tags`.
   * `aliases` is reconciled the same way when given and left untouched when
   * omitted, so API clients that predate aliases don't wipe them. A
   * `newShortCode` renames the primary code in the same transaction.
   */
  async updateUrl(
    shortCode: string,
    originalUrl: string,
    tags: string[] = [],
    options: {
      /** replaces the aliases; left out, they are kept */
      aliases?: string[]
      /** applied to the current aliases, for clients holding a stale list */
      addAliases?: string[]
      removeAliases?: string[]
      newShortCode?: string
      namespace?: string | null
    } = {}
  ): Promise<UrlRecord | null> {
    const namespace = options.namespace ?? null
    // deduplicated: a code added twice would conflict with itself, and in a
    // namespace "docs" and "DOCS" are the same code
    const normalize = (codes?: string[]) =>
      codes && [...new Set(codes.map((code) => normalizeCode(code, namespace)))]
    const code = normalizeCode(shortCode, namespace)
    const newShortCode =
      options.newShortCode && normalizeCode(options.newShortCode, namespace)
    const aliases = normalize(options.aliases)
    const addAliases = normalize(options.addAliases)
    const removeAliases = normalize(options.removeAliases)

    const client = await this.pool.connect()

    try {
      await client.query("BEGIN")
      if (namespace !== null) await lockNamespace(client, namespace)

      const lockedUrl = await client.query(
        `SELECT id FROM urls
         WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}
         FOR UPDATE`,
        [code, namespace]
      )
      if (!lockedUrl.rows[0]) {
        await client.query("COMMIT")
        return null
      }
      const urlId: number = lockedUrl.rows[0].id

      await lockCodes(client, namespace, [
        ...(newShortCode ? [newShortCode] : []),
        ...(aliases ?? []),
        ...(addAliases ?? []),
      ])
      if (newShortCode && newShortCode !== code) {
        await this.renameWithClient(client, urlId, namespace, newShortCode)
      }

      const result = await client.query(
        `
          UPDATE urls
          SET original_url = $1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
          RETURNING *
        `,
        [originalUrl, urlId]
      )

      await this.syncTags(client, urlId, tags)
      if (aliases) {
        await this.syncAliases(client, urlId, namespace, aliases)
      }
      if (addAliases || removeAliases) {
        const current = new Set(
          await this.getAliasesForUrlWithClient(client, urlId)
        )
        for (const alias of addAliases ?? []) {
          if (!current.has(alias)) {
            await this.addAliasWithClient(client, urlId, namespace, alias)
          }
        }
        for (const alias of removeAliases ?? []) {
          if (current.has(alias)) {
            await this.removeAliasWithClient(client, urlId, alias)
          }
        }
      }
      const fullRecord = await this.attachAll(client, result.rows[0])

      await client.query("COMMIT")
      return fullRecord
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  /** Renames the primary short code, rejecting collisions with any other code. */
  async renameShortCode(
    oldShortCode: string,
    newShortCode: string,
    namespace: string | null = null
  ): Promise<UrlRecord | null> {
    const oldCode = normalizeCode(oldShortCode, namespace)
    const newCode = normalizeCode(newShortCode, namespace)
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      if (namespace !== null) await lockNamespace(client, namespace)
      const locked = await client.query(
        `SELECT id FROM urls
         WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}
         FOR UPDATE`,
        [oldCode, namespace]
      )
      if (!locked.rows[0]) {
        await client.query("ROLLBACK")
        return null
      }
      const urlId: number = locked.rows[0].id
      if (oldCode !== newCode) {
        await this.renameWithClient(client, urlId, namespace, newCode)
      }
      const result = await client.query("SELECT * FROM urls WHERE id = $1", [
        urlId,
      ])
      const record = await this.attachAll(client, result.rows[0])
      await client.query("COMMIT")
      return record
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  private async renameWithClient(
    client: QueryClient,
    urlId: number,
    namespace: string | null,
    newCode: string
  ): Promise<void> {
    const ownAlias = await client.query(
      "SELECT 1 FROM url_aliases WHERE url_id = $1 AND alias_code = $2",
      [urlId, newCode]
    )
    if (ownAlias.rows[0]) {
      throw new CodeConflictError(
        `"${newCode}" is already an alias of this URL — use "set as primary" instead of renaming.`
      )
    }
    await this.assertCodeAvailable(client, namespace, newCode)
    await client.query(
      `UPDATE urls
       SET short_code = $1, is_custom = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2`,
      [newCode, urlId]
    )
  }

  /**
   * Throws a CodeConflictError when `code` is already a primary short code or
   * an alias in `namespace`, or, at the root, when it is reserved or names a
   * namespace. Every code (new URL, alias, rename) is claimed through here.
   * `NamespaceService.createNamespace` checks the other direction.
   *
   * The two tables can't share a UNIQUE constraint, so the check holds a lock
   * on the code until the transaction ends: it must run inside the
   * transaction that writes the code.
   */
  private async assertCodeAvailable(
    client: QueryClient,
    namespace: string | null,
    code: string
  ): Promise<void> {
    await lockCodes(client, namespace, [code])
    if (namespace === null) {
      if (isReservedName(code)) {
        throw new CodeConflictError(
          `Short code "${code}" is reserved by the app. Please choose a different one.`
        )
      }
      const ns = await client.query(
        "SELECT 1 FROM namespaces WHERE name = $1",
        [code.toLowerCase()]
      )
      if (ns.rows[0]) {
        throw new CodeConflictError(
          `Short code "${code}" is the name of a namespace. Please choose a different one.`
        )
      }
    }
    const existing = await client.query(
      `SELECT 1 FROM urls
       WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}
       UNION ALL
       SELECT 1 FROM url_aliases
       WHERE alias_code = $1 AND ${sameNamespace("namespace", "$2")}
       LIMIT 1`,
      [code, namespace]
    )
    if (existing.rows[0]) {
      throw new CodeConflictError(
        `Short code "${code}" already exists as a short code or alias. Please choose a different one.`
      )
    }
  }

  private async assertNamespaceExists(
    client: QueryClient,
    namespace: string
  ): Promise<void> {
    const result = await client.query(
      "SELECT 1 FROM namespaces WHERE name = $1",
      [namespace]
    )
    if (!result.rows[0]) throw new NamespaceNotFoundError(namespace)
  }

  async deleteUrl(
    shortCode: string,
    namespace: string | null = null
  ): Promise<boolean> {
    const sql = `DELETE FROM urls
       WHERE short_code = $1 AND ${sameNamespace("namespace", "$2")}`
    const params = [normalizeCode(shortCode, namespace), namespace]
    if (namespace === null) {
      const result = await this.pool.query(sql, params)
      return (result.rowCount ?? 0) > 0
    }

    // a sync reads the namespace's rows without locking them, then writes
    // their tags: a delete landing in between would fail the whole sync
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await lockNamespace(client, namespace)
      const result = await client.query(sql, params)
      await client.query("COMMIT")
      return (result.rowCount ?? 0) > 0
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  /**
   * Creates or updates the link `code` of `namespace` so it points at `url`
   * with exactly `tags`: safe to repeat. Click counts, creation time and any
   * aliases survive, and `updated_at` only moves when something changed.
   */
  async upsertNamespacedUrl(
    namespace: string,
    input: NamespacedUrlInput
  ): Promise<UpsertResult> {
    const code = normalizeCode(input.shortCode, namespace)
    const tags = cleanTags(input.tags)
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await this.assertNamespaceExists(client, namespace)
      await lockNamespace(client, namespace)

      const existing = await client.query(
        "SELECT * FROM urls WHERE namespace = $1 AND short_code = $2 FOR UPDATE",
        [namespace, code]
      )
      let row = existing.rows[0]
      let status: UpsertResult["status"]
      if (!row) {
        await this.assertCodeAvailable(client, namespace, code)
        const inserted = await client.query(
          `INSERT INTO urls (original_url, short_code, is_custom, namespace)
           VALUES ($1, $2, TRUE, $3)
           RETURNING *`,
          [input.url, code, namespace]
        )
        row = inserted.rows[0]
        await this.syncTags(client, row.id, tags)
        status = "created"
      } else {
        const currentTags = await this.getTagsForUrlWithClient(client, row.id)
        if (row.original_url === input.url && sameTags(currentTags, tags)) {
          status = "unchanged"
        } else {
          const updated = await client.query(
            `UPDATE urls SET original_url = $1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $2
             RETURNING *`,
            [input.url, row.id]
          )
          row = updated.rows[0]
          await this.syncTags(client, row.id, tags)
          status = "updated"
        }
      }
      const record = await this.attachAll(client, row)
      await client.query("COMMIT")
      return { record, status }
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  /**
   * Brings `namespace` in line with `entries` in one transaction: creates and
   * updates as `upsertNamespacedUrl` would and, with `prune`, deletes every
   * other link of the namespace. All or nothing.
   *
   * The redirect shares the pool and counts clicks with row updates, so the
   * transaction stays short and locks only the rows it changes: writes are
   * batched, and unchanged rows are read without a lock. The namespace lock
   * keeps the other namespace writers out; locks then follow the order above
   * (rows through UPDATE and DELETE, then the new codes), and the unique
   * index catches a code claimed meanwhile through another path.
   */
  async syncNamespace(
    namespace: string,
    entries: NamespacedUrlInput[],
    prune: boolean
  ): Promise<SyncResult> {
    const wanted = new Map<string, { url: string; tags: string[] }>()
    const duplicates = new Set<string>()
    for (const entry of entries) {
      const code = normalizeCode(entry.shortCode, namespace)
      if (wanted.has(code)) duplicates.add(code)
      wanted.set(code, { url: entry.url, tags: cleanTags(entry.tags) })
    }
    if (duplicates.size > 0) {
      throw new CodeConflictError(
        `Codes listed more than once (codes are case-insensitive): ${[...duplicates].join(", ")}`
      )
    }

    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await this.assertNamespaceExists(client, namespace)
      await lockNamespace(client, namespace)

      const rows = await client.query(
        "SELECT id, short_code, original_url FROM urls WHERE namespace = $1",
        [namespace]
      )
      const existing = new Map<string, { id: number; url: string }>(
        rows.rows.map((row) => [
          row.short_code,
          { id: row.id, url: row.original_url },
        ])
      )
      const tagsById = await this.tagsByUrlId(
        client,
        [...existing.values()].map((row) => row.id)
      )

      const result: SyncResult = {
        created: 0,
        updated: 0,
        unchanged: 0,
        deleted: 0,
      }
      const changed: { id: number; url: string }[] = []
      const tagRows: (readonly [number, string])[] = []
      const retagged: number[] = []
      for (const [code, { id, url }] of existing) {
        const target = wanted.get(code)
        if (!target) continue
        const tagsChanged = !sameTags(tagsById.get(id) ?? [], target.tags)
        if (url === target.url && !tagsChanged) {
          result.unchanged++
          continue
        }
        changed.push({ id, url: target.url })
        if (tagsChanged) {
          retagged.push(id)
          for (const tag of target.tags) tagRows.push([id, tag])
        }
      }

      // statements of at most a thousand rows keep well under the 65535
      // parameters Postgres allows
      for (let i = 0; i < changed.length; i += 1000) {
        const chunk = changed.slice(i, i + 1000)
        const values = chunk.map(
          (_, j) => `($${2 * j + 1}::int, $${2 * j + 2}::text)`
        )
        await client.query(
          `UPDATE urls
           SET original_url = v.url, updated_at = CURRENT_TIMESTAMP
           FROM (VALUES ${values.join(", ")}) AS v(id, url)
           WHERE urls.id = v.id`,
          chunk.flatMap((row) => [row.id, row.url])
        )
      }
      result.updated = changed.length
      if (retagged.length > 0) {
        await client.query(
          "DELETE FROM url_tags WHERE url_id = ANY($1::int[])",
          [retagged]
        )
      }

      if (prune) {
        const stale = [...existing.keys()].filter((code) => !wanted.has(code))
        if (stale.length > 0) {
          // by code rather than id: pg-mem misses `id = ANY(...)` matches
          const deleted = await client.query(
            `DELETE FROM urls
             WHERE namespace = $1 AND short_code = ANY($2::text[])
             RETURNING id`,
            [namespace, stale]
          )
          result.deleted = deleted.rows.length
        }
      }

      // new codes are claimed like any other, so no alias can take one
      // between this check and the insert
      const toCreate = [...wanted.keys()].filter((code) => !existing.has(code))
      await lockCodes(client, namespace, toCreate)
      if (toCreate.length > 0) {
        // filtered here: pg-mem misses `= ANY(...)` matches on indexed columns
        const aliases = await client.query(
          "SELECT alias_code FROM url_aliases WHERE namespace = $1",
          [namespace]
        )
        const taken = aliases.rows
          .map((row) => row.alias_code as string)
          .filter((alias) => wanted.has(alias) && !existing.has(alias))
        if (taken.length > 0) {
          throw new CodeConflictError(
            `Codes already used as aliases in "${namespace}": ${taken.sort().join(", ")}`
          )
        }
      }
      for (let i = 0; i < toCreate.length; i += 500) {
        const chunk = toCreate.slice(i, i + 500)
        const params: unknown[] = [namespace]
        const values = chunk.map((code) => {
          params.push(wanted.get(code)?.url, code)
          return `($${params.length - 1}, $${params.length}, TRUE, $1)`
        })
        const inserted = await client.query(
          `INSERT INTO urls (original_url, short_code, is_custom, namespace)
           VALUES ${values.join(", ")}
           RETURNING id, short_code`,
          params
        )
        for (const row of inserted.rows) {
          for (const tag of wanted.get(row.short_code)?.tags ?? []) {
            tagRows.push([row.id, tag])
          }
        }
        result.created += inserted.rows.length
      }

      for (let i = 0; i < tagRows.length; i += 1000) {
        const chunk = tagRows.slice(i, i + 1000)
        const values = chunk.map((_, j) => `($${2 * j + 1}, $${2 * j + 2})`)
        await client.query(
          `INSERT INTO url_tags (url_id, tag_name) VALUES ${values.join(", ")}`,
          chunk.flat()
        )
      }

      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK")
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new CodeConflictError(
          "A code was claimed by another request meanwhile; nothing was changed, retry the sync."
        )
      }
      throw error
    } finally {
      client.release()
    }
  }

  private async tagsByUrlId(
    client: QueryClient,
    ids: number[]
  ): Promise<Map<number, string[]>> {
    const byId = new Map<number, string[]>()
    if (ids.length === 0) return byId
    const result = await client.query(
      "SELECT url_id, tag_name FROM url_tags WHERE url_id = ANY($1::int[])",
      [ids]
    )
    for (const { url_id, tag_name } of result.rows) {
      byId.set(url_id, [...(byId.get(url_id) ?? []), tag_name])
    }
    return byId
  }

  /** The URL's namespace (null at the root), or undefined if it's missing. */
  async getUrlNamespace(
    urlId: number,
    client: QueryClient = this.pool
  ): Promise<string | null | undefined> {
    const result = await client.query(
      "SELECT namespace FROM urls WHERE id = $1",
      [urlId]
    )
    return result.rows[0] ? (result.rows[0].namespace ?? null) : undefined
  }

  private async lockUrlNamespace(client: QueryClient, urlId: number) {
    // Namespace membership is immutable. Look it up before locking the row
    // so a bulk sync can finish without waiting on this transaction.
    const namespace = await this.getUrlNamespace(urlId, client)
    if (namespace) await lockNamespace(client, namespace)
  }

  /** Resolves `code` and records a click on it, if it exists. */
  async incrementClickCount(
    code: string,
    namespace: string | null = null
  ): Promise<void> {
    const target = await this.resolveClickTarget(code, namespace)
    if (target) await this.recordClick(target)
  }

  /**
   * Counts a click on a resolved target: the URL's total always, plus the
   * alias's own counter or the primary code's last-click day, plus the URL's
   * count for today. Addressed by id, not code, as codes are only unique per
   * namespace. A click counts everywhere or nowhere, so the totals and the
   * days agree. A primary click takes a single statement rather than a
   * transaction, as the redirect shares the pool.
   *
   * Counts stay anonymous: nothing about the visitor reaches this method, and
   * only the day of a click is stored, never its time.
   */
  async recordClick(target: ClickTarget): Promise<void> {
    const today = calendarDay(new Date(), env.TIME_ZONE)
    const midnight = new Date(today)
    if (target.aliasId === null) {
      // nothing is inserted if the URL was deleted meanwhile
      await this.pool.query(
        `WITH counted AS (
           UPDATE urls
           SET click_count = click_count + 1,
               last_clicked_at = $2,
               primary_last_clicked_at = $2
           WHERE id = $1
           RETURNING id
         ), daily AS (
           INSERT INTO url_daily_clicks (url_id, day, clicks)
           SELECT id, $3::date, 1 FROM counted
           ON CONFLICT (url_id, day)
           DO UPDATE SET clicks = url_daily_clicks.clicks + 1
           RETURNING url_id
         )
         SELECT url_id FROM daily`,
        [target.urlId, midnight, today]
      )
      return
    }

    // The urls row first, then the alias (the lock order everywhere else).
    // If the alias was removed or moved meanwhile, the click isn't counted.
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query(
        `UPDATE urls
         SET click_count = click_count + 1, last_clicked_at = $2
         WHERE id = $1`,
        [target.urlId, midnight]
      )
      const counted = await client.query(
        `UPDATE url_aliases
         SET click_count = click_count + 1, last_clicked_at = $3
         WHERE id = $1 AND url_id = $2`,
        [target.aliasId, target.urlId, midnight]
      )
      if ((counted.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK")
        return
      }
      await client.query(
        `INSERT INTO url_daily_clicks (url_id, day, clicks)
         VALUES ($1, $2::date, 1)
         ON CONFLICT (url_id, day)
         DO UPDATE SET clicks = url_daily_clicks.clicks + 1`,
        [target.urlId, today]
      )
      await client.query("COMMIT")
    } catch (e) {
      await client.query("ROLLBACK")
      throw e
    } finally {
      client.release()
    }
  }

  /**
   * Clicks per day of a namespace's URLs, from `from` to `to` included, by
   * their current primary code. Days without clicks are left out.
   */
  async getDailyClicks(
    namespace: string,
    from: string,
    to: string
  ): Promise<NamespaceDailyClicks> {
    const result = await this.pool.query(
      `SELECT u.short_code, to_char(d.day, 'YYYY-MM-DD') AS day, d.clicks
       FROM url_daily_clicks d
       JOIN urls u ON u.id = d.url_id
       WHERE u.namespace = $1 AND d.day >= $2::date AND d.day <= $3::date
       ORDER BY d.day, u.short_code`,
      [namespace, from, to]
    )
    return result.rows
  }

  /** Every one of the last `STATS_DAYS` days, today included. */
  private async recentClicks(urlId: number): Promise<DailyClicks[]> {
    const today = calendarDay(new Date(), env.TIME_ZONE)
    const first = addDays(today, 1 - STATS_DAYS)
    const result = await this.pool.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, clicks
       FROM url_daily_clicks WHERE url_id = $1 AND day >= $2::date`,
      [urlId, first]
    )
    const byDay = new Map<string, number>(
      result.rows.map((row) => [row.day, row.clicks])
    )
    return Array.from({ length: STATS_DAYS }, (_, i) => {
      const day = addDays(first, i)
      return { day, clicks: byDay.get(day) ?? 0 }
    })
  }

  // ── Alias methods ──────────────────────────────────────────────────────────

  /** Returns false when the URL doesn't exist. */
  async addAlias(urlId: number, aliasCode: string): Promise<boolean> {
    return this.inUrlTransaction(urlId, async (client, namespace) => {
      await this.addAliasWithClient(
        client,
        urlId,
        namespace,
        normalizeCode(aliasCode, namespace)
      )
      return true
    })
  }

  async removeAlias(urlId: number, aliasCode: string): Promise<boolean> {
    return this.inUrlTransaction(urlId, (client, namespace) =>
      this.removeAliasWithClient(
        client,
        urlId,
        normalizeCode(aliasCode, namespace)
      )
    )
  }

  /**
   * Runs `fn` under the namespace and URL row locks. Returns false if the URL
   * is missing.
   */
  private async inUrlTransaction(
    urlId: number,
    fn: (client: PoolClient, namespace: string | null) => Promise<boolean>
  ): Promise<boolean> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await this.lockUrlNamespace(client, urlId)
      const locked = await client.query(
        "SELECT namespace FROM urls WHERE id = $1 FOR UPDATE",
        [urlId]
      )
      const result = locked.rows[0]
        ? await fn(client, locked.rows[0].namespace ?? null)
        : false
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  async getAliasesForUrl(urlId: number): Promise<string[]> {
    return this.getAliasesForUrlWithClient(this.pool, urlId)
  }

  /**
   * `urls.click_count` is the total over every route, including aliases that
   * were removed since (`removed_alias_click_count`). Clicks on the primary
   * code are derived from those: total - aliases - removed aliases. One
   * statement, so all those counters come from the same snapshot; the clicks
   * per day are read next.
   */
  async getAliasStats(
    shortCode: string,
    namespace: string | null = null
  ): Promise<AliasStatsResult | null> {
    const result = await this.pool.query(
      `SELECT u.id, u.click_count, u.primary_last_clicked_at,
              u.removed_alias_click_count,
              a.id AS alias_id, a.url_id AS alias_url_id, a.alias_code,
              a.click_count AS alias_click_count,
              a.last_clicked_at AS alias_last_clicked_at,
              a.created_at AS alias_created_at
       FROM urls u
       LEFT JOIN url_aliases a ON a.url_id = u.id
       WHERE u.short_code = $1 AND ${sameNamespace("u.namespace", "$2")}
       ORDER BY a.created_at`,
      [normalizeCode(shortCode, namespace), namespace]
    )
    const first = result.rows[0]
    if (!first) return null

    const aliases: AliasRecord[] = result.rows
      .filter((row) => row.alias_id !== null)
      .map((row) => ({
        id: row.alias_id,
        url_id: row.alias_url_id,
        alias_code: row.alias_code,
        click_count: row.alias_click_count,
        last_clicked_at: row.alias_last_clicked_at,
        created_at: row.alias_created_at,
      }))
    const aliasClicks = aliases.reduce((sum, a) => sum + a.click_count, 0)
    const removedAliasClickCount = Number(first.removed_alias_click_count)

    return {
      urlClickCount: Math.max(
        0,
        first.click_count - aliasClicks - removedAliasClickCount
      ),
      urlLastClickedAt: first.primary_last_clicked_at,
      removedAliasClickCount,
      aliases,
      dailyClicks: await this.recentClicks(first.id),
    }
  }

  /**
   * Swaps an alias and the primary short code: the alias becomes `short_code`
   * on `urls`, and the former primary code becomes a new alias, carrying over
   * its derived direct-click count and last-click time.
   */
  async promoteAlias(
    urlId: number,
    aliasCode: string
  ): Promise<UrlRecord | null> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await this.lockUrlNamespace(client, urlId)

      const urlRes = await client.query(
        `SELECT short_code, namespace, click_count, primary_last_clicked_at,
                removed_alias_click_count
         FROM urls WHERE id = $1 FOR UPDATE`,
        [urlId]
      )
      if (!urlRes.rows[0]) {
        await client.query("ROLLBACK")
        return null
      }
      const namespace: string | null = urlRes.rows[0].namespace ?? null
      const promoted = normalizeCode(aliasCode, namespace)
      const oldPrimary: string = urlRes.rows[0].short_code
      const totalClicks: number = urlRes.rows[0].click_count
      const removedClicks = Number(urlRes.rows[0].removed_alias_click_count)
      const primaryLastClickedAt: Date | null =
        urlRes.rows[0].primary_last_clicked_at

      const aliasRes = await client.query(
        "SELECT id, last_clicked_at FROM url_aliases WHERE url_id = $1 AND alias_code = $2 FOR UPDATE",
        [urlId, promoted]
      )
      if (!aliasRes.rows[0]) {
        await client.query("ROLLBACK")
        return null
      }
      const oldAliasId: number = aliasRes.rows[0].id
      const aliasLastClickedAt: Date | null = aliasRes.rows[0].last_clicked_at

      const aliasRowsRes = await client.query(
        "SELECT click_count FROM url_aliases WHERE url_id = $1 FOR UPDATE",
        [urlId]
      )
      const aliasClicks = aliasRowsRes.rows.reduce(
        (total, alias) => total + Number(alias.click_count),
        0
      )
      const directClicks = Math.max(
        0,
        Number(totalClicks) - aliasClicks - removedClicks
      )

      // Demote the current primary: insert it as a new alias, carrying its
      // derived direct-click history and last-click time. The promoted
      // alias's clicks become the primary's once its row is gone.
      await client.query(
        `INSERT INTO url_aliases
           (url_id, alias_code, namespace, click_count, last_clicked_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [urlId, oldPrimary, namespace, directClicks, primaryLastClickedAt]
      )

      await client.query("DELETE FROM url_aliases WHERE id = $1", [oldAliasId])
      const updated = await client.query(
        `UPDATE urls
         SET short_code = $1, is_custom = TRUE, primary_last_clicked_at = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING *`,
        [promoted, aliasLastClickedAt, urlId]
      )
      const record = await this.attachAll(client, updated.rows[0])

      await client.query("COMMIT")
      return record
    } catch (e) {
      await client.query("ROLLBACK")
      throw e
    } finally {
      client.release()
    }
  }

  /** Reconciles a URL's aliases to exactly match `aliases` (adds new, removes missing) */
  private async syncAliases(
    client: QueryClient,
    urlId: number,
    namespace: string | null,
    aliases: string[]
  ): Promise<void> {
    const current = new Set(
      await this.getAliasesForUrlWithClient(client, urlId)
    )
    const next = new Set(aliases.map((a) => a.trim()).filter(Boolean))

    for (const alias of next) {
      if (!current.has(alias)) {
        await this.addAliasWithClient(client, urlId, namespace, alias)
      }
    }
    for (const alias of current) {
      if (!next.has(alias)) {
        await this.removeAliasWithClient(client, urlId, alias)
      }
    }
  }

  /** `namespace` must be the URL's: callers hold its row lock. */
  private async addAliasWithClient(
    client: QueryClient,
    urlId: number,
    namespace: string | null,
    aliasCode: string
  ): Promise<void> {
    await this.assertCodeAvailable(client, namespace, aliasCode)
    await client.query(
      "INSERT INTO url_aliases (url_id, alias_code, namespace) VALUES ($1, $2, $3)",
      [urlId, aliasCode, namespace]
    )
  }

  /**
   * Its clicks stay in `urls.click_count` and move to
   * `removed_alias_click_count`, so they aren't counted as the primary's.
   * Callers must hold the URL's row lock.
   */
  private async removeAliasWithClient(
    client: QueryClient,
    urlId: number,
    aliasCode: string
  ): Promise<boolean> {
    const result = await client.query(
      "DELETE FROM url_aliases WHERE url_id = $1 AND alias_code = $2 RETURNING click_count",
      [urlId, aliasCode]
    )
    const removed = result.rows[0]
    if (!removed) return false
    await client.query(
      `UPDATE urls SET removed_alias_click_count = removed_alias_click_count + $1
       WHERE id = $2`,
      [removed.click_count, urlId]
    )
    return true
  }

  private async getAliasesForUrlWithClient(
    client: QueryClient,
    urlId: number
  ): Promise<string[]> {
    const result = await client.query(
      "SELECT alias_code FROM url_aliases WHERE url_id = $1 ORDER BY created_at",
      [urlId]
    )
    return result.rows.map((r: { alias_code: string }) => r.alias_code)
  }

  /** Batch-fetches aliases for many rows in one query instead of one-per-row */
  private async attachAliasesToMany(
    rows: Record<string, unknown>[]
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return rows

    const ids = rows.map((r) => r.id as number)
    const result = await this.pool.query(
      "SELECT url_id, alias_code FROM url_aliases WHERE url_id = ANY($1::int[]) ORDER BY created_at",
      [ids]
    )
    const aliasesByUrlId = new Map<number, string[]>()
    for (const { url_id, alias_code } of result.rows as {
      url_id: number
      alias_code: string
    }[]) {
      const list = aliasesByUrlId.get(url_id) ?? []
      list.push(alias_code)
      aliasesByUrlId.set(url_id, list)
    }

    return rows.map((row) => ({
      ...row,
      aliases: aliasesByUrlId.get(row.id as number) ?? [],
    }))
  }

  /** Distinct tags in use, sorted. Omit the namespace for all URLs. */
  async getAllTags(namespace?: string | null): Promise<string[]> {
    const result =
      namespace === undefined
        ? await this.pool.query<{ tag_name: string }>(
            "SELECT DISTINCT tag_name FROM url_tags ORDER BY tag_name"
          )
        : await this.pool.query<{ tag_name: string }>(
            `SELECT DISTINCT t.tag_name FROM url_tags t
             JOIN urls u ON u.id = t.url_id
             WHERE ${sameNamespace("u.namespace", "$1")}
             ORDER BY t.tag_name`,
            [namespace]
          )
    return result.rows.map((r) => r.tag_name)
  }

  async addTag(urlId: number, tagName: string): Promise<void> {
    await this.addTagWithClient(this.pool, urlId, tagName)
  }

  async removeTag(urlId: number, tagName: string): Promise<boolean> {
    return this.removeTagWithClient(this.pool, urlId, tagName)
  }

  async getTagsForUrl(urlId: number): Promise<string[]> {
    return this.getTagsForUrlWithClient(this.pool, urlId)
  }

  /** Reconciles a URL's tags to exactly match `tags` (adds new, removes missing) */
  private async syncTags(
    client: PoolClient,
    urlId: number,
    tags: string[]
  ): Promise<void> {
    const current = new Set(await this.getTagsForUrlWithClient(client, urlId))
    const next = new Set(tags.map((t) => t.trim()).filter(Boolean))

    for (const tag of next) {
      if (!current.has(tag)) await this.addTagWithClient(client, urlId, tag)
    }
    for (const tag of current) {
      if (!next.has(tag)) await this.removeTagWithClient(client, urlId, tag)
    }
  }

  private async addTagWithClient(
    client: QueryClient,
    urlId: number,
    tagName: string
  ): Promise<void> {
    await client.query(
      "INSERT INTO url_tags (url_id, tag_name) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [urlId, tagName.trim()]
    )
  }

  private async removeTagWithClient(
    client: QueryClient,
    urlId: number,
    tagName: string
  ): Promise<boolean> {
    const result = await client.query(
      "DELETE FROM url_tags WHERE url_id = $1 AND tag_name = $2",
      [urlId, tagName]
    )
    return (result.rowCount ?? 0) > 0
  }

  private async getTagsForUrlWithClient(
    client: QueryClient,
    urlId: number
  ): Promise<string[]> {
    const result = await client.query(
      "SELECT tag_name FROM url_tags WHERE url_id = $1 ORDER BY tag_name",
      [urlId]
    )
    return result.rows.map((r: { tag_name: string }) => r.tag_name)
  }

  /** Batch-fetches tags for many rows in one query instead of one-per-row */
  private async attachTagsToMany(
    rows: Record<string, unknown>[]
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return rows

    const ids = rows.map((r) => r.id as number)
    const result = await this.pool.query(
      "SELECT url_id, tag_name FROM url_tags WHERE url_id = ANY($1::int[]) ORDER BY tag_name",
      [ids]
    )
    const tagsByUrlId = new Map<number, string[]>()
    for (const { url_id, tag_name } of result.rows as {
      url_id: number
      tag_name: string
    }[]) {
      const list = tagsByUrlId.get(url_id) ?? []
      list.push(tag_name)
      tagsByUrlId.set(url_id, list)
    }

    return rows.map((row) => ({
      ...row,
      tags: tagsByUrlId.get(row.id as number) ?? [],
    }))
  }

  /** Attaches both aliases and tags to a single row within a transaction/connection */
  private async attachAll(
    client: QueryClient,
    row: Record<string, unknown>
  ): Promise<UrlRecord> {
    const [aliases, tags] = await Promise.all([
      this.getAliasesForUrlWithClient(client, row.id as number),
      this.getTagsForUrlWithClient(client, row.id as number),
    ])
    return URLRecord.parse({ ...row, aliases, tags })
  }

  /** Attaches both aliases and tags to many rows, batching each */
  private async attachAllToMany(
    rows: Record<string, unknown>[]
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return rows
    const withAliases = await this.attachAliasesToMany(rows)
    return this.attachTagsToMany(withAliases)
  }
}

export const urlService = new UrlService()
