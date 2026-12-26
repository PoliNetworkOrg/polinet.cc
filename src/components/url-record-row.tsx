import type { UrlRecord } from "@polinetwork/polinet.cc"
import {
  ArrowRight,
  Copy,
  Diamond,
  Edit,
  GitBranch,
  Pointer,
  QrCode,
  Star,
  Trash2,
} from "lucide-react"
import { useDomain } from "@/components/domain-provider"
import {
  copyToClipboard,
  getTagColor,
  makeShortUrl,
  shortPath,
} from "@/lib/utils"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import { TableCell, TableRow } from "./ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"

export type UrlRecordRowProps = {
  url: UrlRecord
  onCopy: (url: UrlRecord) => void
  onQrCode: (url: UrlRecord) => void
  /** opens the alias dialog, read-only for viewers */
  onAliasStats: (url: UrlRecord) => void
  /** left out for viewers, who cannot modify URLs */
  onDelete?: (url: UrlRecord) => void
  /** left out for viewers, who cannot modify URLs */
  onEdit?: (url: UrlRecord) => void
}

function TagBadges({ tags }: { tags: string[] }) {
  if (!tags || tags.length === 0) return null
  return (
    <>
      {tags.map((tag) => {
        const c = getTagColor(tag)
        return (
          <Tooltip key={tag}>
            <TooltipTrigger asChild>
              <span
                style={{
                  backgroundColor: c.bg,
                  color: c.text,
                  border: `1px solid ${c.border}`,
                }}
                className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium max-w-[9rem] truncate cursor-default select-none transition-opacity hover:opacity-80"
              >
                {tag}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">{tag}</TooltipContent>
          </Tooltip>
        )
      })}
    </>
  )
}

export function MobileRow({
  url,
  onCopy,
  onDelete,
  onEdit,
  onQrCode,
  onAliasStats,
}: UrlRecordRowProps) {
  const domain = useDomain()
  const shortUrl = makeShortUrl(domain, url)
  return (
    <div className="flex flex-col gap-1 border rounded-md py-2 px-4">
      <div className="flex justify-start gap-2 items-center">
        {url.is_custom ? (
          <Star className="h-4 w-4 fill-yellow-400 stroke-yellow-400" />
        ) : (
          <Diamond className="h-4 w-4 fill-gray-400 stroke-gray-400" />
        )}

        <a
          href={shortUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-400 flex-1 hover:underline font-mono"
        >
          <span className="max-sm:hidden">{shortUrl}</span>
          <span className="sm:hidden">
            {shortPath(url.namespace, url.short_code)}
          </span>
        </a>
        {url.aliases.length > 0 && (
          <Badge
            variant="outline"
            asChild
            className="gap-1 cursor-pointer hover:bg-accent transition-colors"
          >
            <button
              type="button"
              onClick={() => onAliasStats(url)}
              title={`+${url.aliases.length} aliases — ${url.click_count} total clicks`}
            >
              <GitBranch className="h-3 w-3" />
              {url.aliases.length}
            </button>
          </Badge>
        )}
        <Button variant="ghost" size="icon" onClick={() => onCopy(url)}>
          <Copy />
        </Button>
      </div>
      {url.tags && url.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 pl-6">
          <TagBadges tags={url.tags} />
        </div>
      )}
      <div className="flex justify-start gap-2 items-center">
        <ArrowRight className="text-blue-400" />
        <a
          href={url.original_url}
          className="text-blue-400 flex-1 hover:underline font-mono truncate"
          title={url.original_url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {url.original_url}
        </a>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => copyToClipboard(url.original_url)}
        >
          <Copy />
        </Button>
      </div>
      <div className="flex justify-end gap-2 items-center py-1 flex-wrap">
        <Pointer className="h-3 w-3 text-muted-foreground" />
        <span className="text-sm">{url.click_count}</span>
        <div className="flex-1" />
        <span className="text-sm text-muted-foreground">
          {url.created_at.toLocaleString()}
        </span>
        <div className="flex justify-end items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onAliasStats(url)}
            title="Manage aliases"
          >
            <GitBranch />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => onQrCode(url)}>
            <QrCode />
          </Button>
          {onEdit && (
            <Button variant="ghost" size="icon" onClick={() => onEdit(url)}>
              <Edit />
            </Button>
          )}
          {onDelete && (
            <Button variant="ghost" size="icon" onClick={() => onDelete(url)}>
              <Trash2 className="stroke-destructive" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function UrlRecordRow({ url, ...props }: UrlRecordRowProps) {
  const domain = useDomain()
  const shortUrl = makeShortUrl(domain, url)
  return (
    <TableRow key={url.id} className="max-sm:hidden">
      <TableCell>
        {url.is_custom ? (
          <Star className="h-4 w-4 fill-yellow-400 stroke-yellow-400" />
        ) : (
          <Diamond className="h-4 w-4 fill-gray-400 stroke-gray-400" />
        )}
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2 flex-wrap">
          <a
            href={shortUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:underline font-mono"
          >
            {shortUrl}
          </a>
          {url.aliases.length > 0 && (
            <Badge
              variant="outline"
              asChild
              className="gap-1 cursor-pointer hover:bg-accent transition-colors"
            >
              <button
                type="button"
                onClick={() => props.onAliasStats(url)}
                title={`+${url.aliases.length} aliases — ${url.click_count} total clicks`}
              >
                <GitBranch className="h-3 w-3" />
                {url.aliases.length}
              </button>
            </Badge>
          )}
          <TagBadges tags={url.tags ?? []} />
          <Button variant="ghost" size="icon" onClick={() => props.onCopy(url)}>
            <Copy />
          </Button>
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <a
            href={url.original_url}
            className="text-blue-400 hover:underline font-mono truncate max-w-[20vw] xl:max-w-[500px]"
            title={url.original_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {url.original_url}
          </a>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => copyToClipboard(url.original_url)}
          >
            <Copy />
          </Button>
        </div>
      </TableCell>
      <TableCell>
        <span className="text-sm text-muted-foreground">
          {url.created_at.toLocaleString()}
        </span>
      </TableCell>
      <TableCell className="text-center">
        <span className="font-medium">{url.click_count}</span>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => props.onAliasStats(url)}
            title="Manage aliases"
          >
            <GitBranch />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => props.onQrCode(url)}
          >
            <QrCode />
          </Button>
          {props.onEdit && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => props.onEdit?.(url)}
            >
              <Edit />
            </Button>
          )}
          {props.onDelete && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => props.onDelete?.(url)}
            >
              <Trash2 className="stroke-destructive" />
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  )
}
