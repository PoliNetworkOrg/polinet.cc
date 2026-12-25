import { describe, expect, it } from "vitest"
import { GetUrlsQueryParams } from "./schemas.ts"

describe("GetUrlsQueryParams", () => {
  it.each([
    ["false", false],
    ["0", false],
    ["", false],
    [undefined, false],
    ["true", true],
    ["1", true],
  ])("reads customOnly=%s as %s", (customOnly, expected) => {
    const query = { customOnly } as Record<string, unknown>
    expect(GetUrlsQueryParams.parse(query).customOnly).toBe(expected)
  })
})
