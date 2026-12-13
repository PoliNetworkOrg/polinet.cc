import { apiTokenService, parseBearerToken } from "./api-tokens"
import { canRead, canWrite, isAuthEnabled, type Role } from "./auth"
import { namespaceService } from "./namespace-service"

/** Who is calling the REST API. */
export type Caller =
  | { kind: "user"; role: Role }
  | { kind: "service"; namespace: string }

type Denied = { status: 401 | 403; body: { error: string } }
export type AuthResult =
  | { ok: true; caller: Caller }
  | { ok: false; response: Denied }

export const UNAUTHENTICATED: Denied = {
  status: 401,
  body: { error: "Missing or invalid API token" },
}

function forbidden(error: string): Denied {
  return { status: 403, body: { error } }
}

const NO_PERMISSION =
  "This API token does not have permission for this operation"

/** Resolves the caller from the `Authorization` header, if any. */
export async function resolveCaller(
  authorization?: string
): Promise<Caller | null> {
  // no OIDC configured for this deployment: the whole app is unauthenticated
  if (!isAuthEnabled()) return { kind: "user", role: "admin" }

  const token = parseBearerToken(authorization)
  if (!token) return null

  const auth = await apiTokenService.verify(token)
  if (!auth) return null
  return auth.kind === "service"
    ? { kind: "service", namespace: auth.namespace }
    : { kind: "user", role: auth.role }
}

/**
 * Gates an endpoint outside any namespace behind `check`. Service tokens are
 * limited to the endpoints of their namespace, so they always get a 403.
 */
export async function authorize(
  headers: { authorization?: string },
  check: (role: Role | null) => boolean
): Promise<AuthResult> {
  const caller = await resolveCaller(headers.authorization)
  if (!caller) return { ok: false, response: UNAUTHENTICATED }
  if (caller.kind === "service") {
    return {
      ok: false,
      response: forbidden(
        "Service tokens can only call the endpoints of their namespace"
      ),
    }
  }
  if (!check(caller.role)) {
    return { ok: false, response: forbidden(NO_PERMISSION) }
  }
  return { ok: true, caller }
}

/**
 * Gates an endpoint of `namespace`. Its service tokens may read and write it;
 * people need a viewer role to read and an admin one to write, and can't
 * write into a managed namespace while authentication is enabled.
 */
export async function authorizeNamespace(
  headers: { authorization?: string },
  namespace: string,
  access: "read" | "write"
): Promise<AuthResult> {
  const caller = await resolveCaller(headers.authorization)
  if (!caller) return { ok: false, response: UNAUTHENTICATED }

  if (caller.kind === "service") {
    return caller.namespace === namespace
      ? { ok: true, caller }
      : {
          ok: false,
          response: forbidden(
            `This service token is limited to the "${caller.namespace}" namespace`
          ),
        }
  }

  if (access === "read") {
    return canRead(caller.role)
      ? { ok: true, caller }
      : { ok: false, response: forbidden(NO_PERMISSION) }
  }
  if (!canWrite(caller.role)) {
    return { ok: false, response: forbidden(NO_PERMISSION) }
  }
  if (isAuthEnabled() && (await namespaceService.isManaged(namespace))) {
    return {
      ok: false,
      response: forbidden(
        `Namespace "${namespace}" is managed by a service: its links are read-only`
      ),
    }
  }
  return { ok: true, caller }
}
