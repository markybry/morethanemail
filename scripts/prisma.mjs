// Runs the Prisma CLI against the database named by the PG* variables (see
// src/lib/dbUrls.mjs), over the direct connection that migrations need.
//   npm run prisma -- migrate dev     npm run prisma -- studio
import { spawnSync } from "node:child_process";
import { prismaEnv } from "./prismaEnv.mjs";

const run = spawnSync("npx", ["prisma", ...process.argv.slice(2)], { stdio: "inherit", shell: true, env: prismaEnv() });
process.exit(run.status ?? 1);
