"use client"

import {
  getFormProps,
  getInputProps,
  type SubmissionResult,
  useForm,
} from "@conform-to/react"
import { getZodConstraint, parseWithZod } from "@conform-to/zod/v4"
import {
  createNamespaceSchema,
  type NamespaceRecord,
} from "@polinetwork/polinet.cc"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, FolderTree, Globe, KeyRound, Lock, Trash2 } from "lucide-react"
import { useActionState, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { createNamespace } from "@/lib/actions"
import type { CreatedServiceToken, ServiceTokenSummary } from "@/lib/schemas"
import {
  createServiceToken,
  listServiceTokens,
  revokeServiceToken,
} from "@/lib/token-actions"
import { copyToClipboard } from "@/lib/utils"
import { createServiceTokenSchema } from "@/lib/validations"

interface NamespacesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  namespaces: NamespaceRecord[]
  /** service tokens need a signed-in creator, so they need login */
  authEnabled: boolean
  /** a namespace was created, or became managed or unmanaged */
  onChanged: () => void
}

function formatDate(date: Date | null) {
  return date ? date.toLocaleString() : "Never"
}

function CreateNamespaceForm({
  onCreated,
}: {
  onCreated: (namespace: NamespaceRecord) => void
}) {
  const [{ error, lastResult, created }, action, pending] = useActionState(
    createNamespace,
    { error: null, lastResult: null, created: null }
  )
  const [form, fields] = useForm({
    lastResult,
    constraint: getZodConstraint(createNamespaceSchema),
    onValidate: ({ formData }) =>
      parseWithZod(formData, { schema: createNamespaceSchema }),
    shouldValidate: "onBlur",
    shouldRevalidate: "onInput",
  })
  const formRef = useRef<HTMLFormElement>(null)

  const onCreatedRef = useRef(onCreated)
  useEffect(() => {
    onCreatedRef.current = onCreated
  })

  useEffect(() => {
    if (created) {
      toast.success(`Namespace /${created.name} created`)
      formRef.current?.reset()
      onCreatedRef.current(created)
    } else if (lastResult && error) {
      toast.error(`Error creating namespace: ${error}`)
    }
  }, [created, lastResult, error])

  return (
    <form
      {...getFormProps(form, {})}
      ref={formRef}
      action={action}
      className="space-y-2"
    >
      <p className="text-sm font-medium">New namespace</p>
      <div className="flex gap-2 items-start max-sm:flex-col">
        <div className="space-y-1 sm:w-32 max-sm:w-full">
          <Label htmlFor={fields.name.id} className="sr-only">
            Name
          </Label>
          <Input
            {...getInputProps(fields.name, { type: "text" })}
            placeholder="name"
            maxLength={8}
            autoCapitalize="none"
          />
        </div>
        <div className="flex-1 space-y-1 max-sm:w-full">
          <Label htmlFor={fields.description.id} className="sr-only">
            Description
          </Label>
          <Input
            {...getInputProps(fields.description, { type: "text" })}
            placeholder="Description (optional)"
          />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating..." : "Create"}
        </Button>
      </div>
      {fields.name.errors && (
        <p className="text-xs text-red-600">{fields.name.errors}</p>
      )}
      <p className="text-xs text-muted-foreground">
        1 to 8 lower-case letters or digits. Its links are served at
        /&lt;name&gt;/&lt;code&gt;, with case-insensitive codes.
      </p>
      <div className="flex gap-2 items-start">
        <input
          {...getInputProps(fields.public, { type: "checkbox" })}
          aria-describedby={`${fields.public.id}-hint`}
          className="mt-0.5 size-4 shrink-0 accent-primary dark:scheme-dark"
        />
        <div className="space-y-1">
          <Label htmlFor={fields.public.id}>Public</Label>
          <p
            id={`${fields.public.id}-hint`}
            className="text-xs text-muted-foreground"
          >
            Crawlers and link previews can open its links, so choose it only
            when their destinations are public anyway.
          </p>
        </div>
      </div>
    </form>
  )
}

function ServiceTokens({
  action,
  lastResult,
  namespaces,
  onChanged,
  onTokenDismissed,
  pending,
  revealedToken,
}: {
  action: (formData: FormData) => void
  lastResult: SubmissionResult<string[]> | null
  namespaces: NamespaceRecord[]
  onChanged: () => void
  onTokenDismissed: (id: number) => void
  pending: boolean
  revealedToken: CreatedServiceToken | null
}) {
  const queryClient = useQueryClient()
  const { data: tokens, isLoading } = useQuery({
    queryKey: ["service-tokens"],
    queryFn: () => listServiceTokens(),
  })

  const [picked, setNamespace] = useState<string | null>(null)
  // the first namespace until one is picked, also when the list changes
  const namespace = namespaces.some((ns) => ns.name === picked)
    ? (picked as string)
    : (namespaces[0]?.name ?? "")
  const [form, fields] = useForm({
    lastResult,
    constraint: getZodConstraint(createServiceTokenSchema),
    onValidate: ({ formData }) =>
      parseWithZod(formData, { schema: createServiceTokenSchema }),
    shouldValidate: "onBlur",
    shouldRevalidate: "onInput",
  })
  const formRef = useRef<HTMLFormElement>(null)

  const [revokingId, setRevokingId] = useState<number | null>(null)
  const handleRevoke = async (token: ServiceTokenSummary) => {
    if (
      !confirm(
        `Revoke the service token "${token.name}" of /${token.namespace}? The service using it stops working, and once a namespace has no service token admins can edit its links.`
      )
    )
      return
    setRevokingId(token.id)
    try {
      const { error } = await revokeServiceToken(token.id)
      if (error) {
        toast.error(error)
      } else {
        toast.success("Service token revoked")
        queryClient.invalidateQueries({ queryKey: ["service-tokens"] })
        onChanged()
      }
    } catch (error) {
      toast.error("Failed to revoke service token")
      console.error("Error revoking service token:", error)
    } finally {
      setRevokingId(null)
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">Service tokens</p>
        <p className="text-xs text-muted-foreground">
          A service token reads and writes the links of one namespace through
          the API. While a namespace has one, its links are read-only in the
          dashboard.
        </p>
      </div>

      {revealedToken ? (
        <div className="space-y-3 rounded-md border border-border bg-muted/50 p-4">
          <p className="text-sm font-medium">
            Copy the token for /{revealedToken.namespace} now — you won't be
            able to see it again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded bg-background px-2 py-1.5 text-xs">
              {revealedToken.token}
            </code>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Copy service token"
              onClick={() => copyToClipboard(revealedToken.token)}
            >
              <Copy />
            </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              formRef.current?.reset()
              onTokenDismissed(revealedToken.id)
            }}
          >
            Done
          </Button>
        </div>
      ) : namespaces.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Create a namespace first.
        </p>
      ) : (
        <form
          {...getFormProps(form, {})}
          ref={formRef}
          action={action}
          className="space-y-1"
        >
          <div className="flex gap-2 items-start max-sm:flex-col">
            <div className="sm:w-32 max-sm:w-full">
              <Select value={namespace} onValueChange={setNamespace}>
                <SelectTrigger
                  className="w-full"
                  aria-label="Namespace of the service token"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {namespaces.map((ns) => (
                    <SelectItem key={ns.name} value={ns.name}>
                      /{ns.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <input
                type="hidden"
                name={fields.namespace.name}
                value={namespace}
              />
            </div>
            <div className="flex-1 max-sm:w-full">
              <Label htmlFor={fields.name.id} className="sr-only">
                Token name
              </Label>
              <Input
                {...getInputProps(fields.name, { type: "text" })}
                placeholder="Token name, e.g. backend"
              />
            </div>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating..." : "Create"}
            </Button>
          </div>
          {fields.name.errors && (
            <p className="text-xs text-red-600">{fields.name.errors}</p>
          )}
        </form>
      )}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : !tokens || tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">No service tokens yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {tokens.map((token) => (
            <li key={token.id} className="flex items-center gap-3 p-3 text-sm">
              <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {token.name}{" "}
                  <span className="font-mono text-muted-foreground">
                    /{token.namespace}
                  </span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {token.tokenPrefix}… · created by {token.createdBy.name}{" "}
                  {formatDate(token.createdAt)}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  Last used {formatDate(token.lastUsedAt)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                disabled={revokingId === token.id}
                aria-label={`Revoke service token: ${token.name}`}
                onClick={() => handleRevoke(token)}
              >
                <Trash2 className="stroke-destructive" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function NamespacesDialog({
  open,
  onOpenChange,
  namespaces,
  authEnabled,
  onChanged,
}: NamespacesDialogProps) {
  const queryClient = useQueryClient()
  // DialogContent unmounts on close, but an issued token can only be shown
  // from this action result.
  const [{ error, lastResult, createdToken }, action, pending] = useActionState(
    createServiceToken,
    { error: null, lastResult: null, createdToken: null }
  )
  const [dismissedTokenId, setDismissedTokenId] = useState<number | null>(null)
  const revealedToken =
    createdToken && createdToken.id !== dismissedTokenId ? createdToken : null

  const onChangedRef = useRef(onChanged)
  useEffect(() => {
    onChangedRef.current = onChanged
  })

  useEffect(() => {
    if (lastResult && createdToken) {
      void queryClient.invalidateQueries({ queryKey: ["service-tokens"] })
      onChangedRef.current()
    } else if (lastResult && error) {
      toast.error(`Error creating service token: ${error}`)
    }
  }, [lastResult, createdToken, error, queryClient])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto flex flex-col">
        <DialogHeader>
          <DialogTitle>Namespaces</DialogTitle>
          <DialogDescription>
            Namespaces group links under their own prefix, such as /g/ABC01, so
            they can't clash with root links.
          </DialogDescription>
        </DialogHeader>

        {namespaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">No namespaces yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {namespaces.map((ns) => (
              <li key={ns.name} className="flex items-center gap-3 p-3 text-sm">
                <FolderTree className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="font-mono font-medium">/{ns.name}</p>
                  {ns.description && (
                    <p className="truncate text-xs text-muted-foreground">
                      {ns.description}
                    </p>
                  )}
                </div>
                {ns.public && (
                  <Badge variant="outline" className="gap-1">
                    <Globe className="h-3 w-3" />
                    Public
                  </Badge>
                )}
                {authEnabled && ns.managed && (
                  <Badge variant="secondary" className="gap-1">
                    <Lock className="h-3 w-3" />
                    Managed
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}

        <CreateNamespaceForm onCreated={onChanged} />

        {authEnabled ? (
          <ServiceTokens
            action={action}
            lastResult={lastResult}
            namespaces={namespaces}
            onChanged={() => onChangedRef.current()}
            onTokenDismissed={setDismissedTokenId}
            pending={pending}
            revealedToken={revealedToken}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Service tokens need login to be configured: without it the API takes
            no token, and every namespace can be edited here.
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
