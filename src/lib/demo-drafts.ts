import type { User } from "@prisma/client";
import type { DraftBox } from "./draftBox";
import { addressesHeader, encodeWords, headerOf, htmlToText, newMessage, readBody } from "./draftMime";
import { demoAddThread, demoSend, demoThreadDetail } from "./demo-mail";

// Drafts for demo mode: a real email each (so editing works on the same thing
// Gmail would give), kept in memory. Sending only adds it to the sample
// conversation: nothing leaves the app.

type Kept = { id: string; messageId: string; threadId: string; raw: string; at: number };

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const REPLY = [
  "From: Demo User <demo.user@work.example>",
  "To: Sarah Chen <sarah@acme.co>",
  "Subject: Re: Q4 website redesign - kickoff",
  "In-Reply-To: <demo-1@acme.co>",
  "References: <demo-1@acme.co>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="mix"',
  "",
  "--mix",
  'Content-Type: multipart/alternative; boundary="alt"',
  "",
  "--alt",
  'Content-Type: text/plain; charset="UTF-8"',
  "",
  "Hi Sarah,\r\n\r\nThe timeline is attached. We can start on Monday.\r\n\r\nThanks\r\n\r\nOn Mon, 28 Dec 2026 at 10:02, Sarah Chen <sarah@acme.co> wrote:\r\n> Could you send over a rough timeline and quote by Friday?",
  "--alt",
  'Content-Type: text/html; charset="UTF-8"',
  "",
  '<div dir="ltr">Hi Sarah,<div><br></div><div>The <b>timeline</b> is attached. We can start on Monday.</div><div><br></div><div>Thanks</div></div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, 28 Dec 2026 at 10:02, Sarah Chen &lt;sarah@acme.co&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Could you send over a rough timeline and quote by Friday?</blockquote></div>',
  "--alt--",
  "--mix",
  'Content-Type: image/png; name="timeline.png"',
  'Content-Disposition: attachment; filename="timeline.png"',
  "Content-Transfer-Encoding: base64",
  "",
  PIXEL,
  "--mix--",
  "",
].join("\r\n");

const store = ((globalThis as { __mteDemoDrafts?: { drafts: Kept[]; next: number } }).__mteDemoDrafts ??= {
  drafts: [{ id: "demo-draft-1", messageId: "demo-dm-1", threadId: "demo-1", raw: REPLY, at: Date.now() - 600_000 }],
  next: 2,
});

export function demoDraftBox(user: User): DraftBox {
  const find = (id: string) => store.drafts.find((d) => d.id === id);
  const missing = () => Object.assign(new Error("Requested entity was not found."), { status: 404 });
  const drop = (id: string) => store.drafts.splice(store.drafts.findIndex((d) => d.id === id), 1);
  const words = (raw: string) => {
    const b = readBody(raw);
    return (b.format === "html" ? htmlToText(b.own + b.quoted) : `${b.own}${b.quoted}`).trim();
  };
  return {
    list: async () => store.drafts.map(({ id, messageId, threadId }) => ({ id, messageId, threadId })),
    head: async (id) => {
      const d = find(id);
      return d ? { from: headerOf(d.raw, "From"), to: headerOf(d.raw, "To"), subject: headerOf(d.raw, "Subject"), snippet: words(d.raw).replace(/\s+/g, " ").slice(0, 140), date: new Date(d.at).toISOString() } : null;
    },
    get: async (id) => {
      const d = find(id);
      return d ? { id, messageId: d.messageId, threadId: d.threadId, raw: d.raw } : null;
    },
    create: async (raw, threadId) => {
      const n = store.next++;
      const thread = threadId ?? `demo-new-${n}`;
      if (!threadId) demoAddThread(thread, headerOf(raw, "Subject"), user.email);
      store.drafts.push({ id: `demo-draft-${n}`, messageId: `demo-dm-${n}`, threadId: thread, raw, at: Date.now() });
      return { id: `demo-draft-${n}`, threadId: thread };
    },
    update: async (id, raw) => {
      const d = find(id);
      if (!d) throw missing();
      Object.assign(d, { raw, messageId: `demo-dm-${store.next++}`, at: Date.now() });
      return { threadId: d.threadId };
    },
    remove: async (id) => {
      if (!find(id)) throw missing();
      drop(id);
    },
    send: async (id, raw) => {
      const d = find(id);
      if (!d) throw missing();
      drop(id);
      const messageId = `demo-sent-${store.next++}`;
      demoSend(d.threadId, { id: messageId, from: headerOf(raw, "From"), to: headerOf(raw, "To"), subject: headerOf(raw, "Subject"), text: words(raw) });
      return { id: messageId, threadId: d.threadId };
    },
    sent: async () => null,
    sentSince: async () => null,
    replyTo: async (threadId) => {
      const last = demoThreadDetail(threadId)?.messages.at(-1);
      return last ? { messageId: `<${last.id}@demo.example>`, references: "", subject: last.subject, to: last.sent ? last.to : last.from } : null;
    },
    addresses: async () => [
      { address: user.email.toLowerCase(), name: user.name ?? "", isDefault: false },
      { address: "demo.user@work.example", name: user.name ?? "", isDefault: true },
    ],
  };
}

// A new email in Drafts that isn't on a card yet, to try attaching.
if (!store.drafts.some((d) => d.threadId === "demo-new-1") && store.next === 2) {
  demoAddThread("demo-new-1", "Boiler service booking", "demo@morethanemail.local");
  store.drafts.push({
    id: "demo-draft-0",
    messageId: "demo-dm-0",
    threadId: "demo-new-1",
    at: Date.now() - 3_600_000,
    raw: newMessage({
      text: "Hello,\n\nCould you service the boiler in the second week of January?\n\nThanks",
      headers: { From: "demo.user@work.example", To: addressesHeader([{ name: "Heat & Co", address: "bookings@heatco.example" }]), Subject: encodeWords("Boiler service booking") },
    }),
  });
}
