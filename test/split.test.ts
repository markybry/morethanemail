import { describe, expect, it } from "vitest";
import { decideProposal, fetchProposals, setAgentRule } from "@/app/proposals";
import { splitOff, undoSplitOff } from "@/app/split";
import { db } from "@/lib/db";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

type List = { name: string; cards: { id: string; title: string }[] };
type Card = {
  title: string;
  list: string | null;
  labels: string[];
  brief: { decisions: string[]; watch: string[]; files: { label: string }[] };
  tasks: { id: string; title: string }[];
  notes: { id: string; text: string }[];
  threads: { threadId: string }[];
  chat?: { id: string; text: string }[];
  related?: { id: string; note?: string }[];
};

async function setup() {
  const user = await testUser();
  const mcp = await connect(user.id, "Claude");
  const { call } = mcp;
  const as = <T,>(fn: () => Promise<T>) => runAs(user.id, fn);
  const [first] = await call<List[]>("get_board");
  const [label] = await call<string[]>("list_labels");
  const make = async (title: string) => (await call<{ card: string }>("create_ticket", { title, list: first.name, label })).card;
  const card = await make("Safeguarding");
  const below = await make("Below it");
  for (const title of ["Keep", "Get quotes", "Paint"]) await call("add_task", { card_id: card, title });
  await call("add_note", { card_id: card, text: "Wall cracked" });
  await call("add_note", { card_id: card, text: "Stays" });
  await call("update_brief", { card_id: card, where_its_at: "x", decisions: { add: ["Repairs wait", "No visits"] }, watch: { add: ["Tone"] }, files: { add: [{ label: "Photos", location: "C:/p" }] } });
  const row = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: card } });
  await db.email.create({ data: { userId: user.id, threadId: `t-${row.id}`, subject: "Damage", from: "a@x.com", snippet: "", date: new Date(), parentId: row.id } });
  const chat = await db.chat.create({ data: { userId: user.id, name: "Sini", messages: { create: { emailId: row.id, sender: "Sini", sentAt: new Date(), text: "Seen the wall", key: "k" } } } });
  const get = (id: string) => call<Card>("get_card", { card_id: id });
  const was = await get(card);
  const pick = {
    tasks: was.tasks.filter((t) => t.title !== "Keep").map((t) => t.id),
    notes: was.notes.filter((n) => n.text !== "Stays").map((n) => n.id),
    emails: [`t-${row.id}`],
    chat: was.chat!.map((m) => m.id),
    decisions: ["repairs  WAIT"],
    files: ["Photos"],
  };
  return { user, ...mcp, as, first, label, card, below, get, was, pick, chat };
}
const titles = (c: Card) => c.tasks.map((t) => t.title);

describe("splitting a card", () => {
  it("moves what was picked to a new card beside it, and undo puts it all back", async () => {
    const { as, card, below, get, was, pick, first, label, call, close } = await setup();
    const res = await as(() => splitOff(card, pick, { title: "Damage at 17" }));
    if ("error" in res) throw new Error(res.error);
    const id = res.to.threadId;
    const [left, moved] = [await get(card), await get(id)];
    expect(titles(moved)).toEqual(["Get quotes", "Paint"]);
    expect(moved).toMatchObject({ list: first.name, labels: [label], brief: { decisions: ["Repairs wait"], watch: [], files: [{ label: "Photos" }] } });
    expect(moved.notes.map((n) => n.text)).toEqual(["Wall cracked"]);
    expect(moved.threads).toHaveLength(1);
    expect(moved.chat).toHaveLength(1);
    expect(moved.related?.[0].id).toBe(card);
    expect(titles(left)).toEqual(["Keep"]);
    expect(left.brief).toMatchObject({ decisions: ["No visits"], watch: ["Tone"], files: [] });
    expect(left.threads).toHaveLength(0);
    const order = async () => (await call<List[]>("get_board"))[0].cards.map((c) => c.id);
    expect(await order()).toEqual([card, id, below]);

    const back = await as(() => undoSplitOff(res.undo));
    expect(back.error).toBeUndefined();
    const now = await get(card);
    expect(titles(now)).toEqual(titles(was));
    expect([...now.brief.decisions].sort()).toEqual([...was.brief.decisions].sort());
    expect(now.threads).toHaveLength(1);
    expect(now.related).toBeUndefined();
    expect(await order()).toEqual([card, below]);
    await close();
  });

  it("moves nothing, and leaves no new card, when something picked isn't there", async () => {
    const { as, card, get, was, pick, call, close } = await setup();
    const count = async () => (await call<List[]>("get_board")).flatMap((l) => l.cards).length;
    const before = await count();
    expect(await as(() => splitOff(card, { ...pick, notes: ["gone"] }, { title: "X" }))).toMatchObject({ error: expect.stringMatching(/Nothing was moved/) });
    expect(await as(() => splitOff(card, { emails: [card] }, { title: "X" }))).toMatchObject({ error: expect.stringMatching(/own email/) });
    expect(await as(() => splitOff(card, pick, { cardId: "nope" }))).toMatchObject({ error: expect.any(String) });
    expect(await as(() => splitOff(card, {}, { title: "X" }))).toMatchObject({ error: expect.any(String) });
    expect(titles(await get(card))).toEqual(titles(was));
    expect(await count()).toBe(before);
    await close();
  });

  it("can't take from another user's card, or give to one", async () => {
    const [a, b] = [await setup(), await setup()];
    expect(await b.as(() => splitOff(a.card, a.pick, { title: "Mine" }))).toHaveProperty("error");
    expect(await b.as(() => splitOff(b.card, b.pick, { cardId: a.card }))).toHaveProperty("error");
    expect(await b.as(() => splitOff(b.card, { tasks: a.pick.tasks }, { title: "Mine" }))).toHaveProperty("error");
    expect(titles(await a.get(a.card))).toHaveLength(3);
    await a.close();
    await b.close();
  });

  it("an agent proposes it until allowed, and approving moves things to the other card", async () => {
    const { as, card, below, get, pick, call, close } = await setup();
    await expect(call("split_card", { card_id: card, into_card_id: below, ...pick })).rejects.toThrow(/approval/);
    const { proposal, change } = await call<{ proposal: string; change: string }>("propose_change", { card_id: card, change: { action: "split", into_card_id: "#2", ...pick }, reason: "Separate matter" });
    expect(change).toBe("Split off 2 tasks, 1 note, 1 email, 1 chat message, 1 decision, 1 file to Below it");
    expect(await as(fetchProposals)).toHaveLength(1);
    expect(await as(() => decideProposal(proposal, true))).toMatchObject({ status: "approved" });
    expect(titles(await get(below))).toEqual(["Get quotes", "Paint"]);

    await as(() => setAgentRule("merge", "act"));
    const res = await call<{ to: { id: string; new?: boolean } }>("split_card", { card_id: card, title: "Rest", watch: ["Tone"] });
    expect(res.to.new).toBe(true);
    expect((await get(res.to.id)).brief.watch).toEqual(["Tone"]);
    await close();
  });
});
