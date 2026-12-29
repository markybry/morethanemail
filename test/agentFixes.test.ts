import { describe, expect, it } from "vitest";
import { decideProposal, fetchProposals } from "@/app/proposals";
import { db } from "@/lib/db";
import { hasInlineReplies, stripQuoted } from "@/lib/quoted";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

type List = { name: string; cards: { id: string }[] };

async function setup() {
  const user = await testUser();
  const mcp = await connect(user.id, "Claude");
  const [first, second] = await mcp.call<List[]>("get_board");
  const { card } = await mcp.call<{ card: string }>("create_ticket", { title: "Roof repair", list: first.name });
  return { user, ...mcp, first, second, card, as: <T,>(fn: () => Promise<T>) => runAs(user.id, fn) };
}

describe("answers written inside the quoted email", () => {
  const head = "On Tue, 9 Dec 2026 at 12:06, Mark <m@x.com> wrote:\n";
  it("are found between or below the quoted lines, and kept", () => {
    const between = `Hi Mark\n\n${head}> Is he well?\nYes, very.\n> Who is with him?\nHis aunt.`;
    expect(hasInlineReplies(between)).toBe(true);
    expect(stripQuoted(between)).toContain("His aunt.");
    expect(hasInlineReplies(`${head}> Is he well?\n\nYes, very.`)).toBe(true);
  });
  it("are taken at the sender's word when the quote has no marks", () => {
    expect(hasInlineReplies("Please see my answers below in red.\n\nFrom: Mark\nSent: 9 December 2026\nTo: Sini\n\nIs he well? Yes")).toBe(true);
  });
  it("aren't seen in an ordinary reply", () => {
    expect(hasInlineReplies(`Thanks, that's fine.\n\n${head}> Is he well?\n>\n> Mark`)).toBe(false);
    expect(hasInlineReplies("Confirmed.\n\nFrom: Andy\nSent: 10 December 2026\nTo: Mark\n\nCan we do Monday?")).toBe(false);
    expect(hasInlineReplies("No quote here at all")).toBe(false);
  });
});

describe("MCP: text over a limit", () => {
  it("is refused with nothing saved, not cut", async () => {
    const { call, close, card } = await setup();
    const file = (n: number) => ({ files: { add: [{ label: "x".repeat(n), location: "C:/x" }] } });
    const { brief } = await call<{ brief: { files: { label: string }[] } }>("update_brief", { card_id: card, ...file(900) });
    expect(brief.files[0].label).toHaveLength(900);
    await expect(call("update_brief", { card_id: card, ...file(1001) })).rejects.toThrow(/1001 characters.*Nothing was saved/);
    await expect(call("update_brief", { card_id: card, waiting_on: "z".repeat(201) })).rejects.toThrow(/limit of 200/);
    await expect(call("propose_change", { card_id: card, change: { action: "update_brief", waiting_on: "z".repeat(201) }, reason: "x" })).rejects.toThrow(/limit of 200/);
    await close();
  });
});

describe("MCP: update_brief's answer", () => {
  it("gives only what changed, with the day to ask again", async () => {
    const { call, close, card } = await setup();
    await call("update_brief", { card_id: card, waiting_on: "Roofer", files: { add: [{ label: "Slate", location: "C:/slate" }] } });
    await call("log_chase", { card_id: card, ask_again: "2030-01-05" });
    const { brief } = await call<{ brief: Record<string, unknown> }>("update_brief", { card_id: card, where_its_at: "Quote due" });
    expect(brief).toMatchObject({ where_its_at: "Quote due", ask_again: "2030-01-05" });
    expect(brief).not.toHaveProperty("files");
    await close();
  });

  it("isn't called out of date by a task added straight after", async () => {
    const { user, call, close, card } = await setup();
    await call("update_brief", { card_id: card, where_its_at: "Quote due" });
    await call("add_task", { card_id: card, title: "Ring the roofer" });
    expect(await call("get_card", { card_id: card })).not.toHaveProperty("brief_stale");
    await db.email.updateMany({ where: { userId: user.id, threadId: card }, data: { briefUpdatedAt: new Date(Date.now() - 3_600_000) } });
    expect(await call("get_card", { card_id: card })).toHaveProperty("brief_stale");
    await close();
  });
});

describe("MCP: proposals the card has moved on from", () => {
  it("are set aside, and approving one changes nothing", async () => {
    const { user, call, close, first, second, card, as } = await setup();
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "Started" });
    const [label] = await call<string[]>("list_labels");
    const other = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "add_label", label }, reason: "Filed" });
    expect(await as(fetchProposals)).toHaveLength(2);
    await db.placement.updateMany({ where: { email: { userId: user.id, threadId: card } }, data: { movedAt: new Date(Date.now() + 1000) } });
    expect(await as(() => decideProposal(proposal, true))).toMatchObject({ status: "expired" });
    expect((await as(fetchProposals)).map((p) => p.id)).toEqual([other.proposal]); // a label still stands
    expect((await call<{ list: string }>("get_card", { card_id: card })).list).toBe(first.name);
    await close();
  });

  it("a refusal says why", async () => {
    const { call, close, second, card } = await setup();
    await expect(call("move_card", { card_id: card, list: second.name })).rejects.toThrow(/none was approved in the last 24 hours/);
    await close();
  });
});

describe("MCP: get_today for one label", () => {
  it("leaves out other cards", async () => {
    const { call, close, first } = await setup();
    const [label] = await call<string[]>("list_labels");
    const a = await call<{ card: string }>("create_ticket", { title: "In it", list: first.name, label });
    const b = await call<{ card: string }>("create_ticket", { title: "Not in it", list: first.name });
    for (const { card } of [a, b]) await call("update_brief", { card_id: card, waiting_on: "Sini", waiting_until: "2026-01-01" });
    const text = JSON.stringify(await call("get_today", { label }));
    expect(text).toContain("In it");
    expect(text).not.toContain("Not in it");
    expect(JSON.stringify(await call("get_today"))).toContain("Not in it");
    await expect(call("get_today", { label: "no such label" })).rejects.toThrow();
    await close();
  });
});
