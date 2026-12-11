import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@prisma/client";
import { PrismaPGlite } from "pglite-prisma-adapter";

// A fresh in-memory Postgres with every migration applied, in order: the same
// schema the live database has.
export async function testDatabase(): Promise<PrismaClient> {
  const pg = new PGlite();
  const dir = join(process.cwd(), "prisma", "migrations");
  for (const name of readdirSync(dir).filter((n) => /^\d/.test(n)).sort()) {
    await pg.exec(readFileSync(join(dir, name, "migration.sql"), "utf8"));
  }
  // The adapter's types come from a slightly different copy of Prisma's adapter
  // package than the client's; they work together at run time.
  return new PrismaClient({ adapter: new PrismaPGlite(pg) as never });
}
