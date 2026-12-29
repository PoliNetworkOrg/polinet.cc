"use server"

import type { SubmissionResult } from "@conform-to/react"
import { parseWithZod } from "@conform-to/zod/v4"
import {
  type AliasStatsResult,
  aliasSchema,
  createNamespaceSchema,
  type NamespaceRecord,
  namespaceNameValidator,
  type UrlRecord,
} from "@polinetwork/polinet.cc"
import { canRead, canWrite, getRole, isAuthEnabled } from "./auth"
import { normalizeCode } from "./codes"
import { namespaceService } from "./namespace-service"
import {
  CodeConflictError,
  NamespaceNotFoundError,
  urlService,
} from "./url-service"
import { createUrlFormSchema, editUrlSchema } from "./validations"

const FORBIDDEN = "You don't have permission to modify URLs"
const MANAGED =
  "This link belongs to a namespace managed by a service: it is read-only"

/**
 * Links of a managed namespace are changed only by its service token, as in
 * the API. Without login nobody can hold one, so nothing is managed.
 */
async function isManagedNamespace(
  namespace: string | null | undefined
): Promise<boolean> {
  if (!namespace || !isAuthEnabled()) return false
  return namespaceService.isManaged(namespace)
}

/** Like `isManagedNamespace`, for the actions that address URLs by id. */
async function isManagedUrl(urlId: number): Promise<boolean> {
  if (!isAuthEnabled()) return false
  return isManagedNamespace(await urlService.getUrlNamespace(urlId))
}

/**
 * The namespace argument of an action called with plain arguments (null:
 * the root), or undefined when it isn't a valid name. Actions are public
 * endpoints: their arguments are not typed at runtime.
 */
function parseNamespace(namespace: unknown): string | null | undefined {
  if (namespace === null || namespace === undefined) return null
  const parsed = namespaceNameValidator.safeParse(namespace)
  return parsed.success ? parsed.data : undefined
}

type FormActionState = {
  error: string | null
  lastResult: SubmissionResult<string[]> | null
}

type CreateUrlFormState = FormActionState & {
  createdNamespace?: string | null
}

/**
 * A valid form replies with status "success" even when the server-side work
 * then fails, which the dialogs read as success and close. Reply with the
 * failure as a form error instead.
 */
function withFormError(
  state: FormActionState,
  submission: {
    reply: (options: { formErrors: string[] }) => SubmissionResult<string[]>
  },
  error: string
): FormActionState {
  return {
    ...state,
    error,
    lastResult: submission.reply({ formErrors: [error] }),
  }
}

export async function createUrl(
  // required by useActionState; every submission starts from a clean state
  _prevState: CreateUrlFormState,
  formData: FormData
): Promise<CreateUrlFormState> {
  const submission = parseWithZod(formData, { schema: createUrlFormSchema })

  const result: FormActionState = {
    error: null,
    lastResult: submission.reply(),
  }

  if (!canWrite(await getRole())) {
    return withFormError(result, submission, FORBIDDEN)
  }

  if (submission.status === "success") {
    const namespace = submission.value.namespace ?? null
    try {
      if (await isManagedNamespace(namespace)) {
        return withFormError(result, submission, MANAGED)
      }
      await urlService.createShortUrl(
        submission.value.url,
        submission.value.shortCode,
        submission.value.tags,
        submission.value.aliases,
        namespace
      )
      return { ...result, createdNamespace: namespace }
    } catch (error) {
      return withFormError(
        result,
        submission,
        errorMessage(error, "Failed to create URL")
      )
    }
  }
  return result
}

export async function editUrl(
  // required by useActionState; every submission starts from a clean state
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const submission = parseWithZod(formData, { schema: editUrlSchema })
  const result: FormActionState = {
    error: null,
    lastResult: submission.reply(),
  }

  if (!canWrite(await getRole())) {
    return withFormError(result, submission, FORBIDDEN)
  }

  if (submission.status === "success") {
    try {
      const {
        currentShortCode,
        shortCode,
        url,
        aliases,
        initialAliases,
        tags,
      } = submission.value
      const namespace = submission.value.namespace ?? null
      if (await isManagedNamespace(namespace)) {
        return withFormError(result, submission, MANAGED)
      }
      const submitted = new Set(
        aliases.map((code) => normalizeCode(code, namespace))
      )
      const initial = new Set(
        initialAliases.map((code) => normalizeCode(code, namespace))
      )
      const updated = await urlService.updateUrl(currentShortCode, url, tags, {
        addAliases: [...submitted].filter((code) => !initial.has(code)),
        removeAliases: [...initial].filter((code) => !submitted.has(code)),
        newShortCode: shortCode,
        namespace,
      })
      if (!updated) return withFormError(result, submission, "URL not found")
    } catch (error) {
      return withFormError(
        result,
        submission,
        errorMessage(error, "Failed to update URL")
      )
    }
  }
  return result
}

/** Deletes `shortCode` of `namespace` (null: the root). */
export async function deleteUrl(
  shortCode: string,
  namespace: string | null = null
): Promise<{ error: string | null }> {
  if (!canWrite(await getRole())) {
    return { error: FORBIDDEN }
  }
  const ns = parseNamespace(namespace)
  if (ns === undefined) return { error: "URL not found" }

  try {
    if (await isManagedNamespace(ns)) return { error: MANAGED }
    const deleted = await urlService.deleteUrl(shortCode, ns)
    return { error: deleted ? null : "URL not found" }
  } catch (error) {
    return failure(error, "Failed to delete URL")
  }
}

type ActionResult<T = null> = { error: string } | { error: null; data: T }

/**
 * Shows a code conflict to the user as is. Anything else is logged and
 * replaced by `fallback`, so database errors don't reach the browser.
 */
function errorMessage(error: unknown, fallback: string): string {
  if (
    error instanceof CodeConflictError ||
    error instanceof NamespaceNotFoundError
  ) {
    return error.message
  }
  console.error(error)
  return fallback
}

function failure(error: unknown, fallback: string): { error: string } {
  // returned rather than thrown: thrown errors reach the client redacted
  return { error: errorMessage(error, fallback) }
}

export async function getAliasStats(
  shortCode: string,
  namespace: string | null = null
): Promise<ActionResult<AliasStatsResult>> {
  if (!canRead(await getRole())) {
    return { error: "You don't have permission to view URLs" }
  }
  const ns = parseNamespace(namespace)
  if (ns === undefined) return { error: "URL not found" }
  try {
    const stats = await urlService.getAliasStats(shortCode, ns)
    return stats ? { error: null, data: stats } : { error: "URL not found" }
  } catch (error) {
    return failure(error, "Failed to load alias stats")
  }
}

export async function addAlias(
  urlId: number,
  aliasCode: string
): Promise<ActionResult> {
  if (!canWrite(await getRole())) return { error: FORBIDDEN }
  if (await isManagedUrl(urlId)) return { error: MANAGED }
  const parsed = aliasSchema.safeParse({ aliasCode: aliasCode.trim() })
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid alias" }
  }
  try {
    const added = await urlService.addAlias(urlId, parsed.data.aliasCode)
    return added ? { error: null, data: null } : { error: "URL not found" }
  } catch (error) {
    return failure(error, "Failed to add alias")
  }
}

export async function removeAlias(
  urlId: number,
  aliasCode: string
): Promise<ActionResult> {
  if (!canWrite(await getRole())) return { error: FORBIDDEN }
  if (await isManagedUrl(urlId)) return { error: MANAGED }
  try {
    const removed = await urlService.removeAlias(urlId, aliasCode)
    return removed ? { error: null, data: null } : { error: "Alias not found" }
  } catch (error) {
    return failure(error, "Failed to remove alias")
  }
}

export async function promoteAlias(
  urlId: number,
  aliasCode: string
): Promise<ActionResult<UrlRecord>> {
  if (!canWrite(await getRole())) return { error: FORBIDDEN }
  if (await isManagedUrl(urlId)) return { error: MANAGED }
  try {
    const promoted = await urlService.promoteAlias(urlId, aliasCode)
    return promoted
      ? { error: null, data: promoted }
      : { error: "Alias not found" }
  } catch (error) {
    return failure(error, "Failed to promote alias")
  }
}

type NamespaceFormState = FormActionState & {
  created: NamespaceRecord | null
}

export async function createNamespace(
  // required by useActionState; every submission starts from a clean state
  _prevState: NamespaceFormState,
  formData: FormData
): Promise<NamespaceFormState> {
  const submission = parseWithZod(formData, { schema: createNamespaceSchema })
  const result: NamespaceFormState = {
    error: null,
    lastResult: submission.reply(),
    created: null,
  }

  if (!canWrite(await getRole())) {
    return {
      ...withFormError(result, submission, "Only admins can create namespaces"),
      created: null,
    }
  }

  if (submission.status === "success") {
    try {
      result.created = await namespaceService.createNamespace(
        submission.value.name,
        submission.value.description,
        submission.value.public
      )
    } catch (error) {
      return {
        ...withFormError(
          result,
          submission,
          errorMessage(error, "Failed to create namespace")
        ),
        created: null,
      }
    }
  }
  return result
}
