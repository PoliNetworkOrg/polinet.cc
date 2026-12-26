import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

describe("TIME_ZONE", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubEnv("SKIP_ENV_VALIDATION", "")
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("SESSION_SECRET", "x".repeat(32))
    for (const name of ["DB_HOST", "DB_USER", "DB_PASS"]) vi.stubEnv(name, "x")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("accepts only names that Node and Postgres read the same way", async () => {
    for (const [value, expected] of [
      ["", "Europe/Rome"],
      ["America/New_York", "America/New_York"],
      ["UTC", "UTC"],
    ]) {
      vi.stubEnv("TIME_ZONE", value)
      vi.resetModules()
      expect((await import("./env")).env.TIME_ZONE).toBe(expected)
    }
    for (const value of ["CET", "+02:00", "Europe/Nowhere"]) {
      vi.stubEnv("TIME_ZONE", value)
      vi.resetModules()
      await expect(import("./env")).rejects.toThrow(
        "Invalid environment variables"
      )
    }
  })
})
