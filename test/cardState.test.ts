import { describe, expect, it } from "vitest";
import { byPressing, cardState, groupLabel } from "@/lib/cardState";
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

describe("the label a card is grouped under", () => {
  it("is its most specific, inside the open label", () => {
    expect(groupLabel(["pal", "pal/client/JR", "other"], null)).toBe("pal/client/JR");
    expect(groupLabel(["pal", "pal/client/JR", "work/a/b/c"], "pal")).toBe("pal/client/JR");
    expect(groupLabel(["pal"], "pal")).toBe("");
    expect(groupLabel([], null)).toBe("");
  });
});
