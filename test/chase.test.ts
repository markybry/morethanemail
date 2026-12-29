import { describe, expect, it } from "vitest";
import { chaseCard, undoChase } from "@/app/actions";
import { chaseItem } from "@/lib/chase";
import { dayOf, HOME_ZONE, homeMidnight, plusDays } from "@/lib/day";
import { labelSummary, summaryPdf } from "@/lib/labelSummary";
import { db } from "@/lib/db";
import { listLabels } from "@/lib/mail";
import { runAs } from "@/lib/session";
import type { BoardEmail, Brief, TaskDTO } from "@/lib/types";
import { connect, testUser } from "./mcp";

const clock = { today: "2026-12-22", now: new Date("2026-12-22T10:00:00Z"), myName: "Test User" };
const task = (t: Partial<TaskDTO>): TaskDTO => ({ id: "t", title: "Send it", notes: "", done: false, dueDate: null, dueTime: false, owner: "", ...t });
const card = (brief: Partial<Brief>, tasks: TaskDTO[] = [], more: Partial<BoardEmail> = {}) =>
  ({ threadId: "c", title: "Card", done: false, partOf: null, tasks, brief: { waitingOn: "", waitingSince: null, waitingUntil: null, chasedAt: null, chaseAt: null, ...brief }, ...more }) as BoardEmail;
const why = (c: BoardEmail) => chaseItem(c, clock)?.why ?? null;
const at = (day: string) => `${day}T00:00:00.000Z`;

describe("who to chase", () => {
  it("comes up on the day it was waiting until, not before", () => {
    expect(why(card({ waitingOn: "HCC", waitingSince: at("2026-12-01"), waitingUntil: at("2026-12-22") }))).toBe("until");
    expect(why(card({ waitingOn: "HCC", waitingSince: at("2026-12-01"), waitingUntil: at("2026-12-23") }))).toBeNull();
  });
  it("comes up after a week with no date", () => {
    expect(why(card({ waitingOn: "Maven", waitingSince: at("2026-12-15") }))).toBe("quiet");
    expect(why(card({ waitingOn: "Maven", waitingSince: at("2026-12-16") }))).toBeNull();
  });
  it("comes up for someone else's overdue task, never the user's own", () => {
    const late = { dueDate: at("2026-12-20") };
    expect(why(card({}, [task({ ...late, owner: "Sini" })]))).toBe("task");
    expect(why(card({ waitingOn: "me" }, [task({ ...late, owner: "Sini" })]))).toBe("task");
    for (const owner of ["", "me", "Test User", "agent"]) expect(why(card({}, [task({ ...late, owner })]))).toBeNull();
    expect(why(card({}, [task({ dueDate: at("2026-12-22"), owner: "Sini" })]))).toBeNull();
  });
  it("leaves out what's waiting on the user, and finished cards", () => {
    expect(why(card({ waitingOn: "me", waitingSince: at("2026-11-01"), waitingUntil: at("2026-12-01") }))).toBeNull();
    expect(why(card({ waitingOn: "HCC", waitingSince: at("2026-11-01") }, [], { done: true }))).toBeNull();
  });
  it("stays quiet until the day to ask again, tasks included", () => {
    const tasks = [task({ owner: "Sini", dueDate: at("2026-12-20") })];
    const wait = { waitingOn: "Sini", waitingSince: at("2026-12-01"), chasedAt: at("2026-12-21") };
    expect(why(card({ ...wait, chaseAt: at("2026-12-28") }, tasks))).toBeNull();
    expect(why(card({ ...wait, chaseAt: at("2026-12-22") }, tasks))).toBe("ask");
  });
});

describe("UK days", () => {
  it("start at midnight here, summer and winter", () => {
    expect(homeMidnight("2026-12-22").toISOString()).toBe("2026-12-22T00:00:00.000Z");
    expect(homeMidnight("2026-07-01").toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });
});

type Today = { chase: { id: string; who?: string; last_chased?: string }[]; tasks: { title: string; overdue?: boolean }[] };

describe("chasing a card", () => {
  const today = dayOf(new Date(), HOME_ZONE);
  const setup = async () => {
    const user = await testUser();
    const c = await connect(user.id, "Claude");
    const [first] = await c.call<{ name: string }[]>("get_board");
    const { card: id } = await c.call<{ card: string }>("create_ticket", { title: "Payroll journals", list: first.name });
    await c.call("update_brief", { card_id: id, waiting_on: "Maven", waiting_since: plusDays(today, -10) });
    return { user, id, ...c };
  };
  const row = (threadId: string) => db.email.findFirstOrThrow({ where: { threadId } });

  it("get_today lists it, and the user's own tasks apart from other people's", async () => {
    const { id, call, close } = await setup();
    await call("add_task", { card_id: id, title: "Mine", due_date: plusDays(today, -1) });
    await call("add_task", { card_id: id, title: "Theirs", due_date: plusDays(today, -1), owner: "Maven" });
    const t = await call<Today>("get_today");
    expect(t.chase.map((x) => [x.id, x.who])).toEqual([[id, "Maven"]]);
    expect(t.tasks.map((x) => [x.title, x.overdue])).toEqual([["Mine", true]]);
    await close();
  });

  it("log_chase takes it off until the day to ask again, and a new wait starts afresh", async () => {
    const { id, call, close } = await setup();
    await expect(call("log_chase", { card_id: id, ask_again: today })).rejects.toThrow(/after today/);
    await expect(call("log_chase", { card_id: id, ask_again: "2027-02-31" })).rejects.toThrow(/isn't a date/);
    await call("log_chase", { card_id: id, ask_again: plusDays(today, 3), how: "rang" });
    expect((await call<Today>("get_today")).chase).toEqual([]);
    expect((await db.activity.findFirstOrThrow({ where: { kind: "chased", email: { threadId: id } } })).detail).toMatch(/^Maven, ask again .*: rang$/);
    await call("update_brief", { card_id: id, where_its_at: "Rang them." });
    expect((await row(id)).chaseAt).not.toBeNull();
    await call("update_brief", { card_id: id, waiting_on: "Lorna", waiting_since: plusDays(today, -8) });
    expect((await row(id)).chaseAt).toBeNull();
    expect((await call<Today>("get_today")).chase.map((x) => x.who)).toEqual(["Lorna"]);
    await close();
  });

  it("a reply puts it back with the user; undo puts everything back", async () => {
    const { user, id, call, close } = await setup();
    const b = await row(id);
    const before = { waitingOn: b.waitingOn, waitingSince: b.waitingSince!.toISOString(), waitingUntil: null, chasedAt: null, chaseAt: null };
    await runAs(user.id, () => chaseCard(id, { outcome: "replied", who: "Maven" }));
    expect((await row(id)).waitingOn).toBe("me");
    await runAs(user.id, () => undoChase(id, before));
    expect(await row(id)).toMatchObject({ waitingOn: "Maven", chasedAt: null, chaseAt: null });
    expect(await db.activity.count({ where: { kind: "replied", email: { threadId: id } } })).toBe(0);
    expect((await call<Today>("get_today")).chase).toHaveLength(1);
    await close();
  });

  it("can't touch another user's card", async () => {
    const { id, close } = await setup();
    const other = await testUser();
    await expect(runAs(other.id, () => chaseCard(id, { outcome: "chased" }))).rejects.toThrow(/No card/);
    await close();
  });
});

describe("a label's summary", () => {
  it("covers the label and those under it, without its old things to watch", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id, "Claude");
    const labels = await runAs(user.id, () => listLabels(user));
    const label = labels.find((l) => !labels.some((x) => x.name.startsWith(`${l.name}/`)))!;
    const [first] = await call<{ name: string }[]>("get_board");
    const { card: id } = await call<{ card: string }>("create_ticket", { title: "In it", list: first.name, label: label.name });
    await call("create_ticket", { title: "Not in it", list: first.name });
    await call("update_brief", { card_id: id, where_its_at: "Agreed → soon", waiting_on: "HCC" });
    const row = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: id } });
    await db.note.create({ data: { id: `brief_${row.id}`, emailId: row.id, body: "WATCH\n- SECRET" } });
    await call("add_note", { card_id: id, text: "Rang them" });
    await call("add_task", { card_id: id, title: "Send the form", owner: "Sini" });
    const s = (await runAs(user.id, () => labelSummary(label.id)))!;
    expect(s.cards.map((c) => c.title)).toContain("In it");
    expect(s.cards.map((c) => c.title)).not.toContain("Not in it");
    expect(s.owed.map((o) => o.who)).toEqual(expect.arrayContaining(["Sini", "HCC"]));
    expect(JSON.stringify(s)).not.toContain("SECRET");
    expect(JSON.stringify(s.timeline)).toContain("Rang them");
    expect(Buffer.from(await summaryPdf(s)).subarray(0, 4).toString()).toBe("%PDF");
    expect(await runAs(user.id, () => labelSummary("nope"))).toBeNull();
    await close();
  });
});
