import { PrismaClient } from "@prisma/client";

// In production each running instance keeps a few connections at most: many
// instances at once (Fluid Compute, a run of deploys) otherwise use up the
// database's connections, and then even the build's migration can't get one.
function datasourceUrl(): string | undefined {
  const raw = process.env.NEON_DATABASE_URL;
  if (!raw || process.env.NODE_ENV !== "production") return undefined;
  try {
    const url = new URL(raw);
    if (!url.protocol.startsWith("postgres")) return undefined; // a pooled (prisma+postgres) URL pools for itself
    if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", "3");
    if (!url.searchParams.has("pool_timeout")) url.searchParams.set("pool_timeout", "20");
    return url.toString();
  } catch {
    return undefined;
  }
}

// Reuse one client across hot reloads in dev and warm serverless invocations.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

const url = datasourceUrl();
export const db = globalForPrisma.prisma ?? new PrismaClient(url ? { datasourceUrl: url } : undefined);

globalForPrisma.prisma = db;
