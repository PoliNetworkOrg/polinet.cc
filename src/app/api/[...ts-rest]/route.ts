import { createNextHandler } from "@ts-rest/serverless/next"
import { authorize, authorizeNamespace } from "@/lib/api-auth"
import { canRead, canWrite } from "@/lib/auth"
import { contract } from "@/lib/contract"
import { namespaceService } from "@/lib/namespace-service"
import {
  CodeConflictError,
  NamespaceNotFoundError,
  urlService,
} from "@/lib/url-service"
import { MAX_SYNC_ENTRIES } from "@/lib/validations"

/**
 * A code that is already taken is the caller's mistake (400); anything else
 * is rethrown and answered as a 500 without exposing the database error.
 */
function conflictResponse(error: unknown) {
  if (error instanceof CodeConflictError) {
    return { status: 400 as const, body: { error: error.message } }
  }
  throw error
}

const NAMESPACE_NOT_FOUND = {
  status: 404 as const,
  body: { error: "Namespace not found" },
}

/** Like `conflictResponse`, plus a 404 for a namespace that doesn't exist. */
function namespaceErrorResponse(error: unknown) {
  if (error instanceof NamespaceNotFoundError) return NAMESPACE_NOT_FOUND
  return conflictResponse(error)
}

const handler = createNextHandler(
  contract,
  {
    getAllUrls: async ({ query, headers }) => {
      const auth = await authorize(headers, canRead)
      if (!auth.ok) return auth.response

      const result = await urlService.getAllUrls({
        page: query.page,
        limit: query.limit,
        search: query.search,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
        customOnly: query.customOnly,
        tag: query.tag,
      })
      return {
        status: 200,
        body: result,
      }
    },
    createUrl: async ({ body, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      try {
        const urlRecord = await urlService.createShortUrl(
          body.url,
          body.shortCode,
          body.tags,
          body.aliases
        )
        return {
          status: 201,
          body: urlRecord,
        }
      } catch (error) {
        return conflictResponse(error)
      }
    },
    getUrl: async ({ params, headers }) => {
      const auth = await authorize(headers, canRead)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      return {
        status: 200,
        body: urlRecord,
      }
    },
    updateUrl: async ({ params, body, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      try {
        const urlRecord = await urlService.updateUrl(
          params.shortCode,
          body.url,
          body.tags,
          { aliases: body.aliases }
        )
        if (!urlRecord) {
          return {
            status: 404,
            body: { error: "URL not found" },
          }
        }
        return {
          status: 200,
          body: urlRecord,
        }
      } catch (error) {
        return conflictResponse(error)
      }
    },
    deleteUrl: async ({ params, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const deleted = await urlService.deleteUrl(params.shortCode)
      if (!deleted) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      return {
        status: 204,
        body: undefined,
      }
    },
    addAlias: async ({ params, body, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      try {
        const added = await urlService.addAlias(urlRecord.id, body.aliasCode)
        if (!added) {
          return {
            status: 404,
            body: { error: "URL not found" },
          }
        }
        return {
          status: 201,
          body: undefined,
        }
      } catch (error) {
        return conflictResponse(error)
      }
    },
    removeAlias: async ({ params, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      const removed = await urlService.removeAlias(
        urlRecord.id,
        params.aliasCode
      )
      if (!removed) {
        return {
          status: 404,
          body: { error: "Alias not found" },
        }
      }
      return {
        status: 204,
        body: undefined,
      }
    },
    promoteAlias: async ({ params, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      const promoted = await urlService.promoteAlias(
        urlRecord.id,
        params.aliasCode
      )
      if (!promoted) {
        return {
          status: 404,
          body: { error: "Alias not found" },
        }
      }
      return {
        status: 200,
        body: promoted,
      }
    },
    getAliasStats: async ({ params, headers }) => {
      const auth = await authorize(headers, canRead)
      if (!auth.ok) return auth.response

      const stats = await urlService.getAliasStats(params.shortCode)
      if (!stats) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      return {
        status: 200,
        body: stats,
      }
    },
    getAllTags: async ({ headers }) => {
      const auth = await authorize(headers, canRead)
      if (!auth.ok) return auth.response

      const tags = await urlService.getAllTags()
      return {
        status: 200,
        body: tags,
      }
    },
    addTag: async ({ params, body, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      await urlService.addTag(urlRecord.id, body.tagName)
      return {
        status: 201,
        body: undefined,
      }
    },
    removeTag: async ({ params, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(params.shortCode)
      if (!urlRecord) {
        return {
          status: 404,
          body: { error: "URL not found" },
        }
      }
      await urlService.removeTag(
        urlRecord.id,
        decodeURIComponent(params.tagName)
      )
      return {
        status: 204,
        body: undefined,
      }
    },
    getNamespaces: async ({ headers }) => {
      const auth = await authorize(headers, canRead)
      if (!auth.ok) return auth.response

      return { status: 200, body: await namespaceService.listNamespaces() }
    },
    createNamespace: async ({ body, headers }) => {
      const auth = await authorize(headers, canWrite)
      if (!auth.ok) return auth.response

      try {
        const namespace = await namespaceService.createNamespace(
          body.name,
          body.description
        )
        return { status: 201, body: namespace }
      } catch (error) {
        return conflictResponse(error)
      }
    },
    getNamespacedUrls: async ({ params, query, headers }) => {
      const auth = await authorizeNamespace(headers, params.namespace, "read")
      if (!auth.ok) return auth.response

      if (!(await namespaceService.getNamespace(params.namespace))) {
        return NAMESPACE_NOT_FOUND
      }
      const result = await urlService.getAllUrls({
        namespace: params.namespace,
        page: query.page,
        limit: query.limit,
        search: query.search,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
        customOnly: query.customOnly,
        tag: query.tag,
      })
      return { status: 200, body: result }
    },
    getNamespacedUrl: async ({ params, headers }) => {
      const auth = await authorizeNamespace(headers, params.namespace, "read")
      if (!auth.ok) return auth.response

      const urlRecord = await urlService.getUrlByShortCode(
        params.shortCode,
        params.namespace
      )
      if (!urlRecord) {
        return { status: 404, body: { error: "URL not found" } }
      }
      return { status: 200, body: urlRecord }
    },
    upsertNamespacedUrl: async ({ params, body, headers }) => {
      const auth = await authorizeNamespace(headers, params.namespace, "write")
      if (!auth.ok) return auth.response

      try {
        const { record, status } = await urlService.upsertNamespacedUrl(
          params.namespace,
          { shortCode: params.shortCode, url: body.url, tags: body.tags }
        )
        return { status: status === "created" ? 201 : 200, body: record }
      } catch (error) {
        return namespaceErrorResponse(error)
      }
    },
    deleteNamespacedUrl: async ({ params, headers }) => {
      const auth = await authorizeNamespace(headers, params.namespace, "write")
      if (!auth.ok) return auth.response

      if (!(await namespaceService.getNamespace(params.namespace))) {
        return NAMESPACE_NOT_FOUND
      }
      await urlService.deleteUrl(params.shortCode, params.namespace)
      return { status: 204, body: undefined }
    },
    syncNamespace: async ({ params, body, headers }) => {
      const auth = await authorizeNamespace(headers, params.namespace, "write")
      if (!auth.ok) return auth.response

      if (body.urls.length > MAX_SYNC_ENTRIES) {
        return {
          status: 413,
          body: {
            error: `At most ${MAX_SYNC_ENTRIES} URLs per sync, got ${body.urls.length}`,
          },
        }
      }
      try {
        const result = await urlService.syncNamespace(
          params.namespace,
          body.urls,
          body.prune
        )
        return { status: 200, body: result }
      } catch (error) {
        return namespaceErrorResponse(error)
      }
    },
  },
  {
    handlerType: "app-router",
    basePath: "/api",
  }
)

export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
  handler as OPTIONS,
}
