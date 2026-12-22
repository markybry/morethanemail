import { describe, expect, it } from "vitest";
import { suggestLabels } from "@/app/actions";
import { setAgentRule } from "@/app/proposals";
import { db } from "@/lib/db";
import { alike, keywords, stem } from "@/lib/words";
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

describe("label suggestions", () => {
  it("offers where mail with the same subject words was filed", async () => {
    const user = await testUser();
    await db.email.create({
      data: { userId: user.id, threadId: "old-1", subject: "Scaffolding quote for the annexe", from: "Sam <sam@builders.co.uk>", snippet: "", date: new Date(), labelIds: ["Label_works"] },
    });
    const got = await runAs(user.id, () => suggestLabels([{ threadId: "new-1", from: "Jo <jo@elsewhere.org>", subject: "Re: scaffolding dates" }]));
    expect(got["new-1"]).toEqual([{ id: "Label_works", why: "“scaffolding” in subjects there" }]);
  });
});

describe("loose word matching", () => {
  it("treats endings and apostrophes as the same word", () => {
    expect(keywords("Your Sainsbury's delivery")).toContain(stem("Sainsburys"));
    expect(alike(stem("scaffold"), stem("scaffolding"))).toBe(true);
    expect(alike(stem("account"), stem("accountant"))).toBe(true);
    expect(alike(stem("car"), stem("carpet"))).toBe(false);
  });
});
