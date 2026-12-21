// The database connection, built from the standard Postgres variables that Neon
// (Connect → .env) and most other hosts hand out: PGHOST, PGUSER, PGPASSWORD,
// PGDATABASE, and optionally PGPORT, PGSSLMODE, PGCHANNELBINDING.
//
// PGHOST may be the pooled host (Neon's has "-pooler" in it). Queries use it;
// migrations need a direct connection, taken from PGHOST_UNPOOLED or, failing
// that, PGHOST with "-pooler" removed. Plain JS so the build scripts can use it too.

/** @param {Record<string, string | undefined>} env */
export function databaseUrls(env = process.env) {
  const host = env.PGHOST?.trim();
  if (!host) return null;
  const missing = ["PGUSER", "PGPASSWORD", "PGDATABASE"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Database settings incomplete: ${missing.join(", ")} not set`);

  const direct = env.PGHOST_UNPOOLED?.trim() || host.replace("-pooler.", ".");
  const build = (/** @type {string} */ h) => {
    const url = new URL(`postgresql://${h}`);
    url.username = encodeURIComponent(env.PGUSER ?? "");
    url.password = encodeURIComponent(env.PGPASSWORD ?? "");
    url.pathname = `/${encodeURIComponent(env.PGDATABASE ?? "")}`;
    if (env.PGPORT) url.port = env.PGPORT;
    url.searchParams.set("sslmode", env.PGSSLMODE || "require");
    if (env.PGCHANNELBINDING) url.searchParams.set("channel_binding", env.PGCHANNELBINDING);
    return url.toString();
  };
  return { pooled: build(host), direct: build(direct) };
}
