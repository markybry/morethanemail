import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { stripQuoted } from "@/lib/quoted";
import { connect, testUser } from "./mcp";

describe("quoted history in replies", () => {
  it("cuts the quoted part after Gmail's 'On ... wrote:'", () => {
    const text = "Thanks, that's fine.\n\nOn Tue, 9 Dec 2026 at 12:06, Mark <m@x.com> wrote:\n> Here are the readings\n> 107/68";
    expect(stripQuoted(text)).toBe("Thanks, that's fine.");
  });
  it("cuts Outlook's From/Sent block", () => {
    const text = "Confirmed for Monday.\n\nFrom: Andy <a@x.com>\nSent: 10 December 2026 09:00\nTo: Mark\nSubject: Re: visit\n\nCan we do Monday?";
    expect(stripQuoted(text)).toBe("Confirmed for Monday.");
  });
  it("keeps a message that is only a quote", () => {
    expect(stripQuoted("> just this")).toBe("> just this");
  });
  it("leaves 'From:' inside the text alone", () => {
    expect(stripQuoted("From: the council's letter, they need it by Friday.\nThanks")).toContain("Thanks");
  });
});

describe("MCP: board signals for agents", () => {
  it("get_board and get_card flag a new reply, and get_card says where the card is", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [first] = await call<{ name: string }[]>("get_board");
    const { card } = await call<{ card: string }>("create_ticket", { title: "On board", list: first.name });
    // A card in a list with a reply newer than the user last dealt with.
    await db.email.create({
      data: { userId: user.id, threadId: "fb-reply", subject: "Quote", from: "Sini <s@x.com>", snippet: "", date: new Date(), lastSeenAt: new Date(Date.now() - 86_400_000) },
    });
    const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: user.id, threadId: "fb-reply" } } });
    const lane = await db.lane.findFirstOrThrow({ where: { workspace: { userId: user.id }, name: first.name } });
    await db.placement.create({ data: { workspaceId: lane.workspaceId, laneId: lane.id, emailId: row.id, position: 9 } });

    const cards = (await call<{ cards: { id: string; new_reply?: boolean }[] }[]>("get_board")).flatMap((l) => l.cards);
    expect(cards.find((c) => c.id === "fb-reply")?.new_reply).toBe(true);
    expect(cards.find((c) => c.id === card)?.new_reply).toBeUndefined();
    expect(await call<{ state: string; new_reply?: boolean }>("get_card", { card_id: "fb-reply" })).toMatchObject({ state: "on the board", new_reply: true });

    const off = (await call<{ card: string }>("create_ticket", { title: "Off board" })).card;
    expect((await call<{ state: string }>("get_card", { card_id: off })).state).toBe("not on the board");
    await close();
  });

  it("read_email gives the newest messages without quotes, and marks nothing opened", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const res = await call<{ messages: { text: string }[] }>("read_email", { thread_id: "demo-1", last: 1 });
    expect(res.messages).toHaveLength(1);
    expect(await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: "demo-1" } } })).toBeNull();
    await close();
  });
});
