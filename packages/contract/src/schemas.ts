import { z } from "zod"

const LAST_CLICK_DESCRIPTION =
  "The day of the last click, as midnight UTC of that day: its time isn't stored."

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
  last_clicked_at: z.coerce
    .date()
    .nullable()
    .optional()
    .default(null)
    .describe(LAST_CLICK_DESCRIPTION),
  aliases: z.array(z.string()).optional().default([]),
})
export const URLRecords = z.array(URLRecord)

export type UrlRecord = z.infer<typeof URLRecord>
export type UrlRecords = z.infer<typeof URLRecords>

export const NamespaceRecord = z.object({
  name: z.string(),
  description: z.string(),
  created_at: z.coerce.date(),
  public: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "The namespace's links are meant to be shared: crawlers may open them and `HEAD` answers like `GET`. Links of any other namespace are protected."
    ),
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
  last_clicked_at: z.coerce.date().nullable().describe(LAST_CLICK_DESCRIPTION),
  created_at: z.coerce.date(),
})
export type AliasRecord = z.infer<typeof AliasRecord>

/** Clicks on a link in one day, over its primary code and every alias. */
export const DailyClicks = z.object({
  day: z.iso.date(),
  clicks: z.number().int().nonnegative(),
})
export type DailyClicks = z.infer<typeof DailyClicks>

export const NamespaceDailyClicks = z.array(
  DailyClicks.extend({ short_code: z.string().max(25) })
)
export type NamespaceDailyClicks = z.infer<typeof NamespaceDailyClicks>

/** The longest range one request for daily clicks may ask for. */
export const MAX_CLICK_DAYS = 92

/** Days from `from` to `to`, both included; below 1 when `to` comes first. */
const daysBetween = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1

export const GetDailyClicksQueryParams = z
  .object({
    from: z.iso.date().describe("The first day, included."),
    to: z.iso
      .date()
      .describe(
        `The last day, included: at most ${MAX_CLICK_DAYS} days in all.`
      ),
  })
  .refine(({ from, to }) => daysBetween(from, to) >= 1, {
    message: "`to` comes before `from`",
    path: ["to"],
  })
  .refine(({ from, to }) => daysBetween(from, to) <= MAX_CLICK_DAYS, {
    message: `At most ${MAX_CLICK_DAYS} days`,
    path: ["to"],
  })

export const AliasStatsResult = z.object({
  urlClickCount: z.number().int().nonnegative(),
  urlLastClickedAt: z.coerce.date().nullable().describe(LAST_CLICK_DESCRIPTION),
  /** clicks on aliases that have since been removed */
  removedAliasClickCount: z.number().int().nonnegative(),
  aliases: z.array(AliasRecord),
  dailyClicks: z
    .array(DailyClicks)
    .optional()
    .describe("Every one of the last 30 days, today included, oldest first."),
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

// Query strings carry text, and `z.coerce.boolean()` alone reads "false" as
// true. Any other value keeps the meaning it always had.
const queryBoolean = z.preprocess(
  (value) => (value === "false" || value === "0" ? false : value),
  z.coerce.boolean()
)

export const GetUrlsQueryParams = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(10),
  search: z.string().optional(),
  sortBy: z
    .enum(["created_at", "updated_at", "click_count", "short_code"])
    .optional()
    .default("created_at"),
  sortOrder: z.enum(["asc", "desc"]).optional().default("desc"),
  customOnly: queryBoolean.optional().default(false),
  // filter by a single tag name (URL appears if it owns that tag)
  tag: z.string().optional(),
})

export type PaginatedUrlsResponse = z.infer<typeof PaginatedUrlsResponse>
export type GetUrlsQueryParams = z.infer<typeof GetUrlsQueryParams>
export type UrlsQueryParams = Partial<GetUrlsQueryParams>

export const SyncResult = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
})
export type SyncResult = z.infer<typeof SyncResult>
