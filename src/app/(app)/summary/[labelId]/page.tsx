import Link from "next/link";
import { notFound } from "next/navigation";
import { happenedOn } from "@/lib/cardExport";
import { labelSummary } from "@/lib/labelSummary";
import { requireUser } from "@/lib/session";

// Everything under one label on a page (see lib/labelSummary), to read before a call.
export default async function LabelSummaryPage({ params }: { params: Promise<{ labelId: string }> }) {
  await requireUser();
  const labelId = decodeURIComponent((await params).labelId);
  const s = await labelSummary(labelId);
  if (!s) notFound();
  const board = `/l/${encodeURIComponent(labelId)}`;
  const card = (id: string) => `${board}?thread=${encodeURIComponent(id)}`;
  const num = (n: number | null) => (n !== null ? `#${n}` : "Card");
  const parts = s.name.split("/");

  return (
    <div className="board-bg h-full overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <header className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl leading-tight font-bold break-words text-ink">{parts.join(" › ")}</h1>
            <p className="text-sm text-muted">As of {happenedOn(s.at)}</p>
          </div>
          <Link href={board} className="btn">
            Open the board
          </Link>
          <a href={`/api/summary/${encodeURIComponent(labelId)}`} download className="btn">
            Download PDF
          </a>
        </header>

        <Part title="Where things stand" empty={!s.cards.length && "No cards on the board under this label."}>
          <ul className="divide-y divide-line">
            {s.cards.map((c) => (
              <li key={c.id} className={`py-2.5 first:pt-0 last:pb-0 ${c.done ? "opacity-60" : ""}`}>
                <div className="flex items-baseline gap-2">
                  <Link href={card(c.id)} className="min-w-0 flex-1 font-semibold break-words text-walnut hover:underline">
                    <span className="text-muted">{num(c.number)}</span> {c.title}
                  </Link>
                  <span className="shrink-0 rounded-full bg-info-bg px-2 py-0.5 text-xs font-semibold text-info-ink">{c.list}</span>
                </div>
                {c.where && <p className="mt-0.5 text-sm break-words whitespace-pre-line text-ink">{c.where}</p>}
                {!c.done && c.waitingOn && (
                  <p className="mt-0.5 text-sm text-bark">
                    Waiting on <span className="font-semibold">{c.waitingOn}</span>
                    {c.since && ` since ${happenedOn(c.since, false)}`}
                    {c.until && `, until ${happenedOn(c.until, false)}`}
                  </p>
                )}
                {c.chase && <p className="mt-0.5 text-sm font-semibold text-bad-ink">Chase: {c.chase}</p>}
                {!c.done && c.next && <p className="mt-0.5 text-sm text-bark">Next: {c.next}</p>}
              </li>
            ))}
          </ul>
        </Part>

        <div className="grid gap-4 md:grid-cols-2">
          <Part title="Who owes what" empty={!s.owed.length && "Nothing outstanding."}>
            <div className="space-y-3">
              {s.owed.map((o) => (
                <section key={o.who}>
                  <h3 className="text-sm font-bold break-words text-walnut">{o.who}</h3>
                  <ul className="mt-1 space-y-1 text-sm">
                    {o.items.map((i, n) => (
                      <li key={n} className="break-words text-ink">
                        <Link href={card(i.cardId)} className="text-muted hover:underline">
                          {num(i.number)}
                        </Link>{" "}
                        {i.text}
                        {i.due && <span className={i.late ? "font-semibold text-bad-ink" : "text-muted"}> · {i.late ? "was due" : "by"} {happenedOn(i.due, false)}</span>}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </Part>
          <Part title="Dates" empty={!s.dates.length && "No dates set."}>
            <ul className="space-y-1.5 text-sm">
              {s.dates.map((d, n) => (
                <li key={n} className="break-words text-ink">
                  <span className={`font-semibold ${d.late ? "text-bad-ink" : "text-walnut"}`}>{happenedOn(d.at, d.time)}</span>{" "}
                  <Link href={card(d.cardId)} className="text-muted hover:underline">
                    {num(d.number)}
                  </Link>{" "}
                  {d.text}
                </li>
              ))}
            </ul>
          </Part>
        </div>

        <Part title="What's happened" empty={!s.timeline.length && "Nothing yet."}>
          <ol className="space-y-1.5 border-l-2 border-line pl-3 text-sm">
            {s.timeline.map((t, n) => (
              <li key={n} className="break-words text-ink">
                <span className="text-xs whitespace-nowrap text-muted">{happenedOn(t.at)}</span>{" "}
                <Link href={card(t.cardId)} className="text-muted hover:underline">
                  {num(t.number)}
                </Link>{" "}
                <span className="font-semibold text-walnut">{t.who}</span> <span className="line-clamp-4 whitespace-pre-line">{t.text}</span>
              </li>
            ))}
          </ol>
        </Part>
      </div>
    </div>
  );
}

function Part({ title, empty, children }: { title: string; empty: string | false; children: React.ReactNode }) {
  return (
    <section className="paper rounded-2xl border border-line p-4">
      <h2 className="mb-2 font-display text-lg font-bold text-ink">{title}</h2>
      {empty ? <p className="text-sm text-muted">{empty}</p> : children}
    </section>
  );
}
