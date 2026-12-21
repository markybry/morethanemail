// The build's database step: apply new migrations. A busy database (every
// connection taken by running functions) is waited out and tried again, rather
// than failing the deploy.
import { spawnSync } from "node:child_process";
import { prismaEnv } from "./prismaEnv.mjs";

const env = prismaEnv();
const TRIES = 6;
for (let i = 1; i <= TRIES; i++) {
  const run = spawnSync("npx", ["prisma", "migrate", "deploy"], { encoding: "utf8", shell: true, env });
  process.stdout.write(run.stdout ?? "");
  process.stderr.write(run.stderr ?? "");
  if (run.status === 0) process.exit(0);
  const busy = /too many connections|P1001|P1017|timed out/i.test(`${run.stdout}${run.stderr}`);
  if (!busy || i === TRIES) process.exit(run.status ?? 1);
  const wait = 10 * i;
  console.log(`Database busy; trying again in ${wait}s (${i}/${TRIES - 1})`);
  await new Promise((r) => setTimeout(r, wait * 1000));
}
