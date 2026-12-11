import "server-only";

// The text inside an attachment, for agents to read: PDF, Word (.docx), Excel
// and other spreadsheets, emails (.eml), and plain text, CSV, HTML. A scanned
// PDF is pictures of pages: it comes back with no text, and says so.

export type AttachmentText = { kind: string; text: string; note?: string };

const MAX = 100_000;
const clip = (text: string): { text: string; note?: string } =>
  text.length > MAX ? { text: text.slice(0, MAX), note: `Cut at ${MAX} of ${text.length} characters.` } : { text };
const tidy = (s: string) => s.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const fromHtml = (html: string) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"');

const ext = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

export async function attachmentText(bytes: Buffer, filename: string, mimeType: string): Promise<AttachmentText> {
  const e = ext(filename);
  const type = mimeType.toLowerCase();

  if (type === "application/pdf" || e === "pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text, totalPages } = await extractText(pdf, { mergePages: true });
    const t = tidy(Array.isArray(text) ? text.join("\n\n") : text);
    if (!t) return { kind: "pdf", text: "", note: `${totalPages} page${totalPages === 1 ? "" : "s"} with no text in them: probably scanned, so the text can't be read.` };
    return { kind: "pdf", ...clip(t) };
  }

  if (e === "docx" || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: bytes });
    return { kind: "word", ...clip(tidy(value)) };
  }

  if (["xlsx", "xlsm", "xls", "ods"].includes(e) || type.includes("spreadsheet") || type === "application/vnd.ms-excel") {
    const XLSX = await import("xlsx");
    const book = XLSX.read(bytes, { type: "buffer" });
    const sheets = book.SheetNames.map((name) => `## ${name}\n${XLSX.utils.sheet_to_csv(book.Sheets[name], { blankrows: false })}`);
    return { kind: "spreadsheet", ...clip(tidy(sheets.join("\n\n"))) };
  }

  if (e === "eml" || type === "message/rfc822") {
    const { default: PostalMime } = await import("postal-mime");
    const m = await PostalMime.parse(bytes);
    const who = (a?: { name?: string; address?: string } | null) => (a ? (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? "")) : "");
    const head = [
      `From: ${who(m.from)}`,
      `To: ${(m.to ?? []).map((a) => who(a as { name?: string; address?: string })).join(", ")}`,
      `Date: ${m.date ?? ""}`,
      `Subject: ${m.subject ?? ""}`,
      m.attachments?.length ? `Attachments: ${m.attachments.map((a) => a.filename ?? "unnamed").join(", ")}` : "",
    ].filter(Boolean);
    return { kind: "email", ...clip(tidy(`${head.join("\n")}\n\n${m.text ?? fromHtml(m.html ?? "")}`)) };
  }

  if (e === "doc") return { kind: "word (old format)", text: "", note: "An old .doc file: its text can't be read here. A .docx or PDF copy could be." };

  if (type.startsWith("text/") || ["txt", "csv", "tsv", "md", "json", "xml", "html", "htm", "ics", "vcf"].includes(e)) {
    const raw = bytes.toString("utf8");
    return { kind: e || type, ...clip(tidy(type === "text/html" || e === "html" || e === "htm" ? fromHtml(raw) : raw)) };
  }

  if (type.startsWith("image/")) return { kind: "image", text: "", note: "An image: there's no text to read in it here." };
  return { kind: type || e || "file", text: "", note: "This kind of file can't be read as text here." };
}
