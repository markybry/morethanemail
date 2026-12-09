import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import { db } from "@/lib/db";
import { appUrl, GMAIL_SCOPE, oauthClient } from "@/lib/google";
import { isEmailAllowed, setSession } from "@/lib/session";

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const jar = await cookies();
  const expectedState = jar.get("mte_oauth_state")?.value;
  jar.delete("mte_oauth_state");

  const fail = (reason: string) => NextResponse.redirect(`${appUrl()}/?error=${encodeURIComponent(reason)}`);
  // Google said no before the app saw who it was: say so, rather than a generic failure.
  const refused = req.nextUrl.searchParams.get("error");
  if (refused === "access_denied")
    return fail(
      "Google didn't let this account sign in. While the app is in Google's Testing mode, only accounts added as test users (Google Cloud Console › Google Auth Platform › Audience) can sign in. If you cancelled, just try again.",
    );
  if (refused) return fail(`Google refused the sign-in (${refused}). Please try again.`);
  if (!code || !state || state !== expectedState) return fail("Sign-in failed, please try again.");

  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  // Google's consent screen lets people untick individual scopes; without Gmail the app is useless.
  if (!tokens.scope?.split(" ").includes(GMAIL_SCOPE))
    return fail("Gmail access wasn't granted. Sign in again and tick the Gmail permission (“Read, compose and send emails”, or “View and modify”).");
  client.setCredentials(tokens);
  const { data: profile } = await google.oauth2({ version: "v2", auth: client }).userinfo.get();
  if (!profile.email) return fail("Google did not return an email address.");
  if (!isEmailAllowed(profile.email)) return fail(`${profile.email} is not allowed to use this app.`);

  const tokenData = {
    accessToken: tokens.access_token ?? null,
    tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
    // Google only sends a refresh token on consent; keep the old one otherwise.
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
  };
  const user = await db.user.upsert({
    where: { email: profile.email },
    create: { email: profile.email, name: profile.name, picture: profile.picture, ...tokenData },
    update: { name: profile.name, picture: profile.picture, ...tokenData },
  });

  await setSession(user.id);
  const next = jar.get("mte_after_login")?.value;
  jar.delete("mte_after_login");
  return NextResponse.redirect(`${appUrl()}${next?.startsWith("/oauth/authorize?") ? next : "/"}`);
}
