import { describe, expect, it } from "vitest";
import { addLink } from "@/app/actions";
import { decideProposal, setAgentRule } from "@/app/proposals";
import { db } from "@/lib/db";
import { caseUrl, margoCases, readCaseUrl } from "@/lib/margo";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

// A card tied to a case in Margo: the case is kept there, the correspondence here.

const RES = "aaaaaaaaaaaaaaaaaaaaaaaa";
const CASE = "bbbbbbbbbbbbbbbbbbbbbbbb";
type Card = {
  brief: { where_its_at: string; decisions: string[]; watch: string[] };
  margo_cases?: { title?: string; resident_id: string; case_id: string; url: string }[];
  notes: { id: string; text: string }[];
  notes_not_shown?: string;
};

async function setup() {
  const user = await testUser();
  const mcp = await connect(user.id);
  const { card } = await mcp.call<{ card: string }>("create_ticket", { title: "Night cover" });
  const get = (args = {}) => mcp.call<Card>("get_card", { card_id: card, ...args });
  const link = (args = {}) => mcp.call("link_margo_case", { card_id: card, resident_id: RES, case_id: CASE, title: "Safety at home", ...args });
  return { user, ...mcp, card, get, link };
}

describe("a Margo case's address", () => {
  it("is told from other links", () => {
    expect(readCaseUrl(caseUrl(RES, CASE))).toEqual({ residentId: RES, caseId: CASE });
    expect(readCaseUrl(`${caseUrl(RES, CASE)}/?tab=notes`)).toEqual({ residentId: RES, caseId: CASE });
    for (const other of [`https://margo.primaryaccessltd.co.uk/residents/${RES}`, caseUrl(RES, CASE).replace("margo.", "evil."), "nonsense", ""]) expect(readCaseUrl(other)).toBeNull();
  });
});

describe("MCP: cards with a case in Margo", () => {
  it("links several cases, each once, and unlinks them", async () => {
    const { user, call, close, card, get, link } = await setup();
    expect((await get()).margo_cases).toBeUndefined();
    await link();
    await link({ title: "Safety at home (new title)" });
    await link({ resident_id: "c1", case_id: "c2", title: "Other client" });
    expect((await get()).margo_cases).toEqual([
      { title: "Safety at home (new title)", resident_id: RES, case_id: CASE, url: caseUrl(RES, CASE) },
      { title: "Other client", resident_id: "c1", case_id: "c2", url: caseUrl("c1", "c2") },
    ]);
    // Pasted in the app without a title, it's the same link and keeps its name.
    const row = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: card } });
    const res = await runAs(user.id, () => addLink({ threadId: card, subject: row.subject, from: row.from, snippet: row.snippet, date: row.date.toISOString() }, caseUrl(RES, CASE), ""));
    expect(margoCases([res.link!])).toMatchObject([{ title: "Safety at home (new title)", caseId: CASE }]);
    await link({ unlink: true });
    expect((await get()).margo_cases).toHaveLength(1);
    await expect(call("link_margo_case", { card_id: card, resident_id: "../x", case_id: CASE })).rejects.toThrow();
    await close();
  });

  it("refuses new decisions, watch points and long positions, keeping what's there", async () => {
    const { call, close, card, get, link } = await setup();
    const brief = (args: object) => call("update_brief", { card_id: card, ...args });
    await brief({ decisions: { add: ["No visits", "Old one"] }, watch: { add: ["Tone"] }, where_its_at: "x".repeat(900) });
    await link();
    expect((await get()).brief).toMatchObject({ decisions: ["No visits", "Old one"], watch: ["Tone"] });

    await expect(brief({ decisions: { add: ["New one"] }, waiting_on: "HCC" })).rejects.toThrow(/Nothing was saved.*decisions go there/);
    await expect(brief({ watch: { set: ["Tone", "Another"] } })).rejects.toThrow(/things to watch/);
    await expect(brief({ where_its_at: "y".repeat(401) })).rejects.toThrow(/400 characters/);
    await expect(call("update_card", { card_id: card, summary: "y".repeat(401) })).rejects.toThrow(/400 characters/);
    await expect(call("propose_change", { card_id: card, change: { action: "update_brief", decisions: { add: ["New one"] } }, reason: "r" })).rejects.toThrow(/Margo/);
    expect((await get()).brief).toMatchObject({ decisions: ["No visits", "Old one"], waiting_on: null });

    // Taking off, the wait and a short line are fine.
    await brief({ decisions: { remove: ["Old one"] }, watch: { set: ["Tone"] }, waiting_on: "HCC", where_its_at: "Asked HCC on Monday." });
    expect((await get()).brief).toMatchObject({ decisions: ["No visits"], watch: ["Tone"], waiting_on: "HCC", where_its_at: "Asked HCC on Monday." });
    await close();
  });

  it("refuses a proposal approved after the case was linked", async () => {
    const { user, call, close, card, get, link } = await setup();
    await runAs(user.id, () => setAgentRule("brief", "propose"));
    const { proposal } = await call<{ proposal: string }>("propose_change", { card_id: card, change: { action: "update_brief", decisions: { add: ["New one"] } }, reason: "r" });
    await expect(link()).rejects.toThrow(/approval/);
    await runAs(user.id, () => setAgentRule("brief", "act"));
    await link();
    await runAs(user.id, () => decideProposal(proposal, true));
    expect((await get()).brief.decisions).toEqual([]);
    await close();
  });

  it("points notes about the case to Margo", async () => {
    const { call, close, card, link } = await setup();
    const hint = async () => (await call<{ hint: string }>("add_note", { card_id: card, text: "n" })).hint;
    expect(await hint()).not.toMatch(/Margo/);
    await link();
    expect(await hint()).toMatch(/Margo/);
    expect((await call<unknown[]>("get_board"))).toBeTruthy();
    await close();
  });
});

describe("MCP: a card with many notes", () => {
  it("gives the newest five still current, says how many more, and all when asked", async () => {
    const { user, call, close, card, get } = await setup();
    for (let i = 1; i <= 8; i++) await call("add_note", { card_id: card, text: `Note ${i}` });
    const newest = (await get({ all_notes: true })).notes[0];
    await call("update_note", { note_id: newest.id, superseded: true });
    const got = await get();
    expect(got.notes.map((n) => n.text)).toEqual(["Note 7", "Note 6", "Note 5", "Note 4", "Note 3"]);
    expect(got.notes_not_shown).toMatch(/^3 more/);
    const all = await get({ all_notes: true });
    expect(all.notes).toHaveLength(8);
    expect(all.notes_not_shown).toBeUndefined();
    expect(user.id).toBeTruthy();
    await close();
  });
});
