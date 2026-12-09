import { appUrl } from "@/lib/google";

// How an MCP client signs in here: register itself, send the user to allow it,
// swap the code for tokens (PKCE, no client secret).
export function GET() {
  const base = appUrl();
  return Response.json(
    {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      revocation_endpoint: `${base}/api/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["board"],
    },
    { headers: { "Access-Control-Allow-Origin": "*" } },
  );
}
