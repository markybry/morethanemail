import "server-only";
import { db } from "./db";

// An authorization request (on the Allow page, and again when it's answered),
// checked: a registered app, one of its own redirect addresses, PKCE with S256.
export type AuthRequest = { clientId: string; clientName: string; redirectUri: string; challenge: string; state: string };

export async function checkAuthRequest(p: Record<string, string | undefined>): Promise<{ req?: AuthRequest; error?: string }> {
  const clientId = p.client_id ?? "";
  const client = clientId ? await db.oAuthClient.findUnique({ where: { id: clientId } }) : null;
  if (!client) return { error: "This app isn't registered here. Try connecting again from Claude." };
  const redirectUri = p.redirect_uri ?? "";
  if (!client.redirectUris.includes(redirectUri)) return { error: "This app asked to be sent somewhere it didn't register." };
  if (p.response_type !== "code") return { error: "This app asked for something other than a sign-in code." };
  if (!p.code_challenge || p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge))
    return { error: "This app didn't send a PKCE challenge (S256)." };
  return { req: { clientId, clientName: client.name, redirectUri, challenge: p.code_challenge, state: p.state ?? "" } };
}

// Back to the app with the answer.
export function answerUrl(redirectUri: string, params: Record<string, string>) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}
