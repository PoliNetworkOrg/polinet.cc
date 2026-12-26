"use client"

import { SiGithub as Github } from "@icons-pack/react-simple-icons"
import type { UrlRecord, UrlsQueryParams } from "@polinetwork/polinet.cc"
import { useQueryClient } from "@tanstack/react-query"
import {
  FileCodeCorner,
  FolderTree,
  Lock,
  Plus,
  Search,
  Star,
  Tag,
  X,
} from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useState } from "react"
import { toast } from "sonner"
import { useDebounce } from "use-debounce"
import logo from "@/assets/logo.png"
import { AccountButton } from "@/components/account-button"
import { useDomain } from "@/components/domain-provider"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  namespaceQueryKey,
  useAllTags,
  useNamespaces,
  useUrls,
} from "@/hooks/urls"
import { deleteUrl } from "@/lib/actions"
import type { Role } from "@/lib/auth"
import { copyToClipboard, getTagColor, makeShortUrl } from "@/lib/utils"
import { AliasStatsDialog } from "./alias-stats-dialog"
import { CreateUrlDialog } from "./create-url-dialog"
import { type EditDialogState, EditUrlDialog } from "./edit-url-dialog"
import { NamespacesDialog } from "./namespaces-dialog"
import { PaginationControls } from "./pagination"
import { QrCodeDialog } from "./qr-code-dialog"
import { Toggle } from "./ui/toggle"
import { MobileRow, UrlRecordRow } from "./url-record-row"

const ALL_TAGS_VALUE = "__all__"
const TAG_VALUE_PREFIX = "tag:"
const ROOT_VALUE = "__root__"
/** The query parameter holding the namespace on display. */
const NAMESPACE_PARAM = "ns"

export function Dashboard({
  user,
  userRole,
  authEnabled,
  apiToken,
}: {
  user?: { name: string; email: string }
  userRole: Role
  /** without login no namespace is managed, as in the API */
  authEnabled: boolean
  /**
   * Bearer token scoped to the current session, used to call the REST API
   * on the user's behalf. Absent when authentication is disabled altogether.
   */
  apiToken?: string
}) {
  // viewers get a read-only dashboard: creating, editing and deleting are
  // reserved to admins (and enforced server side by the actions themselves)
  const canModify = userRole === "admin"

  const domain = useDomain()
  const queryClient = useQueryClient()
  const searchParams = useSearchParams()
  const {
    namespaces,
    error: namespacesError,
    isFetching: namespacesFetching,
    refetch: refetchNamespaces,
  } = useNamespaces(apiToken)
  const requested = searchParams.get(NAMESPACE_PARAM)
  const current = namespaces?.find((ns) => ns.name === requested) ?? null
  // a namespace in the URL is trusted until the list says it doesn't exist
  const namespace =
    namespaces === undefined ? requested : (current?.name ?? null)
  // a service writes the links of a managed namespace: people only read them.
  // Until the list says whether it is managed, nothing is offered for editing.
  const managed = authEnabled && current?.managed === true
  const readOnly =
    managed || (authEnabled && namespaces === undefined && namespace !== null)
  const canEdit = canModify && !readOnly

  const [searchInput, setSearchInput] = useState("")
  const [debouncedSearch] = useDebounce(searchInput, 300)
  const [qp, setQueryParams] = useState<UrlsQueryParams>({
    page: 1,
    limit: 10,
    sortBy: "created_at",
    sortOrder: "desc",
  })
  // Merge debounced search with query params
  const queryParams: UrlsQueryParams = {
    ...qp,
    search: debouncedSearch || undefined,
  }

  const { urls, pagination, loading, refetch } = useUrls(
    queryParams,
    namespace,
    apiToken
  )
  const { tags: allTags, refetch: refetchTags } = useAllTags(
    namespace,
    apiToken
  )

  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [namespacesDialogOpen, setNamespacesDialogOpen] = useState(false)
  const [editDialog, setEditDialog] = useState<EditDialogState>({ open: false })
  const [qrDialog, setQrDialog] = useState<{
    open: boolean
    url?: UrlRecord
  }>({ open: false })
  const [aliasDialog, setAliasDialog] = useState<{
    open: boolean
    url?: UrlRecord
  }>({ open: false })

  const handleNamespaceChange = (value: string) => {
    // the history API keeps useSearchParams in sync without a server render,
    // which would mint a new session token
    const params = new URLSearchParams(window.location.search)
    if (value === ROOT_VALUE) params.delete(NAMESPACE_PARAM)
    else params.set(NAMESPACE_PARAM, value)
    const query = params.toString()
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname
    )
    // tags differ between namespaces; the search applies to the new one
    setQueryParams((prev) => ({ ...prev, tag: undefined, page: 1 }))
  }

  const handleCustomOnlyToggle = () => {
    setQueryParams((prev) => ({
      ...prev,
      customOnly: !prev.customOnly,
      page: 1,
    }))
  }

  const handleTagFilter = (value: string) => {
    setQueryParams((prev) => ({
      ...prev,
      tag: value.startsWith(TAG_VALUE_PREFIX)
        ? value.slice(TAG_VALUE_PREFIX.length)
        : undefined,
      page: 1,
    }))
  }

  const handleSortChange = (value: string) => {
    const [sortBy, sortOrder] = value.split("-") as [
      UrlsQueryParams["sortBy"],
      UrlsQueryParams["sortOrder"],
    ]
    setQueryParams((prev) => ({
      ...prev,
      sortBy,
      sortOrder,
    }))
  }

  const handlePageChange = (page: number) => {
    setQueryParams((prev) => ({ ...prev, page }))
  }
  const handleLimitChange = (limit: number) => {
    setQueryParams((prev) => ({ ...prev, limit, page: 1 }))
  }

  const invalidateNamespaceLinks = (namespace: string | null) => {
    void queryClient.invalidateQueries({
      queryKey: namespaceQueryKey("urls", namespace, apiToken),
    })
    void queryClient.invalidateQueries({
      queryKey: namespaceQueryKey("tags", namespace, apiToken),
    })
  }

  const handleDelete = async (url: UrlRecord) => {
    if (!confirm("Are you sure you want to delete this URL?")) return

    try {
      const { error } = await deleteUrl(url.short_code, url.namespace)
      if (error) {
        toast.error(error)
        return
      }
      toast.success("URL deleted successfully")
      invalidateNamespaceLinks(url.namespace)
    } catch (error) {
      console.error("Error deleting URL:", error)
      toast.error("Failed to delete URL")
    }
  }

  const currentSort = `${qp.sortBy}-${qp.sortOrder}`
  const activeTag = qp.tag

  return (
    <div className="container mx-auto p-6 space-y-6">
      <div className="flex justify-between gap-4 items-center max-md:flex-col">
        <div className="flex items-center gap-4">
          <Image src={logo} alt="PoliNetwork Logo" className="h-16 w-16" />
          <div className="gap-2">
            <h1 className="text-3xl font-bold">{domain}</h1>
            <p className="text-muted-foreground max-md:text-sm">
              PoliNetwork's URL shortener dashboard
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-4 max-md:gap-2 flex-wrap">
          <a
            href="https://github.com/PoliNetworkOrg/polinet.cc"
            className="underline flex items-center gap-1"
            title="https://github.com/PoliNetworkOrg/polinet.cc"
            aria-label="tmsu.cc github repository by Tommaso Morganti"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Button size="icon-lg" variant="outline">
              <Github />
            </Button>
          </a>
          <Link href="/api" target="_blank" rel="noopener noreferral">
            <Button variant="outline" size="icon-lg" className="md:hidden">
              <FileCodeCorner />
            </Button>
            <Button size="lg" variant="outline" className="max-md:hidden">
              <FileCodeCorner />
              <span>API Docs</span>
            </Button>
          </Link>
          {canModify && (
            <>
              <Button
                variant="outline"
                size="icon-lg"
                className="md:hidden"
                aria-label="Namespaces"
                onClick={() => setNamespacesDialogOpen(true)}
              >
                <FolderTree />
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="max-md:hidden"
                onClick={() => setNamespacesDialogOpen(true)}
              >
                <FolderTree />
                <span>Namespaces</span>
              </Button>
            </>
          )}
          {canModify && (
            <Button size="lg" onClick={() => setCreateDialogOpen(true)}>
              <Plus />
              <span>Create Short URL</span>
            </Button>
          )}
          {user && <AccountButton user={user} userRole={userRole} />}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {namespace ? (
              <span className="font-mono">/{namespace}</span>
            ) : (
              "Your URLs"
            )}
          </CardTitle>
          <CardDescription>
            {namespace
              ? current?.description || `The links served at /${namespace}/…`
              : "All your shortened URLs and their statistics"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {namespacesError && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/50 p-3 text-sm">
              <p role="alert">Could not load namespaces.</p>
              <Button
                variant="outline"
                size="sm"
                disabled={namespacesFetching}
                onClick={() => void refetchNamespaces()}
              >
                Retry
              </Button>
            </div>
          )}
          {managed && (
            <div className="flex items-start gap-2 rounded-md border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
              <Lock className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                A service manages the links of /{namespace} through the API, so
                they are read-only here: changes would be overwritten by its
                next sync. You can still copy them and get their QR codes.
              </p>
            </div>
          )}
          {/* Filters */}
          <div className="flex gap-4 items-center max-md:flex-col">
            <div className="relative flex-1 max-md:w-full max-md:order-2">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search URLs or short codes..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="flex gap-4 items-center justify-between max-md:w-full max-md:order-3 flex-wrap">
              {namespaces && namespaces.length > 0 && (
                <Select
                  value={namespace ?? ROOT_VALUE}
                  onValueChange={handleNamespaceChange}
                >
                  <SelectTrigger
                    className="w-[150px] flex-100"
                    aria-label="Namespace"
                  >
                    <FolderTree className="h-4 w-4 text-muted-foreground" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ROOT_VALUE}>Root links</SelectItem>
                    {namespaces.map((ns) => (
                      <SelectItem key={ns.name} value={ns.name}>
                        <span className="flex items-center gap-2 font-mono">
                          /{ns.name}
                          {authEnabled && ns.managed && (
                            <Lock className="h-3 w-3 text-muted-foreground" />
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Select value={currentSort} onValueChange={handleSortChange}>
                <SelectTrigger className="w-[170px] flex-100">
                  <SelectValue placeholder="Sort by" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="created_at-desc">Newest First</SelectItem>
                  <SelectItem value="created_at-asc">Oldest First</SelectItem>
                  <SelectItem value="updated_at-desc">
                    Recently Updated
                  </SelectItem>
                  <SelectItem value="click_count-desc">Most Clicks</SelectItem>
                  <SelectItem value="click_count-asc">Least Clicks</SelectItem>
                  <SelectItem value="short_code-asc">Short Code A-Z</SelectItem>
                  <SelectItem value="short_code-desc">
                    Short Code Z-A
                  </SelectItem>
                </SelectContent>
              </Select>

              {(allTags.length > 0 || activeTag !== undefined) && (
                <div className="flex items-center gap-1">
                  {allTags.length > 0 && (
                    <>
                      <Tag className="h-4 w-4 text-muted-foreground" />
                      <Select
                        value={
                          activeTag === undefined
                            ? ALL_TAGS_VALUE
                            : `${TAG_VALUE_PREFIX}${activeTag}`
                        }
                        onValueChange={handleTagFilter}
                      >
                        <SelectTrigger className="w-[160px]">
                          <SelectValue placeholder="All tags" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL_TAGS_VALUE}>
                            All tags
                          </SelectItem>
                          {allTags.map((tag) => {
                            const color = getTagColor(tag)
                            return (
                              <SelectItem
                                key={tag}
                                value={`${TAG_VALUE_PREFIX}${tag}`}
                              >
                                <span className="flex items-center gap-2">
                                  <span
                                    className="inline-block w-2 h-2 rounded-full"
                                    style={{ backgroundColor: color.text }}
                                  />
                                  {tag}
                                </span>
                              </SelectItem>
                            )
                          })}
                        </SelectContent>
                      </Select>
                    </>
                  )}
                  {activeTag !== undefined && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => handleTagFilter(ALL_TAGS_VALUE)}
                      title="Clear tag filter"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              )}

              <Toggle
                pressed={queryParams.customOnly}
                onPressedChange={handleCustomOnlyToggle}
                variant="outline"
                className="data-[state=on]:*:[svg]:fill-yellow-300 data-[state=on]:*:[svg]:stroke-yellow-300 flex-[1_0_auto]"
              >
                <Star className="h-4 w-4" />
                Show Custom Only
              </Toggle>
            </div>
          </div>

          {/* Table */}
          {loading ? (
            <div className="text-center py-6">Loading...</div>
          ) : urls.length === 0 ? (
            <div className="text-center py-6 text-muted-foreground">
              {searchInput
                ? "No URLs found matching your search."
                : canEdit
                  ? "No URLs found. Create your first short URL to get started."
                  : "No URLs found."}
            </div>
          ) : (
            <>
              <div className="lg:hidden flex flex-col gap-4">
                {urls.map((url: UrlRecord) => (
                  <MobileRow
                    key={url.id}
                    url={url}
                    onCopy={(url) => copyToClipboard(makeShortUrl(domain, url))}
                    onQrCode={(url) => setQrDialog({ open: true, url })}
                    onAliasStats={(url) => setAliasDialog({ open: true, url })}
                    onDelete={canEdit ? handleDelete : undefined}
                    onEdit={
                      canEdit
                        ? (url) => setEditDialog({ open: true, url })
                        : undefined
                    }
                  />
                ))}
              </div>
              <Table className="max-lg:hidden">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-4">
                      <Star className="h-4 w-4" />
                    </TableHead>
                    <TableHead>Short URL</TableHead>
                    <TableHead>Original URL</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="w-0 text-center">Clicks</TableHead>
                    <TableHead className="w-0 text-center">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {urls.map((url: UrlRecord) => (
                    <UrlRecordRow
                      key={url.id}
                      url={url}
                      onCopy={(url) =>
                        copyToClipboard(makeShortUrl(domain, url))
                      }
                      onQrCode={(url) => setQrDialog({ open: true, url })}
                      onAliasStats={(url) =>
                        setAliasDialog({ open: true, url })
                      }
                      onDelete={canEdit ? handleDelete : undefined}
                      onEdit={
                        canEdit
                          ? (url) => setEditDialog({ open: true, url })
                          : undefined
                      }
                    />
                  ))}
                </TableBody>
              </Table>

              {/* Pagination */}
              {pagination && (
                <PaginationControls
                  {...pagination}
                  onPageChange={handlePageChange}
                  onLimitChange={handleLimitChange}
                />
              )}
            </>
          )}
        </CardContent>
      </Card>
      <div className="flex text-center items-center justify-center gap-1">
        <p className="text-muted-foreground text-sm">
          Made with 💙 by{" "}
          <a
            href="https://polinetwork.org"
            target="_blank"
            rel="noreferrer noopener"
            className="underline underline-offset-2"
          >
            PoliNetwork
          </a>
        </p>
      </div>

      {canModify && (
        <>
          <CreateUrlDialog
            open={createDialogOpen}
            onOpenChange={setCreateDialogOpen}
            // root, and the namespaces people may write into
            namespaces={(namespaces ?? []).filter(
              (ns) => !(authEnabled && ns.managed)
            )}
            defaultNamespace={canEdit ? namespace : null}
            onSuccess={(createdNamespace) => {
              invalidateNamespaceLinks(createdNamespace)
              setCreateDialogOpen(false)
            }}
          />

          <NamespacesDialog
            open={namespacesDialogOpen}
            onOpenChange={setNamespacesDialogOpen}
            namespaces={namespaces ?? []}
            authEnabled={authEnabled}
            onChanged={() => refetchNamespaces()}
          />

          <EditUrlDialog
            {...editDialog}
            onClose={() => setEditDialog({ open: false })}
            onSuccess={() => {
              refetch()
              refetchTags()
              setEditDialog({ open: false })
            }}
          />
        </>
      )}

      <QrCodeDialog
        open={qrDialog.open}
        url={qrDialog.url}
        onOpenChange={(open) => setQrDialog((prev) => ({ ...prev, open }))}
      />

      <AliasStatsDialog
        open={aliasDialog.open}
        url={aliasDialog.url}
        canModify={canEdit}
        onClose={() => setAliasDialog({ open: false })}
        onChanged={refetch}
      />
    </div>
  )
}
