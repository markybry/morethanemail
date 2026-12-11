import { describe, expect, it } from "vitest";
import { normaliseOwner, ownerMatches, suggestOwner } from "@/lib/owners";
import { connect, testUser } from "./mcp";

describe("owner suggestions from task titles", () => {
  it("finds a name before 'to'", () => {
    expect(suggestOwner("Sini to send the quote")).toBe("Sini");
    expect(suggestOwner("JR to sign the lease")).toBe("JR");
    expect(suggestOwner("Mary Ann to call back")).toBe("Mary Ann");
  });

  it("ignores words that aren't people", () => {
    expect(suggestOwner("Need to call the bank")).toBeNull();
    expect(suggestOwner("Reply to Sini")).toBeNull();
    expect(suggestOwner("Go to the post office")).toBeNull();
    expect(suggestOwner("send the quote to Sini")).toBeNull();
  });
});

describe("owner filters", () => {
  it("knows me, others and names", () => {
    expect(normaliseOwner(" Me ")).toBe("me");
    expect(ownerMatches("me", "me")).toBe(true);
    expect(ownerMatches("me", "Test User", "Test User")).toBe(true);
    expect(ownerMatches("others", "Sini")).toBe(true);
    expect(ownerMatches("others", "me")).toBe(false);
    expect(ownerMatches("others", "agent")).toBe(false);
    expect(ownerMatches("sini", "Sini")).toBe(true);
    expect(ownerMatches("me", "")).toBe(false);
  });
});

describe("MCP: task owners", () => {
  type Task = { id: string; title: string; owner?: string };
  type List = { name: string; cards: { id: string; nextTask?: { owner?: string } }[] };

  it("add_task and update_task set the owner; get_card shows it", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Lease" });
    const { task } = await call<{ task: Task }>("add_task", { card_id: card, title: "Send the draft", owner: "Me" });
    expect(task.owner).toBe("me");
    await call("update_task", { task_id: task.id, owner: "Sini" });
    let got = await call<{ tasks: Task[] }>("get_card", { card_id: card });
    expect(got.tasks[0].owner).toBe("Sini");
    await call("update_task", { task_id: task.id, owner: "" });
    got = await call<{ tasks: Task[] }>("get_card", { card_id: card });
    expect(got.tasks[0].owner).toBeUndefined();
    await close();
  });

  it("get_board filters by owner: mine, others, or a name", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [first] = await call<List[]>("get_board");
    const mine = (await call<{ card: string }>("create_ticket", { title: "Mine", list: first.name })).card;
    const theirs = (await call<{ card: string }>("create_ticket", { title: "Theirs", list: first.name })).card;
    const nobody = (await call<{ card: string }>("create_ticket", { title: "Nobody's", list: first.name })).card;
    await call("add_task", { card_id: mine, title: "Do it", owner: "me" });
    await call("add_task", { card_id: theirs, title: "Sini to do it", owner: "Sini" });
    await call("add_task", { card_id: nobody, title: "Someone do it" });

    const ids = async (owner: string) => (await call<List[]>("get_board", { owner })).flatMap((l) => l.cards.map((c) => c.id));
    expect(await ids("me")).toEqual([mine]);
    expect(await ids("others")).toEqual([theirs]);
    expect(await ids("sini")).toEqual([theirs]);
    const all = (await call<List[]>("get_board")).flatMap((l) => l.cards);
    expect(all.find((c) => c.id === theirs)?.nextTask?.owner).toBe("Sini");
    await close();
  });
});
