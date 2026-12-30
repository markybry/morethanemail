import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser, isDemoAvailable } from "@/lib/session";
import { THEMES, isThemeId } from "@/lib/themes";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { APP_NAME } from "@/lib/site";
import { ThemeIcon } from "@/components/ThemeContext";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect("/l/INBOX");

  const { error } = await searchParams;
  const googleEnabled = !!process.env.GOOGLE_CLIENT_ID;
  const remembered = (await cookies()).get("mte.theme")?.value;
  const theme = THEMES[isThemeId(remembered) ? remembered : "woodland"];
  const [a, b, c, d] = theme.icons.lanes;

  return (
    <main className="felt relative flex min-h-full flex-col items-center justify-center gap-6 overflow-hidden p-4 py-10 sm:p-6">
      {/* A few of the theme's friends wandering about. */}
      <ThemeIcon icon={a} size={48} className="animate-float pointer-events-none absolute top-[12%] left-[10%] text-5xl opacity-80" />
      <ThemeIcon icon={b} size={56} className="animate-float pointer-events-none absolute right-[12%] bottom-[14%] text-6xl opacity-80 [animation-delay:-6s]" />
      <ThemeIcon icon={c} size={36} className="animate-float pointer-events-none absolute top-[18%] right-[22%] text-4xl opacity-70 [animation-delay:-10s]" />
      <ThemeIcon icon={d} size={36} className="animate-float pointer-events-none absolute bottom-[20%] left-[18%] text-4xl opacity-70 [animation-delay:-3s]" />
      <div className="paper animate-rise relative w-full max-w-md rounded-3xl border border-line p-8 shadow-[0_4px_0_var(--color-card-edge),0_30px_60px_-20px_rgb(0_0_0/0.5)]">
        <Logo size={56} className="animate-pop mb-3 hover:animate-wiggle" />
        <h1 className="text-3xl font-semibold tracking-tight text-walnut">{APP_NAME}</h1>
        <p className="mt-2 text-bark">
          One workflow for your email. Move each piece of work through your statuses, keep notes and tasks on it, and
          use your Gmail labels to see just one client or project.
        </p>
        {error && <p className="mt-4 rounded-xl bg-bad-bg px-3 py-2 text-sm text-bad-ink">{error}</p>}
        <div className="mt-6 space-y-3">
          {googleEnabled && (
            <a
              href="/api/auth/google"
              className="btn-press block rounded-2xl bg-terracotta px-4 py-2.5 text-center font-bold text-cream"
            >
              Sign in with Google
            </a>
          )}
          {googleEnabled && (
            <a href="/api/auth/google?reconnect=1" className="btn w-full">
              Google access stopped working? Reconnect it
            </a>
          )}
          {isDemoAvailable() && (
            <form action="/api/auth/demo" method="post">
              <button className="btn-press w-full rounded-2xl bg-oat px-4 py-2.5 font-bold text-bark">
                Try the demo (sample emails)
              </button>
            </form>
          )}
        </div>
      </div>

      <section className="paper animate-rise relative w-full max-w-md rounded-3xl border border-line p-6 text-sm text-bark sm:p-8">
        <h2 className="text-lg font-semibold text-walnut">What {APP_NAME} does</h2>
        <p className="mt-2">
          {APP_NAME} turns your Gmail into a workflow board, like a Trello or kanban board for email. Each piece of work
          becomes a card that moves through statuses you choose, such as Not started, Active, Waiting and Done.
        </p>
        <ul className="mt-3 list-disc space-y-1 pl-5">
          <li>Triage your inbox into statuses, and archive what&rsquo;s finished.</li>
          <li>Keep several email threads, notes and next actions together on one card.</li>
          <li>Use your Gmail labels to see just one client or project.</li>
          <li>See what&rsquo;s waiting for a reply, what&rsquo;s due today and what&rsquo;s gone quiet.</li>
          <li>Optionally link Google Calendar meetings to a card.</li>
        </ul>
        <h2 className="mt-5 text-lg font-semibold text-walnut">Why it uses Google APIs</h2>
        <p className="mt-2">
          The app&rsquo;s only purpose is to organise your own email and meetings for you. You sign in with Google, and
          it uses:
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            <strong>Gmail</strong>, to show your threads and labels on the board, and, when you ask, to add or remove a
            label, archive a thread or move it to Trash, and to edit and send your drafts.
          </li>
          <li>
            <strong>Google Calendar</strong> (optional), to link a meeting to a card or create one from a card.
          </li>
          <li>
            <strong>Your name, email address and profile picture</strong>, to sign you in.
          </li>
        </ul>
        <h2 className="mt-5 text-lg font-semibold text-walnut">What it never does</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>It never sends an email unless you press Send, and never permanently deletes a sent or received one.</li>
          <li>It never sells or shares your data, or uses it for advertising.</li>
          <li>
            It uses no AI. Your Google data is never sent to AI services or used to train AI models.
          </li>
          <li>
            It doesn&rsquo;t create, edit or generate images, and never uses Google APIs or Google data to make
            AI-generated non-consensual intimate imagery (NCII) or any other sexual or intimate imagery.
          </li>
        </ul>
        <p className="mt-3">
          <Link href="/privacy" className="font-semibold text-terracotta hover:underline">
            Privacy policy
          </Link>
          {" · "}
          <Link href="/terms" className="font-semibold text-terracotta hover:underline">
            Terms of service
          </Link>
        </p>
      </section>
    </main>
  );
}
