import { z } from "zod"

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
