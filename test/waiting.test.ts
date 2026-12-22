import { describe, expect, it } from "vitest";
import { fetchWaitingNames } from "@/app/actions";
import { runAs } from "@/lib/session";
import type { BoardEmail } from "@/lib/types";
import { chaseItem } from "@/lib/chase";
import { asksWho } from "@/lib/waiting";
import { connect, testUser } from "./mcp";

const lane = (id: string, name: string, parentId: string | null = null, finished = false) => ({ id, name, parentId, finished });
const lanes = [lane("a", "Active"), lane("w", "Waiting"), lane("s", "Needs assessment", "w"), lane("d", "Done waiting", null, true), lane("t", "Await quotes")];
const on = (waitingOn: string) => ({ brief: { waitingOn } }) as BoardEmail;

describe("asking who a card is waiting on", () => {
  it("asks on a move into a waiting list, or a section of one, when nobody's named", () => {
    expect(asksWho(lanes, "a", "w", on(""))).toBe(true);
    expect(asksWho(lanes, undefined, "s", on(""))).toBe(true);
    expect(asksWho(lanes, "a", "w", on("me"))).toBe(true);
  });
  it("doesn't when someone is, or it was waiting already, or the list isn't for waiting", () => {
    expect(asksWho(lanes, "a", "w", on("Maven"))).toBe(false);
    expect(asksWho(lanes, "w", "s", on(""))).toBe(false);
    expect(asksWho(lanes, "w", "w", on(""))).toBe(false);
    expect(asksWho(lanes, "w", "a", on(""))).toBe(false);
    expect(asksWho(lanes, "a", "d", on(""))).toBe(false);
  });
});

describe("a day with nobody named", () => {
  const until = (day: string) => ({ brief: { waitingOn: "", waitingUntil: `${day}T00:00:00.000Z` } }) as BoardEmail;
  it("is an answer while it's still to come", () => {
    expect(asksWho(lanes, "a", "w", until("2999-01-01"))).toBe(false);
    expect(asksWho(lanes, "a", "w", until("2020-01-01"))).toBe(true);
  });
  it("comes up in Chase on the day, not before", () => {
    const card = { ...until("2027-03-31"), tasks: [], done: false, partOf: null } as unknown as BoardEmail;
    expect(chaseItem(card, { today: "2027-03-30", now: new Date("2027-03-30T09:00:00Z") })).toBeNull();
    expect(chaseItem(card, { today: "2027-03-31", now: new Date("2027-03-31T09:00:00Z") })?.why).toBe("until");
  });
});

describe("names offered", () => {
  it("come from waits and task owners, most used first, only the user's own", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    for (const [title, who, owner] of [["One", "Maven", "maven"], ["Two", "HCC", "me"], ["Three", "Somebody who is going to tell us how things are going", "agent"]]) {
      const { card } = await call<{ card: string }>("create_ticket", { title });
      await call("update_brief", { card_id: card, waiting_on: who });
      await call("add_task", { card_id: card, title: "x", owner });
    }
    expect(await runAs(user.id, () => fetchWaitingNames())).toEqual(["Maven", "HCC"]);
    expect(await runAs((await testUser()).id, () => fetchWaitingNames())).toEqual([]);
    await close();
  });
});
