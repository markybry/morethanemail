import { describe, expect, it } from "vitest";
import { setAgentRule } from "@/app/proposals";
import { db } from "@/lib/db";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

describe("cards in a list leave Gmail's Inbox", () => {
  it("takes a card's emails out of the Inbox when it's put in a list", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    await runAs(user.id, () => setAgentRule("move", "act"));
    const [first] = await call<{ name: string }[]>("get_board");
    await db.email.create({
      data: { userId: user.id, threadId: "demo-2", subject: "Invoice #4821", from: "Accounts <billing@hostly.io>", snippet: "", date: new Date(), labelIds: ["INBOX", "Label_finance"] },
    });
    await call("move_card", { card_id: "demo-2", list: first.name });
    const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: user.id, threadId: "demo-2" } } });
    expect(row.labelIds).not.toContain("INBOX");
    expect(row.labelIds).toContain("Label_finance");
    await close();
  });
});
