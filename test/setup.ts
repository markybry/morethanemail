import { vi } from "vitest";
import { testDatabase } from "./db";

// The app's database client, swapped for the in-memory one (one per test file).
const db = await testDatabase();
vi.mock("@/lib/db", () => ({ db }));

// Next's request-time helpers: there's no request in a test.
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
}));
