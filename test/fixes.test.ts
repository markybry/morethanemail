import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { connect, testUser } from "./mcp";

describe("MCP: smaller fixes", () => {
  it("takes a bare number as a card id, as well as #number", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Numbered" });
    expect((await call<{ id: string }>("get_card", { card_id: "1" })).id).toBe(card);
    expect((await call<{ id: string }>("get_card", { card_id: "#1" })).id).toBe(card);
    await expect(call("get_card", { card_id: "99" })).rejects.toThrow(/No card/);
    await close();
  });

  it("changes and deletes notes", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Noted" });
    await call("add_note", { card_id: card, text: "First go" });
    let notes = (await call<{ notes: { id: string; text: string }[] }>("get_card", { card_id: card })).notes;
    await call("update_note", { note_id: notes[0].id, text: "Second go" });
    notes = (await call<{ notes: { id: string; text: string }[] }>("get_card", { card_id: card })).notes;
    expect(notes.map((n) => n.text)).toEqual(["Second go"]);
    await call("delete_note", { note_id: notes[0].id });
    expect((await call<{ notes: unknown[] }>("get_card", { card_id: card })).notes).toEqual([]);
    await expect(call("delete_note", { note_id: "nope" })).rejects.toThrow(/No note/);
    await close();
  });

  it("marks history moves into lists that no longer exist", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Old moves" });
    const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: user.id, threadId: card } } });
    await db.activity.create({ data: { userId: user.id, emailId: row.id, kind: "moved", detail: "Departure lounge" } });
    const got = await call<{ history: { kind: string; detail: string }[] }>("get_card", { card_id: card });
    expect(got.history).toContainEqual(expect.objectContaining({ kind: "moved", detail: "Departure lounge (old list)" }));
    await close();
  });

  it("marks a note superseded, and says when a task has no owner", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Superseded" });
    await call("add_note", { card_id: card, text: "Visit on Monday" });
    const [n] = (await call<{ notes: { id: string }[] }>("get_card", { card_id: card })).notes;
    await call("update_note", { note_id: n.id, superseded: true });
    expect((await call<{ notes: { text: string; superseded?: boolean }[] }>("get_card", { card_id: card })).notes[0]).toMatchObject({ text: "Visit on Monday", superseded: true });
    await expect(call("update_note", { note_id: n.id })).rejects.toThrow(/Give text/);

    expect(await call<{ note?: string }>("add_task", { card_id: card, title: "Ring them" })).toMatchObject({ note: expect.stringMatching(/No owner/) });
    expect((await call<{ note?: string }>("add_task", { card_id: card, title: "Ring them", owner: "me" })).note).toBeUndefined();
    await close();
  });
});
