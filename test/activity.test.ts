import { describe, expect, it } from "vitest";
import { decideProposal } from "@/app/proposals";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

type Card = { agent_activity: { by: string; did: string }[]; history: { kind: string }[] };

describe("MCP: agent activity", () => {
  it("records each change with the agent's name, apart from the card's history", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id, "Claude");
    const [first, second] = await call<{ name: string }[]>("get_board");
    const { card } = await call<{ card: string }>("create_ticket", { title: "Fence", list: first.name });
    await call("update_brief", { card_id: card, where_its_at: "Quote in." });
    await call("add_task", { card_id: card, title: "Pay deposit" });
    await call("add_note", { card_id: card, text: "Spoke to the builder" });
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "move", list: second.name }, reason: "Underway" });
    await runAs(user.id, () => decideProposal(proposal, true));

    const got = await call<Card>("get_card", { card_id: card });
    const did = got.agent_activity.map((a) => `${a.by}: ${a.did}`);
    expect(did).toEqual(
      expect.arrayContaining([
        "Claude: ticket created",
        "Claude: brief updated",
        "Claude: task added: Pay deposit",
        "Claude: note added: Spoke to the builder",
        `Claude: proposed: Move to ${second.name}`,
        `you: approved Claude's proposal: Move to ${second.name}`,
      ]),
    );
    expect(got.agent_activity.length).toBeLessThanOrEqual(10);
    expect(got.history.some((h) => h.kind === "mcp" || h.kind === "proposal")).toBe(false);
    await close();
  });
});
