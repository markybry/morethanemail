import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests run against an in-memory Postgres (PGlite) built from the real
// migrations, so they never touch the live database. See test/setup.ts.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Next's guard against importing server code in the browser: nothing to guard here.
      "server-only": fileURLToPath(new URL("./test/empty.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // One database per test file; files run one at a time to keep memory down.
    fileParallelism: false,
  },
});
