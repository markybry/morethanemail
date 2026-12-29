import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@prisma/client";
import { PrismaPGlite } from "pglite-prisma-adapter";

// Every migration, in order.
export function migrations(): { name: string; sql: string }[] {
  const dir = join(process.cwd(), "prisma", "migrations");
  return readdirSync(dir).filter((n) => /^\d/.test(n)).sort().map((name) => ({ name, sql: readFileSync(join(dir, name, "migration.sql"), "utf8") }));
}

// A fresh in-memory Postgres with every migration applied, in order: the same
// schema the live database has.
export async function testDatabase(): Promise<PrismaClient> {
  const pg = new PGlite();
  for (const m of migrations()) await pg.exec(m.sql);
  // The adapter's types come from a slightly different copy of Prisma's adapter
  // package than the client's; they work together at run time.
  return new PrismaClient({ adapter: new PrismaPGlite(pg) as never });
}
