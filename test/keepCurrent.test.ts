import { describe, expect, it } from "vitest";
import { decideProposal, setAgentRule } from "@/app/proposals";
import { db } from "@/lib/db";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

// Agents keep cards current without being asked: the instructions say so, the
// reads say when a brief has fallen behind, and change tools remind them.

type Age = { brief_updated_at: string | null; brief_age_days: number | null; brief_stale?: string };
type List = { name: string; cards: ({ id: string } & Age)[] };
const HINT = "Remember to update the brief if where it's at has changed.";
const STALE = "Brief is older than the latest activity — update it.";

describe("MCP: keeping the brief current", () => {
  it("tells agents to update the card after any work, before replying", async () => {
    const user = await testUser();
    const { client, close } = await connect(user.id);
    const text = client.getInstructions() ?? "";
    expect(text).toMatch(/update that card before you reply to the user/);
    expect(text).toMatch(/brief, tasks and notes need no approval/);
    await close();
  });

  it("get_card and get_board give the brief's age and say when it's behind", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [first] = await call<List[]>("get_board");
    const { card } = await call<{ card: string }>("create_ticket", { title: "Boiler service", list: first.name });

    // Nothing on it yet: no brief, nothing to be behind.
    let got = await call<Age>("get_card", { card_id: card });
    expect(got).toMatchObject({ brief_updated_at: null, brief_age_days: null });
    expect(got.brief_stale).toBeUndefined();

    // A task with no brief: write one.
    await call("add_task", { card_id: card, title: "Book engineer" });
    expect((await call<Age>("get_card", { card_id: card })).brief_stale).toMatch(/No brief yet/);

    // Written: current, today.
    await call("update_brief", { card_id: card, where_its_at: "Engineer to book." });
    got = await call<Age>("get_card", { card_id: card });
    expect(got.brief_age_days).toBe(0);
    expect(got.brief_updated_at).toEqual(expect.any(String));
    expect(got.brief_stale).toBeUndefined();

    // A task ticked well after it (within ten minutes is the same piece of work): behind,
    await db.email.updateMany({ where: { userId: user.id, threadId: card }, data: { briefUpdatedAt: new Date(Date.now() - 3_600_000) } });
    // on the card and on the board.
    const { tasks } = await call<{ tasks: { id: string }[] }>("get_card", { card_id: card });
    await call("update_task", { task_id: tasks[0].id, done: true });
    expect((await call<Age>("get_card", { card_id: card })).brief_stale).toBe(STALE);
    const onBoard = (await call<List[]>("get_board")).flatMap((l) => l.cards).find((c) => c.id === card);
    expect(onBoard).toMatchObject({ brief_age_days: 0, brief_stale: STALE });

    // Updated again: current.
    await call("update_brief", { card_id: card, where_its_at: "Engineer booked for Friday." });
    expect((await call<Age>("get_card", { card_id: card })).brief_stale).toBeUndefined();
    await close();
  });

  it("counts the brief's age in whole days", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Lease" });
    await call("update_brief", { card_id: card, where_its_at: "Signed." });
    await db.email.updateMany({ where: { userId: user.id, threadId: card }, data: { briefUpdatedAt: new Date(Date.now() - 3.5 * 86_400_000) } });
    expect((await call<Age>("get_card", { card_id: card })).brief_age_days).toBe(3);
    await close();
  });

  it("change tools remind the agent to update the brief", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Roof" });
    const other = (await call<{ card: string }>("create_ticket", { title: "Gutter" })).card;

    const added = await call<{ task: { id: string }; hint: string }>("add_task", { card_id: card, title: "Get quote", owner: "me" });
    expect(added.hint).toBe(HINT);
    expect(await call("update_task", { task_id: added.task.id, done: true })).toMatchObject({ hint: HINT });
    expect(await call("add_note", { card_id: card, text: "Called them" })).toMatchObject({ hint: HINT });
    await runAs(user.id, () => setAgentRule("merge", "act"));
    expect(await call("link_cards", { card_id: other, into_card_id: card })).toMatchObject({ hint: HINT });
    await close();
  });
});

describe("MCP: an approval carries over", () => {
  async function setup(agent = "Claude") {
    const user = await testUser();
    const mcp = await connect(user.id, agent);
    const [first, second] = await mcp.call<List[]>("get_board");
    const ticket = async (title: string) => (await mcp.call<{ card: string }>("create_ticket", { title, list: first.name })).card;
    const as = <T,>(fn: () => Promise<T>) => runAs(user.id, fn);
    return { user, ...mcp, first, second, ticket, as };
  }

  it("after one approved move, the agent moves cards itself, but not another agent", async () => {
    const { user, call, close, second, ticket, as } = await setup();
    const a = await ticket("Roof");
    const b = await ticket("Gutter");
    await expect(call("move_card", { card_id: b, list: second.name })).rejects.toThrow(/approval/);
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: a, change: { action: "move", list: second.name }, reason: "Quote in" });
    await as(() => decideProposal(proposal, true));

    await expect(call("move_card", { card_id: b, list: second.name })).resolves.toMatchObject({ list: second.name });
    // Only moves: archiving still asks.
    await expect(call("archive_card", { card_id: b })).rejects.toThrow(/approval/);
    // Only this agent.
    const other = await connect(user.id, "Other agent");
    await expect(other.call("move_card", { card_id: a, list: second.name })).rejects.toThrow(/approval/);
    await other.close();
    await close();
  });

  it("a rejected or old approval doesn't carry over", async () => {
    const { user, call, close, second, ticket, as } = await setup();
    const a = await ticket("Roof");
    const r = await call<{ proposal: string }>("propose_change", { card_id: a, change: { action: "move", list: second.name }, reason: "x" });
    await as(() => decideProposal(r.proposal, false));
    await expect(call("move_card", { card_id: a, list: second.name })).rejects.toThrow(/approval/);

    const p = await call<{ proposal: string }>("propose_change", { card_id: a, change: { action: "move", list: second.name }, reason: "y" });
    await as(() => decideProposal(p.proposal, true));
    await db.changeProposal.updateMany({ where: { userId: user.id }, data: { decidedAt: new Date(Date.now() - 25 * 3_600_000) } });
    await expect(call("move_card", { card_id: a, list: second.name })).rejects.toThrow(/approval/);
    await close();
  });

  it("a bulk run goes back to proposals: more than 5 cards in 10 minutes", async () => {
    const { call, close, second, ticket, as } = await setup();
    const cards = [];
    for (let i = 0; i < 7; i++) cards.push(await ticket(`Card ${i}`));
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: cards[0], change: { action: "move", list: second.name }, reason: "x" });
    await as(() => decideProposal(proposal, true));
    for (const c of cards.slice(1, 6)) await call("move_card", { card_id: c, list: second.name });
    await expect(call("move_card", { card_id: cards[6], list: second.name })).rejects.toThrow(/approval.*5 cards in 10 minutes/);
    await close();
  });
});
