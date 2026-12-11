import { z } from "zod"
import { NAMESPACE_NAME_PATTERN } from "./codes"
import { ApiTokenRole } from "./schemas"

export const shortCodeValidator = z
  .string()
  .min(2, "Short code must be at least 2 characters")
  .max(25, "Short code must be at most 25 characters")
  .regex(
    /^[a-zA-Z0-9_-]+$/,
    "Short code can only contain letters, numbers, hyphens and underscores"
  )

export const namespaceNameValidator = z
  .string()
  .regex(
    NAMESPACE_NAME_PATTERN,
    "Namespace names are 1 to 8 lower-case letters or digits"
  )

/** Redirect targets must be http(s); `z.url()` also lets `javascript:` through. */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

const tagValidator = z.string().trim().min(1).max(50)

const MAX_TAGS = 50
const tagsValidator = z
  .array(tagValidator)
  .max(MAX_TAGS, `At most ${MAX_TAGS} tags per URL`)

// each alias takes a lock while it is claimed, so keep the list bounded
const MAX_ALIASES = 50
const aliasesValidator = z
  .array(shortCodeValidator)
  .max(MAX_ALIASES, `At most ${MAX_ALIASES} aliases per URL`)

const httpUrlValidator = z
  .url("Invalid URL format")
  .refine(isHttpUrl, "URL must start with http:// or https://")

export const createUrlSchema = z.object({
  url: httpUrlValidator,
  shortCode: shortCodeValidator.optional(),
  aliases: aliasesValidator.default([]),
  tags: tagsValidator.default([]),
})

export type CreateUrlInput = z.infer<typeof createUrlSchema>

// The dashboard's forms also carry the namespace (left out: the root). The API
// addresses namespaced links by path instead.
export const createUrlFormSchema = createUrlSchema.extend({
  namespace: namespaceNameValidator.optional(),
})

// PUT /urls/:shortCode. Unlike tags, a missing `aliases` keeps the existing
// ones, so clients written before aliases existed don't delete them.
export const updateUrlSchema = createUrlSchema.extend({
  aliases: aliasesValidator
    .optional()
    .describe("Replaces the URL's aliases. Leave out to keep them unchanged."),
})

export const editUrlSchema = createUrlFormSchema.extend({
  // Hidden field: the code the row is currently stored under, used to locate
  // it. `shortCode` is the (possibly renamed) value the user submitted.
  currentShortCode: shortCodeValidator,
  shortCode: shortCodeValidator,
  // Hidden fields: the aliases the form was opened with. The action applies
  // only what the user added or removed, so aliases added elsewhere since
  // the list loaded are kept.
  initialAliases: aliasesValidator.default([]),
})

export const aliasSchema = z.object({
  aliasCode: shortCodeValidator,
})

export const tagSchema = z.object({
  tagName: tagValidator,
})

export const createApiTokenSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be at most 100 characters"),
  role: ApiTokenRole,
})

export const createServiceTokenSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be at most 100 characters"),
  namespace: namespaceNameValidator,
})

export const createNamespaceSchema = z.object({
  name: namespaceNameValidator,
  description: z.string().trim().max(500).default(""),
})

export const namespacePathParams = z.object({
  namespace: namespaceNameValidator,
})

export const namespacedUrlPathParams = namespacePathParams.extend({
  shortCode: shortCodeValidator.describe(
    "Case-insensitive: stored and returned upper-case."
  ),
})

// PUT /namespaces/:namespace/urls/:shortCode. Tags are replaced; aliases, if
// any were added from the dashboard, are kept.
export const upsertNamespacedUrlSchema = z.object({
  url: httpUrlValidator,
  tags: tagsValidator.default([]),
})

/** Bounds the request: every entry is checked and written in one transaction. */
export const MAX_SYNC_ENTRIES = 5000

export const syncNamespaceSchema = z.object({
  urls: z
    .array(
      upsertNamespacedUrlSchema.extend({
        shortCode: shortCodeValidator,
      })
    )
    // checked before the entries: a long list of invalid entries would
    // otherwise cost an issue per field before anything rejects it
    .max(MAX_SYNC_ENTRIES)
    .describe(
      `Every link the namespace should contain, at most ${MAX_SYNC_ENTRIES}. Codes are case-insensitive and must be unique.`
    ),
  prune: z
    .boolean()
    .default(false)
    .describe("Also delete every link of the namespace that is not listed."),
})
