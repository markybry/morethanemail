import { describe, expect, it } from "vitest";
import { acknowledgeCard, markOpened } from "@/app/actions";
import { setAgentRule } from "@/app/proposals";
import { db } from "@/lib/db";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

// A card on the board with a reply newer than the user last dealt with it.
async function cardWithReply(userId: string, threadId: string) {
  const day = 86_400_000;
  return db.email.create({
    data: {
      userId,
      threadId,
      subject: "Quote",
      from: "Sini <sini@example.com>",
      snippet: "Here's the quote",
      date: new Date(),
      lastSeenAt: new Date(Date.now() - day),
    },
  });
}

describe("new replies stay marked until dealt with", () => {
  it("opening doesn't clear it; acknowledging does", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    await cardWithReply(user.id, "thread-ack-1");
    expect((await call<{ new_reply?: boolean }>("get_card", { card_id: "thread-ack-1" })).new_reply).toBe(true);

    await runAs(user.id, () => markOpened("thread-ack-1"));
    expect((await call<{ new_reply?: boolean }>("get_card", { card_id: "thread-ack-1" })).new_reply).toBe(true);

    await runAs(user.id, () => acknowledgeCard("thread-ack-1"));
    expect((await call<{ new_reply?: boolean }>("get_card", { card_id: "thread-ack-1" })).new_reply).toBeUndefined();
    await close();
  });

  it("moving the card to another list clears it", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [first, second] = await call<{ name: string }[]>("get_board");
    await runAs(user.id, () => setAgentRule("move", "act")); // the test moves it directly
    await cardWithReply(user.id, "thread-ack-2");
    await call("move_card", { card_id: "thread-ack-2", list: first.name });
    // Placing it counts as moving it; a reply that comes after is new again.
    await db.email.update({ where: { userId_threadId: { userId: user.id, threadId: "thread-ack-2" } }, data: { date: new Date(Date.now() + 60_000) } });
    expect((await call<{ new_reply?: boolean }>("get_card", { card_id: "thread-ack-2" })).new_reply).toBe(true);
    await call("move_card", { card_id: "thread-ack-2", list: second.name });
    expect((await call<{ new_reply?: boolean }>("get_card", { card_id: "thread-ack-2" })).new_reply).toBeUndefined();
    await close();
  });
});
