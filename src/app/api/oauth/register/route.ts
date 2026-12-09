import { db } from "@/lib/db";
import { allowedRedirect, newSecret, oauthError } from "@/lib/oauth";

// An MCP client registers itself (RFC 7591). Public clients only (PKCE, no
// secret), and only with Claude's callback or a localhost one.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { redirect_uris?: unknown; client_name?: unknown } | null;
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10) return oauthError("invalid_redirect_uri", "Give one to ten redirect_uris.");
  const bad = uris.find((u) => !allowedRedirect(u));
  if (bad) return oauthError("invalid_redirect_uri", `Only Claude's or a localhost redirect is allowed, not ${bad}.`);
  const name = typeof body?.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : "An MCP app";
  const client = await db.oAuthClient.create({ data: { id: `mcp_${newSecret(18)}`, name, redirectUris: uris } });
  return Response.json(
    {
      client_id: client.id,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    { status: 201, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
  );
}
