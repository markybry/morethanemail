import { describe, expect, it } from "vitest";
import { setSendFrom } from "@/app/actions";
import { db } from "@/lib/db";
import { listLabels } from "@/lib/mail";
import { sendFromFor, wrongSender } from "@/lib/sendFrom";
import { runAs } from "@/lib/session";
import { connect, testUser } from "./mcp";

const names: Record<string, string> = { a: "pal", b: "pal/client/JR", c: "pal/client", d: "home" };
const right = (ids: string[], rules: Record<string, string>) => sendFromFor(ids, (id) => names[id], rules);

describe("the address to send from", () => {
  it("comes from the label, or the nearest one above it", () => {
    expect(right(["b"], { a: "work@x.com" })).toEqual(["work@x.com"]);
    expect(right(["a", "b"], { a: "work@x.com", c: "clients@x.com" })).toEqual(["clients@x.com"]);
    expect(right(["d"], { a: "work@x.com" })).toEqual([]);
    expect(right(["b", "d"], { a: "work@x.com", d: "me@x.com" })).toEqual(["work@x.com", "me@x.com"]);
  });
  it("flags only the user's own mail, from another address", () => {
    const mine = ["me@x.com", "work@x.com"];
    expect(wrongSender({ from: "Mark <Me@x.com>" }, ["work@x.com"], mine)).toBe("me@x.com");
    expect(wrongSender({ from: "Mark <work@x.com>", sent: true }, ["work@x.com"], mine)).toBeNull();
    expect(wrongSender({ from: "Sini <sini@x.com>" }, ["work@x.com"], mine)).toBeNull();
    expect(wrongSender({ from: "Mark <old@x.com>", sent: true }, ["work@x.com"], mine)).toBe("old@x.com");
    expect(wrongSender({ from: "Mark <me@x.com>" }, [], mine)).toBeNull();
  });
  it("is saved per label, given to agents, and marks the mail that went wrong", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const [label] = (await listLabels(user)).filter((l) => l.id.startsWith("Label_"));
    const save = (a: string | null) => runAs(user.id, () => setSendFrom(label.id, a));
    expect(await save("Work@Example.com")).toEqual({ [label.id]: "work@example.com" });
    expect(await save("nonsense")).toEqual({ [label.id]: "work@example.com" });

    const { card } = await call<{ card: string }>("create_ticket", { title: "Visit", label: label.name });
    const parent = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: card } });
    await db.email.create({ data: { userId: user.id, threadId: "t-wrong", subject: "Hi", from: `Me <${user.email}>`, snippet: "", date: new Date(), parentId: parent.id } });
    type Got = { send_from?: string; threads: { threadId: string; sent_from_wrong_address?: boolean }[] };
    const got = await call<Got>("get_card", { card_id: card });
    expect(got.send_from).toBe("work@example.com");
    expect(got.threads).toEqual([expect.objectContaining({ threadId: "t-wrong", sent_from_wrong_address: true })]);

    expect(await save(null)).toEqual({});
    expect((await call<Got>("get_card", { card_id: card })).send_from).toBeUndefined();
    await close();
  });
});
