// Reading messages pasted from WhatsApp. What a copy or an export looks like
// depends on the phone and the country:
//   iPhone copy / export:  [03/12/2026, 10:15:22] Sarah: Cake's sorted
//   Android copy:          [10:15, 03/12/2026] Sarah: Cake's sorted
//   Android export:        03/12/2026, 10:15 - Sarah: Cake's sorted
// with 12-hour times ("10:15 am", "10:15 PM") in some countries. A line without
// a header carries on the message above it. A single message copied on its own
// has no header at all: it comes back as one message with no sender or time.

export type PastedMessage = { sender: string; sentAt: string | null; text: string };

const DATE = String.raw`(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})`;
const TIME = String.raw`(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*([aApP])\.?\s?[mM]\.?)?`;
// Invisible marks WhatsApp puts in some lines, and the narrow spaces before am/pm.
const tidy = (s: string) => s.replace(/[‎‏‪-‮⁦-⁩]/g, "").replace(/[  ]/g, " ");

const DATE_FIRST = new RegExp(String.raw`^\[?${DATE},?\s+${TIME}\]?\s*(?:-\s*)?([^:]{1,80}?):\s?([\s\S]*)$`);
const TIME_FIRST = new RegExp(String.raw`^\[${TIME},\s*${DATE}\]\s*([^:]{1,80}?):\s?([\s\S]*)$`);

type Raw = { a: number; b: number; c: number; h: number; m: number; s: number; pm: string | undefined; sender: string; text: string };

function header(line: string): Raw | null {
  let m = DATE_FIRST.exec(line);
  if (m) return { a: +m[1], b: +m[2], c: +m[3], h: +m[4], m: +m[5], s: +(m[6] ?? 0), pm: m[7], sender: m[8], text: m[9] };
  m = TIME_FIRST.exec(line);
  if (m) return { h: +m[1], m: +m[2], s: +(m[3] ?? 0), pm: m[4], a: +m[5], b: +m[6], c: +m[7], sender: m[8], text: m[9] };
  return null;
}

// Day first (03/12 is 3 December) unless the dates say otherwise, or the
// browser is set to a month-first country.
function dayFirst(raws: Raw[], locale: string): boolean {
  if (raws.some((r) => r.a <= 31 && r.a > 12)) return true;
  if (raws.some((r) => r.b > 12)) return false;
  return !/^en-(US|PH)|^(fil|es-US)/i.test(locale);
}

function toDate(r: Raw, dmy: boolean): Date | null {
  let year: number, month: number, day: number;
  if (r.a > 31) [year, month, day] = [r.a, r.b, r.c]; // 2026-12-03
  else [day, month, year] = dmy ? [r.a, r.b, r.c] : [r.b, r.a, r.c];
  if (year < 100) year += 2000;
  let hour = r.h;
  if (r.pm) {
    const pm = r.pm.toLowerCase() === "p";
    if (pm && hour < 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
  }
  const d = new Date(year, month - 1, day, hour, r.m, r.s);
  return Number.isNaN(d.getTime()) || d.getMonth() !== month - 1 ? null : d;
}

export function parseChat(text: string, locale = "en-GB"): PastedMessage[] {
  const lines = tidy(text).replace(/\r\n?/g, "\n").split("\n");
  const found: { raw: Raw | null; text: string }[] = [];
  for (const line of lines) {
    const raw = header(line);
    if (raw) found.push({ raw, text: raw.text });
    else if (found.length) found[found.length - 1].text += `\n${line}`;
    else if (line.trim()) found.push({ raw: null, text: line });
    else if (found.length === 0) continue;
  }
  const raws = found.map((f) => f.raw).filter((r): r is Raw => !!r);
  const dmy = dayFirst(raws, locale);
  const out: PastedMessage[] = [];
  for (const f of found) {
    const body = f.text.trim();
    if (!body) continue;
    if (!f.raw) {
      // Text before any header (or a message copied on its own): one message.
      if (out.length && !out[out.length - 1].sentAt) out[out.length - 1].text += `\n${body}`;
      else out.push({ sender: "", sentAt: null, text: body });
      continue;
    }
    const at = toDate(f.raw, dmy);
    out.push({ sender: f.raw.sender.trim(), sentAt: at ? at.toISOString() : null, text: body });
  }
  // Export notices ("Messages and calls are end-to-end encrypted…") have no sender.
  return out.filter((m) => !(m.sender === "" && /end-to-end encrypted/i.test(m.text) && out.length > 1));
}

// Who the chat is with: the sender who isn't the user, most often; else the first.
export function chatName(messages: PastedMessage[], myName: string): string {
  const me = myName.trim().toLowerCase().split(/\s+/)[0] ?? "";
  const counts = new Map<string, number>();
  for (const m of messages) {
    if (!m.sender) continue;
    const first = m.sender.toLowerCase().split(/\s+/)[0];
    if (me && (first === me || m.sender.toLowerCase() === "you")) continue;
    counts.set(m.sender, (counts.get(m.sender) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? messages.find((m) => m.sender)?.sender ?? "";
}
