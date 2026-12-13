"use server"

import type { SubmissionResult } from "@conform-to/react"
import { parseWithZod } from "@conform-to/zod/v4"
import { apiTokenService, type TokenOwner } from "./api-tokens"
import { canRead, canWrite, getRole, getSession, type Role } from "./auth"
import { namespaceService } from "./namespace-service"
import {
  type ApiTokenSummary,
  CreatedApiToken,
  CreatedServiceToken,
  type ServiceTokenSummary,
} from "./schemas"
import { createApiTokenSchema, createServiceTokenSchema } from "./validations"

const NOT_AUTHENTICATED = "You must be signed in to manage API tokens"
const NOT_ADMIN = "Only admins can manage service tokens"

/** The logged in user and their role, or `null` when there isn't one. */
async function currentOwner(): Promise<{
  owner: TokenOwner
  role: Role
} | null> {
  const role = await getRole()
  if (!canRead(role)) return null
  const session = await getSession()
  if (!session.userInfo) return null
  return { owner: session.userInfo, role }
}

export async function listApiTokens(): Promise<ApiTokenSummary[]> {
  const current = await currentOwner()
  if (!current) return []
  return apiTokenService.list(current.owner.sub)
}

export async function createApiToken(
  prevState: {
    error: string | null
    lastResult: SubmissionResult<string[]> | null
    createdToken: CreatedApiToken | null
  },
  formData: FormData
) {
  const submission = parseWithZod(formData, { schema: createApiTokenSchema })

  const result: typeof prevState = {
    ...prevState,
    error: null,
    lastResult: submission.reply(),
    createdToken: null,
  }

  const current = await currentOwner()
  if (!current) {
    result.error = NOT_AUTHENTICATED
    return result
  }

  if (submission.status === "success") {
    try {
      // a viewer can only ever mint viewer-level tokens for themselves,
      // regardless of what the form requested
      const role = current.role === "admin" ? submission.value.role : "viewer"
      const { token, record } = await apiTokenService.create(
        current.owner,
        submission.value.name,
        role
      )
      result.createdToken = CreatedApiToken.parse({ ...record, token })
    } catch (error) {
      result.error =
        error instanceof Error ? error.message : "Failed to create API token"
    }
  }
  return result
}

export async function revokeApiToken(
  id: number
): Promise<{ error: string | null }> {
  const current = await currentOwner()
  if (!current) return { error: NOT_AUTHENTICATED }

  const revoked = await apiTokenService.revoke(id, current.owner.sub)
  return { error: revoked ? null : "API token not found" }
}

/**
 * The signed-in admin, or `null`. Service tokens need a signed-in creator to
 * record, so they can't be managed with authentication disabled (where the
 * API needs no token anyway).
 */
async function currentAdmin(): Promise<TokenOwner | null> {
  const current = await currentOwner()
  return current && canWrite(current.role) ? current.owner : null
}

/** Every service token, for admins; viewers get none. */
export async function listServiceTokens(): Promise<ServiceTokenSummary[]> {
  if (!(await currentAdmin())) return []
  return apiTokenService.listServiceTokens()
}

export async function createServiceToken(
  prevState: {
    error: string | null
    lastResult: SubmissionResult<string[]> | null
    createdToken: CreatedServiceToken | null
  },
  formData: FormData
) {
  const submission = parseWithZod(formData, {
    schema: createServiceTokenSchema,
  })

  const result: typeof prevState = {
    ...prevState,
    error: null,
    lastResult: submission.reply(),
    createdToken: null,
  }

  const admin = await currentAdmin()
  if (!admin) {
    result.error = NOT_ADMIN
    return result
  }

  if (submission.status === "success") {
    const { name, namespace } = submission.value
    if (!(await namespaceService.getNamespace(namespace))) {
      result.error = `Namespace "${namespace}" does not exist`
      return result
    }
    try {
      const { token, record } = await apiTokenService.createServiceToken(
        admin,
        name,
        namespace
      )
      result.createdToken = CreatedServiceToken.parse({ ...record, token })
    } catch (error) {
      console.error(error)
      result.error = "Failed to create service token"
    }
  }
  return result
}

/** Any admin can revoke any service token, not only its creator. */
export async function revokeServiceToken(
  id: number
): Promise<{ error: string | null }> {
  if (!(await currentAdmin())) return { error: NOT_ADMIN }

  const revoked = await apiTokenService.revokeServiceToken(id)
  return { error: revoked ? null : "Service token not found" }
}
