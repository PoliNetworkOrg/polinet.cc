import { initContract } from "@ts-rest/core"
import { z } from "zod"
import {
  AliasStatsResult,
  GetDailyClicksQueryParams,
  GetUrlsQueryParams,
  NamespaceDailyClicks,
  NamespaceRecord,
  PaginatedUrlsResponse,
  SyncResult,
  URLRecord,
} from "./schemas.ts"
import {
  aliasSchema,
  createNamespaceSchema,
  createUrlSchema,
  MAX_SYNC_ENTRIES,
  namespacedUrlPathParams,
  namespacePathParams,
  syncNamespaceSchema,
  tagSchema,
  updateUrlSchema,
  upsertNamespacedUrlSchema,
} from "./validations.ts"

const c = initContract()

const APIError = z.object({
  error: z.string(),
})

// how ts-rest answers a request that doesn't match the contract
const RequestValidationError = z.object({
  message: z.string(),
  queryParameterErrors: z
    .object({ issues: z.array(z.object({ message: z.string() })) })
    .nullable(),
})

// Every endpoint requires an API token sent as `Authorization: Bearer
// <token>`, unless authentication is disabled altogether for this deployment:
// a personal one (created from the /admin dashboard's account menu), or a
// service token, which only works on the endpoints of its namespace.
const AuthHeaders = z.object({
  authorization: z
    .string()
    .optional()
    .describe(
      "`Bearer <token>`: a personal API token created from the /admin dashboard's account menu, or a service token (`pns_…`), which only works on the endpoints of its namespace."
    ),
})

const READ_DESCRIPTION = "Requires a viewer or admin API token."
const WRITE_DESCRIPTION = "Requires an admin API token."
const NAMESPACE_READ_DESCRIPTION =
  "Requires a viewer or admin API token, or a service token of this namespace."
const NAMESPACE_WRITE_DESCRIPTION =
  "Requires a service token of this namespace, or an admin API token when no service token manages the namespace."

// Responses without a body are `c.noBody()`, never `z.void()`: that would be
// served as JSON with an empty body, which ts-rest's client fails to parse.
export const contract = c.router(
  {
    getAllUrls: {
      method: "GET",
      path: "/urls",
      query: GetUrlsQueryParams,
      responses: {
        200: PaginatedUrlsResponse,
      },
      summary: "Get all URLs with pagination and filters",
      description: READ_DESCRIPTION,
    },
    getUrl: {
      method: "GET",
      path: "/urls/:shortCode",
      responses: {
        200: URLRecord,
        404: APIError,
      },
      summary: "Get URL by short code",
      description: READ_DESCRIPTION,
    },
    createUrl: {
      method: "POST",
      path: "/urls",
      body: createUrlSchema,
      responses: {
        201: URLRecord,
        400: APIError,
        403: APIError,
      },
      summary: "Create a new short URL",
      description: WRITE_DESCRIPTION,
    },
    updateUrl: {
      method: "PUT",
      path: "/urls/:shortCode",
      body: updateUrlSchema,
      responses: {
        200: URLRecord,
        400: APIError,
        403: APIError,
        404: APIError,
      },
      summary: "Update a short URL",
      description: WRITE_DESCRIPTION,
    },
    deleteUrl: {
      method: "DELETE",
      path: "/urls/:shortCode",
      responses: {
        204: c.noBody(),
        403: APIError,
        404: APIError,
      },
      summary: "Delete a short URL",
      description: WRITE_DESCRIPTION,
    },
    addAlias: {
      method: "POST",
      path: "/urls/:shortCode/aliases",
      body: aliasSchema,
      responses: {
        201: c.noBody(),
        400: APIError,
        403: APIError,
        404: APIError,
      },
      summary: "Add an alias to a short URL",
      description: WRITE_DESCRIPTION,
    },
    removeAlias: {
      method: "DELETE",
      path: "/urls/:shortCode/aliases/:aliasCode",
      responses: {
        204: c.noBody(),
        403: APIError,
        404: APIError,
      },
      summary: "Remove an alias from a short URL",
      description: WRITE_DESCRIPTION,
    },
    promoteAlias: {
      method: "POST",
      path: "/urls/:shortCode/aliases/:aliasCode/promote",
      body: c.noBody(),
      responses: {
        200: URLRecord,
        403: APIError,
        404: APIError,
      },
      summary: "Promote an alias to be the primary short code",
      description: WRITE_DESCRIPTION,
    },
    getAliasStats: {
      method: "GET",
      path: "/urls/:shortCode/alias-stats",
      responses: {
        200: AliasStatsResult,
        404: APIError,
      },
      summary: "Get per-route click stats for a URL's primary code and aliases",
      description: READ_DESCRIPTION,
    },
    getAllTags: {
      method: "GET",
      path: "/tags",
      responses: {
        200: z.array(z.string()),
      },
      summary: "Get all distinct tags in use",
      description: `${READ_DESCRIPTION} Includes root and namespaced URLs.`,
    },
    getRootTags: {
      method: "GET",
      path: "/tags/root",
      responses: {
        200: z.array(z.string()),
        403: APIError,
      },
      summary: "Get all distinct tags in use by root URLs",
      description: READ_DESCRIPTION,
    },
    addTag: {
      method: "POST",
      path: "/urls/:shortCode/tags",
      body: tagSchema,
      responses: {
        201: c.noBody(),
        403: APIError,
        404: APIError,
      },
      summary: "Add a tag to a URL",
      description: WRITE_DESCRIPTION,
    },
    removeTag: {
      method: "DELETE",
      path: "/urls/:shortCode/tags/:tagName",
      responses: {
        204: c.noBody(),
        403: APIError,
        404: APIError,
      },
      summary: "Remove a tag from a URL",
      description: WRITE_DESCRIPTION,
    },
    getNamespaces: {
      method: "GET",
      path: "/namespaces",
      responses: {
        200: z.array(NamespaceRecord),
        403: APIError,
      },
      summary: "List namespaces",
      description: READ_DESCRIPTION,
    },
    createNamespace: {
      method: "POST",
      path: "/namespaces",
      body: createNamespaceSchema,
      responses: {
        201: NamespaceRecord,
        400: APIError,
        403: APIError,
      },
      summary: "Create a namespace",
      description: `${WRITE_DESCRIPTION} Names must not be reserved by the app or match a root short code.`,
    },
    getNamespacedUrls: {
      method: "GET",
      path: "/namespaces/:namespace/urls",
      pathParams: namespacePathParams,
      query: GetUrlsQueryParams,
      responses: {
        200: PaginatedUrlsResponse,
        403: APIError,
        404: APIError,
      },
      summary: "Get the URLs of a namespace with pagination and filters",
      description: NAMESPACE_READ_DESCRIPTION,
    },
    getNamespacedDailyClicks: {
      method: "GET",
      path: "/namespaces/:namespace/clicks",
      pathParams: namespacePathParams,
      query: GetDailyClicksQueryParams,
      responses: {
        200: NamespaceDailyClicks,
        400: RequestValidationError.describe(
          "Invalid, reversed or too long range"
        ),
        403: APIError,
        404: APIError,
      },
      summary: "Get the clicks per day of the URLs of a namespace",
      description: `${NAMESPACE_READ_DESCRIPTION} One entry per URL and day with clicks, aliases included, oldest day first; days without clicks are left out, and so are the days before counting began. Days follow the server's TIME_ZONE, and today's count still grows. Anonymous totals: nothing about who clicked is stored.`,
    },
    getNamespacedTags: {
      method: "GET",
      path: "/namespaces/:namespace/tags",
      pathParams: namespacePathParams,
      responses: {
        200: z.array(z.string()),
        403: APIError,
        404: APIError,
      },
      summary: "Get all distinct tags in use in a namespace",
      description: NAMESPACE_READ_DESCRIPTION,
    },
    getNamespacedUrl: {
      method: "GET",
      path: "/namespaces/:namespace/urls/:shortCode",
      pathParams: namespacedUrlPathParams,
      responses: {
        200: URLRecord,
        403: APIError,
        404: APIError,
      },
      summary: "Get a URL of a namespace by short code",
      description: NAMESPACE_READ_DESCRIPTION,
    },
    upsertNamespacedUrl: {
      method: "PUT",
      path: "/namespaces/:namespace/urls/:shortCode",
      pathParams: namespacedUrlPathParams,
      body: upsertNamespacedUrlSchema,
      responses: {
        200: URLRecord.describe("Updated, or already as requested"),
        201: URLRecord.describe("Created"),
        400: APIError,
        403: APIError,
        404: APIError,
      },
      summary: "Create or update a URL of a namespace",
      description: `${NAMESPACE_WRITE_DESCRIPTION} Idempotent: tags are replaced, while the click count, creation time and aliases are kept.`,
    },
    deleteNamespacedUrl: {
      method: "DELETE",
      path: "/namespaces/:namespace/urls/:shortCode",
      pathParams: namespacedUrlPathParams,
      body: c.noBody(),
      responses: {
        204: c.noBody(),
        403: APIError,
        404: APIError,
      },
      summary: "Delete a URL of a namespace",
      description: `${NAMESPACE_WRITE_DESCRIPTION} Idempotent: answers 204 whether or not the URL existed, 404 only for an unknown namespace.`,
    },
    syncNamespace: {
      method: "POST",
      path: "/namespaces/:namespace/sync",
      pathParams: namespacePathParams,
      body: syncNamespaceSchema,
      responses: {
        200: SyncResult,
        400: APIError,
        403: APIError,
        404: APIError,
        413: APIError,
      },
      summary: "Bring a namespace in line with a list of URLs",
      description: `${NAMESPACE_WRITE_DESCRIPTION} Upserts every entry in one transaction and, with \`prune\`, deletes every other URL of the namespace. All or nothing. At most ${MAX_SYNC_ENTRIES} entries (400 beyond), and 413 for a body over 8 MiB.`,
    },
  },
  {
    baseHeaders: AuthHeaders,
    commonResponses: { 401: APIError },
  }
)
