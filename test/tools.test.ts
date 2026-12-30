import { describe, expect, it } from "vitest";
import { connect, testUser } from "./mcp";

// What a connected agent sees when it asks for the tools: every one must be there.
describe("MCP: tool list", () => {
  it("offers every tool", async () => {
    const user = await testUser();
    const { client, close } = await connect(user.id);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "add_chat",
        "add_email",
        "add_label",
        "add_note",
        "add_task",
        "archive_card",
        "create_ticket",
        "delete_note",
        "export_card",
        "get_attachment",
        "get_board",
        "get_card",
        "get_today",
        "get_triage",
        "group_cards",
        "link_cards",
        "link_margo_case",
        "list_labels",
        "log_chase",
        "move_card",
        "propose_change",
        "read_email",
        "relate_cards",
        "remove_label",
        "save_draft",
        "search", "split_card",
        "unrelate_cards",
        "withdraw_proposal",
        "update_brief",
        "update_card",
        "update_note",
        "update_task",
      ].sort(),
    );
    const addTask = tools.find((t) => t.name === "add_task")!;
    expect(Object.keys(addTask.inputSchema.properties ?? {})).toContain("owner");
    await close();
  });
});
