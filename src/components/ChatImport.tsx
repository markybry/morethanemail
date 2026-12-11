"use client";

import { useMemo, useState } from "react";
import { importChat } from "@/app/actions";
import { chatName, parseChat, type PastedMessage } from "@/lib/chatPaste";
import type { ChatDTO } from "@/lib/types";
import { useMail } from "./MailContext";

// Bring WhatsApp messages in: paste some (copied in WhatsApp) or load a chat
// exported from it (the .txt file; on an iPhone it comes zipped, so unzip it
// first). Importing the same history again only adds what's new.
export function ChatImport({
  chats,
  initialChat,
  labelId,
  onDone,
  onClose,
  makeCard,
  onCard,
}: {
  chats: ChatDTO[];
  initialChat?: string; // importing more into this chat
  labelId?: string; // on a label's board: a new chat starts with that label
  onDone: (chatId: string, note: string) => void;
  onClose: () => void;
  // From WhatsApp on a list: the messages become a card there (returns an error, if any).
  makeCard?: (chat: string, messages: PastedMessage[], title: string) => Promise<string | undefined>;
  // Pasted onto a card: the messages go on it (returns an error, if any).
  onCard?: (chat: string, messages: PastedMessage[]) => Promise<string | undefined>;
}) {
  const { myName } = useMail();
  const [text, setText] = useState("");
  const [name, setName] = useState(initialChat ?? "");
  const [nameTouched, setNameTouched] = useState(!!initialChat);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const locale = typeof navigator === "undefined" ? "en-GB" : navigator.language;
  const messages = useMemo(() => (text.trim() ? parseChat(text, locale) : []), [text, locale]);
  const guess = useMemo(() => chatName(messages, myName), [messages, myName]);
  const shownName = nameTouched ? name : name || guess;
  // A card's title, unless one is typed: the first message's start.
  const cardTitle = (messages[0]?.text ?? "").split(/\r?\n/)[0].slice(0, 80);
  const senders = [...new Set(messages.map((m) => m.sender).filter(Boolean))];
  const timed = messages.filter((m) => m.sentAt);
  const range =
    timed.length > 0
      ? `${new Date(timed[0].sentAt!).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} – ${new Date(
          timed[timed.length - 1].sentAt!,
        ).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`
      : "";

  const load = async (file: File) => {
    if (file.name.toLowerCase().endsWith(".zip")) return setError("That's the zipped export: open it and load the _chat.txt file inside.");
    setError("");
    setText(await file.text());
    // An export is named after the chat: "WhatsApp Chat with Sarah.txt".
    const fromFile = /WhatsApp Chat (?:with|-)\s*(.+?)\.txt$/i.exec(file.name)?.[1];
    if (fromFile && !nameTouched) {
      setName(fromFile);
      setNameTouched(true);
    }
  };

  return (
    <div className="dialog-backdrop animate-fade-in fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <form
        role="dialog"
        aria-label="Import WhatsApp messages"
        onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!messages.length) return setError("Paste some messages, or load an exported chat.");
          setBusy(true);
          setError("");
          if (onCard) {
            const err = await onCard(shownName, messages).catch(() => "Couldn't add them. Check your connection and try again.");
            setBusy(false);
            return err ? setError(err) : onClose();
          }
          if (makeCard) {
            const err = await makeCard(shownName, messages, title.trim() || cardTitle).catch(() => "Couldn't make the card. Check your connection and try again.");
            setBusy(false);
            return err ? setError(err) : onClose();
          }
          const res = await importChat(shownName, messages, labelId).catch(() => ({ error: "Couldn't import that. Check your connection and try again." }) as { error: string; chatId?: undefined });
          setBusy(false);
          if (res.error || !res.chatId) return setError(res.error ?? "Couldn't import that.");
          const added = "added" in res ? (res.added ?? 0) : 0;
          const skipped = "skipped" in res ? (res.skipped ?? 0) : 0;
          onDone(res.chatId, `${added} new message${added === 1 ? "" : "s"}${skipped ? `, ${skipped} already there` : ""}.`);
        }}
        className="dialog animate-zoom-in flex max-h-[90vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-3xl p-4 text-sm text-ink"
      >
        <div>
          <h2 className="font-display text-lg font-semibold text-walnut">💬 {onCard ? "WhatsApp messages onto this card" : makeCard ? "Card from WhatsApp" : "Import WhatsApp messages"}</h2>
          <p className="text-xs text-muted">
            In WhatsApp, select messages and copy them, then paste them here. Or export the chat (chat ⋮ or name › Export chat, without media) and load the
            .txt file. Importing again only adds new messages.
          </p>
        </div>
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="[03/12/2026, 10:15:22] Sarah: Cake's sorted for Saturday!"
          rows={7}
          className="field w-full rounded-lg px-2 py-1.5 font-mono text-xs"
        />
        <label className="btn w-fit cursor-pointer">
          Load an exported chat (.txt)
          <input type="file" accept=".txt,text/plain,.zip" className="hidden" onChange={(e) => e.target.files?.[0] && void load(e.target.files[0])} />
        </label>
        {messages.length > 0 && (
          <p className="rounded-lg bg-info-bg px-2 py-1.5 text-xs text-info-ink">
            {messages.length} message{messages.length === 1 ? "" : "s"}
            {senders.length > 0 && ` from ${senders.slice(0, 4).join(", ")}${senders.length > 4 ? "…" : ""}`}
            {range && ` · ${range}`}
            {timed.length < messages.length && ` · ${messages.length - timed.length} without a time (timed now)`}
          </p>
        )}
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-bark">Chat with (a person, or the group&apos;s name)</span>
          <input
            list="mte-chats"
            value={shownName}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            className="field w-full rounded-lg px-2 py-1"
          />
          <datalist id="mte-chats">
            {chats.map((c) => (
              <option key={c.id} value={c.name} />
            ))}
          </datalist>
        </label>
        {makeCard && (
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-bark">Card title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={cardTitle} className="field w-full rounded-lg px-2 py-1" />
          </label>
        )}
        {error && <p className="text-xs text-bad-ink">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" disabled={busy || !messages.length || !shownName.trim()} className="btn btn-add disabled:opacity-50">
            {busy ? (onCard ? "Adding…" : makeCard ? "Making…" : "Importing…") : onCard ? "Add to card" : makeCard ? "Make card" : "Import"}
          </button>
          <button type="button" onClick={onClose} className="btn">
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
