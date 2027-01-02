"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { attachDraft, deleteDraft, saveDraft, sendDraft } from "@/app/drafts";
import { fetchDrafts, fetchLooseDrafts, openDraft, refreshEmails } from "@/lib/reads";
import type { DraftDetail, DraftInput, DraftProblem, DraftSummary } from "@/lib/draftTypes";
import { gmailLink, shortDate } from "@/lib/format";
import { filledFrom, mustChooseFrom } from "@/lib/sendFrom";
import type { BoardEmail } from "@/lib/types";
import { GmailIcon } from "./GmailIcon";
import { AddButton, ConfirmButton, Section } from "./ui";

const OFFLINE = "Couldn't reach the app. Your text is still here: try again.";
const RECHECK_MS = 15_000;

// The unsent emails on a card (its own replies and new ones attached to it, an
// agent's among them): asked for as the card opens, and when the tab comes back.
export function useCardDrafts(cardId: string, onCard: (e: BoardEmail) => void) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [error, setError] = useState("");
  const update = useRef(onCard);
  useEffect(() => {
    update.current = onCard;
  });
  const refreshCard = useCallback(async () => {
    const r = await refreshEmails([cardId]).catch(() => null);
    const card = r?.emails.find((e) => e.threadId === cardId);
    if (card) update.current(card);
  }, [cardId]);
  const reload = useCallback(async () => {
    const r = await fetchDrafts(cardId).catch(() => null);
    if (!r) return;
    setError(r.error ?? "");
    if (r.error) return;
    setDrafts(r.drafts);
    if (r.settle) void refreshCard(); // one was sent from Gmail: it's an email now
  }, [cardId, refreshCard]);
  useEffect(() => {
    let last = Date.now();
    void reload();
    const back = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < RECHECK_MS) return;
      last = Date.now();
      void reload();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [reload]);
  return { drafts, error, reload, refreshCard };
}
export type CardDrafts = ReturnType<typeof useCardDrafts>;

export function Drafts({ cardId, box, right, initialDraftId, onSent }: { cardId: string; box: CardDrafts; right: string[]; initialDraftId?: string; onSent: () => void }) {
  const [open, setOpen] = useState<string | null>(initialDraftId ?? null);
  const [said, setSaid] = useState<{ text: string; warn?: boolean } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  // Opened from a link: once only, so a reload doesn't bring it back.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("draft")) return;
    url.searchParams.delete("draft");
    window.history.replaceState(null, "", url);
  }, []);
  return (
    <>
      {(box.drafts.length > 0 || said || box.error) && (
        <Section id="drafts" title="Drafts" count={box.drafts.length}>
          {said && (
            <p role="status" className={`mb-2 text-sm font-semibold ${said.warn ? "text-bad-ink" : "text-ink"}`}>
              {said.warn ? "⚠ " : "✓ "}
              {said.text}
            </p>
          )}
          {box.error && <p className="mb-2 text-sm text-bad-ink">{box.error}</p>}
          <ul className="space-y-2">
            {box.drafts.map((d) => {
              const wrong = right.length > 0 && !!d.from && !right.includes(d.from);
              return (
                <li key={d.id} className="box rounded-lg border border-line px-3 py-2 text-sm">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 font-semibold break-words text-walnut">{d.subject || "(no subject)"}</span>
                    <span className="shrink-0 text-xs text-muted">{shortDate(d.date)}</span>
                  </div>
                  <p className="text-xs break-words text-bark">
                    To {d.to || "no one yet"}
                    {d.isNew && " · new email"}
                  </p>
                  <p className={`text-xs break-all ${wrong ? "font-semibold text-bad-ink" : "text-bark"}`}>
                    {wrong && "⚠ "}From {d.from || "not set"}
                    {wrong && `, not ${right.join(" or ")}`}
                  </p>
                  {d.snippet && <p className="mt-1 line-clamp-2 text-ink">{d.snippet}</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      onClick={() => {
                        setSaid(null);
                        setOpen(d.id);
                      }}
                      className="btn btn-add"
                    >
                      Review and send
                    </button>
                    <a href={gmailLink(d.threadId)} target="_blank" rel="noreferrer" className="btn">
                      <GmailIcon />Gmail
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {open && (
        <DraftEditor
          key={open}
          cardId={cardId}
          draftId={open}
          onClose={close}
          onChanged={box.reload}
          onDone={(text, sent, warn) => {
            setOpen(null);
            setSaid({ text, warn });
            void box.reload();
            if (sent) void box.refreshCard().then(onSent);
          }}
        />
      )}
    </>
  );
}

// ---------- one draft, open ----------

type Fields = Pick<DraftInput, "to" | "cc" | "bcc" | "subject">;
const PAGE = "html{background:#fff}body{margin:12px;font:16px/1.5 system-ui,sans-serif;color:#1e293b;overflow-wrap:break-word;outline:none;min-height:8em}img{max-width:100%;height:auto}";
const page = (html: string, editable: boolean) =>
  `<!doctype html><html><head><base target="_blank"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${PAGE}</style></head><body${editable ? ' contenteditable="true"' : ""}>${html}</body></html>`;

function DraftEditor({
  cardId,
  draftId,
  onClose,
  onChanged,
  onDone,
}: {
  cardId: string;
  draftId: string;
  onClose: () => void;
  onChanged: () => void; // saved: the list may read differently
  onDone: (said: string, sent: boolean, warn?: boolean) => void;
}) {
  const [draft, setDraft] = useState<DraftDetail | null>(null);
  const [round, setRound] = useState(0); // the text is put in afresh: loaded or saved
  const [fields, setFields] = useState<Fields>({ to: "", cc: "", bcc: "", subject: "" });
  const [text, setText] = useState("");
  const [from, setFrom] = useState("");
  const [chosen, setChosen] = useState(false);
  const [busy, setBusy] = useState<"" | "load" | "save" | "send" | "delete">("load");
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [saved, setSaved] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [showQuote, setShowQuote] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const start = useRef(""); // the text as the browser first wrote it out, to tell whether it was touched
  const working = useRef(false); // set at once, unlike state: the second click of two stops here

  const take = useCallback((d: DraftDetail) => {
    start.current = "";
    setDraft(d);
    setRound((n) => n + 1);
    setFields({ to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject });
    setText(d.own);
    const can = (a: string) => d.addresses.some((x) => x.address === a);
    const fill = filledFrom(d.sendFrom, d.from);
    setFrom(can(fill) ? fill : "");
    setChosen(false);
  }, []);

  const load = useCallback(async () => {
    setBusy("load");
    const r = await openDraft(cardId, draftId).catch((): DraftProblem => ({ error: "Couldn't open the draft. Try again." }));
    setBusy("");
    if ("error" in r) return setProblem(r);
    setProblem(null);
    take(r.draft);
  }, [cardId, draftId, take]);
  useEffect(() => void load(), [load]);

  // The text as it is now; undefined when it hasn't been touched, so it's left exactly as it was.
  const words = useCallback((): string | undefined => {
    if (!draft || draft.format === "locked") return undefined;
    if (draft.format === "text") return text === draft.own ? undefined : text;
    const body = frame.current?.contentDocument?.body;
    if (!body || !start.current || body.innerHTML === start.current) return undefined;
    const copy = body.cloneNode(true) as HTMLElement;
    // Pictures shown in place go back to being the draft's own.
    copy.querySelectorAll("img[data-cid]").forEach((img) => {
      img.setAttribute("src", `cid:${img.getAttribute("data-cid")}`);
      img.removeAttribute("data-cid");
    });
    return copy.innerHTML;
  }, [draft, text]);

  const dirty = useCallback(
    () => !!draft && (words() !== undefined || (["to", "cc", "bcc", "subject"] as const).some((k) => fields[k] !== draft[k]) || (chosen && from !== draft.from)),
    [draft, words, fields, chosen, from],
  );
  const close = useCallback(() => {
    if (working.current) return;
    if (dirty()) setLeaving(true);
    else onClose();
  }, [dirty, onClose]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    const hold = (e: BeforeUnloadEvent) => {
      if (!dirty() && !working.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("keydown", esc);
    window.addEventListener("beforeunload", hold);
    return () => {
      window.removeEventListener("keydown", esc);
      window.removeEventListener("beforeunload", hold);
    };
  }, [close, dirty]);

  // Back from Gmail: has it changed there meanwhile?
  const version = draft?.version;
  useEffect(() => {
    if (!version) return;
    let live = true;
    let last = Date.now();
    const check = async () => {
      if (document.visibilityState !== "visible" || working.current || Date.now() - last < 3_000) return;
      last = Date.now();
      const r = await openDraft(cardId, draftId).catch(() => null);
      if (!live || !r || working.current) return;
      if ("error" in r) {
        if (r.gone) setProblem(r);
      } else if (r.draft.version !== version) setProblem({ changed: true, error: "This draft was changed in Gmail while you had it open. Nothing here has been saved or sent." });
    };
    const run = () => void check();
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      live = false;
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [cardId, draftId, version]);

  const input = (): DraftInput | null => {
    if (!draft) return null;
    const own = words();
    if (own && draft.format === "html" && /<img\b[^>]*\bsrc\s*=\s*["']?(?:data|blob):/i.test(own)) {
      setProblem({ error: "A picture pasted here wouldn't reach them. Take it out, and add it in Gmail instead." });
      return null;
    }
    return { cardId, draftId, version: draft.version, ...fields, own, from, fromChosen: chosen };
  };
  const run = async (kind: "save" | "send" | "delete", go: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(kind);
    setProblem(null);
    setSaved(false);
    try {
      await go();
    } catch {
      setProblem({ error: kind === "send" ? "The app didn't answer, so it may or may not have gone. Your text is still here. Press Send again: it can't be sent twice." : OFFLINE });
    }
    working.current = false;
    setBusy("");
  };
  const save = () =>
    run("save", async () => {
      const v = input();
      if (!v) return;
      const picked = { from, chosen };
      // Not picked yet: the address on it stays as it was.
      const r = await saveDraft({ ...v, from: mustChoose && !chosen ? "" : from });
      if ("error" in r) return setProblem(r);
      take(r.draft);
      if (picked.chosen) {
        setFrom(picked.from);
        setChosen(true);
      }
      setSaved(true);
      onChanged();
    });
  const send = () =>
    run("send", async () => {
      const v = input();
      if (!v) return;
      const r = await sendDraft(v);
      if ("error" in r) return setProblem(r);
      onDone(r.note ?? `Sent from ${r.from}`, true, !!r.note);
    });
  const remove = () =>
    run("delete", async () => {
      if (!draft) return;
      const r = await deleteDraft(cardId, draftId, draft.version);
      if ("error" in r) return setProblem(r);
      onDone("Draft deleted", false);
    });
  const copy = () => {
    const own = draft?.format === "html" ? (frame.current?.contentDocument?.body.innerText ?? "") : text;
    void navigator.clipboard?.writeText(own);
  };

  const right = draft?.sendFrom ?? [];
  const unusable = (right.length || !draft?.from ? right : [draft.from]).filter((a) => !draft?.addresses.some((x) => x.address === a));
  const mustChoose = !!draft && (mustChooseFrom(right, draft.from) || unusable.length > 0);
  const now = draft?.from ? ` The draft is from ${draft.from}.` : "";
  const pick = (a: string) => {
    setFrom(a);
    setChosen(!!a);
    // The signature goes with the address, as it does in Gmail.
    const sign = frame.current?.contentDocument?.querySelector(".gmail_signature");
    if (a && a !== from && sign) sign.innerHTML = draft?.addresses.find((x) => x.address === a)?.signature ?? "";
  };
  const stopped = !!problem?.changed || !!problem?.gone;
  const canSend = !!draft && !busy && !stopped && !!from && (!mustChoose || chosen) && !!(fields.to + fields.cc + fields.bcc).trim();
  const newTopic = !!draft && !draft.isNew && fields.subject.trim() !== draft.subject.trim();
  const field = (key: keyof Fields, label: string) => (
    <label className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-sm text-muted">{label}</span>
      {/* 16px on a phone: smaller, and iOS zooms the page in. */}
      <input
        value={fields[key]}
        onChange={(e) => setFields((f) => ({ ...f, [key]: e.target.value }))}
        inputMode={key === "subject" ? undefined : "email"}
        autoCapitalize={key === "subject" ? undefined : "none"}
        autoComplete="off"
        className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-base md:text-sm"
      />
    </label>
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center md:items-start md:p-3 md:pt-[4vh]">
      <div className="dialog-backdrop animate-fade-in absolute inset-0" onClick={close} />
      <div role="dialog" aria-modal="true" aria-label="Draft" className="dialog relative flex h-dvh w-full flex-col overflow-hidden rounded-none! md:h-[90vh] md:max-w-3xl md:rounded-3xl!">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 className="min-w-0 flex-1 truncate text-base font-bold text-walnut">{draft && !draft.isNew ? "Reply draft" : "Draft"}</h2>
          {draft && (
            <a href={gmailLink(draft.threadId)} target="_blank" rel="noreferrer" className="btn">
              <GmailIcon />Gmail
            </a>
          )}
          <button onClick={close} className="btn">
            Close
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
          {!draft && busy === "load" && <p className="text-sm text-muted">Opening the draft…</p>}
          {draft && (
            <>
              {field("to", "To")}
              {field("cc", "Cc")}
              {(draft.bcc || fields.bcc) && field("bcc", "Bcc")}
              {field("subject", "Subject")}
              {newTopic && <p className="text-xs text-bad-ink">With a different subject, Gmail may start a new conversation rather than reply in this one.</p>}
              {draft.format === "html" ? (
                // No scripts run in here; the page only reads the text back out.
                <iframe
                  key={round}
                  ref={frame}
                  sandbox="allow-same-origin"
                  srcDoc={page(draft.own, true)}
                  onLoad={() => (start.current = frame.current?.contentDocument?.body.innerHTML ?? "")}
                  title="Your email"
                  className="min-h-56 w-full flex-1 shrink-0 rounded-xl border border-line-strong bg-white"
                />
              ) : (
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  readOnly={draft.format === "locked"}
                  aria-label="Your email"
                  className="field min-h-56 w-full flex-1 shrink-0 resize-none rounded-xl px-3 py-2 text-base"
                />
              )}
              {draft.format === "locked" && <p className="text-xs text-muted">This one&rsquo;s text can only be changed in Gmail. You can still change the rest and send it.</p>}
              {draft.quoted.replace(/<[^>]*>/g, "").trim() && (
                <div className="shrink-0">
                  <button onClick={() => setShowQuote((v) => !v)} aria-expanded={showQuote} className="btn">
                    {showQuote ? "Hide quoted text" : "··· show quoted text"}
                  </button>
                  <span className="ml-2 text-xs text-muted">Sent with it, unchanged</span>
                  {showQuote &&
                    (draft.format === "html" ? (
                      <iframe sandbox="" srcDoc={page(draft.quoted, false)} title="Quoted text" className="mt-2 h-64 w-full rounded-xl border border-line bg-white" />
                    ) : (
                      <pre className="mt-2 max-h-64 overflow-y-auto font-sans text-sm whitespace-pre-wrap text-bark">{draft.quoted}</pre>
                    ))}
                </div>
              )}
              {draft.files.length > 0 && (
                <p className="shrink-0 text-sm break-words text-bark">
                  📎 {draft.files.map((f) => `${f.name} (${f.size >= 1_048_576 ? `${(f.size / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`})`).join(", ")}
                </p>
              )}
            </>
          )}
        </div>

        {/* Who it's from stays beside Send, whatever is scrolled or typed above. */}
        <div className="border-t border-line-strong px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {problem && (
            <div role="alert" className="mb-2 text-sm font-semibold text-bad-ink">
              {problem.error}
              {stopped && draft && (
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  <button onClick={copy} className="btn">
                    Copy my text
                  </button>
                  {problem.changed && (
                    <button onClick={() => void load()} className="btn btn-warn">
                      Load Gmail&rsquo;s version (drops my changes)
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
          {leaving && (
            <div role="alert" className="mb-2 flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
              Close without saving your changes?
              <button onClick={onClose} className="btn btn-danger">
                Discard changes
              </button>
              <button onClick={() => setLeaving(false)} className="btn">
                Keep editing
              </button>
            </div>
          )}
          {draft && (
            <>
              {mustChoose && !chosen && !stopped && (
                <div className="mb-2 text-sm text-ink">
                  <p className="font-semibold break-words text-bad-ink">
                    {unusable.length
                      ? `⚠ This would go from ${unusable.join(" or ")}, but Gmail isn't set up to send from it. Choose another.`
                      : right.length === 1
                        ? `⚠ This card's mail goes from ${right[0]}, but the draft is from ${draft.from}. Which should it be?`
                        : right.length
                          ? `⚠ This card's labels send from different addresses.${now} Choose one.`
                          : `This card has no set address.${now} Choose who it's from.`}
                  </p>
                  {right.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {[...new Set([...right, draft.from])]
                        .filter((a) => draft.addresses.some((x) => x.address === a))
                        .map((a) => (
                          <button key={a} onClick={() => pick(a)} className="btn max-w-full break-all">
                            Use {a}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-0 flex-1 basis-72 items-center gap-2">
                  <span className="shrink-0 text-sm font-semibold text-walnut">From</span>
                  {/* The address is written out over the picker, so a long one wraps rather than being cut off. */}
                  <span className="field relative flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-2 text-sm font-semibold focus-within:outline-2 focus-within:outline-terracotta">
                    <span aria-hidden className="min-w-0 flex-1 break-all">{(mustChoose && !chosen ? "" : from) || "Choose…"}</span>
                    <span aria-hidden className="text-xs text-muted">▾</span>
                    <select
                      value={mustChoose && !chosen ? "" : from}
                      onChange={(e) => pick(e.target.value)}
                      disabled={!!busy}
                      className="absolute inset-0 h-full w-full cursor-pointer text-base opacity-0"
                    >
                      {(mustChoose || !from) && <option value="">Choose…</option>}
                      {draft.addresses.map((a) => (
                        <option key={a.address} value={a.address}>
                          {a.address}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
                <div className="flex flex-1 items-center gap-2 sm:flex-none">
                  <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={remove} />
                  <span className="flex-1" />
                  <button onClick={() => void save()} disabled={!!busy || stopped} className="btn px-3 py-1.5 text-sm disabled:opacity-50">
                    {busy === "save" ? "Saving…" : saved ? "Saved ✓" : "Save"}
                  </button>
                  <button onClick={() => void send()} disabled={!canSend} className="btn btn-add px-5 py-1.5 text-sm disabled:opacity-50">
                    {busy === "send" ? "Sending…" : "Send"}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ---------- attaching one ----------

// A new email in Gmail's drafts, put on this card before it's sent.
export function AttachDraft({ cardId, onCard, onAttached }: { cardId: string; onCard: (e: BoardEmail) => void; onAttached: () => void }) {
  const [list, setList] = useState<DraftSummary[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const show = async () => {
    setOpen(true);
    setList(null);
    setError("");
    const r = await fetchLooseDrafts(cardId).catch(() => ({ drafts: [], error: "Couldn't load your drafts. Try again." }));
    setError(r.error ?? "");
    setList(r.drafts);
  };
  if (!open) return <AddButton label="Attach a draft" onClick={() => void show()} title="Put an unsent Gmail draft on this card" />;
  return (
    <div className="w-full space-y-1">
      <div className="flex items-center gap-2 text-sm font-semibold text-walnut">
        <span className="flex-1">Drafts not on a card</span>
        <button onClick={() => setOpen(false)} className="btn">
          Cancel
        </button>
      </div>
      {list === null && <p className="text-sm text-muted">Loading…</p>}
      {list?.length === 0 && !error && <p className="text-sm text-muted">None.</p>}
      {list?.map((d) => (
        <div key={d.id} className="flex items-center gap-2 rounded-lg px-2 py-1 text-sm">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-walnut">{d.subject || "(no subject)"}</span>
            <span className="block truncate text-xs text-muted">
              To {d.to || "no one yet"} · {shortDate(d.date)}
            </span>
          </span>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              const r = await attachDraft(cardId, d.threadId).catch(() => ({ error: "Couldn't reach the app. Try again.", card: undefined }));
              setBusy(false);
              if (r.error || !r.card) return setError(r.error ?? "Couldn't attach that draft.");
              onCard(r.card);
              onAttached();
              setOpen(false);
            }}
            className="btn btn-add shrink-0 disabled:opacity-50"
          >
            Attach
          </button>
        </div>
      ))}
      {error && <p className="text-sm text-bad-ink">{error}</p>}
    </div>
  );
}
