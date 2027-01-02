import { createHash } from "crypto";
import { hasInlineReplies } from "./quoted";

// Changing a draft without rebuilding it. The raw email is handled as bytes (a
// latin1 string, one character per byte): only the user's own words and the
// headers they edited are swapped, so attachments, quoted text and threading
// headers stay exactly as Gmail had them.

type Header = { name: string; raw: string }; // raw: the whole line(s), folds included, no final line break
type Leaf = { start: number; bodyStart: number; end: number; type: string; charset: string; encoding: string; isFile: boolean };

const splitHead = (raw: string, start: number, end: number): { headEnd: number; bodyStart: number } => {
  const s = raw.slice(start, end);
  if (/^\r?\n/.test(s)) return { headEnd: start, bodyStart: start + (s[0] === "\r" ? 2 : 1) };
  const m = /\r?\n\r?\n/.exec(s);
  return m ? { headEnd: start + m.index, bodyStart: start + m.index + m[0].length } : { headEnd: end, bodyStart: end };
};

const headersOf = (head: string): Header[] =>
  head
    .split(/\r?\n(?![ \t])/)
    .filter(Boolean)
    .map((raw) => ({ name: raw.slice(0, Math.max(0, raw.indexOf(":"))).trim().toLowerCase(), raw }));
const valueOf = (hs: Header[], name: string) => {
  const h = hs.find((x) => x.name === name);
  return h ? h.raw.slice(h.raw.indexOf(":") + 1).replace(/\r?\n[ \t]+/g, " ").trim() : "";
};
const param = (value: string, name: string) => {
  const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value);
  return m ? (m[1] ?? m[2]) : "";
};

// The parts that aren't containers, with where each sits in the raw email.
function leavesOf(raw: string, start = 0, end = raw.length, depth = 0): Leaf[] {
  const { headEnd, bodyStart } = splitHead(raw, start, end);
  const hs = headersOf(raw.slice(start, headEnd));
  const contentType = valueOf(hs, "content-type") || "text/plain";
  const type = contentType.split(";")[0].trim().toLowerCase();
  const boundary = param(contentType, "boundary");
  if (type.startsWith("multipart/") && boundary && depth < 10) {
    const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const line = new RegExp(`(^|\\r?\\n)--${escaped}(--)?[ \\t]*(?=\\r?\\n|$)`, "g");
    const body = raw.slice(bodyStart, end);
    const out: Leaf[] = [];
    let from = -1;
    for (let m = line.exec(body); m; m = line.exec(body)) {
      if (from >= 0) out.push(...leavesOf(raw, bodyStart + from, bodyStart + m.index, depth + 1));
      if (m[2]) return out;
      const after = body.slice(m.index + m[0].length, m.index + m[0].length + 2);
      from = m.index + m[0].length + (after === "\r\n" ? 2 : 1);
    }
    if (from >= 0 && from < body.length) out.push(...leavesOf(raw, bodyStart + from, end, depth + 1));
    return out;
  }
  const disposition = valueOf(hs, "content-disposition");
  return [
    {
      start,
      bodyStart,
      end,
      type,
      charset: param(contentType, "charset") || "utf-8",
      encoding: valueOf(hs, "content-transfer-encoding").toLowerCase(),
      isFile: /^attachment/i.test(disposition) || /filename/i.test(disposition) || !!param(contentType, "name"),
    },
  ];
}

function textOf(raw: string, leaf: Leaf): string {
  let body = raw.slice(leaf.bodyStart, leaf.end);
  if (leaf.encoding === "base64") body = Buffer.from(body, "base64").toString("latin1");
  else if (leaf.encoding === "quoted-printable")
    body = body.replace(/[ \t]*=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  const bytes = Buffer.from(body, "latin1");
  try {
    return new TextDecoder(leaf.charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

// Where the words are. Two of a kind (Apple Mail puts text either side of a
// picture) can't be edited as one, so then the body is left to Gmail.
function bodiesOf(raw: string): { text?: Leaf; html?: Leaf; locked: boolean } {
  const parts = leavesOf(raw).filter((l) => !l.isFile);
  const text = parts.filter((l) => l.type === "text/plain");
  const html = parts.filter((l) => l.type === "text/html");
  return { text: text[0], html: html[0], locked: text.length > 1 || html.length > 1 || (!text.length && !html.length) };
}

// ---------- own words and quoted text ----------

export type Split = { before: string; own: string; quoted: string };

const HTML_QUOTE =
  /<(?:div|blockquote|span)\b[^>]*\bclass\s*=\s*["']?[^"'>]*\b(?:gmail_quote|gmail_extra|yahoo_quoted|moz-cite-prefix|protonmail_quote)\b|<(?:div|hr)\b[^>]*\bid\s*=\s*["']?(?:divRplyFwdMsg|appendonsend|stopSpelling)\b|<blockquote\b[^>]*\btype\s*=\s*["']?cite|<div\b[^>]*border-top:\s?solid #(?:E1E1E1|B5C4DF)/i;

export function splitHtml(html: string, whole = false): Split {
  const open = /<body\b[^>]*>/i.exec(html);
  const from = open ? open.index + open[0].length : 0;
  const rest = html.slice(from);
  const close = /<\/body\s*>/i.exec(rest)?.index ?? rest.length;
  let cut = whole ? close : Math.min(close, HTML_QUOTE.exec(rest)?.index ?? close);
  // Inside a table, cutting there would break the layout: all of it is edited.
  const own = rest.slice(0, cut);
  if ((own.match(/<table\b/gi)?.length ?? 0) > (own.match(/<\/table/gi)?.length ?? 0)) cut = close;
  return { before: html.slice(0, from), own: rest.slice(0, cut), quoted: rest.slice(cut) };
}

const TEXT_QUOTE = /^(?:On [^\n]{4,300}(?:\n[^\n]{0,200})?wrote:[ \t]*$|-{2,} ?(?:Original|Forwarded) message ?-{2,}|_{5,}[ \t]*$|>)/im;
// Anything of the user's own among or after the "> " lines: their answers, not the quote.
function answersInQuote(text: string): boolean {
  if (hasInlineReplies(text)) return true;
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  const first = lines.findIndex((l) => l.startsWith(">"));
  return first >= 0 && lines.slice(first).some((l) => l && !l.startsWith(">"));
}
export function splitText(text: string, whole = false): Split {
  const t = text.replace(/\r\n/g, "\n");
  const cut = whole ? -1 : t.search(TEXT_QUOTE);
  return cut < 0 ? { before: "", own: t, quoted: "" } : { before: "", own: t.slice(0, cut), quoted: t.slice(cut) };
}

export type DraftBody = { format: "html" | "text" | "locked"; own: string; quoted: string };

function splitsOf(raw: string) {
  const b = bodiesOf(raw);
  const plain = b.text ? textOf(raw, b.text) : "";
  // The user answered between the quoted lines: those are their words too, so nothing is set apart.
  const whole = answersInQuote(plain);
  return { ...b, plain: b.text && splitText(plain, whole), rich: b.html && splitHtml(textOf(raw, b.html), whole) };
}

export function readBody(raw: string): DraftBody {
  const s = splitsOf(raw);
  if (s.locked) {
    const all = s.rich ?? s.plain;
    return { format: "locked", own: s.rich ? htmlToText(all!.own) : (all?.own ?? ""), quoted: "" };
  }
  return s.rich ? { format: "html", own: s.rich.own, quoted: s.rich.quoted } : { format: "text", own: s.plain!.own, quoted: s.plain!.quoted };
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const htmlToText = (html: string): string =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\s*\r?\n\s*/g, " ")
    .replace(/<br\b[^>]*>\s*(?=<\/(div|p|li)>)/gi, "")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/(p|h[1-6]|blockquote)>/gi, "\n\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<div\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(x?)([0-9a-f]+);/gi, (m, x: string, n: string) => {
      const code = parseInt(n, x ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .replace(/&(\w+);/g, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
export const textToHtml = (text: string) =>
  `<div dir="ltr">${text.replace(/\r\n/g, "\n").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</div>`;

// An agent's words with the address's Gmail signature under them, marked as Gmail
// marks its own: Gmail only adds one to emails written there. The block is there
// even when empty, so picking another address can put that one's in.
export function signed(body: string, signature = ""): { text: string; html: string } {
  const sign = htmlToText(signature);
  // Words read back from a draft come with the signature already on.
  const words = sign.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const text = (words.length ? body.replace(/\r\n/g, "\n").replace(new RegExp(`(?:^|\\s+)(?:--\\s+)?${words.join("\\s+")}\\s*$`), "") : body).trimEnd();
  return {
    text: sign ? `${text}\n\n${sign}` : text,
    html: `${textToHtml(text)}${sign || signature ? "<br>" : ""}<div class="gmail_signature" data-smartmail="gmail_signature">${signature}</div>`,
  };
}

const base64Lines = (bytes: Buffer) => bytes.toString("base64").replace(/.{76}(?=.)/g, "$&\r\n");

function putText(raw: string, leaf: Leaf, text: string): string {
  const { headEnd } = splitHead(raw, leaf.start, leaf.end);
  const kept = headersOf(raw.slice(leaf.start, headEnd)).filter((h) => h.name !== "content-type" && h.name !== "content-transfer-encoding");
  const head = [...kept.map((h) => h.raw), `Content-Type: ${leaf.type}; charset="UTF-8"`, "Content-Transfer-Encoding: base64"].join("\r\n");
  return `${raw.slice(0, leaf.start)}${head}\r\n\r\n${base64Lines(Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8"))}${raw.slice(leaf.end)}`;
}

// The user's own words replaced, in the draft's own format.
export function writeBody(raw: string, own: string): string {
  const s = splitsOf(raw);
  if (s.locked) throw new Error("This draft's text can only be edited in Gmail.");
  const edits: { leaf: Leaf; text: string }[] = [];
  if (s.html && s.rich) edits.push({ leaf: s.html, text: s.rich.before + own + s.rich.quoted });
  if (s.text && s.plain) {
    const words = s.html ? htmlToText(own) : own;
    // With nothing quoted in the HTML, what looks quoted here is a signature's ruled line.
    const quoted = s.rich && !htmlToText(s.rich.quoted) ? "" : s.plain.quoted;
    edits.push({ leaf: s.text, text: quoted ? `${words.trimEnd()}\n\n${quoted}` : words });
  }
  // The later one first, so the earlier one's place doesn't shift.
  return edits.sort((a, b) => b.leaf.start - a.leaf.start).reduce((r, e) => putText(r, e.leaf, e.text), raw);
}

// ---------- headers ----------

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);
const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim(); // no line breaks: a header can't be slipped in

// RFC 2047, in pieces short enough for one encoded word each.
export function encodeWords(s: string): string {
  if (isAscii(s)) return s;
  const pieces: string[] = [];
  let piece = "";
  for (const ch of s) {
    if (Buffer.byteLength(piece + ch) > 42) {
      pieces.push(piece);
      piece = "";
    }
    piece += ch;
  }
  if (piece) pieces.push(piece);
  return pieces.map((p) => `=?UTF-8?B?${Buffer.from(p).toString("base64")}?=`).join("\r\n ");
}

export type Address = { name: string; address: string };
const ADDRESS = /^[^\s@<>",;:()]+@[^\s@<>",;:()]+\.[^\s@<>",;:()]+$/;

// "Sarah Chen <sarah@acme.co>, tom@x.com" as typed; says which one isn't an address.
export function readAddresses(typed: string): { list: Address[]; bad?: string } {
  const list: Address[] = [];
  for (const piece of oneLine(typed).match(/(?:"(?:\\.|[^"\\])*"|<[^>]*>|[^,;"<])+/g) ?? []) {
    const p = piece.trim();
    if (!p) continue;
    const m = /^(.*?)<([^>]*)>$/.exec(p);
    const address = (m ? m[2] : p).trim();
    const name = m ? m[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1") : "";
    if (!ADDRESS.test(address) || !isAscii(address)) return { list, bad: p };
    list.push({ name, address });
  }
  return { list };
}

export const showAddress = (a: Address) => (!a.name ? a.address : `${/^[^,;"<>@\\]+$/.test(a.name) ? a.name : `"${a.name.replace(/(["\\])/g, "\\$1")}"`} <${a.address}>`);
const addressHeader = (a: Address) => {
  const name = oneLine(a.name);
  if (!name) return a.address;
  return `${!isAscii(name) ? encodeWords(name) : /^[\w !'*+/=?-]+$/.test(name) ? name : `"${name.replace(/(["\\])/g, "\\$1")}"`} <${a.address}>`;
};
export const addressesHeader = (list: Address[]) => list.map(addressHeader).join(",\r\n ");

// Set the email's own headers; "" takes one off. Every other header stays as it was.
export function setHeaders(raw: string, set: Record<string, string>): string {
  const { headEnd, bodyStart } = splitHead(raw, 0, raw.length);
  const names = new Map(Object.keys(set).map((n) => [n.toLowerCase(), n]));
  const kept = headersOf(raw.slice(0, headEnd)).filter((h) => !names.has(h.name));
  const fresh = Object.entries(set).filter(([, v]) => v).map(([n, v]) => `${n}: ${v}`);
  return `${[...fresh, ...kept.map((h) => h.raw)].join("\r\n")}\r\n\r\n${raw.slice(bodyStart)}`;
}
export const headerOf = (raw: string, name: string) => valueOf(headersOf(raw.slice(0, splitHead(raw, 0, raw.length).headEnd)), name.toLowerCase());

export function newMessage(m: { headers: Record<string, string>; text: string; html?: string }): string {
  const boundary = `mte_${createHash("sha256").update(`${Date.now()}${Math.random()}`).digest("hex").slice(0, 24)}`;
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(Buffer.from(body.replace(/\r?\n/g, "\r\n"), "utf8"))}\r\n`;
  const raw = `MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n${part("text/plain", m.text)}${part("text/html", m.html ?? textToHtml(m.text))}--${boundary}--\r\n`;
  return setHeaders(raw, m.headers);
}

// Changes with anything in the draft, however it was changed.
export const versionOf = (messageId: string, raw: string) => `${messageId}.${createHash("sha256").update(raw, "latin1").digest("hex").slice(0, 16)}`;
