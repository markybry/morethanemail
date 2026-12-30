import { NextResponse } from "next/server";
import * as actions from "@/app/actions";
import * as drafts from "@/app/drafts";
import { READ_NAMES, type ReadName } from "@/lib/readNames";

// The read-only server functions, called with fetch so they run side by side
// and never queue in front of a save (see readNames.ts). Each checks who is
// signed in itself, as it does as a server action.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { fn?: unknown; args?: unknown } | null;
  const name = body?.fn as ReadName;
  if (!READ_NAMES.includes(name) || !Array.isArray(body?.args)) return NextResponse.json({ error: "Unknown read" }, { status: 400 });
  const fn = { ...actions, ...drafts }[name] as (...args: unknown[]) => Promise<unknown>;
  try {
    return NextResponse.json((await fn(...body.args)) ?? null);
  } catch (e) {
    // Signed out: requireUser redirects, which means nothing to fetch.
    if (String((e as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT")) return NextResponse.json({ error: "Signed out" }, { status: 401 });
    console.error(`read ${name} failed`, e);
    return NextResponse.json({ error: "Couldn't load that. Try again in a moment." }, { status: 500 });
  }
}
