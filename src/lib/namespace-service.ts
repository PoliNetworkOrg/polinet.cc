import {
  NAMESPACE_NAME_PATTERN,
  NamespaceRecord,
} from "@polinetwork/polinet.cc"
import { lockCodes } from "./code-locks"
import { isReservedName } from "./codes"
import { getPool } from "./db"
import { CodeConflictError } from "./url-service"

export class NamespaceService {
  private pool = getPool()

  async listNamespaces(): Promise<NamespaceRecord[]> {
    const [namespaces, managed] = await Promise.all([
      this.pool.query(
        "SELECT name, description, public, created_at FROM namespaces ORDER BY name"
      ),
      this.managedNamespaces(),
    ])
    return namespaces.rows.map((row) =>
      NamespaceRecord.parse({ ...row, managed: managed.has(row.name) })
    )
  }

  /**
   * The names of the namespaces that aren't public. Only the names, for
   * callers that must not depend on the tokens.
   */
  async listProtectedNames(): Promise<string[]> {
    const result = await this.pool.query(
      "SELECT name FROM namespaces WHERE NOT public ORDER BY name"
    )
    return result.rows.map((row) => row.name)
  }

  /** Whether `name` is a public namespace; false also when it doesn't exist. */
  async isPublic(name: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT public FROM namespaces WHERE name = $1",
      [name]
    )
    return result.rows[0]?.public === true
  }

  async getNamespace(name: string): Promise<NamespaceRecord | null> {
    const result = await this.pool.query(
      "SELECT name, description, public, created_at FROM namespaces WHERE name = $1",
      [name]
    )
    if (!result.rows[0]) return null
    return NamespaceRecord.parse({
      ...result.rows[0],
      managed: await this.isManaged(name),
    })
  }

  /**
   * A namespace with a service token is managed: a machine writes its links,
   * and people can only read them.
   */
  async isManaged(name: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM api_tokens WHERE kind = 'service' AND namespace = $1 LIMIT 1",
      [name]
    )
    return Boolean(result.rows[0])
  }

  private async managedNamespaces(): Promise<Set<string>> {
    const result = await this.pool.query(
      "SELECT DISTINCT namespace FROM api_tokens WHERE kind = 'service'"
    )
    return new Set(result.rows.map((row) => row.namespace as string))
  }

  /**
   * Registers a namespace. Its name must not be reserved by the app nor match
   * a root code or alias in any case, which `/<name>` would otherwise serve.
   */
  async createNamespace(
    name: string,
    description = "",
    isPublic = false
  ): Promise<NamespaceRecord> {
    if (!NAMESPACE_NAME_PATTERN.test(name)) {
      throw new CodeConflictError(
        `Namespace "${name}" must be 1 to 8 lower-case letters or digits.`
      )
    }
    if (isReservedName(name)) {
      throw new CodeConflictError(`Namespace "${name}" is reserved by the app.`)
    }

    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      // the lock a root code with this name takes, so neither can slip in
      // while the other is checked
      await lockCodes(client, null, [name])

      const existing = await client.query(
        "SELECT 1 FROM namespaces WHERE name = $1",
        [name]
      )
      if (existing.rows[0]) {
        throw new CodeConflictError(`Namespace "${name}" already exists.`)
      }
      const rootCode = await client.query(
        `SELECT 1 FROM urls WHERE namespace IS NULL AND lower(short_code) = $1
         UNION ALL
         SELECT 1 FROM url_aliases
         WHERE namespace IS NULL AND lower(alias_code) = $1
         LIMIT 1`,
        [name]
      )
      if (rootCode.rows[0]) {
        throw new CodeConflictError(
          `Namespace "${name}" would clash with an existing root short code or alias.`
        )
      }

      const result = await client.query(
        `INSERT INTO namespaces (name, description, public) VALUES ($1, $2, $3)
         RETURNING name, description, public, created_at`,
        [name, description, isPublic]
      )
      await client.query("COMMIT")
      return NamespaceRecord.parse({ ...result.rows[0], managed: false })
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }
}

export const namespaceService = new NamespaceService()
