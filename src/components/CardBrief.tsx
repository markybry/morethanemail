"use client";

import { useState } from "react";
import { addLink, deleteLink, updateBrief } from "@/app/actions";
import type { BriefPatch } from "@/lib/brief";
import { BRIEF_STALE_DAYS, briefAgeDays } from "@/lib/briefOps";
import { margoCases, readCaseUrl } from "@/lib/margo";
import type { BoardEmail, ThreadSnapshot } from "@/lib/types";
import { shortDate, shortDay } from "@/lib/format";
import { AddButton, EditableText, Section } from "./ui";

// The card's brief: where it's at, who it's waiting on, what's been decided and
// what to watch out for. (Its files show in the card's Files section.) Each
// part saves on its own; the footer says when it last changed and by whom.
// Saves part of the brief and puts the result on the card.
function useSaveBrief(email: BoardEmail, onChange: (e: BoardEmail) => void) {
  const [error, setError] = useState("");
  const save = async (patch: BriefPatch) => {
    setError("");
    try {
      const b = await updateBrief(email.threadId, patch);
      onChange({
        ...email,
        summary: b.whereItsAt,
        brief: { waitingOn: b.waitingOn, waitingSince: b.waitingSince, waitingUntil: b.waitingUntil, chasedAt: b.chasedAt, chaseAt: b.chaseAt, decisions: b.decisions, watch: b.watch, files: b.files, updatedAt: b.updatedAt, updatedBy: b.updatedBy },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save. Try again.");
      throw e;
    }
  };
  return { save, error };
}

// The brief's files: shown apart, in the card's Files section with its links and meetings.
export function BriefFiles({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const { save, error } = useSaveBrief(email, onChange);
  return (
    <Section id="brief-files" title="Documents" count={email.brief.files.length}>
      <Files files={email.brief.files} onAdd={(f) => save({ files: { add: [f] } })} onRemove={(loc) => save({ files: { remove: [loc] } })} />
      {error && <p className="mt-1 text-sm text-bad-ink">{error}</p>}
    </Section>
  );
}

export function CardBrief({ email, snapshot, onChange }: { email: BoardEmail; snapshot: ThreadSnapshot; onChange: (e: BoardEmail) => void }) {
  const { save, error } = useSaveBrief(email, onChange);
  const { brief } = email;
  const age = briefAgeDays(brief.updatedAt);
  // Still being worked on (in a list, not finished) and not touched for a while.
  const stale = age !== null && age > BRIEF_STALE_DAYS && !!email.homeId && !email.done;
  const [open, setOpen] = useState<Set<Part>>(new Set()); // parts opened to add to

  // What's filled in shows as text; what isn't is a "+" to add it, all on one row.
  const hasWhere = !!email.summary.trim() || open.has("where");
  const hasWaiting = !!brief.waitingOn || !!brief.waitingUntil || open.has("waiting");
  // With a case in Margo, decisions and things to watch are kept there: what's
  // here already still shows, but there's no adding to it.
  const cases = margoCases(email.links);
  const inMargo = cases.length > 0;
  const hasDecided = brief.decisions.length > 0 || (!inMargo && open.has("decided"));
  const hasWatch = brief.watch.length > 0 || (!inMargo && open.has("watch"));
  const show = (part: Part) => setOpen((prev) => new Set(prev).add(part));
  const hide = (part: Part) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.delete(part);
      return next;
    });

  return (
    <Section title="Brief">
      <div className="space-y-3">
        {(inMargo || open.has("margo")) && (
          <Cases email={email} snapshot={snapshot} adding={open.has("margo")} onDone={() => hide("margo")} onChange={onChange} />
        )}
        {hasWhere && (
          <div>
            <Label>Where it&apos;s at</Label>
            <EditableText
              label="where it's at"
              value={email.summary}
              placeholder={inMargo ? "Where the conversation is, in a line or two…" : "The situation now, in a line or two…"}
              startEditing={open.has("where") && !email.summary.trim()}
              onDone={() => hide("where")}
              onSave={(v) => save({ whereItsAt: v })}
            />
          </div>
        )}
        {hasWaiting && (
          <Waiting
            key={`${brief.waitingOn}|${brief.waitingSince}`}
            who={brief.waitingOn}
            since={brief.waitingSince}
            until={brief.waitingUntil}
            startEditing={open.has("waiting")}
            onDone={() => hide("waiting")}
            onSave={save}
          />
        )}
        {hasDecided && (
          <Items
            label="Decided"
            hint="Decided already: not to be reopened"
            items={brief.decisions}
            placeholder="Add a decision…"
            adding={!inMargo && open.has("decided")}
            onDone={() => hide("decided")}
            onAdd={(v) => save({ decisions: { add: [v] } })}
            onRemove={(v) => save({ decisions: { remove: [v] } })}
          />
        )}
        {hasWatch && (
          <Items
            label="Watch"
            hint="Tone, sensitivities, things not to do"
            items={brief.watch}
            placeholder="Add something to watch…"
            tone="warn"
            adding={!inMargo && open.has("watch")}
            onDone={() => hide("watch")}
            onAdd={(v) => save({ watch: { add: [v] } })}
            onRemove={(v) => save({ watch: { remove: [v] } })}
          />
        )}
        <div className="flex flex-wrap gap-1.5">
          {!hasWhere && <AddButton label="Where it's at" onClick={() => show("where")} title="The situation now, in a line or two" />}
          {!hasWaiting && <AddButton label="Waiting on" onClick={() => show("waiting")} title='Who the ball is with: a person, an organisation, or "me"' />}
          {!inMargo && !open.has("decided") && <AddButton label="Decision" onClick={() => show("decided")} title="Decided already: not to be reopened" />}
          {!inMargo && !open.has("watch") && <AddButton label="Watch" onClick={() => show("watch")} title="Tone, sensitivities, things not to do" />}
          {!open.has("margo") && <AddButton label="Margo case" onClick={() => show("margo")} title="Link the case in Margo this is about: decisions and things to watch are kept there" />}
        </div>
        {error && <p className="text-sm text-bad-ink">{error}</p>}
        {stale ? (
          <p className="rounded-xl bg-warn-bg px-2.5 py-1.5 text-xs font-semibold text-warn-ink">
            Brief updated {age} days ago{brief.updatedBy ? ` by ${brief.updatedBy}` : ""}: is it still right?
          </p>
        ) : (
          brief.updatedAt && (
            <p className="text-xs text-muted" title={new Date(brief.updatedAt).toLocaleString()}>
              Updated {age === 0 ? "today" : age === 1 ? "yesterday" : `${age} days ago`}
              {brief.updatedBy ? ` by ${brief.updatedBy}` : ""}
            </p>
          )
        )}
      </div>
    </Section>
  );
}

type Part = "where" | "waiting" | "decided" | "watch" | "margo";

// The cases in Margo this card is the correspondence for, each a link to it.
function Cases({ email, snapshot, adding, onDone, onChange }: { email: BoardEmail; snapshot: ThreadSnapshot; adding: boolean; onDone: () => void; onChange: (e: BoardEmail) => void }) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const cases = margoCases(email.links);
  const add = async () => {
    setError("");
    if (!readCaseUrl(url)) return setError("Paste the address of a case's page in Margo.");
    try {
      const res = await addLink(snapshot, url.trim(), title);
      if (!res.link) return setError(res.error ?? "Couldn't save the link.");
      const link = res.link;
      onChange({ ...email, links: [...email.links.filter((l) => l.id !== link.id), link] });
      setUrl("");
      setTitle("");
      onDone();
    } catch {
      setError("Couldn't save. Try again.");
    }
  };
  const remove = async (linkId: string) => {
    setError("");
    try {
      await deleteLink(linkId);
      onChange({ ...email, links: email.links.filter((l) => l.id !== linkId) });
    } catch {
      setError("Couldn't save. Try again.");
    }
  };
  return (
    <div>
      <Label hint="Background, decisions, things to watch and incidents are kept in Margo">{cases.length > 1 ? "Cases in Margo" : "Case in Margo"}</Label>
      {cases.length > 0 && (
        <ul className="mb-1.5 space-y-1">
          {cases.map((c) => (
            <li key={c.linkId} className="group flex items-start gap-2 rounded-lg bg-row px-2.5 py-1 text-sm">
              <a href={c.url} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 font-semibold break-words text-walnut hover:text-terracotta">
                {c.title || "Open the case"} ↗
              </a>
              <button
                onClick={() => void remove(c.linkId)}
                className="btn btn-icon shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
                aria-label={`Unlink the case ${c.title}`}
                title="Unlink it from this card (the case stays in Margo)"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            onDone();
          }}
          className="flex flex-wrap gap-1.5"
        >
          <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="The case's address in Margo" aria-label="The case's address in Margo" className="field min-w-0 flex-[2] basis-40 rounded-xl px-2.5 py-1 text-sm" />
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What it's about" aria-label="What the case is about" className="field min-w-0 flex-1 basis-28 rounded-xl px-2.5 py-1 text-sm" />
          <button disabled={!url.trim()} className="btn btn-add btn-icon" aria-label="Link the case">
            +
          </button>
          <button type="button" onClick={onDone} className="btn text-sm">
            Cancel
          </button>
        </form>
      )}
      {error && <p className="mt-1 text-sm text-bad-ink">{error}</p>}
    </div>
  );
}

const Label = ({ children, hint }: { children: React.ReactNode; hint?: string }) => (
  <div className="mb-1 text-xs font-bold tracking-wide text-muted uppercase" title={hint}>
    {children}
  </div>
);

// Who it's waiting on, since when, and a date it hangs on: one line to read,
// opened to change.
function Waiting({
  who,
  since,
  until,
  startEditing,
  onDone,
  onSave,
}: {
  who: string;
  since: string | null;
  until: string | null;
  startEditing: boolean;
  onDone: () => void;
  onSave: (p: BriefPatch) => Promise<void>;
}) {
  const [editing, setEditing] = useState(startEditing);
  const [name, setName] = useState(who);
  const day = since?.slice(0, 10) ?? "";
  const commitName = () => {
    if (name.trim() !== who) void onSave({ waitingOn: name.trim() }).catch(() => {});
  };
  const close = () => {
    commitName();
    setEditing(false);
    onDone();
  };
  if (!editing)
    return (
      <div className="group relative">
        <Label hint='Who the ball is with: a person, an organisation, or "me"'>Waiting on</Label>
        <p onClick={() => setEditing(true)} className="cursor-text rounded-lg py-0.5 pr-8 text-sm text-ink hover:bg-row">
          {who ? <span className="font-semibold text-walnut">{who}</span> : <span className="text-muted">No one</span>}
          {who && since && <span className="text-bark"> since {shortDay(since)}</span>}
          {until && <span className="text-bark"> · until {shortDay(until)}</span>}
        </p>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="btn btn-icon absolute top-4 right-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
          aria-label="Edit who it's waiting on"
          title="Edit who it's waiting on"
        >
          ✎
        </button>
      </div>
    );
  return (
    <div>
      <Label hint='Who the ball is with: a person, an organisation, or "me"'>Waiting on</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          autoFocus={!who}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.preventDefault();
              setName(who);
              setEditing(false);
              onDone();
            }
          }}
          placeholder="Who? A person, an organisation, or me"
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1 text-sm"
        />
        {who && (
          <>
            <span className="text-xs text-muted">since</span>
            <input
              type="date"
              value={day}
              onChange={(e) => void onSave({ waitingSince: e.target.value || null }).catch(() => {})}
              className="field rounded-xl px-2 py-1 text-sm"
              title={since ? `Waiting since ${shortDate(since)}` : "Since when"}
            />
            <button onClick={() => void onSave({ waitingOn: "" }).catch(() => {})} className="btn btn-icon" aria-label="No longer waiting" title="No longer waiting">
              ✕
            </button>
          </>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5" title="A date it hangs on: an appointment, a deadline">
        <span className="text-xs text-muted">until</span>
        <input
          type="date"
          value={until?.slice(0, 10) ?? ""}
          onChange={(e) => void onSave({ waitingUntil: e.target.value || null }).catch(() => {})}
          className="field rounded-xl px-2 py-1 text-sm"
          aria-label="Waiting until"
        />
        {until && (
          <button onClick={() => void onSave({ waitingUntil: null }).catch(() => {})} className="btn btn-icon" aria-label="No date" title="No date">
            ✕
          </button>
        )}
        <button type="button" onClick={close} className="btn ml-auto text-sm">
          Done
        </button>
      </div>
    </div>
  );
}

// A short list: each item with ✕ to take it off; a line to add one when asked for.
function Items({
  label,
  hint,
  items,
  placeholder,
  tone,
  adding,
  onDone,
  onAdd,
  onRemove,
}: {
  label: string;
  hint: string;
  items: string[];
  placeholder: string;
  tone?: "warn";
  adding: boolean;
  onDone: () => void;
  onAdd: (v: string) => Promise<void>;
  onRemove: (v: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  return (
    <div>
      <Label hint={hint}>{label}</Label>
      {items.length > 0 && (
        <ul className="mb-1.5 space-y-1">
          {items.map((it) => (
            <li key={it} className={`group flex items-start gap-2 rounded-lg px-2.5 py-1 text-sm ${tone === "warn" ? "bg-warn-bg text-warn-ink" : "bg-row text-ink"}`}>
              <span className="min-w-0 flex-1">{tone === "warn" ? "⚠ " : "✓ "}{it}</span>
              <button
                onClick={() => void onRemove(it).catch(() => {})}
                className="btn btn-icon shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
                aria-label={`Take off: ${it}`}
                title="Take it off"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const v = draft.trim();
            if (!v) return;
            void onAdd(v).then(() => setDraft(""), () => {});
          }}
          className="flex gap-1.5"
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            // Left empty, the line goes again (another can be added with its +).
            onBlur={() => !draft.trim() && onDone()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setDraft("");
                onDone();
              }
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            className="field min-w-0 flex-1 rounded-xl px-2.5 py-1 text-sm"
          />
          <button disabled={!draft.trim()} className="btn btn-add btn-icon" aria-label={`Add to ${label}`}>
            +
          </button>
        </form>
      )}
    </div>
  );
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);

// Where the files are: a label and a place (a link when it's a web address).
function Files({
  files,
  onAdd,
  onRemove,
}: {
  files: { label: string; location: string }[];
  onAdd: (f: { label: string; location: string }) => Promise<void>;
  onRemove: (location: string) => Promise<void>;
}) {
  const [label, setLabel] = useState("");
  const [location, setLocation] = useState("");
  return (
    <div>
      <p className="mb-1 text-xs text-muted">A Drive path, web address or folder on your computer.</p>
      {files.length > 0 && (
        <ul className="mb-1.5 space-y-1">
          {files.map((f) => (
            <li key={f.location || f.label} className="flex items-center gap-2 rounded-lg bg-row px-2.5 py-1 text-sm">
              <span className="min-w-0 flex-1 truncate" title={f.location}>
                📄{" "}
                {isUrl(f.location) ? (
                  <a href={f.location} target="_blank" rel="noreferrer noopener" className="font-semibold text-walnut hover:text-terracotta">
                    {f.label || f.location}
                  </a>
                ) : (
                  <>
                    <span className="font-semibold text-ink">{f.label}</span>
                    {f.location && <span className="text-muted"> · {f.location}</span>}
                  </>
                )}
              </span>
              <button onClick={() => void onRemove(f.location || f.label).catch(() => {})} className="btn btn-icon shrink-0" aria-label={`Take off ${f.label}`} title="Take it off">
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!label.trim() && !location.trim()) return;
          void onAdd({ label: label.trim(), location: location.trim() }).then(() => {
            setLabel("");
            setLocation("");
          }, () => {});
        }}
        className="flex flex-wrap gap-1.5"
      >
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="What it is" className="field min-w-0 flex-1 basis-28 rounded-xl px-2.5 py-1 text-sm" />
        <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Where (link or path)" className="field min-w-0 flex-[2] basis-40 rounded-xl px-2.5 py-1 text-sm" />
        <button disabled={!label.trim() && !location.trim()} className="btn btn-add btn-icon" aria-label="Add a file">
          +
        </button>
      </form>
    </div>
  );
}
