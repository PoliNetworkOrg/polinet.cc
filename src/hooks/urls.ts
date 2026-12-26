import {
  NamespaceRecord,
  PaginatedUrlsResponse,
  type UrlsQueryParams,
} from "@polinetwork/polinet.cc"
import { useQuery } from "@tanstack/react-query"
import { toast } from "sonner"
import { z } from "zod"

/**
 * The REST API is authenticated via `Authorization: Bearer <token>`. The
 * dashboard calls it as the logged-in user using a token minted for their
 * session (see `admin/page.tsx`); when authentication is disabled for this
 * deployment there is no token, and the API accepts requests without one.
 */
function authHeaders(apiToken?: string): HeadersInit | undefined {
  return apiToken ? { Authorization: `Bearer ${apiToken}` } : undefined
}

/** The API prefix of a namespace's endpoints, or "" for the root's. */
function namespacePrefix(namespace: string | null): string {
  return namespace ? `/namespaces/${encodeURIComponent(namespace)}` : ""
}

export function namespaceQueryKey(
  resource: "urls" | "tags",
  namespace: string | null,
  apiToken?: string
) {
  return [resource, apiToken, namespace ?? ""] as const
}

async function fetchUrls(
  params: UrlsQueryParams,
  namespace: string | null,
  apiToken?: string
) {
  const queryParams = new URLSearchParams()

  if (params.page) queryParams.set("page", params.page.toString())
  if (params.limit) queryParams.set("limit", params.limit.toString())
  if (params.search) queryParams.set("search", params.search)
  if (params.sortBy) queryParams.set("sortBy", params.sortBy)
  if (params.sortOrder) queryParams.set("sortOrder", params.sortOrder)
  if (params.customOnly) queryParams.set("customOnly", "true")
  if (params.tag) queryParams.set("tag", params.tag)

  const path = `/api${namespacePrefix(namespace)}/urls`
  const response = await fetch(`${path}?${queryParams.toString()}`, {
    headers: authHeaders(apiToken),
  })

  if (!response.ok) {
    throw new Error("Failed to fetch URLs")
  }

  return PaginatedUrlsResponse.parse(await response.json())
}

/** The URLs of `namespace` (null: the root). */
export function useUrls(
  params: UrlsQueryParams = {},
  namespace: string | null = null,
  apiToken?: string
) {
  const keys = Object.values(params).map((value) => value ?? "")
  const query = useQuery({
    queryKey: [...namespaceQueryKey("urls", namespace, apiToken), ...keys],
    queryFn: () =>
      fetchUrls(params, namespace, apiToken).catch((error) => {
        console.error("Error fetching URLs:", error)
        throw error
      }),
    staleTime: 1000 * 60, // 1 minute
  })

  if (query.error) {
    toast.error("Failed to fetch URLs")
  }

  return {
    urls: query.data?.urls ?? [],
    pagination: query.data?.pagination,
    loading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
  }
}

async function fetchAllTags(
  namespace: string | null,
  apiToken?: string
): Promise<string[]> {
  const path = namespace
    ? `/api${namespacePrefix(namespace)}/tags`
    : "/api/tags/root"
  const response = await fetch(path, {
    headers: authHeaders(apiToken),
  })
  if (!response.ok) {
    throw new Error("Failed to fetch tags")
  }
  return response.json()
}

/** The tags in use in `namespace` (null: the root). */
export function useAllTags(namespace: string | null, apiToken?: string) {
  const query = useQuery({
    queryKey: namespaceQueryKey("tags", namespace, apiToken),
    queryFn: () => fetchAllTags(namespace, apiToken),
    staleTime: 1000 * 60,
  })

  return {
    tags: query.data ?? [],
    refetch: query.refetch,
  }
}

async function fetchNamespaces(apiToken?: string): Promise<NamespaceRecord[]> {
  const response = await fetch("/api/namespaces", {
    headers: authHeaders(apiToken),
  })
  if (!response.ok) {
    throw new Error("Failed to fetch namespaces")
  }
  return z.array(NamespaceRecord).parse(await response.json())
}

export function useNamespaces(apiToken?: string) {
  const query = useQuery({
    queryKey: ["namespaces", apiToken],
    queryFn: () => fetchNamespaces(apiToken),
    staleTime: 1000 * 60,
  })

  return {
    namespaces: query.data,
    error: query.error,
    isFetching: query.isFetching,
    refetch: query.refetch,
  }
}
