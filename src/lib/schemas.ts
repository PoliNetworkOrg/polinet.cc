import { z } from "zod"

export const URLRecord = z.object({
  id: z.coerce.number(),
  is_custom: z.boolean(),
  tags: z.array(z.string()).optional().default([]),
  original_url: z.url(),
  short_code: z.string().max(25),
  /** null for root links, served at `/<short_code>` */
  namespace: z
    .string()
    .nullable()
    .optional()
    .default(null)
    .describe(
      "The namespace the link lives in, served at `/<namespace>/<short_code>`; null at the root."
    ),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
  click_count: z.number().int().nonnegative(),
  last_clicked_at: z.coerce.date().nullable().optional().default(null),
  aliases: z.array(z.string()).optional().default([]),
})
export const URLRecords = z.array(URLRecord)

export type UrlRecord = z.infer<typeof URLRecord>
export type UrlRecords = z.infer<typeof URLRecords>

export const NamespaceRecord = z.object({
  name: z.string(),
  description: z.string(),
  created_at: z.coerce.date(),
  managed: z
    .boolean()
    .describe(
      "A service token exists for this namespace: its links are written by a machine and read-only for people."
    ),
})
export type NamespaceRecord = z.infer<typeof NamespaceRecord>

export const AliasRecord = z.object({
  id: z.coerce.number(),
  url_id: z.coerce.number(),
  alias_code: z.string().max(25),
  click_count: z.number().int().nonnegative(),
  last_clicked_at: z.coerce.date().nullable(),
  created_at: z.coerce.date(),
})
export type AliasRecord = z.infer<typeof AliasRecord>

export const AliasStatsResult = z.object({
  urlClickCount: z.number().int().nonnegative(),
  urlLastClickedAt: z.coerce.date().nullable(),
  /** clicks on aliases that have since been removed */
  removedAliasClickCount: z.number().int().nonnegative(),
  aliases: z.array(AliasRecord),
})
export type AliasStatsResult = z.infer<typeof AliasStatsResult>

export const PaginatedUrlsResponse = z.object({
  urls: z.array(URLRecord),
  pagination: z.object({
    page: z.number().int().positive(),
    limit: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
})

export const GetUrlsQueryParams = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(10),
  search: z.string().optional(),
  sortBy: z
    .enum(["created_at", "updated_at", "click_count", "short_code"])
    .optional()
    .default("created_at"),
  sortOrder: z.enum(["asc", "desc"]).optional().default("desc"),
  customOnly: z.coerce.boolean().optional().default(false),
  // filter by a single tag name (URL appears if it owns that tag)
  tag: z.string().optional(),
})

export type PaginatedUrlsResponse = z.infer<typeof PaginatedUrlsResponse>
export type GetUrlsQueryParams = z.infer<typeof GetUrlsQueryParams>
export type UrlsQueryParams = Partial<GetUrlsQueryParams>

// mirrors the `Role` type in "@/lib/auth", duplicated here (rather than
// imported) so this client-safe file never pulls in that server-only module
export const ApiTokenRole = z.enum(["admin", "viewer"])

export const ApiTokenSummary = z.object({
  id: z.coerce.number(),
  name: z.string(),
  role: ApiTokenRole,
  tokenPrefix: z.string(),
  createdAt: z.coerce.date(),
  lastUsedAt: z.coerce.date().nullable(),
})
export type ApiTokenSummary = z.infer<typeof ApiTokenSummary>

/** A freshly created token: the raw secret is only ever available once. */
export const CreatedApiToken = ApiTokenSummary.extend({
  token: z.string(),
})
export type CreatedApiToken = z.infer<typeof CreatedApiToken>

/** A service token as admins see it: never the secret, nor the creator's id. */
export const ServiceTokenSummary = z.object({
  id: z.coerce.number(),
  name: z.string(),
  namespace: z.string(),
  tokenPrefix: z.string(),
  createdAt: z.coerce.date(),
  lastUsedAt: z.coerce.date().nullable(),
  createdBy: z.object({ name: z.string(), email: z.string() }),
})
export type ServiceTokenSummary = z.infer<typeof ServiceTokenSummary>

export const CreatedServiceToken = ServiceTokenSummary.extend({
  token: z.string(),
})
export type CreatedServiceToken = z.infer<typeof CreatedServiceToken>

export const SyncResult = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
})
export type SyncResult = z.infer<typeof SyncResult>
