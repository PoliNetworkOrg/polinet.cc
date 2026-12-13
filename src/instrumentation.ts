export async function register() {
  // tests and `next build` run without a database (see src/env.ts)
  if (
    process.env.NEXT_RUNTIME !== "nodejs" ||
    process.env.SKIP_ENV_VALIDATION
  ) {
    return
  }
  const { initDatabaseOrExit } = await import("./lib/db")
  await initDatabaseOrExit()
}
