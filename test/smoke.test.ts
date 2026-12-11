import { describe, expect, it } from "vitest";
import { connect, testUser } from "./mcp";

describe("test setup", () => {
  it("runs MCP tools against the in-memory database", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const made = await call<{ card: string }>("create_ticket", { title: "Smoke test" });
    const card = await call<{ title: string; number: string }>("get_card", { card_id: made.card });
    expect(card.title).toBe("Smoke test");
    expect(card.number).toBe("#1");
    expect((await call<{ id: string }>("get_card", { card_id: "#1" })).id).toBe(made.card);
    await close();
  });
});
