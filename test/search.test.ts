import { describe, expect, it, vi } from "vitest";
import * as mail from "@/lib/mail";
import { connect, testUser } from "./mcp";

type Res = { cards: { threadId: string; number: number | null; title: string }[]; emails: unknown[]; note?: string; mail_error?: string };

describe("MCP: search by card number", () => {
  it("gives just that card for #N or N, without asking Gmail", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Boiler service" });
    const { number } = await call<{ number: string }>("get_card", { card_id: card });
    const list = vi.spyOn(mail, "listThreads");
    for (const q of [number, number.slice(1)]) {
      const res = await call<Res>("search", { query: q });
      expect(res.cards.map((c) => c.threadId)).toEqual([card]);
      expect(res.emails).toEqual([]);
      expect(res.note).toMatch(/Gmail not searched/);
    }
    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
    await close();
  });

  it("searches as text when no card has the number, and keeps cards if Gmail fails", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    await call("create_ticket", { title: "Flat 99999 lease" });
    const list = vi.spyOn(mail, "listThreads").mockRejectedValue(new Error("Gmail is down"));
    const res = await call<Res>("search", { query: "99999" });
    expect(res.note).toBeUndefined();
    expect(res.cards.map((c) => c.title)).toEqual(["Flat 99999 lease"]);
    expect(res.mail_error).toBeTruthy();
    expect(list).toHaveBeenCalled();
    list.mockRestore();
    await close();
  });
});
