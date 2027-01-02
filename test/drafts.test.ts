import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import type { DraftDetail, DraftInput } from "@/lib/draftTypes";
import { fakeGmail } from "./fakeGmail";

let fake = fakeGmail();
vi.mock("@/lib/google", () => ({ gmailFor: () => fake.client, appUrl: () => "https://mte.example", GMAIL_SCOPE: "", CALENDAR_SCOPE: "" }));

import { attachDraft } from "@/app/drafts";
import { cardDrafts, deleteDraftFor, looseDrafts, openDraftFor, saveDraftFor, sendDraftFor } from "@/lib/drafts";
import { boardEmailsFor } from "@/lib/board";
import { getThread, summarizeThreads } from "@/lib/mail";
import { refreshEmails } from "@/app/actions";
import { runAs } from "@/lib/session";
import { headerOf, readBody } from "@/lib/draftMime";
import { connect } from "./mcp";

const reply = (from = "me@home.example", text = "My words") =>
  `From: ${from}\r\nTo: Jo <jo@them.example>\r\nSubject: Re: Lease\r\nIn-Reply-To: <t1@them>\r\nReferences: <t1@them>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n\r\nOn Mon, Jo <jo@them.example> wrote:\r\n> Hello`;

let user: User;
// A card with the thread t1 on it, labelled so it sends from `sendFrom` (none: no rule).
async function setup(sendFrom: string | null, draftFrom?: string) {
  fake = fakeGmail();
  user = await db.user.create({ data: { email: `me-${Math.random()}@home.example`, name: "Mark", sendFrom: sendFrom ? { Label_1: sendFrom } : {} } });
  fake.state.received("t1", "Jo <jo@them.example>");
  await db.email.create({ data: { userId: user.id, threadId: "t1", subject: "Lease", from: "Jo <jo@them.example>", snippet: "", date: new Date(Date.now() - 60_000), labelIds: ["Label_1"], lastSeenAt: new Date(0) } });
  const { id } = fake.state.draft(reply(draftFrom), "t1");
  return { id, d: await open(id) };
}
async function open(id: string, card = "t1"): Promise<DraftDetail> {
  const r = await openDraftFor(user, card, id);
  if ("error" in r) throw new Error(r.error);
  return r.draft;
}
const input = (d: DraftDetail, more: Partial<DraftInput> = {}): DraftInput => ({ cardId: "t1", draftId: d.id, version: d.version, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, from: d.from, ...more });

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

describe("the From check", () => {
  it("won't send from another address until the user chooses", async () => {
    const { d } = await setup("me@home.example", "mark@work.example");
    expect(d).toMatchObject({ from: "mark@work.example", sendFrom: ["me@home.example"] });
    expect(d.addresses.map((a) => a.address)).toEqual(["me@home.example", "mark@work.example"]); // not the unverified one
    // Even with the right address filled in, the user has to say so.
    for (const from of ["mark@work.example", "me@home.example"]) expect(await sendDraftFor(user, input(d, { from }))).toMatchObject({ error: expect.stringContaining("Choose") });
    expect(fake.state.sent).toHaveLength(0);
    expect(await sendDraftFor(user, input(d, { from: "me@home.example", fromChosen: true }))).toEqual({ sent: true, from: "me@home.example", threadId: "t1", note: undefined });
    expect(headerOf(fake.state.sent[0].raw, "From")).toBe("Mark <me@home.example>");
  });
  it("uses the draft's own address when nothing says what the card's is", async () => {
    const { d } = await setup(null, "mark@work.example");
    expect(d.sendFrom).toEqual([]);
    expect(await sendDraftFor(user, input(d, { from: "me@home.example" }))).toMatchObject({ error: expect.stringContaining("Choose") });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true, from: "mark@work.example" });
  });
  it("with no address set, goes by what was last sent on the card, then under its label", async () => {
    const { d } = await setup(null, "me@home.example");
    const add = (threadId: string, from: string, labelIds: string[], parentId?: string) => db.email.create({ data: { userId: user.id, threadId, subject: "S", from, snippet: "", date: new Date(), labelIds, parentId, lastSeenAt: new Date(0) } });
    await add("t7", "Mark <me@home.example>", ["Label_2"]); // another label
    await add("t8", "me@home.example", ["Label_1", "DRAFT_ONLY"]);
    expect((await open(d.id)).sendFrom).toEqual([]);
    await add("t9", "Mark <mark@work.example>", ["Label_1"]);
    const now = await open(d.id);
    expect(now.sendFrom).toEqual(["mark@work.example"]);
    expect(await sendDraftFor(user, input(now))).toMatchObject({ error: expect.stringContaining("Choose") }); // the draft says another
    const top = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: "t1" } });
    await add("t10", "me@home.example", ["Label_1"], top.id);
    expect((await open(d.id)).sendFrom).toEqual(["me@home.example"]);
  });
  it("makes the user pick when the card has two addresses", async () => {
    const { d } = await setup(null, "mark@work.example");
    await db.email.updateMany({ where: { userId: user.id }, data: { labelIds: ["Label_1", "Label_2"], historyId: "1" } });
    user = await db.user.update({ where: { id: user.id }, data: { sendFrom: { Label_1: "mark@work.example", Label_2: "me@home.example" } } });
    expect((await open(d.id)).sendFrom).toHaveLength(2);
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("Choose") });
    expect(await sendDraftFor(user, input(d, { from: "" , fromChosen: true }))).toMatchObject({ error: expect.stringContaining("Choose") });
    expect(fake.state.sent).toHaveLength(0);
  });
  it("sends straight away when they agree, but never from an unverified address", async () => {
    const { d } = await setup("me@home.example");
    expect(await sendDraftFor(user, input(d, { from: "old@pending.example", fromChosen: true }))).toMatchObject({ error: expect.stringContaining("isn't set up") });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true });
  });
  it("knows the address of an email the app hasn't stored, or stored without its labels", async () => {
    const { d } = await setup("me@home.example", "mark@work.example");
    await db.email.updateMany({ where: { userId: user.id }, data: { labelIds: [] } });
    expect((await open(d.id)).sendFrom).toEqual(["me@home.example"]);
    await db.email.deleteMany({ where: { userId: user.id } });
    expect((await open(d.id)).sendFrom).toEqual(["me@home.example"]);
  });
  it("says so if Gmail used a different address", async () => {
    const { d } = await setup("me@home.example");
    fake.state.onSend = (go) => {
      go();
      const m = fake.state.sent[0];
      m.raw = m.raw.replace(/^From: .*$/m, "From: mark@work.example");
    };
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true, from: "mark@work.example", note: expect.stringContaining("not me@home.example") });
  });
});

describe("sending once", () => {
  it("a double click sends one email", async () => {
    const { d } = await setup("me@home.example");
    fake.state.onSend = async (go) => {
      await new Promise((r) => setTimeout(r, 50));
      go();
    };
    const res = await Promise.all([1, 2, 3].map(() => sendDraftFor(user, input(d))));
    expect(res.filter((r) => "sent" in r)).toHaveLength(1);
    expect(fake.state.sent).toHaveLength(1);
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("already been sent") });
    expect(fake.state.sendOptions).toEqual([expect.objectContaining({ retry: false })]);
  });
  it("Gmail refusing keeps the draft and lets the user try again", async () => {
    const { d, id } = await setup("me@home.example");
    fake.state.onSend = () => {
      throw Object.assign(new Error("Invalid To header"), { status: 400 });
    };
    expect(await sendDraftFor(user, input(d, { own: "Edited" }))).toMatchObject({ error: expect.stringContaining("Invalid To header") });
    expect(fake.state.raw(id)).toBeTruthy();
    fake.state.onSend = undefined;
    expect(await sendDraftFor(user, input(d, { own: "Edited" }))).toMatchObject({ sent: true });
  });
  it("an answer lost after it went counts as sent", async () => {
    const { d } = await setup("me@home.example");
    fake.state.onSend = (go) => {
      go();
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    };
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true, note: undefined });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("already") });
    expect(fake.state.sent).toHaveLength(1);
  });
  it("no answer and still a draft: holds off, then can be tried again", async () => {
    const { d } = await setup("me@home.example");
    fake.state.onSend = () => {
      throw Object.assign(new Error("Backend error"), { status: 503 });
    };
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("didn't confirm") });
    fake.state.onSend = undefined;
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("being sent") });
    await db.draftSend.updateMany({ where: { userId: user.id }, data: { startedAt: new Date(Date.now() - 180_000) } });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true });
  });
  it("no answer, and gone by the next try: not sent twice", async () => {
    const { d, id } = await setup("me@home.example");
    await db.draftSend.create({ data: { userId: user.id, draftId: id, status: "unsure", startedAt: new Date(0) } });
    fake.state.remove(id);
    expect(await sendDraftFor(user, input(d))).toMatchObject({ gone: true, error: expect.stringContaining("most likely sent") });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ error: expect.stringContaining("already been sent") });
  });
  it("needs someone to send to, and real addresses", async () => {
    const { d } = await setup("me@home.example");
    expect(await sendDraftFor(user, input(d, { to: "" }))).toMatchObject({ error: expect.stringContaining("someone") });
    expect(await sendDraftFor(user, input(d, { to: "jo" }))).toMatchObject({ error: expect.stringContaining("“jo” in To") });
    expect(fake.state.sent).toHaveLength(0);
  });
});

describe("changed in Gmail meanwhile", () => {
  it("nothing is saved, sent or deleted over it", async () => {
    const { d, id } = await setup("me@home.example");
    const newer = reply("me@home.example", "Newer words from Gmail");
    fake.state.editInGmail(id, newer);
    expect(await saveDraftFor(user, input(d, { own: "Old" }))).toMatchObject({ changed: true });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ changed: true });
    expect(await deleteDraftFor(user, "t1", id, d.version)).toMatchObject({ changed: true });
    expect(fake.state.raw(id)).toBe(newer);
    expect(fake.state.sent).toHaveLength(0);
    expect(await sendDraftFor(user, input(await open(id)))).toMatchObject({ sent: true }); // read again, it can go
  });
  it("deleted there: says so", async () => {
    const { d, id } = await setup("me@home.example");
    fake.state.remove(id);
    for (const r of [await saveDraftFor(user, input(d)), await sendDraftFor(user, input(d)), await deleteDraftFor(user, "t1", id, d.version)]) expect(r).toMatchObject({ gone: true });
  });
});

describe("saving, sending and the card", () => {
  it("saves in the same conversation with the quote kept, and sends what's on screen", async () => {
    const { d, id } = await setup("me@home.example");
    const saved = await saveDraftFor(user, input(d, { own: "Better words", cc: "Sam <sam@x.com>" }));
    if ("error" in saved) throw new Error(saved.error);
    expect(saved.draft).toMatchObject({ threadId: "t1", own: expect.stringContaining("Better words"), quoted: expect.stringContaining("> Hello"), cc: "Sam <sam@x.com>" });
    expect(saved.draft.version).not.toBe(d.version);
    expect(headerOf(fake.state.raw(id)!, "In-Reply-To")).toBe("<t1@them>");
    await sendDraftFor(user, input(saved.draft, { own: "Unsaved last change" }));
    expect(readBody(fake.state.sent[0].raw)).toMatchObject({ own: expect.stringContaining("Unsaved last change"), quoted: expect.stringContaining("> Hello") });
    expect(fake.state.sent[0].threadId).toBe("t1");
  });
  it("a draft doesn't answer an email; sending it does", async () => {
    const { d } = await setup("mark@work.example", "mark@work.example");
    const card = async () => (await runAs(user.id, () => refreshEmails(["t1"]))).emails[0];
    expect(await card()).toMatchObject({ newReply: true, from: "Jo <jo@them.example>" });
    expect((await getThread(user, "t1"))).toMatchObject({ messages: [{ from: "Jo <jo@them.example>" }], drafts: [{ from: "mark@work.example" }] });
    expect(await sendDraftFor(user, input(d))).toMatchObject({ sent: true });
    // Straight away, from the app's own record; and still so once Gmail is asked.
    for (const c of [(await boardEmailsFor(user.id, [], ["t1"]))[0], await card()]) {
      expect(c.newReply).toBe(false);
      expect(c.from).toContain("mark@work.example");
    }
  });
  it("a new email is attached to a card, and stays there once sent", async () => {
    await setup("me@home.example");
    const raw = "From: me@home.example\r\nTo: new@them.example\r\nSubject: Fresh start\r\n\r\nHi";
    const { id, threadId } = fake.state.draft(raw);
    expect((await looseDrafts(user, "t1")).map((x) => x.id)).toEqual([id]);
    const res = await runAs(user.id, () => attachDraft("t1", threadId));
    expect(res.error).toBeUndefined();
    expect(res.card!.threads.map((t) => t.threadId)).toEqual(["t1"]); // a draft, not one of its emails
    expect(await looseDrafts(user, "t1")).toEqual([]);
    const { drafts, settle } = await cardDrafts(user, "t1");
    expect(drafts.find((x) => x.id === id)).toMatchObject({ isNew: true, subject: "Fresh start" });
    expect(settle).toBe(false);

    expect(await sendDraftFor(user, input(await open(id)))).toMatchObject({ sent: true, threadId });
    const [card] = await boardEmailsFor(user.id, [], ["t1"]);
    expect(card.threads.map((t) => t.threadId).sort()).toEqual(["t1", threadId].sort());
    expect(card.threads.find((t) => t.threadId === threadId)?.subject).toBe("Fresh start");
  });
  it("one sent from Gmail itself turns up on the card too", async () => {
    await setup("me@home.example");
    const { id, threadId } = fake.state.draft("From: me@home.example\r\nTo: a@b.co\r\nSubject: S\r\n\r\nHi");
    await runAs(user.id, () => attachDraft("t1", threadId));
    await fake.client.users.drafts.send({ requestBody: { id, message: { raw: "", threadId } } }, {});
    expect((await cardDrafts(user, "t1")).settle).toBe(true);
    const { emails } = await runAs(user.id, () => refreshEmails(["t1"]));
    expect(emails[0].threads.map((t) => t.threadId)).toContain(threadId);
  });
  it("deletes one, and forgets the empty conversation", async () => {
    await setup("me@home.example");
    const { id, threadId } = fake.state.draft("From: me@home.example\r\nSubject: S\r\n\r\nHi");
    await runAs(user.id, () => attachDraft("t1", threadId));
    expect(await deleteDraftFor(user, "t1", id, (await open(id)).version)).toEqual({ deleted: true });
    expect(await db.email.count({ where: { userId: user.id, threadId } })).toBe(0);
    expect(await summarizeThreads(user, ["t1"])).toHaveLength(1);
  });
  it("only a card's own drafts can be reached through it", async () => {
    await setup("me@home.example");
    const { id } = fake.state.draft("From: me@home.example\r\nSubject: S\r\n\r\nHi");
    expect(await openDraftFor(user, "t1", id)).toMatchObject({ error: expect.stringContaining("isn't on this card") });
  });
});

describe("agents", () => {
  type Saved = { draft_id: string; version: string; from: string; link: string; from_note?: string };
  it("write drafts from the card's address, and can't send them", async () => {
    const { id } = await setup("mark@work.example");
    const { call, client, close } = await connect(user.id);
    const made = await call<Saved>("save_draft", { card_id: "t1", thread_id: "t1", body: "Hello Jo" });
    expect(made).toMatchObject({ from: "mark@work.example", link: `https://mte.example/l/INBOX?thread=t1&draft=${made.draft_id}` });
    const raw = fake.state.raw(made.draft_id)!;
    expect([headerOf(raw, "To"), headerOf(raw, "Subject"), headerOf(raw, "In-Reply-To")]).toEqual(["Jo <jo@them.example>", "Re: Lease", "<t1@them>"]);

    expect((await client.listTools()).tools.map((t) => t.name).filter((n) => /send/i.test(n))).toEqual([]);
    const d = await open(made.draft_id);
    expect(await runAs(user.id, () => sendDraftFor(user, input(d)))).toMatchObject({ error: expect.stringContaining("Only the user") });
    expect(fake.state.sent).toHaveLength(0);
    expect(await db.draftSend.count({ where: { userId: user.id } })).toBe(0);

    // The user's own draft, from the wrong address: updating puts that right and keeps the quote.
    const seen = await call<{ drafts: { draft_id: string; version: string; text: string }[] }>("read_email", { thread_id: "t1" });
    const theirs = seen.drafts.find((x) => x.draft_id === id)!;
    expect(theirs.text).toContain("My words");
    expect(await call("save_draft", { card_id: "t1", draft_id: id, version: theirs.version, body: "New words" })).toMatchObject({ from: "mark@work.example" });
    expect(readBody(fake.state.raw(id)!)).toMatchObject({ own: expect.stringContaining("New words"), quoted: expect.stringContaining("> Hello") });
    await expect(call("save_draft", { card_id: "t1", draft_id: id, version: theirs.version, body: "Again" })).rejects.toThrow(/has changed/);
    await close();
  });
  it("sign a draft with its address's Gmail signature, once", async () => {
    await setup("mark@work.example");
    const { call, close } = await connect(user.id);
    const made = await call<Saved>("save_draft", { card_id: "t1", to: "x@y.co", subject: "Hi", body: "Hello" });
    const count = (s: string) => s.split("Private & confidential").length - 1;
    const both = () => {
      const raw = fake.state.raw(made.draft_id)!;
      const parts = [...raw.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => Buffer.from(m[1], "base64").toString("utf8"));
      return { text: parts[0], html: parts[1].replace(/&amp;/g, "&") };
    };
    expect(both().html).toContain('class="gmail_signature"');
    expect([count(both().text), count(both().html)]).toEqual([1, 1]);
    // Changed by an agent that sends back the words it read, signature and all.
    const again = await call<Saved>("save_draft", { card_id: "t1", draft_id: made.draft_id, version: made.version, body: both().text.replace("Hello", "Hello again") });
    expect(both().text).toContain("Hello again");
    expect([count(both().text), count(both().html)]).toEqual([1, 1]);
    // And saved by the user.
    const d = await open(made.draft_id);
    expect(d.own).toContain("gmail_signature");
    expect(await saveDraftFor(user, input(d, { own: d.own.replace("Hello again", "Hi") }))).toHaveProperty("draft");
    expect([count(both().text), count(both().html)]).toEqual([1, 1]);
    expect(again.from).toBe("mark@work.example");
    await close();
  });
  it("put a new email on the card, and say when the address needs checking", async () => {
    await setup(null);
    const { call, close } = await connect(user.id);
    const made = await call<Saved>("save_draft", { card_id: "t1", to: "x@y.co", subject: "Hi", body: "Hello" });
    expect(made.from_note).toMatch(/check/);
    const card = await call<{ drafts: { draft_id: string }[] }>("get_card", { card_id: "t1" });
    expect(card.drafts.map((x) => x.draft_id)).toContain(made.draft_id);
    await expect(call("save_draft", { card_id: "t1", to: "nope", subject: "Hi", body: "Hello" })).rejects.toThrow(/isn't an email address/);
    await close();
  });
});
