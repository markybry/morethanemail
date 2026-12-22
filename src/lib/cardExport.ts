import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { db } from "./db";
import { appUrl } from "./google";
import { requireUser } from "./session";
import { board, cardFor, cardLabelIds, labelNames, listName, listOf } from "./cardOps";
import { isLocalThread } from "./format";
import { getAttachmentBytes, getThread, mailErrorMessage } from "./mail";
import { stripQuoted } from "./quoted";
import { relatedTo } from "./relations";

// A card exported whole, for keeping once it's done: a zip holding a PDF of
// everything on it (brief, description, tasks, notes, chat, every email in
// full, links, meetings, history) and every file attached to its emails.
// Agents get a link to it from export_card; the link is signed and lasts an
// hour, so it opens in any browser without signing in.

// ---------- the link ----------

export const EXPORT_TTL_MS = 60 * 60 * 1000;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to at least 32 characters");
  return s;
}
const sign = (payload: string) => createHmac("sha256", secret()).update(`export:${payload}`).digest("base64url");

export function exportToken(userId: string, cardId: string, now = Date.now()) {
  const expires = now + EXPORT_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ u: userId, c: cardId, e: expires })).toString("base64url");
  return { token: `${payload}.${sign(payload)}`, expires: new Date(expires) };
}

export function readExportToken(token: string): { userId: string; cardId: string } | "expired" | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (want.length !== given.length || !timingSafeEqual(want, given)) return null;
  try {
    const { u, c, e } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u: string; c: string; e: number };
    if (typeof u !== "string" || typeof c !== "string" || typeof e !== "number") return null;
    return e < Date.now() ? "expired" : { userId: u, cardId: c };
  } catch {
    return null;
  }
}

export const exportUrl = (token: string) => `${appUrl()}/api/export/${token}`;

// ---------- what's on the card ----------

type ExportFile = {
  path: string; // where it sits in the zip
  name: string;
  type: string;
  size: number;
  from: string;
  date: string;
  messageId: string;
  attachmentId?: string;
  data?: string; // a tiny inline part, as a data: URL
};
type ExportThread = {
  threadId: string;
  subject: string;
  labels: string[];
  error?: string; // Gmail couldn't give it
  messages: { from: string; to: string; date: string; text: string; files: string[] }[];
};
export type CardExport = Exclude<Awaited<ReturnType<typeof gatherCard>>, string>;

const textOf = (m: { text: string | null; html: string | null }) =>
  (
    m.text ??
    (m.html ?? "")
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const safeName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "file";

// The zip's name: the card's number and title.
export const exportName = (number: number | null, title: string) => safeName(`${number !== null ? `${number} ` : ""}${title}`);

// Everything on a card, with each email in full. Runs as the user (runAs).
export async function gatherCard(cardId: string) {
  const b = await board();
  const user = await requireUser();
  const e = await cardFor(user.id, cardId);
  if (typeof e === "string") return e;
  const lane = listOf(b, e.threadId);
  const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: user.id, threadId: e.threadId } }, select: { id: true } });
  const history = await db.activity.findMany({
    where: { userId: user.id, emailId: row.id },
    orderBy: { createdAt: "asc" },
    select: { kind: true, detail: true, actor: true, createdAt: true },
  });

  // Every file gets its own name in the zip: the day it came, then its own name.
  const used = new Set<string>();
  const place = (date: string, name: string) => {
    const base = `${date.slice(0, 10)} ${safeName(name)}`;
    const dot = base.lastIndexOf(".");
    const [stem, ext] = dot > 11 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
    let path = `attachments/${base}`;
    for (let i = 2; used.has(path.toLowerCase()); i++) path = `attachments/${stem} (${i})${ext}`;
    used.add(path.toLowerCase());
    return path;
  };

  const files: ExportFile[] = [];
  const threads: ExportThread[] = [];
  // Oldest first, as a record reads.
  for (const t of [...e.threads].filter((x) => !isLocalThread(x.threadId)).reverse()) {
    const labels = labelNames(b, t.labelIds);
    try {
      const detail = await getThread(user, t.threadId);
      if (!detail) {
        threads.push({ threadId: t.threadId, subject: t.subject, labels, error: "Gmail no longer has this email.", messages: [] });
        continue;
      }
      threads.push({
        threadId: t.threadId,
        subject: detail.subject,
        labels,
        messages: detail.messages.map((m) => ({
          from: m.from,
          to: m.to,
          date: m.date,
          text: stripQuoted(textOf(m)),
          files: m.attachments.map((a) => {
            const path = place(m.date, a.filename);
            files.push({
              path,
              name: a.filename,
              type: a.mimeType,
              size: a.size,
              from: m.from,
              date: m.date,
              messageId: m.id,
              attachmentId: a.attachmentId,
              data: a.attachmentId ? undefined : a.url,
            });
            return path;
          }),
        })),
      });
    } catch (err) {
      threads.push({ threadId: t.threadId, subject: t.subject, labels, error: mailErrorMessage(err), messages: [] });
    }
  }

  return {
    user,
    id: e.threadId,
    number: e.number,
    title: e.title,
    list: lane ? listName(b.lanes, lane) : null,
    state: lane ? (e.done ? "Done (on the board)" : "On the board") : e.done ? "Archived (done)" : e.hidden ? "Off the board" : "Not on the board",
    labels: labelNames(b, cardLabelIds(e)),
    brief: { ...e.brief, whereItsAt: e.summary },
    description: e.local ? e.snippet : "",
    tickets: e.tickets,
    tasks: e.tasks,
    related: await relatedTo(user.id, e.threadId),
    links: e.links,
    events: e.events,
    notes: e.notes,
    chat: e.messages,
    threads,
    files,
    history: history.map((h) => ({ kind: h.kind, detail: h.detail, by: h.actor, at: h.createdAt.toISOString() })),
  };
}

// ---------- the PDF ----------

const when = (iso: string | null | undefined, time = true) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", ...(time ? { timeStyle: "short" } : {}) });
};
const sizeOf = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const gmailLink = (threadId: string) => `https://mail.google.com/mail/u/0/#all/${threadId}`;

const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 50;
const INK = rgb(0.12, 0.12, 0.14);
const MUTED = rgb(0.42, 0.42, 0.46);
const LINE = rgb(0.8, 0.8, 0.83);

// Lays text out down A4 pages: wrapping, page breaks, headings. The standard
// PDF fonts only have Western European letters: anything else (emoji, other
// scripts) becomes its plain letter where there is one, or "?".
class Writer {
  private page!: PDFPage;
  private y = 0;
  private constructor(
    readonly doc: PDFDocument,
    private fonts: { regular: PDFFont; bold: PDFFont; italic: PDFFont },
    private chars: Set<number>,
  ) {
    this.newPage();
  }

  static async create() {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const fonts = { regular, bold: await doc.embedFont(StandardFonts.HelveticaBold), italic: await doc.embedFont(StandardFonts.HelveticaOblique) };
    return new Writer(doc, fonts, new Set(regular.getCharacterSet()));
  }

  private newPage() {
    this.page = this.doc.addPage([A4.w, A4.h]);
    this.y = A4.h - MARGIN;
  }

  private clean(s: string) {
    let out = "";
    for (const ch of s.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[  -  ]/g, " ").replace(/[​-‍⁠﻿]/g, "")) {
      const cp = ch.codePointAt(0)!;
      if (ch === "\n" || this.chars.has(cp)) out += ch;
      else if (/\p{Extended_Pictographic}|[️\u{1f3fb}-\u{1f3ff}]/u.test(ch)) continue;
      else {
        const plain = ch.normalize("NFKD").replace(/\p{M}/gu, "");
        out += plain && [...plain].every((c) => this.chars.has(c.codePointAt(0)!)) ? plain : "?";
      }
    }
    return out;
  }

  private wrap(text: string, font: PDFFont, size: number, width: number): string[] {
    const lines: string[] = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(/(?<=\s)/)) {
        const tried = line + word;
        if (font.widthOfTextAtSize(tried.trimEnd(), size) <= width) {
          line = tried;
          continue;
        }
        if (line.trim()) lines.push(line.trimEnd());
        line = "";
        // A word wider than the line (a long link): broken where it runs out.
        let rest = word;
        while (font.widthOfTextAtSize(rest.trimEnd(), size) > width) {
          let n = rest.length - 1;
          while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
          lines.push(rest.slice(0, n));
          rest = rest.slice(n);
        }
        line = rest;
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  space(h: number) {
    this.y -= h;
  }

  // Room for h more points on this page, or a new one.
  keep(h: number) {
    if (this.y - h < MARGIN + 20) this.newPage();
  }

  text(s: string, o: { size?: number; font?: "regular" | "bold" | "italic"; color?: ReturnType<typeof rgb>; indent?: number; after?: number } = {}) {
    const size = o.size ?? 10;
    const font = this.fonts[o.font ?? "regular"];
    const indent = o.indent ?? 0;
    const lead = size * 1.35;
    let first: { page: PDFPage; y: number } | null = null;
    for (const line of this.wrap(this.clean(s), font, size, A4.w - 2 * MARGIN - indent)) {
      this.keep(lead);
      this.y -= lead;
      first ??= { page: this.page, y: this.y + size * 0.25 };
      if (line) this.page.drawText(line, { x: MARGIN + indent, y: this.y + size * 0.25, size, font, color: o.color ?? INK });
    }
    this.y -= o.after ?? 0;
    return first; // where its first line went
  }

  // A label and its value on one line, the label in bold.
  field(label: string, value: string | null | undefined, indent = 0) {
    if (!value) return;
    const size = 10;
    const head = this.clean(`${label}: `);
    const w = this.fonts.bold.widthOfTextAtSize(head, size);
    const lines = this.wrap(this.clean(value), this.fonts.regular, size, A4.w - 2 * MARGIN - indent - w);
    lines.forEach((line, i) => {
      this.keep(size * 1.35);
      this.y -= size * 1.35;
      if (i === 0) this.page.drawText(head, { x: MARGIN + indent, y: this.y + 2.5, size, font: this.fonts.bold, color: INK });
      if (line) this.page.drawText(line, { x: MARGIN + indent + w, y: this.y + 2.5, size, font: this.fonts.regular, color: INK });
    });
  }

  bullet(s: string, indent = 0, mark = "•") {
    // The mark beside the first line, on whichever page that landed.
    const first = this.text(s, { indent: indent + (mark.length > 1 ? 20 : 12) });
    if (first) first.page.drawText(this.clean(mark), { x: MARGIN + indent, y: first.y, size: 10, font: this.fonts.regular, color: MUTED });
  }

  heading(s: string, size = 14) {
    this.keep(size * 3.5);
    this.space(size * 0.9);
    this.text(s, { size, font: "bold", after: 3 });
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: A4.w - MARGIN, y: this.y }, thickness: 0.6, color: LINE });
    this.space(5);
  }

  rule() {
    this.keep(12);
    this.space(6);
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: A4.w - MARGIN, y: this.y }, thickness: 0.4, color: LINE });
    this.space(6);
  }

  // Page numbers and the card on every page's foot.
  async finish(foot: string) {
    const pages = this.doc.getPages();
    const font = this.fonts.regular;
    const left = this.clean(foot).slice(0, 90);
    pages.forEach((p, i) => {
      const right = `Page ${i + 1} of ${pages.length}`;
      p.drawText(left, { x: MARGIN, y: MARGIN - 22, size: 8, font, color: MUTED });
      p.drawText(right, { x: A4.w - MARGIN - font.widthOfTextAtSize(right, 8), y: MARGIN - 22, size: 8, font, color: MUTED });
    });
    return this.doc.save();
  }
}

// For other PDFs made the same way (a label's summary).
export const cardPdfWriter = () => Writer.create();
export const happenedOn = when;

// One line of the card's history, as it reads on the card.
function happened(kind: string, detail: string): string {
  const what: Record<string, string> = { moved: "moved to", ticket: "created", thread: "email added:", note: "note added:", task: "task added:", taskDone: "task done:", chased: "chased", later: "chasing put off:", replied: "heard back from", proposal: "" };
  const head = what[kind] ?? (kind === "mcp" ? "" : kind);
  return [head, detail].filter(Boolean).join(" ") || kind;
}

export async function cardPdf(c: CardExport, exportedAt = new Date()): Promise<Uint8Array> {
  const w = await Writer.create();
  const name = `${c.number !== null ? `#${c.number} ` : ""}${c.title}`;
  w.doc.setTitle(name);
  w.doc.setSubject("Card exported from More Than Email");
  w.doc.setCreator("More Than Email");
  w.doc.setCreationDate(exportedAt);

  w.text(name, { size: 20, font: "bold", after: 6 });
  w.field("List", c.list ?? "none");
  w.field("State", c.state);
  w.field("Labels", c.labels.join(", ") || "none");
  w.field("Exported", when(exportedAt.toISOString()));
  w.text(`Card id ${c.id}`, { size: 8, color: MUTED });

  const bf = c.brief;
  if (bf.whereItsAt || bf.waitingOn || bf.decisions.length || bf.watch.length || bf.files.length) {
    w.heading("Brief");
    w.field("Where it's at", bf.whereItsAt);
    if (bf.waitingOn)
      w.field("Waiting on", `${bf.waitingOn}${bf.waitingSince ? `, since ${when(bf.waitingSince, false)}` : ""}${bf.waitingUntil ? `, until ${when(bf.waitingUntil, false)}` : ""}`);
    if (bf.decisions.length) {
      w.text("Decisions", { font: "bold" });
      bf.decisions.forEach((d) => w.bullet(d, 6));
    }
    if (bf.watch.length) {
      w.text("Things to watch", { font: "bold" });
      bf.watch.forEach((d) => w.bullet(d, 6));
    }
    if (bf.files.length) {
      w.text("Files", { font: "bold" });
      bf.files.forEach((f) => w.bullet(`${f.label}: ${f.location}`, 6));
    }
    if (bf.updatedAt) w.text(`Brief last updated ${when(bf.updatedAt)}${bf.updatedBy ? ` by ${bf.updatedBy}` : ""}`, { size: 8, color: MUTED });
  }

  if (c.description.trim()) {
    w.heading("Description");
    w.text(c.description);
  }

  if (c.tickets.length) {
    w.heading("Tickets linked in");
    for (const t of c.tickets) {
      w.text(t.title, { font: "bold" });
      if (t.text.trim()) w.text(t.text, { indent: 12, after: 4 });
    }
  }

  if (c.tasks.length) {
    w.heading(`Tasks (${c.tasks.filter((t) => t.done).length} of ${c.tasks.length} done)`);
    for (const t of c.tasks) {
      const extra = [t.dueDate ? `due ${when(t.dueDate, t.dueTime)}` : "", t.owner ? `owner: ${t.owner}` : ""].filter(Boolean).join(", ");
      w.bullet(`${t.title}${extra ? `  (${extra})` : ""}`, 0, t.done ? "[x]" : "[ ]");
      if (t.notes.trim()) w.text(t.notes, { indent: 20, color: MUTED });
    }
  }

  if (c.related.length) {
    w.heading("Related cards");
    c.related.forEach((r) => w.bullet(`${r.number !== null ? `#${r.number} ` : ""}${r.title} (${r.state}${r.list ? `, ${r.list}` : ""})${r.note ? `: ${r.note}` : ""}`));
  }

  if (c.links.length) {
    w.heading("Links");
    c.links.forEach((l) => w.bullet(l.title && l.title !== l.url ? `${l.title}: ${l.url}` : l.url));
  }

  if (c.events.length) {
    w.heading("Meetings");
    c.events.forEach((ev) => w.bullet(`${ev.title}, ${when(ev.start, !ev.allDay)}${ev.cancelled ? " (cancelled)" : ""}`));
  }

  if (c.notes.length) {
    w.heading("Notes");
    for (const n of [...c.notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      w.text(`${when(n.createdAt)}${n.superseded ? " (out of date)" : ""}`, { size: 8, color: MUTED });
      w.text(n.body, { color: n.superseded ? MUTED : INK, after: 6 });
    }
  }

  if (c.chat.length) {
    w.heading("WhatsApp");
    for (const m of c.chat) {
      w.text(`${m.sender}, ${when(m.sentAt)}${m.chat ? ` (${m.chat})` : ""}`, { size: 8, color: MUTED });
      w.text(m.text, { after: 4 });
    }
  }

  if (c.threads.length) {
    w.heading(`Emails (${c.threads.reduce((n, t) => n + t.messages.length, 0)} messages)`);
    c.threads.forEach((t, i) => {
      if (i) w.space(10);
      w.text(t.subject, { size: 12, font: "bold" });
      if (t.labels.length) w.field("Labels", t.labels.join(", "));
      w.text(gmailLink(t.threadId), { size: 8, color: MUTED });
      if (t.error) w.text(`Couldn't include this email: ${t.error}`, { font: "italic", color: MUTED });
      for (const m of t.messages) {
        w.rule();
        w.field("From", m.from);
        w.field("To", m.to);
        w.field("Date", when(m.date));
        if (m.files.length) w.field("Attachments", m.files.map((f) => f.replace(/^attachments\//, "")).join(", "));
        w.space(4);
        w.text(m.text || "(no text)");
      }
    });
  }

  if (c.files.length) {
    w.heading("Attachments");
    w.text("In the attachments folder beside this PDF.", { size: 9, color: MUTED, after: 2 });
    c.files.forEach((f) => w.bullet(`${f.path.replace(/^attachments\//, "")} (${sizeOf(f.size)}), from ${f.from}`));
  }

  if (c.history.length) {
    w.heading("History");
    c.history.forEach((h) => w.bullet(`${when(h.at)}  ${h.by ? `${h.by}: ` : ""}${happened(h.kind, h.detail)}`));
  }

  return w.finish(`${name}  ·  exported ${when(exportedAt.toISOString(), false)}`);
}

// ---------- the zip ----------

// Already squeezed (images, PDFs, Office files, archives): stored as they are.
const packed = (type: string, name: string) =>
  /^(image|video|audio)\/|pdf|zip|compressed|openxmlformats|opendocument|octet-stream/i.test(type) || /\.(pdf|zip|docx|xlsx|pptx|jpe?g|png|gif|heic|mp4|mov|7z|rar|gz)$/i.test(name);

// The zip, made as it's sent: the PDF first, then each attachment as Gmail
// gives it. A file Gmail won't give is listed in "not included.txt".
export function exportZip(load: () => Promise<CardExport | string>, folder: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) return controller.error(err);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      const add = (path: string, data: Uint8Array, date: string | Date, squeeze: boolean) => {
        const f = squeeze ? new ZipDeflate(`${folder}/${path}`, { level: 6 }) : new ZipPassThrough(`${folder}/${path}`);
        const t = new Date(date);
        if (!Number.isNaN(t.getTime()) && t.getFullYear() >= 1980) f.mtime = t;
        zip.add(f);
        f.push(data, true);
      };
      try {
        const c = await load();
        if (typeof c === "string") throw new Error(c);
        const now = new Date();
        add(`${folder}.pdf`, await cardPdf(c, now), now, false);
        const missing: string[] = [];
        for (const f of c.files) {
          try {
            const bytes = f.attachmentId
              ? await getAttachmentBytes(c.user, f.messageId, f.attachmentId)
              : Buffer.from((f.data ?? "").replace(/^data:[^,]*,/, ""), "base64");
            add(f.path, new Uint8Array(bytes), f.date, !packed(f.type, f.name));
          } catch (err) {
            missing.push(`${f.path}: ${err instanceof Error ? err.message : "Gmail wouldn't give it"}`);
          }
        }
        if (missing.length) add("not included.txt", new TextEncoder().encode(`These attachments couldn't be fetched from Gmail:\n\n${missing.join("\n")}\n`), now, true);
        zip.end();
      } catch (err) {
        console.error("card export failed", err);
        add("export failed.txt", new TextEncoder().encode(`The export stopped part way: ${err instanceof Error ? err.message : "unknown error"}\nTry again.\n`), new Date(), true);
        zip.end();
      }
    },
  });
}
