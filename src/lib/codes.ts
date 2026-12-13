/**
 * Rules shared by every path that claims or looks up a code. Client-safe: no
 * server imports.
 */

/** Namespace names, the first segment of `/<namespace>/<code>`. */
export const NAMESPACE_NAME_PATTERN = /^[a-z0-9]{1,8}$/

/**
 * First path segments the app serves itself. A root code or a namespace with
 * one of these names would be shadowed by the route, or shadow it.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  "_next",
  "admin",
  "api",
  "auth",
  "favicon.ico",
  "openapi.json",
  "privacy",
  "robots.txt",
  "session",
])

/** Compared case-insensitively, so `Admin` is as reserved as `admin`. */
export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name.toLowerCase())
}

/**
 * Codes inside a namespace are case-insensitive, stored upper-case so they
 * read well aloud. Root codes keep their case, as they always have.
 */
export function normalizeCode(code: string, namespace: string | null): string {
  const trimmed = code.trim()
  return namespace === null ? trimmed : trimmed.toUpperCase()
}
