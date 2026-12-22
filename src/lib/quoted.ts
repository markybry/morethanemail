// An email's own words, without the earlier messages it quotes. Long threads
// repeat the whole history in every reply, so reading them whole runs to
// hundreds of thousands of characters. No server code: tested on its own.

// Lines that start the quoted part, in the common mail apps.
const QUOTE_HEADERS = [
  /^On .{4,200}(wrote|écrit|schrieb):\s*$/i, // Gmail, Apple Mail: "On Tue, 9 Dec 2026 at 12:06, Sarah <...> wrote:"
  /^-{2,}\s*Original Message\s*-{2,}\s*$/i, // Outlook (older)
  /^_{5,}\s*$/, // Outlook's rule above "From: ... Sent: ..."
  /^From:\s.+$/i, // Outlook's header block, when followed by Sent: or Date:
  /^Sent from my (iPhone|iPad|Android|mobile)/i,
];

export function stripQuoted(text: string): string {
  // Answers written between the quoted lines would go with them: kept whole.
  if (hasInlineReplies(text)) return text.trim();
  return cutQuoted(text).kept || text.trim(); // nothing but a quote (a bare forward): kept whole
}

// Someone answered inside the message they were quoting: their own lines sit
// between "> " lines, or below a quote with nothing above it, or they say so.
const SAYS_SO = /\b(see|find|added|put|written|answered|replied|responded|responses?|repl(y|ies)|answers?|comments?|notes?)\b[^.\n]{0,40}\b(in-?line|below in|in (red|blue|green|bold|capitals|caps)|in the (body|text) of|within your|under each|next to each|against each)\b/i;
export function hasInlineReplies(text: string): boolean {
  const { kept, quoted } = cutQuoted(text);
  if (!quoted.length) return false;
  if (kept && SAYS_SO.test(kept)) return true;
  const isQuote = (l: string) => l.startsWith(">");
  const first = quoted.findIndex(isQuote);
  if (first < 0) return false;
  let last = first;
  quoted.forEach((l, i) => isQuote(l) && (last = i));
  const own = (from: number, to: number) => quoted.slice(from, to).some((l) => l && !isQuote(l) && !QUOTE_HEADERS.some((re) => re.test(l)));
  return own(first, last) || (!kept && own(last + 1, quoted.length));
}

function cutQuoted(text: string): { kept: string; quoted: string[] } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      // A run of "> " lines to the end (or nearly) is the quote.
      const rest = lines.slice(i).filter((l) => l.trim());
      if (rest.filter((l) => l.trim().startsWith(">")).length >= rest.length * 0.8) {
        end = i;
        break;
      }
      continue;
    }
    const header = QUOTE_HEADERS.findIndex((re) => re.test(line));
    if (header < 0) continue;
    // "From:" only counts when Outlook's "Sent:"/"Date:" follows close by.
    if (header === 3 && !lines.slice(i + 1, i + 4).some((l) => /^(Sent|Date):\s/i.test(l.trim()))) continue;
    end = i;
    break;
  }
  return { kept: lines.slice(0, end).join("\n").trim(), quoted: lines.slice(end).map((l) => l.trim()) };
}
