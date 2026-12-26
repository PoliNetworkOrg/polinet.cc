"use client"

import type { AliasStatsResult, UrlRecord } from "@polinetwork/polinet.cc"
import { ArrowUpToLine, GitBranch, Trash2, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import {
  addAlias,
  getAliasStats,
  promoteAlias,
  removeAlias,
} from "@/lib/actions"
import { calendarDay, lastClickDay } from "@/lib/click-days"
import { shortPath } from "@/lib/utils"
import { DailyClicksChart } from "./daily-clicks-chart"
import { Button } from "./ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog"
import { Input } from "./ui/input"

interface AliasStatsDialogProps {
  open: boolean
  url?: UrlRecord
  /** viewers see the stats but cannot add, remove or promote aliases */
  canModify: boolean
  onClose: () => void
  onChanged: () => void
}

export function AliasStatsDialog({
  open,
  url,
  canModify,
  onClose,
  onChanged,
}: AliasStatsDialogProps) {
  const [stats, setStats] = useState<AliasStatsResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [aliasInput, setAliasInput] = useState("")
  const [pending, setPending] = useState<string | null>(null)
  // Bumped whenever the dialog opens, closes or switches URL, so a response
  // for a previous URL can't overwrite or close the current one.
  const session = useRef(0)

  const refresh = async (shortCode: string, namespace: string | null) => {
    const current = session.current
    setLoading(true)
    try {
      const result = await getAliasStats(shortCode, namespace)
      if (current !== session.current) return
      if (result.error !== null) {
        setStats(null)
        toast.error(result.error)
      } else {
        setStats(result.data)
      }
    } catch {
      if (current === session.current) {
        toast.error("Failed to load alias stats")
      }
    } finally {
      if (current === session.current) setLoading(false)
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog opens for a URL, not on every stats refresh
  useEffect(() => {
    session.current++
    if (open && url) {
      setAliasInput("")
      setStats(null)
      refresh(url.short_code, url.namespace)
    }
  }, [open, url?.id])

  if (!url) return null

  // the server's today: the browser may be in another time zone
  const today =
    stats?.dailyClicks?.at(-1)?.day ?? calendarDay(new Date(), "UTC")

  const handleAdd = async () => {
    const trimmed = aliasInput.trim()
    if (!trimmed) return
    const current = session.current
    setPending("add")
    try {
      const { error } = await addAlias(url.id, trimmed)
      if (current !== session.current) return
      if (error !== null) {
        toast.error(error)
        return
      }
      setAliasInput("")
      onChanged()
      await refresh(url.short_code, url.namespace)
    } catch {
      toast.error("Failed to add alias")
    } finally {
      setPending(null)
    }
  }

  const handleRemove = async (aliasCode: string) => {
    const current = session.current
    setPending(aliasCode)
    try {
      const { error } = await removeAlias(url.id, aliasCode)
      if (current !== session.current) return
      if (error !== null) {
        toast.error(error)
        return
      }
      onChanged()
      await refresh(url.short_code, url.namespace)
    } catch {
      toast.error("Failed to remove alias")
    } finally {
      setPending(null)
    }
  }

  const handlePromote = async (aliasCode: string) => {
    const current = session.current
    setPending(aliasCode)
    try {
      const { error } = await promoteAlias(url.id, aliasCode)
      // the change happened either way, so the list must be refetched
      if (error === null) onChanged()
      if (current !== session.current) return
      if (error !== null) {
        toast.error(error)
      } else {
        toast.success(
          `${shortPath(url.namespace, aliasCode)} is now the primary code`
        )
        onClose()
      }
    } catch {
      toast.error("Failed to promote alias")
    } finally {
      setPending(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-mono">
            <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" />
            {shortPath(url.namespace, url.short_code)}
          </DialogTitle>
          <DialogDescription>
            {canModify
              ? "Manage aliases and see per-route click stats."
              : "Per-route click stats for this URL and its aliases."}
          </DialogDescription>
        </DialogHeader>

        {canModify && (
          <div className="flex gap-2">
            <Input
              value={aliasInput}
              onChange={(e) => setAliasInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  handleAdd()
                }
              }}
              placeholder="Add alias short code…"
              className="flex-1"
            />
            <Button
              type="button"
              variant="outline"
              onClick={handleAdd}
              disabled={pending === "add"}
            >
              Add
            </Button>
          </div>
        )}

        {loading ? (
          <p className="text-sm text-muted-foreground text-center py-6">
            Loading…
          </p>
        ) : !stats ? (
          <p className="text-sm text-muted-foreground text-center py-6">
            No stats available.
          </p>
        ) : (
          <div className="flex flex-col divide-y rounded-md border overflow-hidden">
            <div className="flex items-center gap-3 px-3 py-2 text-sm bg-muted/40">
              <span className="flex-1 font-mono">
                {shortPath(url.namespace, url.short_code)}
              </span>
              <span className="text-xs text-muted-foreground">primary</span>
              <span className="w-20 text-right tabular-nums">
                {stats.urlClickCount} clicks
              </span>
              <span className="w-24 text-right text-xs text-muted-foreground">
                {lastClickDay(stats.urlLastClickedAt, today)}
              </span>
            </div>
            {stats.removedAliasClickCount > 0 && (
              <div className="flex items-center gap-3 px-3 py-2 text-sm text-muted-foreground">
                <span className="flex-1 italic">removed aliases</span>
                <span className="w-20 text-right tabular-nums">
                  {stats.removedAliasClickCount} clicks
                </span>
                <span className="w-24" />
              </div>
            )}
            {stats.aliases.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                No aliases yet.
              </p>
            ) : (
              stats.aliases.map((a) => (
                <div
                  key={a.alias_code}
                  className="flex items-center gap-3 px-3 py-2 text-sm"
                >
                  <span className="flex-1 font-mono truncate">
                    {shortPath(url.namespace, a.alias_code)}
                  </span>
                  <span className="w-20 text-right tabular-nums">
                    {a.click_count} clicks
                  </span>
                  <span className="w-24 text-right text-xs text-muted-foreground">
                    {lastClickDay(a.last_clicked_at, today)}
                  </span>
                  {canModify && (
                    <>
                      <button
                        type="button"
                        onClick={() => handlePromote(a.alias_code)}
                        disabled={pending !== null}
                        title={`Set /${a.alias_code} as the primary code`}
                        aria-label={`Set /${a.alias_code} as the primary code`}
                        className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                      >
                        <ArrowUpToLine className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemove(a.alias_code)}
                        disabled={pending !== null}
                        title={`Remove /${a.alias_code}`}
                        aria-label={`Remove /${a.alias_code}`}
                        className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        {pending === a.alias_code ? (
                          <X className="h-3.5 w-3.5" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {!loading && stats?.dailyClicks && (
          <DailyClicksChart days={stats.dailyClicks} />
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
