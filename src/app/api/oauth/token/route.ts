import { db } from "@/lib/db";
import { REFRESH_TTL_MS, hashSecret, issueTokens, oauthError, pkceMatches } from "@/lib/oauth";

// Swap a code (with its PKCE verifier) or a refresh token for new tokens.
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const get = (k: string) => {
    const v = form?.get(k);
    return typeof v === "string" ? v : "";
  };
  const clientId = get("client_id");
  const type = get("grant_type");

  if (type === "authorization_code") {
    const code = get("code");
    const grant = code ? await db.oAuthGrant.findUnique({ where: { codeHash: hashSecret(code) } }) : null;
    if (!grant || grant.revokedAt || !grant.codeExpires || grant.codeExpires < new Date() || !grant.codeChallenge)
      return oauthError("invalid_grant", "That code isn't valid any more. Connect again.");
    if (grant.clientId !== clientId) return oauthError("invalid_grant", "That code was given to another app.");
    if (grant.redirectUri !== get("redirect_uri")) return oauthError("invalid_grant", "The redirect_uri doesn't match.");
    if (!pkceMatches(get("code_verifier"), grant.codeChallenge)) {
      // A wrong verifier spends the code.
      await db.oAuthGrant.update({ where: { id: grant.id }, data: { codeHash: null, revokedAt: new Date() } });
      return oauthError("invalid_grant", "The code_verifier doesn't match.");
    }
    return Response.json(await issueTokens(grant.id), { headers: { "Cache-Control": "no-store" } });
  }

  if (type === "refresh_token") {
    const refresh = get("refresh_token");
    const grant = refresh ? await db.oAuthGrant.findUnique({ where: { refreshHash: hashSecret(refresh) } }) : null;
    const lastUsed = grant?.lastUsedAt ?? grant?.createdAt;
    if (!grant || grant.revokedAt || !lastUsed || Date.now() - lastUsed.getTime() > REFRESH_TTL_MS)
      return oauthError("invalid_grant", "That sign-in has ended. Connect again.");
    if (grant.clientId !== clientId) return oauthError("invalid_grant", "That token was given to another app.");
    return Response.json(await issueTokens(grant.id), { headers: { "Cache-Control": "no-store" } });
  }

  return oauthError("unsupported_grant_type", "Only authorization_code and refresh_token.");
}
