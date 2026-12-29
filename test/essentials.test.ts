import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { addLink } from "@/app/actions";
import { decideProposal } from "@/app/proposals";
import { db } from "@/lib/db";
import { caseUrl } from "@/lib/margo";
import { runAs } from "@/lib/session";
import { migrations } from "./db";
import { connect, testUser } from "./mcp";

// Decisions, things to watch and descriptions went into notes (migration 0049).

describe("moving decisions, watch points and descriptions into a note", () => {
  it("keeps every word, one note a card, and leaves other cards alone", async () => {
    const pg = new PGlite();
    const all = migrations();
    const at = all.findIndex((m) => m.name.startsWith("0049"));
    for (const m of all.slice(0, at)) await pg.exec(m.sql);
    await pg.exec(`INSERT INTO "User" ("id", "email", "updatedAt") VALUES ('u', 'u@x.com', now())`).catch(() => pg.exec(`INSERT INTO "User" ("id", "email") VALUES ('u', 'u@x.com')`));
    const card = (id: string, threadId: string, snippet: string, decisions: string[], watch: string[], parentId: string | null = null) =>
      pg.query(`INSERT INTO "Email" ("id","userId","threadId","subject","from","snippet","date","decisions","watch","parentId") VALUES ($1,'u',$2,'s','f',$3,now(),$4,$5,$6)`, [id, threadId, snippet, decisions, watch, parentId]);
    await card("full", "local:1", " Line one\nLine two ", ["It's \"fixed\", at 50%", "Two"], ["Tone, please"]);
    await card("email", "t1", "Gmail preview", ["Only this"], []);
    await card("plain", "t2", "Gmail preview", [], []);
    await card("bare", "local:2", "  ", [], []);
    await card("child", "local:3", "Shown on its card", [], [], "full");
    await pg.exec(all[at].sql);

    const notes = (await pg.query<{ emailId: string; body: string; superseded: boolean }>(`SELECT "emailId", "body", "superseded" FROM "Note" ORDER BY "emailId"`)).rows;
    expect(notes.map((n) => n.emailId)).toEqual(["email", "full"]);
    const head = "Moved here from the old sections of this card, 29 December 2026.\n\n";
    expect(notes[0]).toMatchObject({ body: `${head}DECIDED\n- Only this`, superseded: false });
    expect(notes[1].body).toBe(`${head}DESCRIPTION\nLine one\nLine two\n\nDECIDED\n- It's "fixed", at 50%\n- Two\n\nWATCH\n- Tone, please`);
    const left = (await pg.query<{ id: string; snippet: string; decisions: string[] }>(`SELECT "id", "snippet", "decisions" FROM "Email" ORDER BY "id"`)).rows;
    expect(Object.fromEntries(left.map((r) => [r.id, r.snippet]))).toEqual({ full: "", email: "Gmail preview", plain: "Gmail preview", bare: "", child: "Shown on its card" });
    expect(left.find((r) => r.id === "full")!.decisions).toHaveLength(2); // the backup
  });
});

describe("MCP: what cards no longer keep apart", () => {
  it("is refused whole, not dropped, from an old copy of the tools or an old proposal", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Shed", description: "Blue one" });
    type Got = { brief: { waiting_on: string | null }; notes: { text: string }[]; links?: unknown };
    const get = () => call<Got>("get_card", { card_id: card });
    expect((await get()).notes.map((n) => n.text)).toEqual(["Blue one"]);
    await expect(call("update_brief", { card_id: card, waiting_on: "Bob", decisions: { add: ["x"] } })).rejects.toThrow(/Nothing was saved.*add_note/);
    await expect(call("update_card", { card_id: card, description: "x" })).rejects.toThrow(/Nothing was saved/);
    await expect(call("split_card", { card_id: card, title: "New", watch: ["x"] })).rejects.toThrow(/Nothing was saved/);
    await expect(call("propose_change", { card_id: card, change: { action: "update_brief", watch: { add: ["x"] } }, reason: "r" })).rejects.toThrow(/Nothing was saved/);

    const row = await db.email.findFirstOrThrow({ where: { userId: user.id, threadId: card } });
    const old = await db.changeProposal.create({ data: { userId: user.id, emailId: row.id, agent: "Claude", change: { action: "update_brief", waiting_on: "Bob", decisions: { add: ["x"] } }, summary: "s", reason: "r" } });
    expect(await runAs(user.id, () => decideProposal(old.id, true))).toMatchObject({ status: "failed", error: expect.stringMatching(/Nothing was saved/) });
    expect((await get()).brief.waiting_on).toBeNull();
    await close();
  });

  it("gives an agent the card's web links, less its Margo cases", async () => {
    const user = await testUser();
    const { call, close } = await connect(user.id);
    const { card } = await call<{ card: string }>("create_ticket", { title: "Shed" });
    const snap = { threadId: card, subject: "Shed", from: "a", snippet: "", date: new Date().toISOString() };
    await runAs(user.id, async () => {
      await addLink(snap, "https://shop.example/shed", "The shed");
      await addLink(snap, caseUrl("r1", "c1"), "Case");
    });
    const got = await call<{ links: unknown; margo_cases: unknown[] }>("get_card", { card_id: card });
    expect(got.links).toEqual([{ title: "The shed", url: "https://shop.example/shed" }]);
    expect(got.margo_cases).toHaveLength(1);
    await close();
  });
});
