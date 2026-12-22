import { describe, expect, it } from "vitest";
import { decideProposal, fetchProposals, setAgentRule } from "@/app/proposals";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

type List = { name: string; cards: { id: string }[] };
type Card = { list: string | null; labels: string[]; proposals?: { id: string; change: string; reason: string; by: string }[] };

async function setup(agent = "Claude") {
  const user = await testUser();
  const mcp = await connect(user.id, agent);
  const [first, second] = await mcp.call<List[]>("get_board");
  const { card } = await mcp.call<{ card: string }>("create_ticket", { title: "Roof repair", list: first.name });
  const as = <T,>(fn: () => Promise<T>) => runAs(user.id, fn);
  return { user, ...mcp, first, second, card, as };
}

describe("MCP: proposals and approval", () => {
  it("moving needs approval by default: the tool says to propose instead", async () => {
    const { call, close, second, card } = await setup();
    await expect(call("move_card", { card_id: card, list: second.name })).rejects.toThrow(/needs the user's approval.*propose_change/);
    await expect(call("archive_card", { card_id: card })).rejects.toThrow(/approval/);
    await close();
  });

  it("propose_change queues the change without making it; approving makes it", async () => {
    const { call, close, first, second, card, as } = await setup();
    const res = await call<{ proposal: string; status: string; change: string }>("propose_change", {
      card_id: card,
      change: { action: "move", list: second.name },
      reason: "The roofer has replied",
    });
    expect(res.status).toBe("pending");
    expect(res.change).toBe(`Move to ${second.name}`);

    let got = await call<Card>("get_card", { card_id: card });
    expect(got.list).toBe(first.name); // not moved yet
    expect(got.proposals).toEqual([expect.objectContaining({ change: `Move to ${second.name}`, reason: "The roofer has replied", by: "Claude" })]);
    expect((await as(fetchProposals)).map((p) => p.id)).toEqual([res.proposal]);

    expect(await as(() => decideProposal(res.proposal, true))).toMatchObject({ status: "approved" });
    got = await call<Card>("get_card", { card_id: card });
    expect(got.list).toBe(second.name);
    expect(got.proposals).toBeUndefined();
    expect(await as(fetchProposals)).toEqual([]);
    await close();
  });

  it("rejecting leaves the card as it was", async () => {
    const { call, close, first, second, card, as } = await setup();
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "Done?" });
    expect(await as(() => decideProposal(proposal, false))).toMatchObject({ status: "rejected" });
    expect((await call<Card>("get_card", { card_id: card })).list).toBe(first.name);
    // Deciding again changes nothing.
    expect(await as(() => decideProposal(proposal, true))).toMatchObject({ status: "rejected" });
    await close();
  });

  it("refuses a proposal it couldn't carry out", async () => {
    const { call, close, card } = await setup();
    await expect(call("propose_change", { card_id: card, change: { action: "move", list: "No such list" }, reason: "x" })).rejects.toThrow(/No list called/);
    await expect(call("propose_change", { card_id: card, change: { action: "link", into_card_id: card }, reason: "x" })).rejects.toThrow(/itself/);
    await close();
  });

  it("proposes task and brief changes too, and approving makes them", async () => {
    const { call, close, card, as } = await setup();
    const t = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "add_task", title: "Book scaffolding", owner: "me" }, reason: "Needed first" });
    const br = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "update_brief", waiting_on: "Roofer" }, reason: "Quote requested" });
    await as(() => decideProposal(t.proposal, true));
    await as(() => decideProposal(br.proposal, true));
    const got = await call<{ tasks: { title: string; owner?: string }[]; brief: { waiting_on: string | null; updated_by: string | null } }>("get_card", { card_id: card });
    expect(got.tasks).toEqual([expect.objectContaining({ title: "Book scaffolding", owner: "me" })]);
    expect(got.brief).toMatchObject({ waiting_on: "Roofer", updated_by: "Claude" });
    await close();
  });

  it("the user can let agents act directly, per kind of change", async () => {
    const { call, close, second, card, as } = await setup();
    await as(() => setAgentRule("move", "act"));
    await expect(call("move_card", { card_id: card, list: second.name })).resolves.toMatchObject({ list: second.name });
    // Notes and the brief are direct by default; turned to "propose", they're refused.
    await expect(call("add_note", { card_id: card, text: "Called them" })).resolves.toBeTruthy();
    await as(() => setAgentRule("brief", "propose"));
    await expect(call("update_brief", { card_id: card, where_its_at: "x" })).rejects.toThrow(/approval/);
    await close();
  });

  it("makes a proposed change straight away when the agent is already allowed to", async () => {
    const { call, close, second, card, as } = await setup();
    await as(() => setAgentRule("move", "act"));
    const res = await call<{ status: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "x" });
    expect(res.status).toBe("made");
    expect((await call<Card>("get_card", { card_id: card })).list).toBe(second.name);
    expect(await as(fetchProposals)).toEqual([]);
    await close();
  });

  it("takes several changes across cards in one call, grouped, and queues none if one is wrong", async () => {
    const { call, close, first, second, card, as } = await setup();
    const other = (await call<{ card: string }>("create_ticket", { title: "Gutter", list: first.name })).card;
    await expect(
      call("propose_change", {
        batch: [
          { card_id: card, change: { action: "move", list: second.name } },
          { card_id: other, change: { action: "move", list: "No such list" } },
        ],
        reason: "Board pass",
      }),
    ).rejects.toThrow(/Change 2: No list called/);
    expect(await as(fetchProposals)).toEqual([]);

    const res = await call<{ batch: string; proposals: { proposal: string; card: string }[] }>("propose_change", {
      batch: [
        { card_id: card, change: { action: "move", list: second.name } },
        { card_id: "#2", change: { action: "move", list: second.name }, reason: "Roofer booked" },
      ],
      reason: "Board pass",
    });
    expect(res.proposals.map((p) => p.card)).toEqual([card, other]);
    const queued = await as(fetchProposals);
    expect(new Set(queued.map((p) => p.batchId))).toEqual(new Set([res.batch]));
    expect(queued.map((p) => p.reason)).toEqual(["Board pass", "Roofer booked"]);
    for (const p of queued) await as(() => decideProposal(p.id, true));
    expect((await call<Card>("get_card", { card_id: other })).list).toBe(second.name);
    await close();
  });

  it("lets an agent withdraw its own proposal, and a newer one replaces the older", async () => {
    const { call, close, first, second, card, as } = await setup();
    const a = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "Underway" });
    const b = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: first.name }, reason: "Actually not yet" });
    expect((await as(fetchProposals)).map((p) => p.id)).toEqual([b.proposal]); // the first was replaced
    // Different labels don't replace each other.
    await call("propose_change", { card_id: card, change: { action: "add_label", label: "Clients" }, reason: "x" });
    await call("propose_change", { card_id: card, change: { action: "add_label", label: "Finance" }, reason: "y" });
    expect(await as(fetchProposals)).toHaveLength(3);

    expect(await call("withdraw_proposal", { proposal_id: b.proposal })).toMatchObject({ status: "withdrawn" });
    await expect(call("withdraw_proposal", { proposal_id: b.proposal })).rejects.toThrow(/already withdrawn/);
    await expect(call("withdraw_proposal", { proposal_id: a.proposal })).rejects.toThrow(/already replaced/);
    expect(await as(fetchProposals)).toHaveLength(2);
    await close();
  });

  it("won't let one agent withdraw another's proposal", async () => {
    const { call, close, second, card, user } = await setup("Claude");
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "x" });
    const other = await connect(user.id, "Other agent");
    await expect(other.call("withdraw_proposal", { proposal_id: proposal })).rejects.toThrow(/Claude's proposal/);
    await other.close();
    await close();
  });
});
