import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { checkAuthRequest } from "@/lib/oauthRequest";
import { Logo } from "@/components/Logo";
import { APP_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";

// An app connecting over MCP (Claude) asks to act as you: signed in first (with
// Google, as usual), then Allow or Deny here.
export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const { req, error } = await checkAuthRequest(params);
  const user = await getCurrentUser();
  if (req && !user) {
    const here = `/oauth/authorize?${new URLSearchParams(params as Record<string, string>).toString()}`;
    redirect(`/api/auth/google?next=${encodeURIComponent(here)}`);
  }
  return (
    <main className="felt flex min-h-full items-center justify-center p-4 py-10">
      <div className="paper w-full max-w-md rounded-3xl border border-line p-8 shadow-lg">
        <Logo size={48} className="mb-3" />
        {!req || !user ? (
          <>
            <h1 className="text-2xl font-semibold text-walnut">Can&apos;t connect</h1>
            <p className="mt-3 rounded-xl bg-bad-bg px-3 py-2 text-sm text-bad-ink">{error ?? "Sign in and try again."}</p>
          </>
        ) : (
          <>
            <h1 className="text-2xl font-semibold text-walnut">Connect {req.clientName}?</h1>
            <p className="mt-2 text-bark">
              It will act as <strong>{user.email}</strong> in {APP_NAME}, through MCP:
            </p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-bark">
              <li>see your lists, cards, tasks, notes and labels, and read the emails on them</li>
              <li>search your mail</li>
              <li>move cards between lists, archive them and link them together</li>
              <li>add and remove labels (in Gmail too), add tasks and notes, make tickets</li>
            </ul>
            <p className="mt-3 rounded-xl bg-oat px-3 py-2 text-sm text-bark">
              {/* The name is the app's own choice: where the sign-in goes is what can be trusted. */}
              The sign-in goes back to{" "}
              <strong>{["localhost", "127.0.0.1", "[::1]"].includes(new URL(req.redirectUri).hostname) ? "an app on this computer (such as Claude Code)" : new URL(req.redirectUri).hostname}</strong>. Only
              allow it if you just asked Claude to connect.
            </p>
            <p className="mt-3 text-xs text-muted">Every change shows on the card as usual. Disconnect it any time in Settings.</p>
            <form method="post" action="/api/oauth/authorize" className="mt-6 flex gap-3">
              {["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"].map((k) => (
                <input key={k} type="hidden" name={k} value={params[k] ?? ""} />
              ))}
              <button name="decision" value="allow" className="btn btn-add flex-1 py-2 text-base">
                Allow
              </button>
              <button name="decision" value="deny" className="btn flex-1 py-2 text-base">
                Deny
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
