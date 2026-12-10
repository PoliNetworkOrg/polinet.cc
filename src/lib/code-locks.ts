import type { PoolClient } from "pg"

export type QueryClient = Pick<PoolClient, "query">

// pg_advisory_xact_lock(int4, int4): the first key keeps these locks apart
// from any other advisory lock on the database
const CODE_LOCK_CLASS = 0x706e6363 // "pncc"

/** 32-bit FNV-1a of the string, as a signed int4 for the advisory lock key. */
function lockKey(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash | 0
}

/**
 * Root codes are locked case-insensitively: a namespace name must not match a
 * root code in any case, and creating a namespace takes the same lock.
 */
function codeLockKey(namespace: string | null, code: string): number {
  return namespace === null
    ? lockKey(`/${code.toLowerCase()}`)
    : lockKey(`${namespace}/${code}`)
}

/**
 * Takes a transaction-scoped lock per code of `namespace` (null: the root),
 * in a fixed order. Paths that claim several codes take them all upfront, so
 * two transactions claiming the same codes can't deadlock. A statement takes
 * up to a thousand locks: Postgres evaluates the select list after ORDER BY,
 * so they are taken in key order.
 */
export async function lockCodes(
  client: QueryClient,
  namespace: string | null,
  codes: string[]
): Promise<void> {
  const keys = [
    ...new Set(
      codes
        .map((c) => c.trim())
        .filter(Boolean)
        .map((code) => codeLockKey(namespace, code))
    ),
  ].sort((a, b) => a - b)
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000)
    const values = chunk.map((_, j) => `($${j + 2}::int)`)
    await client.query(
      `SELECT pg_advisory_xact_lock($1, v.k)
       FROM (VALUES ${values.join(", ")}) AS v(k)
       ORDER BY v.k`,
      [CODE_LOCK_CLASS, ...chunk]
    )
  }
}

/**
 * Serializes the namespace endpoints' upserts and syncs on one namespace.
 * Taken before any row or code lock. Deletes don't take it: they only lock
 * the row they remove. `*` can't be part of a code, so the key never matches
 * a code's.
 */
export async function lockNamespace(
  client: QueryClient,
  namespace: string
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
    CODE_LOCK_CLASS,
    lockKey(`${namespace}/*`),
  ])
}

/**
 * SQL matching `column` against the namespace in parameter `param` (`$2`),
 * where NULL is the root. pg-mem has no IS NOT DISTINCT FROM.
 */
export function sameNamespace(column: string, param: string): string {
  return `(${column} = ${param} OR (${param}::varchar IS NULL AND ${column} IS NULL))`
}
