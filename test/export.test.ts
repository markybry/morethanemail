import { inflateSync } from "zlib";
import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { exportToken, readExportToken } from "@/lib/cardExport";
import { GET } from "@/app/api/export/[token]/route";
import { connect, testUser } from "./mcp";

process.env.SESSION_SECRET ??= "x".repeat(40);

// One email with two files on it, standing in for Gmail (demo mail has none).
vi.mock("@/lib/mail", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mail")>();
  const file = (filename: string, mimeType: string, attachmentId: string, size: number) => ({ filename, mimeType, size, url: "", attachmentId, isImage: false });
  const thread = {
    threadId: "att-1",
    subject: "Lease renewal – signed copy",
    messages: [
      { id: "m1", from: "Jo Reid <jo@example.com>", to: "you@example.com", date: "2026-12-01T10:00:00Z", subject: "Lease renewal", html: null, text: "Here's the lease to sign. 👍", attachments: [file("lease.pdf", "application/pdf", "a1", 9), file("notes.txt", "text/plain", "a2", 5)] },
      { id: "m2", from: "Jo Reid <jo@example.com>", to: "you@example.com", date: "2026-12-02T10:00:00Z", subject: "Re: Lease renewal", html: null, text: "Signed copy attached.\n\nOn 1 Dec, you wrote:\n> old text", attachments: [file("lease.pdf", "application/pdf", "a3", 9)] },
    ],
  };
  return {
    ...real,
    getThread: async (user: Parameters<typeof real.getThread>[0], id: string) => (id === "att-1" ? thread : real.getThread(user, id)),
    threadAttachments: async (user: Parameters<typeof real.threadAttachments>[0], id: string) =>
      id === "att-1" ? thread.messages.flatMap((m) => m.attachments.map((a) => ({ name: a.filename, type: a.mimeType, size: a.size }))) : real.threadAttachments(user, id),
    getAttachmentBytes: async (_u: unknown, _m: string, id: string) => {
      if (id === "a2") return Buffer.from("hello");
      if (id === "a3") throw new Error("Gmail said no");
      return Buffer.from("%PDF-fake");
    },
  };
});

// The text drawn in a PDF made by pdf-lib (its content streams are deflated,
// and standard-font text is written as hex).
function pdfText(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf).toString("latin1");
  let out = "";
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
    } catch {
      body = m[1];
    }
    for (const t of body.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) out += Buffer.from(t[1], "hex").toString("latin1") + "\n";
  }
  return out;
}

async function download(url: string) {
  const token = url.split("/api/export/")[1];
  const res = await GET(new Request(url), { params: Promise.resolve({ token }) });
  return { res, files: res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {} };
}

describe("MCP: export a card", () => {
  it("gives a link to a zip of the card's PDF and every attachment", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Flat 3 lease", description: "Renew the lease for Flat 3." });
    await call("add_task", { card_id: card, title: "Send signed lease back", owner: "me" });
    await call("add_note", { card_id: card, text: "Rent stays at £950." });
    await call("update_brief", { card_id: card, where_its_at: "Signed, filed.", decisions: { add: ["Two-year term"] } });
    await call("add_email", { card_id: card, thread_id: "att-1" });

    const got = await call<{ download_url: string; file: string; contains: { attachments: string[] }; note?: string }>("export_card", { card_id: card });
    expect(got.download_url).toMatch(/\/api\/export\/[^/]+$/);
    expect(got.contains.attachments).toHaveLength(3);
    expect(got.note).toMatch(/isn't done/);

    const { res, files } = await download(got.download_url);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const folder = got.file.replace(/\.zip$/, "");
    const names = Object.keys(files).sort();
    expect(names).toEqual(
      [`${folder}/${folder}.pdf`, `${folder}/attachments/2026-12-01 lease.pdf`, `${folder}/attachments/2026-12-01 notes.txt`, `${folder}/not included.txt`].sort(),
    );
    expect(new TextDecoder().decode(files[`${folder}/attachments/2026-12-01 notes.txt`])).toBe("hello");
    // The one Gmail wouldn't give is named, not silently dropped.
    expect(new TextDecoder().decode(files[`${folder}/not included.txt`])).toMatch(/2026-12-02 lease\.pdf: Gmail said no/);

    const pdf = files[`${folder}/${folder}.pdf`];
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    const text = pdfText(pdf);
    for (const want of ["Flat 3 lease", "Renew the lease for Flat 3.", "Send signed lease back", "Rent stays at £950.", "Signed, filed.", "Two-year term", "Here's the lease to sign.", "Signed copy attached.", "2026-12-01 lease.pdf"])
      expect(text).toContain(want);
    expect(text).not.toContain("old text"); // quoted history is cut: the earlier message is there in full
    await close();
  });

  it("refuses a link that's been changed or has run out", async () => {
    const { token } = exportToken("u1", "c1");
    expect(readExportToken(token)).toEqual({ userId: "u1", cardId: "c1" });
    expect(readExportToken(token.slice(0, -2) + "xx")).toBeNull();
    expect(readExportToken(exportToken("u1", "c1", Date.now() - 2 * 60 * 60 * 1000).token)).toBe("expired");
    const res = await GET(new Request("http://x/api/export/nope"), { params: Promise.resolve({ token: "nope.nope" }) });
    expect(res.status).toBe(404);
  });
});
