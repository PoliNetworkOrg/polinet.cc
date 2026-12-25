import { DataType, newDb } from "pg-mem"

/**
 * An in-memory database with the Postgres functions the services call that
 * pg-mem lacks. pg-mem runs one query at a time, so locks are no-ops.
 */
export function newTestDb(...args: Parameters<typeof newDb>) {
  const db = newDb(...args)
  db.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.text,
    implementation: () => null,
    impure: true,
  })
  db.public.registerFunction({
    name: "date_trunc",
    args: [DataType.text, DataType.timestamptz],
    returns: DataType.timestamptz,
    // init.sql only truncates to the day, in UTC
    implementation: (_unit: string, at: Date) =>
      new Date(Math.floor(at.getTime() / 86_400_000) * 86_400_000),
  })
  db.public.registerFunction({
    name: "to_char",
    args: [DataType.date, DataType.text],
    returns: DataType.text,
    // the services only format days, as YYYY-MM-DD
    implementation: (day: Date) => day.toISOString().slice(0, 10),
  })
  return db
}
