import { headerOf } from "@/lib/draftMime";

// Gmail's drafts as Google documents them, in memory: an edit replaces the
// message (new id, same draft id), sending deletes the draft. Nothing is sent.
type Msg = { id: string; threadId: string; raw: string; labelIds: string[]; internalDate: string };

export function fakeGmail() {
  const drafts = new Map<string, Msg>();
  const messages: Msg[] = [];
  let n = 1;
  const gone = () => Object.assign(new Error("Requested entity was not found."), { status: 404 });
  const enc = (raw: string) => Buffer.from(raw, "latin1").toString("base64url");
  const dec = (raw: string) => Buffer.from(raw, "base64url").toString("latin1");
  const make = (raw: string, threadId: string | undefined, labelIds: string[]): Msg => {
    const id = `m${n++}`;
    return { id, threadId: threadId ?? `t-${id}`, raw, labelIds, internalDate: String(Date.now()) };
  };
  const out = (m: Msg, format?: string) => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds,
    internalDate: m.internalDate,
    snippet: "",
    ...(format === "raw" ? { raw: enc(m.raw) } : { payload: { mimeType: "text/plain", body: { data: enc(m.raw.slice(m.raw.indexOf("\r\n\r\n") + 4)) }, headers: ["From", "To", "Subject", "Message-ID", "References", "Reply-To"].map((name) => ({ name, value: headerOf(m.raw, name) })).filter((h) => h.value) } }),
  });
  const inThread = (id: string) => [...messages, ...drafts.values()].filter((m) => m.threadId === id);

  const state = {
    sent: [] as Msg[],
    sendOptions: [] as unknown[],
    onSend: undefined as undefined | ((go: () => void) => void | Promise<void>), // go: it reaches Gmail; then throw to lose the answer
    sendAs: [
      { sendAsEmail: "me@home.example", isPrimary: true, displayName: "Mark" },
      { sendAsEmail: "mark@work.example", isDefault: true, verificationStatus: "accepted", displayName: "Mark at Work", signature: "<div><b>Mark Bryant</b><br>Work Ltd (UK)</div><div>_________</div><div>Private &amp; confidential</div>" },
      { sendAsEmail: "old@pending.example", verificationStatus: "pending" },
    ] as Record<string, unknown>[],
    received(threadId: string, from: string, subject = "Lease") {
      messages.push(make(`From: ${from}\r\nTo: me@home.example\r\nSubject: ${subject}\r\nMessage-ID: <${threadId}@them>\r\n\r\nHello`, threadId, ["INBOX", "Label_1"]));
    },
    draft(raw: string, threadId?: string) {
      const id = `r${n++}`;
      const m = make(raw, threadId, ["DRAFT"]);
      drafts.set(id, m);
      return { id, threadId: m.threadId };
    },
    editInGmail(id: string, raw: string) {
      drafts.set(id, make(raw, drafts.get(id)!.threadId, ["DRAFT"]));
    },
    remove: (id: string) => drafts.delete(id),
    raw: (id: string) => drafts.get(id)?.raw,
    count: () => drafts.size,
  };

  const users = {
    drafts: {
      list: async () => ({ data: { drafts: [...drafts].map(([id, m]) => ({ id, message: { id: m.id, threadId: m.threadId } })) } }),
      get: async ({ id, format }: { id: string; format?: string }) => {
        const m = drafts.get(id);
        if (!m) throw gone();
        return { data: { id, message: out(m, format) } };
      },
      create: async ({ requestBody: r }: { requestBody: { message: { raw: string; threadId?: string } } }) => {
        const d = state.draft(dec(r.message.raw), r.message.threadId);
        return { data: { id: d.id, message: { id: drafts.get(d.id)!.id, threadId: d.threadId } } };
      },
      update: async ({ id, requestBody: r }: { id: string; requestBody: { message: { raw: string } } }) => {
        if (!drafts.has(id)) throw gone();
        state.editInGmail(id, dec(r.message.raw));
        const m = drafts.get(id)!;
        return { data: { id, message: { id: m.id, threadId: m.threadId } } };
      },
      delete: async ({ id }: { id: string }) => {
        if (!drafts.delete(id)) throw gone();
        return {};
      },
      send: async ({ requestBody: r }: { requestBody: { id: string; message: { raw: string; threadId: string } } }, options: unknown) => {
        state.sendOptions.push(options);
        const go = () => {
          if (!drafts.delete(r.id)) throw gone();
          const m = make(dec(r.message.raw), r.message.threadId, ["SENT"]);
          messages.push(m);
          state.sent.push(m);
        };
        if (state.onSend) await state.onSend(go);
        else go();
        const m = state.sent.at(-1)!;
        return { data: { id: m.id, threadId: m.threadId } };
      },
    },
    messages: {
      get: async ({ id }: { id: string }) => {
        const m = messages.find((x) => x.id === id);
        if (!m) throw gone();
        return { data: out(m) };
      },
    },
    threads: {
      get: async ({ id }: { id: string }) => {
        const all = inThread(id);
        if (!all.length) throw gone();
        return { data: { id, historyId: String(n), messages: all.map((m) => out(m)) } };
      },
      modify: async ({ id, requestBody: r }: { id: string; requestBody: { addLabelIds: string[]; removeLabelIds: string[] } }) => {
        const all = inThread(id);
        for (const m of all) m.labelIds = [...new Set([...m.labelIds.filter((l) => !r.removeLabelIds.includes(l)), ...r.addLabelIds])];
        return { data: { id, messages: all.map((m) => out(m)) } };
      },
    },
    history: { list: async () => { throw gone(); } },
    labels: {
      list: async () => ({ data: { labels: [{ id: "Label_1", name: "pal", type: "user" }, { id: "Label_2", name: "home", type: "user" }] } }),
      get: async () => ({ data: { threadsUnread: 0 } }),
    },
    settings: { sendAs: { list: async () => ({ data: { sendAs: state.sendAs } }) } },
  };
  return { state, client: { users } };
}
