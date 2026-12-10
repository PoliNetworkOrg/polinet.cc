export async function register() {
  // tests and `next build` run without a database (see src/env.ts)
  if (
    process.env.NEXT_RUNTIME !== "nodejs" ||
    process.env.SKIP_ENV_VALIDATION
  ) {
    return
  }
  const { initDatabase } = await import("./lib/db")
  try {
    await initDatabase()
    console.log("Database initialized successfully")
  } catch (error) {
    // Next.js would keep serving and answer every request with a 500: exit,
    // so the orchestrator restarts the server and the failure shows
    console.error("Error initializing database:", error)
    process.exit(1)
  }
}
