import PostalMime from "postal-mime";
import { describe, expect, it } from "vitest";
import { addressesHeader, encodeWords, headerOf, htmlToText, newMessage, readAddresses, readBody, setHeaders, showAddress, splitHtml, splitText, writeBody } from "@/lib/draftMime";

const parse = (raw: string) => PostalMime.parse(new Uint8Array(Buffer.from(raw, "latin1")));
const QUOTE = '<div class="gmail_quote gmail_quote_container"><div class="gmail_attr">On Mon, Jo wrote:<br></div><blockquote class="gmail_quote">caf=C3=A9 &amp; <b>old</b></blockquote></div>';
const FILE = Buffer.from([0, 255, 13, 10, 45, 45, 98, 200]).toString("base64");
const MIXED = [
  "Subject: Re: Lease",
  "In-Reply-To: <a@them>",
  "References: <z@them>",
  " <a@them>",
  'Content-Type: multipart/mixed; boundary="b(1)"',
  "",
  "--b(1)",
  "Content-Type: multipart/alternative; boundary=b2",
  "",
  "--b2",
  "Content-Type: text/plain; charset=UTF-8",
  "",
  "My words\r\n\r\nOn Mon, Jo Smith <jo@x.com>\r\nwrote:\r\n> old",
  "--b2",
  "Content-Type: text/html; charset=UTF-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  `<div dir=3D"ltr">My <i>words</i></div>${QUOTE.replace(/=(?!C3|A9)/g, "=3D")}`,
  "--b2--",
  "--b(1)",
  'Content-Type: application/pdf; name="lease.pdf"',
  "Content-Disposition: attachment; filename=lease.pdf",
  "Content-Transfer-Encoding: base64",
  "",
  FILE,
  "--b(1)--",
  "",
].join("\r\n");

describe("editing a draft's own words", () => {
  it("shows them apart from the quote", () => {
    const b = readBody(MIXED);
    expect(b).toMatchObject({ format: "html", own: '<div dir="ltr">My <i>words</i></div>' });
    expect(b.quoted).toContain("café &amp; <b>old</b>");
  });
  it("changes nothing else: quote, attachment, threading headers", async () => {
    const raw = writeBody(MIXED, "<div>Neue Wörter</div>");
    const m = await parse(raw);
    expect(m.html).toContain("Neue Wörter");
    expect(m.html).not.toContain("<i>words</i>");
    expect(readBody(raw).quoted).toBe(readBody(MIXED).quoted);
    expect(m.text).toMatch(/^Neue Wörter\s+On Mon, Jo Smith <jo@x\.com>\s+wrote:\s+> old/);
    expect(raw.slice(raw.indexOf("--b(1)\r\nContent-Type: application/pdf"))).toBe(MIXED.slice(MIXED.indexOf("--b(1)\r\nContent-Type: application/pdf")));
    expect(raw.slice(0, 60)).toBe(MIXED.slice(0, 60));
    expect(headerOf(raw, "References")).toBe("<z@them> <a@them>");
  });
  it("leaves the text alone when only headers change", () => {
    const raw = setHeaders(MIXED, { From: "a@b.co", Subject: "New", Cc: "" });
    expect(raw.slice(raw.indexOf("--b(1)"))).toBe(MIXED.slice(MIXED.indexOf("--b(1)")));
    expect(headerOf(raw, "In-Reply-To")).toBe("<a@them>");
    expect(raw.match(/^Subject:/gm)).toHaveLength(1);
  });
  it("handles a plain draft, an empty one, and ones it mustn't cut", async () => {
    expect((await parse(writeBody("Subject: x\r\n\r\nHi\r\n\r\n> old", "Yo"))).text).toMatch(/^Yo\s+> old/);
    expect((await parse(writeBody("Subject: x\r\n\r\n", "Yo"))).text?.trim()).toBe("Yo");
    expect(splitText("Hi\nFrom here on").quoted).toBe("");
    expect(splitHtml("<table><tr><td>a<blockquote type=cite>b</blockquote></td></tr></table>").quoted).toBe("");
    // Answers between the quoted lines are the user's words too.
    expect(readBody("Subject: x\r\n\r\nSee below\r\n> one?\r\nYes\r\n> two?\r\nNo\r\n").quoted).toBe("");
    expect(splitHtml("<html><head><style>p{}</style></head><body><p>a</p></body></html>")).toEqual({ before: "<html><head><style>p{}</style></head><body>", own: "<p>a</p>", quoted: "</body></html>" });
  });
  it("leaves a body it can't edit as one to Gmail", () => {
    const raw = 'Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\na\r\n--x\r\nContent-Type: text/plain\r\n\r\nb\r\n--x--';
    expect(readBody(raw).format).toBe("locked");
    expect(() => writeBody(raw, "z")).toThrow(/Gmail/);
  });
});

describe("addresses and headers", () => {
  it("reads what's typed, and says what's wrong", () => {
    expect(readAddresses('"Chen, Sarah" <s@a.co>, tom@x.com; Jo <j@x.com>').list).toEqual([
      { name: "Chen, Sarah", address: "s@a.co" },
      { name: "", address: "tom@x.com" },
      { name: "Jo", address: "j@x.com" },
    ]);
    expect(readAddresses("tom@x.com, sarah").bad).toBe("sarah");
    expect(readAddresses("a b@x.com").bad).toBe("a b@x.com");
    expect(readAddresses(showAddress({ name: 'O"B, x', address: "a@b.co" })).list).toEqual([{ name: 'O"B, x', address: "a@b.co" }]);
  });
  it("can't have a header slipped in", () => {
    const { list } = readAddresses("Jo\r\nBcc: evil@x.com <j@x.com>");
    expect(addressesHeader(list)).not.toMatch(/\r\n(?! )/);
  });
  it("carries accents and emoji", async () => {
    const subject = "Terhi’s café visit 🎉 and a long tail so that it needs more than one piece";
    const m = await parse(newMessage({ text: "Hé\n<b>", headers: { Subject: encodeWords(subject), To: addressesHeader([{ name: "Zoë", address: "z@x.com" }]) } }));
    expect(m.subject).toBe(subject);
    expect(m.to).toEqual([{ name: "Zoë", address: "z@x.com" }]);
    expect(m.text?.trim()).toBe("Hé\n<b>");
    expect(m.html).toContain("Hé<br>&lt;b&gt;");
  });
  it("turns HTML into plain text", () => {
    expect(htmlToText("<div>Hi<div><br></div><div>One &amp; two</div><ul><li>a</li><li>b</li></ul></div>")).toBe("Hi\n\nOne & two\n- a\n- b");
  });
});
