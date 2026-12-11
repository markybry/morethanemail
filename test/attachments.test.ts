import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { attachmentText } from "@/lib/attachmentText";
import { connect, testUser } from "./mcp";

// A one-page PDF with real text in it, written out by hand.
function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

async function tinyDocx(text: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("attachment text", () => {
  // PDF.js needs Node 22+ (the live site runs Node 24); an older local Node skips this one.
  it.skipIf(typeof (globalThis as { Iterator?: unknown }).Iterator === "undefined")("reads a PDF", async () => {
    const res = await attachmentText(tinyPdf("Late payment notice"), "notice.pdf", "application/pdf");
    expect(res.kind).toBe("pdf");
    expect(res.text).toContain("Late payment notice");
  });

  it("reads a Word document", async () => {
    const res = await attachmentText(await tinyDocx("Tenancy agreement draft"), "lease.docx", "application/octet-stream");
    expect(res).toMatchObject({ kind: "word", text: "Tenancy agreement draft" });
  });

  it("reads every sheet of a spreadsheet", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Month", "Owed"], ["Nov", 120]]), "Arrears");
    const bytes = Buffer.from(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
    const res = await attachmentText(bytes, "arrears.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.kind).toBe("spreadsheet");
    expect(res.text).toContain("## Arrears");
    expect(res.text).toContain("Nov,120");
  });

  it("reads a forwarded email", async () => {
    const eml = "From: Andy <andy@example.com>\r\nTo: Mark <m@example.com>\r\nSubject: Rent\r\nDate: Tue, 9 Dec 2026 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nPaid on Friday.\r\n";
    const res = await attachmentText(Buffer.from(eml), "fwd.eml", "message/rfc822");
    expect(res.kind).toBe("email");
    expect(res.text).toContain("Subject: Rent");
    expect(res.text).toContain("Paid on Friday.");
  });

  it("reads plain text and says when it can't read a file", async () => {
    expect((await attachmentText(Buffer.from("a,b\n1,2"), "x.csv", "text/csv")).text).toBe("a,b\n1,2");
    expect((await attachmentText(Buffer.from([0]), "photo.jpg", "image/jpeg")).note).toMatch(/image/);
    expect((await attachmentText(Buffer.from([0]), "old.doc", "application/msword")).note).toMatch(/old \.doc/);
  });
});

describe("MCP: get_attachment", () => {
  it("lists a thread's attachments, and says when there are none", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    expect(await call("get_attachment", { thread_id: "demo-1" })).toMatchObject({ attachments: [] });
    await expect(call("get_attachment", { thread_id: "demo-1", name: "x.pdf" })).rejects.toThrow(/No attachment called/);
    await close();
  });
});
