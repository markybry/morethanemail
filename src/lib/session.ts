import "server-only";
import { AsyncLocalStorage } from "async_hooks";
import { createHmac, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";

const COOKIE = "mte_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to at least 32 characters");
  return s;
}

function sign(value: string) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

export async function setSession(userId: string) {
  const expires = Math.floor(Date.now() / 1000) + MAX_AGE;
  const payload = `${userId}.${expires}`;
  (await cookies()).set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearSession() {
  (await cookies()).delete(COOKIE);
}

// Who a request from an app connected over MCP acts as (its token, checked in
// /api/mcp): the app's own functions then work for it as they do for the page.
const actingAs = new AsyncLocalStorage<string>();
export const runAs = <T,>(userId: string, fn: () => Promise<T>) => actingAs.run(userId, fn);

// Asked by an agent rather than the page: some things only the user does (sending an email).
export const isAgentRequest = () => actingAs.getStore() !== undefined;

export async function getSessionUserId(): Promise<string | null> {
  const acting = actingAs.getStore();
  if (acting) return acting;
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [userId, expires, sig] = raw.split(".");
  // Each rejection is logged with its reason, to explain unexpected sign-outs.
  if (!userId || !expires || !sig) {
    console.warn("Session rejected: malformed cookie");
    return null;
  }
  const expected = Buffer.from(sign(`${userId}.${expires}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    console.warn("Session rejected: bad signature (SESSION_SECRET changed?)", { userId });
    return null;
  }
  if (Number(expires) < Date.now() / 1000) {
    console.warn("Session rejected: expired", { userId, expired: new Date(Number(expires) * 1000).toISOString() });
    return null;
  }
  return userId;
}

export async function getCurrentUser() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await db.user.findUnique({ where: { id } });
  if (!user) console.warn("Session rejected: user no longer in database", { userId: id });
  return user;
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  return user;
}

export const isDemoAvailable = () =>
  !process.env.GOOGLE_CLIENT_ID || process.env.ENABLE_DEMO === "true";

// One address however it's written: case, invisible characters pasted along with
// it, and for Gmail the dots and any +tag (Gmail ignores them, so Google may give
// "terhibryant@gmail.com" for "terhi.bryant@gmail.com").
export function sameAddress(email: string): string {
  const clean = email.replace(/[​-‍⁠﻿]/g, "").trim().toLowerCase();
  const [user, domain] = clean.split("@");
  if (!domain) return clean;
  return domain === "gmail.com" || domain === "googlemail.com" ? `${user.split("+")[0].replace(/\./g, "")}@gmail.com` : clean;
}

// ALLOWED_EMAILS: addresses split by commas, semicolons, spaces or new lines,
// with any quotes pasted in along with them (as in .env.example) ignored.
export function isEmailAllowed(email: string) {
  const list = (process.env.ALLOWED_EMAILS ?? "")
    .replace(/[​-‍⁠﻿]/g, "")
    .split(/[\s,;]+/)
    .map((e) => e.replace(/^["'<]+|["'>]+$/g, ""))
    .filter(Boolean)
    .map(sameAddress);
  return list.length === 0 || list.includes(sameAddress(email));
}
