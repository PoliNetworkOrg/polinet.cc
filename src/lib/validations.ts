import {
  aliasesValidator,
  createUrlSchema,
  namespaceNameValidator,
  shortCodeValidator,
} from "@polinetwork/polinet.cc"
import { z } from "zod"
import { ApiTokenRole } from "./schemas"

// The dashboard's forms also carry the namespace (left out: the root). The API
// addresses namespaced links by path instead.
export const createUrlFormSchema = createUrlSchema.extend({
  namespace: namespaceNameValidator.optional(),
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
