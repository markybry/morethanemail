import { describe, expect, it } from "vitest";
import { columnsFrom, labelColumns } from "@/lib/boardColumns";
import { byPressing, cardState } from "@/lib/cardState";
import type { BoardEmail, Brief, TaskDTO } from "@/lib/types";

const clock = { today: "2026-12-22", now: new Date("2026-12-22T10:00:00Z"), myName: "Test User" };
const at = (day: string) => `${day}T00:00:00.000Z`;
const task = (owner: string, due?: string): TaskDTO => ({ id: "t", title: "x", notes: "", done: false, dueDate: due ? at(due) : null, dueTime: false, owner });
const card = (brief: Partial<Brief>, tasks: TaskDTO[] = [], more: Partial<BoardEmail> = {}) =>
  ({ threadId: "c", title: "Card", date: at("2026-12-01"), done: false, partOf: null, newReply: false, fresh: false, tasks, brief: { waitingOn: "", waitingSince: null, waitingUntil: null, chasedAt: null, chaseAt: null, ...brief }, ...more }) as BoardEmail;
const state = (...a: Parameters<typeof card>) => cardState(card(...a), clock).state;
const maven = { waitingOn: "Maven", waitingSince: at("2026-12-20") };

describe("whose move a card is", () => {
  it("a new reply comes before everything, then chasing", () => {
    expect(state({ ...maven, waitingUntil: at("2026-12-01") }, [task("me")], { newReply: true })).toBe("reply");
    expect(state({ ...maven, waitingUntil: at("2026-12-01") }, [task("me")])).toBe("chase");
  });
  it("is the user's with something to do now or within a week, even while waiting", () => {
    expect(state({}, [task("")])).toBe("mine");
    expect(state(maven, [task("me", "2026-12-24")])).toBe("mine");
    expect(state({ waitingOn: "me" })).toBe("mine");
  });
  it("is theirs while waiting, with only later tasks of the user's", () => {
    expect(state(maven)).toBe("theirs");
    expect(state(maven, [task("me", "2027-01-08")])).toBe("theirs");
    expect(state({}, [task("Sini", "2027-01-08")])).toBe("theirs");
  });
  it("is later when nothing happens until a date, and has no next step with nothing on it", () => {
    expect(state({}, [task("me", "2027-01-31")])).toBe("later");
    expect(state({ waitingUntil: at("2027-03-31") })).toBe("later");
    expect(state({})).toBe("none");
    expect(state({}, [{ ...task("me"), done: true }])).toBe("none");
  });
  it("sorts the most pressing first, sooner dates before later and none last", () => {
    const list = [card({}), card(maven), card({}, [task("me")]), card({}, [task("me", "2026-12-20")]), card({}, [task("me", "2026-12-24")])].map((c) => cardState(c, clock));
    expect([...list].sort(byPressing).map((p) => `${p.state} ${p.day}`)).toEqual(["mine 2026-12-20", "mine 2026-12-24", "mine 9999", "none 9999", "theirs 9999"]);
  });
});

describe("the board's columns", () => {
  const cut = (by: "next" | "label" | "person", cards: BoardEmail[], names: string[][] = [], under: string | null = null) =>
    columnsFrom(by, cards.map((c) => cardState(c, clock)), { under, namesOf: (p) => names[cards.indexOf(p.card)] ?? [], myName: "Test User" }).map((c) => `${c.title} ${c.cards.length}`);

  it("by next step are always all there, left to right", () => {
    expect(cut("next", [])).toEqual(["No next step 0", "Later 0", "New 0", "Chase 0", "My move 0", "Their move 0"]);
    expect(cut("next", [card({ ...maven, waitingUntil: at("2026-12-01") }), card({}, [task("me")])])).toEqual(["No next step 0", "Later 0", "New 0", "Chase 1", "My move 1", "Their move 0"]);
  });
  it("by label are the ones a level down, a card in each it has", () => {
    expect(labelColumns(["pal", "pal/client/JR", "other"], null)).toEqual(["other", "pal"]);
    expect(labelColumns(["pal", "pal/client/JR", "work/a"], "pal")).toEqual(["pal/client"]);
    expect(labelColumns(["pal"], "pal")).toEqual([""]);
    expect(cut("label", [card({}), card({})], [["pal/client/JR", "other"], []])).toEqual(["other 1", "pal 1", "No label 1"]);
    expect(cut("label", [card({}), card({})], [["pal/client/JR"], ["pal"]], "pal")).toEqual(["client 1", "Just pal 1"]);
  });
  it("by person put the user first", () => {
    expect(cut("person", [card(maven), card({}, [task("me")]), card({})])).toEqual(["Me 1", "Nobody yet 1", "Maven 1"]);
  });
});
