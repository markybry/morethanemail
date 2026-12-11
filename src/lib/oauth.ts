import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { db } from "./db";
import { appUrl } from "./google";

// OAuth for apps connected over MCP (Claude on claude.ai and in its apps,
// Claude Code). The user signs in to this app as usual (Google), then allows
// the app on a page here; the app gets tokens that act as that user on
// /api/mcp only. Tokens are stored hashed; Settings lists and revokes them.

export const CODE_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TTL_S = 60 * 60; // an hour; refreshed without asking
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days unused

export const mcpUrl = () => `${appUrl()}/api/mcp`;
export const resourceMetadataUrl = () => `${appUrl()}/.well-known/oauth-protected-resource`;

export const newSecret = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const hashSecret = (s: string) => createHash("sha256").update(s).digest("hex");

// Only Claude's own callback addresses, or the user's own machine (Claude Code
// listens on localhost while signing in). Nothing else can be sent a code.
export function allowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:" && ["claude.ai", "claude.com"].includes(u.hostname)) return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

// PKCE: the verifier sent with the code must hash to the challenge sent first.
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

// The user a bearer token acts as, if it's live.
// Who a token acts for, and the app it was given to (its name, such as "Claude",
// says which agent made a change).
export async function userForToken(header: string | null): Promise<{ userId: string; agent: string } | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  const grant = await db.oAuthGrant.findUnique({ where: { accessHash: hashSecret(token) }, include: { client: { select: { name: true } } } });
  if (!grant || grant.revokedAt || !grant.accessExpires || grant.accessExpires < new Date()) return null;
  // Noted at most once a minute, for "last used" in Settings.
  if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > 60_000)
    await db.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return { userId: grant.userId, agent: grant.client.name.trim().slice(0, 60) || "Agent" };
}

// New tokens for a grant (signing in, or refreshing: the old ones stop working).
export async function issueTokens(grantId: string) {
  const access = newSecret();
  const refresh = newSecret();
  await db.oAuthGrant.update({
    where: { id: grantId },
    data: {
      accessHash: hashSecret(access),
      accessExpires: new Date(Date.now() + ACCESS_TTL_S * 1000),
      refreshHash: hashSecret(refresh),
      codeHash: null,
      codeChallenge: null,
      codeExpires: null,
      lastUsedAt: new Date(),
    },
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh };
}

// OAuth's error answer, never cached.
export const oauthError = (error: string, description: string, status = 400) =>
  Response.json({ error, error_description: description }, { status, headers: { "Cache-Control": "no-store" } });
