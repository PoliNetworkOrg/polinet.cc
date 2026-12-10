import { createHash } from "node:crypto"
import { nanoid } from "nanoid"
import type { Role } from "./auth"
import { getPool } from "./db"

/** Prefixes so a leaked token, and its kind, are recognizable at a glance. */
const TOKEN_PREFIX = "pn_"
const SERVICE_TOKEN_PREFIX = "pns_"
/** Name/prefix shown for the hidden dashboard-only session token. */
const SESSION_TOKEN_NAME = "Dashboard session"

export type ApiTokenKind = "personal" | "session" | "service"

export interface TokenOwner {
  sub: string
  name: string
  email: string
}

export type ApiTokenAuth =
  | {
      kind: "personal" | "session"
      tokenId: number
      role: Role
      ownerSub: string
    }
  | {
      /** limited to the endpoints of `namespace`, whatever its role */
      kind: "service"
      tokenId: number
      namespace: string
    }

export interface ApiTokenRecord {
  id: number
  name: string
  role: Role
  tokenPrefix: string
  createdAt: Date
  lastUsedAt: Date | null
}

function generateRawToken(prefix = TOKEN_PREFIX): string {
  // nanoid for a URL-safe random body; length chosen generously since these
  // are long-lived secrets sent over the wire like any other bearer token.
  return `${prefix}${nanoid(40)}`
}

function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex")
}

function tokenPrefixOf(rawToken: string): string {
  // enough of the token to help a user recognize it in a list, never enough
  // to reconstruct it
  const prefix = rawToken.startsWith(SERVICE_TOKEN_PREFIX)
    ? SERVICE_TOKEN_PREFIX
    : TOKEN_PREFIX
  return rawToken.slice(0, prefix.length + 6)
}

function mapRow(row: Record<string, unknown>): ApiTokenRecord {
  return {
    id: row.id as number,
    name: row.name as string,
    role: row.role as Role,
    tokenPrefix: row.token_prefix as string,
    createdAt: row.created_at as Date,
    lastUsedAt: (row.last_used_at as Date | null) ?? null,
  }
}

export interface ServiceTokenRecord {
  id: number
  name: string
  namespace: string
  tokenPrefix: string
  createdAt: Date
  lastUsedAt: Date | null
  createdBy: { name: string; email: string }
}

function mapServiceRow(row: Record<string, unknown>): ServiceTokenRecord {
  return {
    id: row.id as number,
    name: row.name as string,
    namespace: row.namespace as string,
    tokenPrefix: row.token_prefix as string,
    createdAt: row.created_at as Date,
    lastUsedAt: (row.last_used_at as Date | null) ?? null,
    createdBy: {
      name: row.owner_name as string,
      email: row.owner_email as string,
    },
  }
}

const SERVICE_COLUMNS =
  "id, name, namespace, token_prefix, created_at, last_used_at, owner_name, owner_email"

export class ApiTokenService {
  private pool = getPool()

  /** Creates a personal, user-managed API token. Returned only this once. */
  async create(
    owner: TokenOwner,
    name: string,
    role: Role
  ): Promise<{ token: string; record: ApiTokenRecord }> {
    const token = generateRawToken()
    const result = await this.pool.query(
      `
        INSERT INTO api_tokens
          (name, token_hash, token_prefix, role, owner_sub, owner_name, owner_email, kind)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'personal')
        RETURNING id, name, role, token_prefix, created_at, last_used_at
      `,
      [
        name,
        hashToken(token),
        tokenPrefixOf(token),
        role,
        owner.sub,
        owner.name,
        owner.email,
      ]
    )
    return { token, record: mapRow(result.rows[0]) }
  }

  /** Lists a user's own personal tokens (never the hidden session token). */
  async list(ownerSub: string): Promise<ApiTokenRecord[]> {
    const result = await this.pool.query(
      `
        SELECT id, name, role, token_prefix, created_at, last_used_at
        FROM api_tokens
        WHERE owner_sub = $1 AND kind = 'personal'
        ORDER BY created_at DESC, id DESC
      `,
      [ownerSub]
    )
    return result.rows.map(mapRow)
  }

  /** Revokes one of a user's own personal tokens. */
  async revoke(id: number, ownerSub: string): Promise<boolean> {
    const result = await this.pool.query(
      "DELETE FROM api_tokens WHERE id = $1 AND owner_sub = $2 AND kind = 'personal'",
      [id, ownerSub]
    )
    return (result.rowCount ?? 0) > 0
  }

  /**
   * (Re)issues the hidden token the `/admin` dashboard uses to call the REST
   * API as the logged-in user. Replaces any previous one for that user so
   * they don't pile up across visits.
   */
  async mintSessionToken(owner: TokenOwner, role: Role): Promise<string> {
    const token = generateRawToken()
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query(
        "DELETE FROM api_tokens WHERE owner_sub = $1 AND kind = 'session'",
        [owner.sub]
      )
      await client.query(
        `
          INSERT INTO api_tokens
            (name, token_hash, token_prefix, role, owner_sub, owner_name, owner_email, kind)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 'session')
        `,
        [
          SESSION_TOKEN_NAME,
          hashToken(token),
          tokenPrefixOf(token),
          role,
          owner.sub,
          owner.name,
          owner.email,
        ]
      )
      await client.query("COMMIT")
      return token
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  /** Called on logout so a stale session token can't outlive the session. */
  async revokeSessionToken(ownerSub: string): Promise<void> {
    await this.pool.query(
      "DELETE FROM api_tokens WHERE owner_sub = $1 AND kind = 'session'",
      [ownerSub]
    )
  }

  /**
   * Creates a token for a machine, limited to one namespace. `creator` is
   * kept for audit only: the token outlives the creator's access. Returned
   * only this once.
   */
  async createServiceToken(
    creator: TokenOwner,
    name: string,
    namespace: string
  ): Promise<{ token: string; record: ServiceTokenRecord }> {
    const token = generateRawToken(SERVICE_TOKEN_PREFIX)
    // the role is unused: a service token is authorized by its namespace
    const result = await this.pool.query(
      `
        INSERT INTO api_tokens
          (name, token_hash, token_prefix, role, owner_sub, owner_name, owner_email, kind, namespace)
        VALUES ($1, $2, $3, 'admin', $4, $5, $6, 'service', $7)
        RETURNING ${SERVICE_COLUMNS}
      `,
      [
        name,
        hashToken(token),
        tokenPrefixOf(token),
        creator.sub,
        creator.name,
        creator.email,
        namespace,
      ]
    )
    return { token, record: mapServiceRow(result.rows[0]) }
  }

  /** Every service token, whoever created it: admins manage them together. */
  async listServiceTokens(): Promise<ServiceTokenRecord[]> {
    const result = await this.pool.query(
      `SELECT ${SERVICE_COLUMNS} FROM api_tokens
       WHERE kind = 'service'
       ORDER BY namespace, created_at DESC, id DESC`
    )
    return result.rows.map(mapServiceRow)
  }

  async revokeServiceToken(id: number): Promise<boolean> {
    const result = await this.pool.query(
      "DELETE FROM api_tokens WHERE id = $1 AND kind = 'service'",
      [id]
    )
    return (result.rowCount ?? 0) > 0
  }

  /** Resolves a raw bearer token to what it may do, or `null`. */
  async verify(rawToken: string): Promise<ApiTokenAuth | null> {
    const result = await this.pool.query(
      "SELECT id, role, owner_sub, kind, namespace FROM api_tokens WHERE token_hash = $1",
      [hashToken(rawToken)]
    )
    const row = result.rows[0]
    if (!row) return null

    // best-effort bookkeeping, must never block or fail the request
    this.pool
      .query(
        "UPDATE api_tokens SET last_used_at = CURRENT_TIMESTAMP WHERE id = $1",
        [row.id]
      )
      .catch((error) => {
        console.error("Failed to update api_tokens.last_used_at:", error)
      })

    if (row.kind === "service") {
      return { kind: "service", tokenId: row.id, namespace: row.namespace }
    }
    return {
      kind: row.kind,
      tokenId: row.id,
      role: row.role,
      ownerSub: row.owner_sub,
    }
  }

  /**
   * Downgrades a user's own API tokens to the 'viewer' role, in case the
   * user's role was downgraded. Service tokens they created are not theirs.
   */
  async downgradeTokensForViewer(ownerSub: string): Promise<void> {
    await this.pool
      .query(
        "UPDATE api_tokens SET role = 'viewer' WHERE owner_sub = $1 AND role != 'viewer' AND kind != 'service'",
        [ownerSub]
      )
      .catch((error) => {
        console.error("Failed to downgrade api_tokens for viewer:", error)
      })
  }

  /**
   * Revokes a user's own API tokens, in case the user is no longer
   * authorized. Service tokens they created keep working.
   */
  async revokeTokensForUser(ownerSub: string): Promise<void> {
    await this.pool
      .query(
        "DELETE FROM api_tokens WHERE owner_sub = $1 AND kind != 'service'",
        [ownerSub]
      )
      .catch((error) => {
        console.error("Failed to revoke api_tokens for user:", error)
      })
  }
}

export const apiTokenService = new ApiTokenService()

/**
 * Extracts the bearer token from a raw `Authorization` header value, e.g.
 * `Bearer pn_abc123` -> `pn_abc123`.
 */
export function parseBearerToken(
  authorizationHeader: string | undefined | null
): string | null {
  const match = authorizationHeader?.match(/^Bearer\s+(.+)$/i)
  return match?.[1] ?? null
}
