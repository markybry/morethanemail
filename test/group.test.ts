import { describe, expect, it } from "vitest";
import { fetchGroupChoices, groupUnderLabel, undoGroup } from "@/app/group";
import { decideProposal, fetchProposals, setAgentRule } from "@/app/proposals";
import { splitOff } from "@/app/split";
import { db } from "@/lib/db";
import { demoCreateLabel, demoModifyLabels, demoThreads } from "@/lib/demo-mail";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

type List = { name: string; cards: { id: string; title: string }[] };
let n = 0;

async function setup(count = 3) {
  const user = await testUser();
  const mcp = await connect(user.id, "Claude");
  const { call } = mcp;
  const as = <T,>(fn: () => Promise<T>) => runAs(user.id, fn);
  const client = `Client ${++n}`;
  const other = `Other ${n}`;
  const clientId = demoCreateLabel(client).id;
  await new Promise((r) => setTimeout(r, 2)); // demo label ids are the time
  const otherId = demoCreateLabel(other).id;
  const [first] = await call<List[]>("get_board");
  const cards: string[] = [];
  for (let i = 0; i < count; i++) cards.push((await call<{ card: string }>("create_ticket", { title: `Piece ${i + 1}`, list: first.name, label: client })).card);
  const labelsOf = async (id: string) => (await call<{ labels: string[] }>("get_card", { card_id: id })).labels.sort();
  const labels = () => call<string[]>("list_labels");
  const under = async (label: string) => (await call<List[]>("get_board", { label })).flatMap((l) => l.cards.map((c) => c.id)).sort();
  return { user, ...mcp, as, client, other, clientId, otherId, cards, labelsOf, labels, under };
}

describe("grouping cards under a label", () => {
  it("puts them under it in place of the one above, and undo puts it all back", async () => {
    const { as, client, other, cards, call, labelsOf, labels, under, close } = await setup();
    await as(() => setAgentRule("relabel", "act"));
    await call("add_label", { card_id: cards[0], label: other });
    const path = `${client}/Moving`;
    const res = await as(() => groupUnderLabel(cards.slice(0, 2), ` ${client} / Moving `));
    if ("error" in res) throw new Error(res.error);
    expect(res).toMatchObject({ made: true, changed: 2, label: { name: path } });
    expect(await labelsOf(cards[0])).toEqual([path, other].sort());
    expect(await labelsOf(cards[1])).toEqual([path]);
    expect(await labelsOf(cards[2])).toEqual([client]);
    expect(await under(path)).toEqual(cards.slice(0, 2).sort());
    expect(await under(client)).toEqual([...cards].sort());

    const back = await as(() => undoGroup(res.undo));
    expect(back.error).toBeUndefined();
    expect(await labelsOf(cards[0])).toEqual([client, other].sort());
    expect(await labelsOf(cards[1])).toEqual([client]);
    expect(await labels()).not.toContain(path);
    await close();
  });

  it("covers every email on a card, and leaves a waiting reply in the Inbox", async () => {
    const { as, user, client, clientId, cards, close } = await setup(1);
    const thread = demoThreads("INBOX")[0];
    const labelIds = demoModifyLabels(thread.threadId, [clientId], []);
    const row = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: cards[0] } });
    await db.email.create({ data: { userId: user.id, threadId: thread.threadId, subject: "x", from: "a@x.com", snippet: "", date: new Date(), parentId: row.id, labelIds } });
    const res = await as(() => groupUnderLabel(cards, `${client}/Moving`));
    if ("error" in res) throw new Error(res.error);
    const now = demoThreads().find((t) => t.threadId === thread.threadId)!.labelIds;
    expect(now).toContain("INBOX");
    expect(now).toContain(res.label.id);
    expect(now).not.toContain(clientId);
    await close();
  });

  it("a card split off later is in the group too, and joining one there already doesn't delete it on undo", async () => {
    const { as, client, cards, call, labelsOf, labels, close } = await setup();
    const path = `${client}/Moving`;
    await as(() => groupUnderLabel([cards[0]], path));
    const { task } = await call<{ task: { id: string } }>("add_task", { card_id: cards[0], title: "Quotes" });
    const split = await as(() => splitOff(cards[0], { tasks: [task.id] }, { title: "Repairs" }));
    if ("error" in split) throw new Error(split.error);
    expect(await labelsOf(split.to.threadId)).toEqual([path]);
    expect(await as(() => fetchGroupChoices(cards[0]))).toMatchObject([{ id: split.to.threadId, open: true }]);

    const joined = await as(() => groupUnderLabel([cards[1]], path.toLowerCase()));
    if ("error" in joined) throw new Error(joined.error);
    expect(joined.made).toBe(false);
    await as(() => undoGroup(joined.undo));
    expect(await labelsOf(cards[1])).toEqual([client]);
    expect(await labels()).toContain(path);
    await close();
  });

  it("changes nothing when a card isn't the user's", async () => {
    const [a, b] = [await setup(1), await setup(1)];
    const path = `${b.client}/Mine`;
    expect(await b.as(() => groupUnderLabel([b.cards[0], a.cards[0]], path))).toHaveProperty("error");
    expect(await b.as(() => groupUnderLabel(b.cards, " / "))).toHaveProperty("error");
    expect(await b.labelsOf(b.cards[0])).toEqual([b.client]);
    expect(await b.labels()).not.toContain(path);
    await a.close();
    await b.close();
  });

  it("an agent proposes it until allowed, by number, and always for more than a few", async () => {
    const { as, client, cards, call, labelsOf, close } = await setup(8);
    const path = `${client}/Moving`;
    await expect(call("group_cards", { label: path, card_ids: ["#1", "#2"] })).rejects.toThrow(/approval/);
    const { proposal, change } = await call<{ proposal: string; change: string }>("propose_change", { card_id: "#1", change: { action: "group", label: path, card_ids: ["1", "#2"] }, reason: "One matter" });
    expect(change).toBe(`Group with #2 Piece 2 under the new label ${path}, in place of the labels above it`);
    expect(await as(fetchProposals)).toHaveLength(1);
    expect(await labelsOf(cards[1])).toEqual([client]);
    expect(await as(() => decideProposal(proposal, true))).toMatchObject({ status: "approved" });
    expect(await labelsOf(cards[0])).toEqual([path]);
    expect(await labelsOf(cards[1])).toEqual([path]);

    // Approved once: a small one goes through, a bulk one is asked about again.
    await expect(call("group_cards", { label: path, card_ids: cards.slice(2) })).rejects.toThrow(/approval/);
    expect(await call("propose_change", { card_id: cards[2], change: { action: "group", label: path, card_ids: cards.slice(3) }, reason: "Rest" })).toMatchObject({ status: "pending" });
    expect(await call("group_cards", { label: path, card_ids: ["#3"] })).toMatchObject({ label: path, changed: 1 });
    expect(await labelsOf(cards[2])).toEqual([path]);
    await close();
  });
});
