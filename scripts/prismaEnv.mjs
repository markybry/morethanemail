// The environment for a Prisma CLI run: the local .env (if any) loaded, and
// DATABASE_URL, which prisma/schema.prisma reads, set to the direct connection.
import { existsSync } from "node:fs";
import { databaseUrls } from "../src/lib/dbUrls.mjs";

export function prismaEnv() {
  if (existsSync(".env")) process.loadEnvFile(".env"); // values already set (as on Vercel) win
  const urls = databaseUrls();
  if (!urls) throw new Error("No database configured: set PGHOST, PGUSER, PGPASSWORD and PGDATABASE");
  return { ...process.env, DATABASE_URL: urls.direct };
}
