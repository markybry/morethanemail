import { describe, expect, it } from "vitest";
import { connect, testUser } from "./mcp";

type Related = { id: string; number?: string; title: string; list: string | null; where_its_at?: string; note?: string };

describe("MCP: related cards and adding emails", () => {
  it("relates two cards without merging them, by number, and unrelates them", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [first] = await call<{ name: string }[]>("get_board");
    const a = (await call<{ card: string }>("create_ticket", { title: "Kitchen", list: first.name })).card;
    const b = (await call<{ card: string }>("create_ticket", { title: "Planning permission" })).card;
    await call("update_brief", { card_id: b, where_its_at: "Drawings submitted." });

    await call("relate_cards", { card_a: "#1", card_b: "2", note: "needs permission first" });
    const ofA = await call<{ related: Related[] }>("get_card", { card_id: a });
    expect(ofA.related).toEqual([
      { id: b, number: "#2", title: "Planning permission", state: "not on the board", list: null, where_its_at: "Drawings submitted.", note: "needs permission first" },
    ]);
    const ofB = await call<{ related: Related[]; title: string }>("get_card", { card_id: b });
    expect(ofB.title).toBe("Planning permission"); // still its own card
    expect(ofB.related?.[0]).toMatchObject({ id: a, list: first.name, state: "on the board" });

    // Relating again doesn't double up; unrelating removes it from both.
    await call("relate_cards", { card_a: b, card_b: a });
    expect((await call<{ related: Related[] }>("get_card", { card_id: a })).related).toHaveLength(1);
    expect(await call("unrelate_cards", { card_a: a, card_b: b })).toEqual({ removed: true });
    expect((await call<{ related?: Related[] }>("get_card", { card_id: b })).related).toBeUndefined();
    await expect(call("relate_cards", { card_a: a, card_b: a })).rejects.toThrow(/itself/);
    await close();
  });

  it("adds a loose email to a card, but not one that's a card of its own", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Website" });
    await call("add_email", { card_id: card, thread_id: "demo-1" });
    const got = await call<{ threads: { threadId: string }[] }>("get_card", { card_id: card });
    expect(got.threads.map((t) => t.threadId)).toContain("demo-1");

    const other = (await call<{ card: string }>("create_ticket", { title: "Another" })).card;
    await expect(call("add_email", { card_id: other, thread_id: card })).rejects.toThrow(/card of its own/);
    await expect(call("add_email", { card_id: other, thread_id: "demo-1" })).rejects.toThrow(/already on card/);
    await close();
  });
});

describe("MCP: chats onto cards", () => {
  it("puts pasted WhatsApp messages on a card, and the same again adds nothing", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Saturday party" });
    const text = "[03/12/2026, 10:15:22] Sarah: Cake's sorted\n[03/12/2026, 10:16:01] Sarah: And balloons";
    expect(await call("add_chat", { card_id: card, chat_with: "Sarah", text })).toMatchObject({ messages: 2, new: 2 });
    expect(await call("add_chat", { card_id: card, chat_with: "Sarah", text })).toMatchObject({ messages: 2, new: 0 });
    const got = await call<{ chat?: { from: string; text: string }[] }>("get_card", { card_id: card });
    expect(got.chat?.map((m) => m.text)).toEqual(["Cake's sorted", "And balloons"]);
    await expect(call("add_chat", { card_id: card, chat_with: "Sarah", text: "   " })).rejects.toThrow();
    await close();
  });
});
