import { describe, expect, it } from "vitest";
import { changeFileList, changeTextList, readFiles } from "@/lib/briefOps";
import { connect, testUser } from "./mcp";

type Brief = {
  where_its_at: string;
  waiting_on: string | null;
  waiting_since: string | null;
  decisions: string[];
  watch: string[];
  files: { label: string; location: string }[];
  updated_at: string | null;
  updated_by: string | null;
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

describe("brief list changes", () => {
  it("adds without duplicates and removes ignoring case and spacing", () => {
    const list = changeTextList(["Keep it short"], { add: ["keep  it short", "No legal threats"] });
    expect(list).toEqual(["Keep it short", "No legal threats"]);
    expect(changeTextList(list, { remove: ["KEEP IT SHORT"] })).toEqual(["No legal threats"]);
  });

  it("replaces with set, then applies add and remove", () => {
    expect(changeTextList(["a", "b"], { set: ["x", "y"], add: ["z"], remove: ["y"] })).toEqual(["x", "z"]);
  });

  it("leaves the list alone when there's no change", () => {
    expect(changeTextList(["a"], undefined)).toEqual(["a"]);
  });

  it("matches files by label or location, and relabels the same location", () => {
    let files = changeFileList([], { add: [{ label: "Contract", location: "Drive/PAL/contract.pdf" }] });
    files = changeFileList(files, { add: [{ label: "Signed contract", location: "drive/pal/contract.pdf" }] });
    expect(files).toEqual([{ label: "Signed contract", location: "drive/pal/contract.pdf" }]);
    expect(changeFileList(files, { remove: ["signed contract"] })).toEqual([]);
  });

  it("reads only well-formed stored files", () => {
    expect(readFiles([{ label: "a", location: "b" }, 3, null, { nope: 1 }])).toEqual([{ label: "a", location: "b" }]);
    expect(readFiles("junk")).toEqual([]);
  });
});

describe("MCP: the brief", () => {
  it("update_brief changes only what's given, and signs it with the agent", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id, "Claude");
    const { card } = await call<{ card: string }>("create_ticket", { title: "Lease renewal" });

    const first = await call<{ brief: Brief }>("update_brief", {
      card_id: card,
      where_its_at: "Draft lease sent to the landlord.",
      waiting_on: "Landlord",
      decisions: { add: ["Two-year term"] },
      watch: { add: ["Keep the tone neutral with Sini"] },
      files: { add: [{ label: "Draft lease", location: "https://drive.example/lease" }] },
    });
    expect(first.brief).toMatchObject({
      where_its_at: "Draft lease sent to the landlord.",
      waiting_on: "Landlord",
      waiting_since: today(),
      decisions: ["Two-year term"],
      watch: ["Keep the tone neutral with Sini"],
      files: [{ label: "Draft lease", location: "https://drive.example/lease" }],
      updated_by: "Claude",
    });
    expect(first.brief.updated_at).toBeTruthy();

    // A second, partial change: the rest stays.
    const second = await call<{ brief: Brief }>("update_brief", { card_id: card, decisions: { add: ["Rent fixed"], remove: ["two-year term"] } });
    expect(second.brief).not.toHaveProperty("where_its_at"); // only what changed comes back
    expect((await call<{ brief: Brief }>("get_card", { card_id: card })).brief).toMatchObject({ where_its_at: "Draft lease sent to the landlord.", waiting_on: "Landlord", decisions: ["Rent fixed"] });

    // Clearing who it's waiting on clears since when.
    const third = await call<{ brief: Brief }>("update_brief", { card_id: card, waiting_on: "" });
    expect(third.brief).toMatchObject({ waiting_on: null, waiting_since: null });
    await close();
  });

  it("takes a given waiting_since, and refuses one that isn't a date", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Invoice query" });
    const res = await call<{ brief: Brief }>("update_brief", { card_id: card, waiting_on: "Accounts", waiting_since: "2026-11-30" });
    expect(res.brief.waiting_since).toBe("2026-11-30");
    await expect(call("update_brief", { card_id: card, waiting_since: "next week" })).rejects.toThrow(/isn't a date/);
    await close();
  });

  it("get_card gives the brief first, before tasks and notes", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Boiler service" });
    await call("update_brief", { card_id: card, where_its_at: "Engineer booked." });
    await call("add_task", { card_id: card, title: "Confirm access" });
    const got = await call<Record<string, unknown>>("get_card", { card_id: card });
    const keys = Object.keys(got);
    expect(keys.indexOf("brief")).toBeLessThan(keys.indexOf("tasks"));
    expect(keys.indexOf("brief")).toBeLessThan(keys.indexOf("notes"));
    expect((got.brief as Brief).where_its_at).toBe("Engineer booked.");
    await close();
  });

  it("get_board shows where each card is at and who it's waiting on", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    type List = { name: string; cards: { id: string; where_its_at?: string; waiting_on?: string; waiting_since?: string }[] };
    const [first] = await call<List[]>("get_board");
    const { card } = await call<{ card: string }>("create_ticket", { title: "Planning permission", list: first.name });
    await call("update_brief", { card_id: card, where_its_at: "Application in.", waiting_on: "Council", waiting_since: "2026-12-01" });
    const lists = await call<List[]>("get_board");
    const found = lists.flatMap((l) => l.cards).find((c) => c.id === card);
    expect(found).toMatchObject({ where_its_at: "Application in.", waiting_on: "Council", waiting_since: "2026-12-01" });
    await close();
  });

  it("update_card's summary sets where it's at, signed by the agent", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id, "Claude");
    const { card } = await call<{ card: string }>("create_ticket", { title: "Garden fence" });
    await call("update_card", { card_id: card, summary: "Quote accepted." });
    const got = await call<{ brief: Brief }>("get_card", { card_id: card });
    expect(got.brief).toMatchObject({ where_its_at: "Quote accepted.", updated_by: "Claude" });
    await close();
  });

  it("keeps a date the wait runs to, apart from who it's waiting on", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "ECG" });
    const res = await call<{ brief: Brief & { waiting_until: string | null } }>("update_brief", { card_id: card, waiting_on: "Nightingale Surgery", waiting_until: "2026-12-15" });
    expect(res.brief).toMatchObject({ waiting_on: "Nightingale Surgery", waiting_until: "2026-12-15" });
    const cleared = await call<{ brief: Brief & { waiting_until: string | null } }>("update_brief", { card_id: card, waiting_on: "" });
    expect(cleared.brief).toMatchObject({ waiting_on: null, waiting_until: "2026-12-15" });
    expect((await call<{ brief: Brief & { waiting_until: string | null } }>("update_brief", { card_id: card, waiting_until: "" })).brief.waiting_until).toBeNull();
    await close();
  });
});
