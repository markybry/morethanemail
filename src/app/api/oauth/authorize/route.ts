import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { appUrl } from "@/lib/google";
import { CODE_TTL_MS, hashSecret, newSecret } from "@/lib/oauth";
import { answerUrl, checkAuthRequest } from "@/lib/oauthRequest";
import { getCurrentUser } from "@/lib/session";

// The Allow page's answer: a one-time code back to the app, or "denied".
export async function POST(req: Request) {
  // Only this app's own page can answer (no other site posting on your behalf).
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(appUrl()).origin) return new Response("Not allowed", { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(`${appUrl()}/`, 303);
  const form = await req.formData();
  const params = Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
  const { req: ask, error } = await checkAuthRequest(params);
  if (!ask) return new Response(error ?? "Bad request", { status: 400 });
  if (params.decision !== "allow") return NextResponse.redirect(answerUrl(ask.redirectUri, { error: "access_denied", state: ask.state }), 303);
  const code = newSecret();
  await db.oAuthGrant.create({
    data: {
      clientId: ask.clientId,
      userId: user.id,
      codeHash: hashSecret(code),
      codeChallenge: ask.challenge,
      redirectUri: ask.redirectUri,
      codeExpires: new Date(Date.now() + CODE_TTL_MS),
    },
  });
  return NextResponse.redirect(answerUrl(ask.redirectUri, { code, state: ask.state, iss: appUrl() }), 303);
}
