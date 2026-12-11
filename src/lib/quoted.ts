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
  const kept = lines.slice(0, end).join("\n").trim();
  // A message that is nothing but a quote (a bare forward): keep it whole.
  return kept || text.trim();
}
