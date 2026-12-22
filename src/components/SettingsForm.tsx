"use client";

import { useEffect, useState } from "react";
import { startNavigation } from "./NavProgress";
import { useRouter } from "next/navigation";
import { allowSender, forgetSender, revokeMcpGrant, setSendFrom, setStartDate, unallowSender, unignoreSender } from "@/app/actions";
import { fetchChats } from "@/lib/reads";
import { clearAll } from "@/lib/clientCache";
import type { ChatDTO } from "@/lib/types";
import { ChatImport } from "./ChatImport";
import { fetchAgentRules, setAgentRule } from "@/app/proposals";
import { RULE_KINDS, RULE_NAMES, type AgentRules, type Rule, type RuleKind } from "@/lib/agentRules";
import { TemplateSettings } from "./TemplateSettings";
import type { LaneTemplateDTO } from "@/lib/types";
import type { CustomisedBoard } from "@/lib/board";
import { THEME_IDS, THEMES, type ThemeId } from "@/lib/themes";
import { useMail } from "./MailContext";
import { useTheme } from "./ThemeContext";

type Props = {
  user: { name: string; email: string; isDemo: boolean };
  ignoredSenders: string[];
  allowedSenders: string[];
  knownSenders: string[];
  templates: LaneTemplateDTO[];
  defaultTemplateId: string | null;
  customised: CustomisedBoard[];
  startDate: string | null; // yyyy-mm-dd
  mcp: { url: string; connected: ConnectedApp[] };
};
type ConnectedApp = { id: string; name: string; since: string; lastUsed: string | null };

export function SettingsForm({ user, ignoredSenders, allowedSenders, knownSenders, templates, defaultTemplateId, customised, startDate, mcp }: Props) {
  return (
    <div className="space-y-4">
      <Appearance />
      <StartDate initial={startDate} />
      <TemplateSettings initial={templates} initialDefault={defaultTemplateId} initialCustomised={customised} />
      <Allowed initial={allowedSenders} />
      <Known initial={knownSenders} />
      <Ignored initial={ignoredSenders} />
      <SendFromCard />
      <Pinned />
      <WhatsApp />
      <ConnectedApps url={mcp.url} initial={mcp.connected} />
      <AgentRulesCard />
      <Card title="Account">
        <p className="text-sm text-walnut">{user.name}</p>
        <p className="text-sm text-muted">{user.isDemo ? "Demo mode · sample emails" : user.email}</p>
        <form action="/api/auth/logout" method="post" className="mt-3">
          <button className="btn-press rounded-xl bg-oat px-3 py-1 text-sm font-semibold text-bark">Sign out</button>
        </form>
      </Card>
    </div>
  );
}

// Back to where you were (or the Inbox if Settings was opened directly). Esc too.
export function CloseSettings() {
  const router = useRouter();
  // Moving to another page shows the loading bar at once.
  const go = (href: string) => {
    startNavigation();
    router.push(href);
  };
  const close = () => (window.history.length > 1 ? (startNavigation(), router.back()) : go("/l/INBOX"));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest?.("input, textarea, select")) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <button
      onClick={close}
      className="btn-press rounded-full bg-oat px-3 py-1 text-sm font-semibold text-bark hover:text-terracotta"
      aria-label="Close settings"
      title="Close (Esc)"
    >
      ✕ Close
    </button>
  );
}

function Card({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="paper rounded-3xl border border-line p-4">
      <h2 className="text-sm font-semibold text-terracotta">{title}</h2>
      {hint && <p className="mt-0.5 mb-3 text-xs text-muted">{hint}</p>}
      <div className={hint ? "" : "mt-3"}>{children}</div>
    </section>
  );
}

function Appearance() {
  const { theme, setTheme, density, setDensity, motion, setMotion, scale, setScale } = useTheme();
  const motions = [
    ["on", "On"],
    ["system", "Follow device"],
    ["off", "Off"],
  ] as const;
  const scales = [
    ["auto", "Auto"],
    ["small", "Small"],
    ["default", "Default"],
    ["large", "Large"],
    ["xl", "Extra large"],
  ] as const;
  return (
    <Card title="Appearance">
      <div className="mb-4">
        <span className="text-sm font-semibold text-walnut">UI size</span>
        <div className="mt-1 flex w-fit overflow-hidden rounded-full border border-line-strong bg-row text-xs font-semibold">
          {scales.map(([s, name]) => (
            <button
              key={s}
              onClick={() => setScale(s)}
              aria-pressed={scale === s}
              className={`px-3 py-1 transition ${scale === s ? "bg-accent-soft font-bold text-accent-ink" : "text-bark hover:bg-oat"}`}
            >
              {name}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">
          Text, buttons and icons all grow or shrink together. Auto makes everything larger on wide high-resolution screens (QHD and up). Small
          fits more on screen (phones keep the normal size, for tapping). Saved on this device.
        </p>
      </div>
      <div className="mb-4">
        <span className="text-sm font-semibold text-walnut">Animation</span>
        <div className="mt-1 flex w-fit overflow-hidden rounded-full border border-line-strong bg-row text-xs font-semibold">
          {motions.map(([m, name]) => (
            <button
              key={m}
              onClick={() => setMotion(m)}
              aria-pressed={motion === m}
              className={`px-3 py-1 transition ${motion === m ? "bg-accent-soft font-bold text-accent-ink" : "text-bark hover:bg-oat"}`}
            >
              {name}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">
          Follow device turns animation off when your computer or phone asks for less motion (on Windows, when Animation effects is off).
        </p>
      </div>
      <div className="mb-4">
        <span className="text-sm font-semibold text-walnut">Cards show</span>
        <div className="mt-1 flex w-fit overflow-hidden rounded-full border border-line-strong bg-row text-xs font-semibold">
          {(["compact", "detailed"] as const).map((d) => (
            <button
              key={d}
              onClick={() => setDensity(d)}
              aria-pressed={density === d}
              className={`px-3 py-1 transition ${density === d ? "bg-accent-soft font-bold text-accent-ink" : "text-bark hover:bg-oat"}`}
            >
              {d === "compact" ? "Compact" : "Detailed"}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">
          Compact shows the title, the next action and small markers. Detailed adds the summary and latest activity. Saved on this
          device.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {THEME_IDS.map((id) => (
          <button
            key={id}
            onClick={() => setTheme(id as ThemeId)}
            className={`rounded-xl border px-3 py-2 text-left text-sm transition ${
              theme.id === id ? "border-terracotta bg-accent-soft font-semibold text-accent-ink" : "border-line-strong bg-row text-bark hover:border-terracotta"
            }`}
            aria-pressed={theme.id === id}
          >
            {THEMES[id].name}
          </button>
        ))}
      </div>
    </Card>
  );
}

function Pinned() {
  const { labels, pinned, togglePin, setPins } = useMail();
  const [adding, setAdding] = useState("");
  const name = (id: string) => labels.find((l) => l.id === id)?.name.split("/").join(" › ") ?? "(label removed)";
  const move = (i: number, dir: -1 | 1) => {
    const next = [...pinned];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setPins(next);
  };
  return (
    <Card title="Pinned labels" hint="Shown at the top of the sidebar, with a count of their open cards.">
      {pinned.length === 0 && <p className="text-sm text-muted">Nothing pinned. Pin a label here, or with 📌 on it in the sidebar.</p>}
      <ul className="space-y-1">
        {pinned.map((id, i) => (
          <li key={id} className="flex items-center gap-2 rounded-xl border border-line bg-row px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate text-walnut">{name(id)}</span>
            <button disabled={i === 0} onClick={() => move(i, -1)} className="btn btn-icon" title="Move up">
              ↑
            </button>
            <button disabled={i === pinned.length - 1} onClick={() => move(i, 1)} className="btn btn-icon" title="Move down">
              ↓
            </button>
            <button onClick={() => togglePin(id)} className="btn">
              Unpin
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex gap-2">
        <select value={adding} onChange={(e) => setAdding(e.target.value)} className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm">
          <option value="">Pin a label…</option>
          {labels
            .filter((l) => !pinned.includes(l.id))
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name.split("/").join(" › ")}
              </option>
            ))}
        </select>
        <button
          disabled={!adding}
          onClick={() => {
            togglePin(adding);
            setAdding("");
          }}
          className="btn-press rounded-xl btn-add px-3 text-sm font-bold disabled:opacity-50"
        >
          Pin
        </button>
      </div>
    </Card>
  );
}

// The address to reply from, per label: shown on its cards, with a warning on
// mail that went from another one.
function SendFromCard() {
  const { labels, sendFrom, setSendFrom: show, me } = useMail();
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = (id: string) => labels.find((l) => l.id === id)?.name.split("/").join(" › ") ?? "(label removed)";
  const save = async (id: string, to: string | null) => {
    setBusy(true);
    setError("");
    try {
      const rules = await setSendFrom(id, to);
      show(rules);
      if (to && !rules[id]) setError("That doesn't look like an email address.");
      else if (to) {
        setLabel("");
        setAddress("");
      }
    } catch {
      setError("Couldn't save that. Try again.");
    }
    setBusy(false);
  };
  return (
    <Card title="Send from" hint="The address to use for a label and those under it. Its cards say so beside Gmail, and mark mail of yours that went from another address.">
      <ul className="space-y-1.5">
        {Object.entries(sendFrom).map(([id, a]) => (
          <li key={id} className="list-row flex items-center gap-2 px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-walnut">{path(id)}</span>
              <span className="block truncate text-bark">{a}</span>
            </span>
            <button disabled={busy} onClick={() => void save(id, null)} className="btn shrink-0">
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex flex-wrap gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save(label, address);
        }}
      >
        <select value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Label" className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm">
          <option value="">Choose a label…</option>
          {labels
            .filter((l) => l.id.startsWith("Label_") && !sendFrom[l.id])
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name.split("/").join(" › ")}
              </option>
            ))}
        </select>
        <input type="email" list="my-addresses" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address to send from" aria-label="Address to send from" className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm" />
        <datalist id="my-addresses">
          {[...new Set([me, ...Object.values(sendFrom)])].map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <button disabled={busy || !label || !address.includes("@")} className="btn btn-add shrink-0 disabled:opacity-50">
          + Add
        </button>
      </form>
      {error && <p className="mt-1 text-sm text-bad-ink">{error}</p>}
    </Card>
  );
}

// Bring WhatsApp messages in, as chats to sort onto cards in Today.
function WhatsApp() {
  const [chats, setChats] = useState<ChatDTO[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [note, setNote] = useState("");
  const reload = () => void fetchChats().then(setChats, () => {});
  useEffect(reload, []);
  return (
    <Card title="WhatsApp" hint="Paste messages copied in WhatsApp, or load an exported chat. Its messages wait under WhatsApp in Today, to sort onto cards. Importing the same chat again only adds new messages.">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setImporting(true)} className="btn btn-add">
          + Import messages
        </button>
        {chats && (
          <span className="text-xs text-muted">
            {chats.length === 0 ? "No chats yet." : `${chats.length} chat${chats.length === 1 ? "" : "s"}: ${chats.map((c) => c.name).join(", ")}`}
          </span>
        )}
      </div>
      {note && <p className="mt-2 rounded-lg bg-info-bg px-2 py-1.5 text-xs text-info-ink">{note}</p>}
      {importing && (
        <ChatImport
          chats={chats ?? []}
          onClose={() => setImporting(false)}
          onDone={(chatId, msg) => {
            setImporting(false);
            setNote(`Imported: ${msg} Sort them under WhatsApp in Today.`);
            reload();
          }}
        />
      )}
    </Card>
  );
}

// The day to start from: older mail stays out of To do, so there's no backlog to
// tidy first. Nothing changes in Gmail, and cards already in lists stay.
function StartDate({ initial }: { initial: string | null }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const save = async (day: string | null) => {
    setBusy(true);
    const next = await setStartDate(day).finally(() => setBusy(false));
    setSaved(next);
    setDraft(next ?? "");
    clearAll(); // the boards ask Gmail again, from the new date
  };
  return (
    <Card title="Start date">
      <p className="mb-2 text-xs text-muted">
        Only mail from this day on comes into To do, so you can start from today without tidying years of old mail first.
        Older mail stays in Gmail as it is, and a reply on an old conversation still comes in. Cards already in your lists
        aren&rsquo;t affected.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(draft || null);
        }}
        className="flex flex-wrap items-center gap-1.5"
      >
        <input
          type="date"
          value={draft}
          max={new Date().toISOString().slice(0, 10)}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Start date"
          className="field rounded-xl px-2.5 py-1.5 text-sm"
        />
        <button type="submit" disabled={busy || draft === (saved ?? "")} className="btn btn-add disabled:opacity-50">
          {busy ? "Saving…" : "Save"}
        </button>
        {saved && (
          <button type="button" disabled={busy} onClick={() => void save(null)} className="btn">
            No start date
          </button>
        )}
      </form>
      <p className="mt-2 text-sm text-walnut">
        {saved ? `Starting from ${new Date(`${saved}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}.` : "No start date: all your mail can come into To do."}
      </p>
    </Card>
  );
}

// Safe senders: their Social/Promotions/Forums mail comes into triage too.
function Allowed({ initial }: { initial: string[] }) {
  const [list, setList] = useState(initial);
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState("");
  const add = async () => {
    const a = draft.trim();
    if (!a.includes("@")) return;
    setBusy("+");
    setList(await allowSender(a));
    setDraft("");
    setBusy("");
  };
  return (
    <Card title="Safe senders">
      <p className="mb-2 text-xs text-muted">
        Mail Gmail puts in Social, Promotions or Forums stays out of To do unless it&rsquo;s starred or has
        one of your labels (Gmail&rsquo;s Important flag doesn&rsquo;t count). Mail from these senders always comes in.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        className="mb-2 flex gap-1.5"
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          type="email"
          placeholder="name@example.com"
          aria-label="Add a safe sender"
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
        />
        <button type="submit" disabled={busy === "+" || !draft.includes("@")} className="btn btn-add shrink-0 disabled:opacity-50">
          + Add
        </button>
      </form>
      {list.length === 0 ? (
        <p className="text-sm text-muted">None yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {list.map((a) => (
            <li key={a} className="list-row flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-bark">{a}</span>
              <button
                disabled={busy === a}
                onClick={async () => {
                  setBusy(a);
                  setList(await unallowSender(a));
                  setBusy("");
                }}
                className="btn shrink-0"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// Senders learned from mail the user has worked on, with a way to forget one.
function Known({ initial }: { initial: string[] }) {
  const [list, setList] = useState(initial);
  const [busy, setBusy] = useState("");
  const sorted = [...list].sort();
  return (
    <Card title="Known senders">
      <p className="mb-2 text-xs text-muted">
        Learned from mail you&rsquo;ve put in a status, filed or labelled. Unlike safe senders, they don&rsquo;t bring
        Social, Promotions or Forums mail into To do. A forgotten one isn&rsquo;t learned again.
      </p>
      {sorted.length === 0 ? (
        <p className="text-sm text-muted">None yet. They&rsquo;re learned as you work through your mail.</p>
      ) : (
        <ul className="max-h-80 space-y-1.5 overflow-y-auto">
          {sorted.map((k) => (
            <li key={k} className="list-row flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-bark">{k}</span>
              <button
                disabled={busy === k}
                onClick={async () => {
                  setBusy(k);
                  setList(await forgetSender(k));
                  setBusy("");
                }}
                className="btn shrink-0"
              >
                Forget
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// Senders ignored from the Inbox column, with a way back.
function Ignored({ initial }: { initial: string[] }) {
  const [list, setList] = useState(initial);
  const [busy, setBusy] = useState("");
  return (
    <Card title="Ignored senders">
      <p className="mb-2 text-xs text-muted">
        Mail from these senders stays out of the Inbox column. Nothing changes in Gmail, and
        search still finds them.
      </p>
      {list.length === 0 ? (
        <p className="text-sm text-muted">No ignored senders.</p>
      ) : (
        <ul className="space-y-1.5">
          {list.map((a) => (
            <li key={a} className="list-row flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-bark">{a}</span>
              <button
                disabled={busy === a}
                onClick={async () => {
                  setBusy(a);
                  setList(await unignoreSender(a));
                  setBusy("");
                }}
                className="btn shrink-0"
              >
                Stop ignoring
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// Claude (claude.ai, the Claude apps, Claude Code) connected over MCP: the
// address to add, and each connection, to disconnect.
// Per kind of change: may agents (Claude over MCP) make it straight away, or must
// they propose it for you to approve on the card?
function AgentRulesCard() {
  const [rules, setRules] = useState<AgentRules | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void fetchAgentRules().then(setRules, () => setError("Couldn't load these. Try again."));
  }, []);
  const set = (kind: RuleKind, rule: Rule) => {
    if (!rules) return;
    const before = rules;
    setRules({ ...rules, [kind]: rule });
    void setAgentRule(kind, rule).then(setRules, () => {
      setRules(before);
      setError("Couldn't save that. Try again.");
    });
  };
  return (
    <Card title="What agents may do" hint="For each kind of change: let agents make it, or have them propose it for you to approve on the card (✋). Approve one and that agent may make that kind of change for a day without asking, except more than 5 cards in 10 minutes.">
      {error && <p className="mb-2 text-sm text-bad-ink">{error}</p>}
      {!rules ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <ul className="space-y-1.5">
          {RULE_KINDS.map((k) => (
            <li key={k} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-sm text-ink">{RULE_NAMES[k]}</span>
              <div role="radiogroup" aria-label={RULE_NAMES[k]} className="flex gap-1 rounded-xl bg-oat p-0.5 ring-1 ring-line">
                {(["propose", "act"] as const).map((r) => (
                  <button
                    key={r}
                    role="radio"
                    aria-checked={rules[k] === r}
                    onClick={() => set(k, r)}
                    className={`rounded-lg px-2.5 py-0.5 text-xs font-semibold ${rules[k] === r ? "bg-cream text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                  >
                    {r === "propose" ? "Ask me first" : "Let them"}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ConnectedApps({ url, initial }: { url: string; initial: ConnectedApp[] }) {
  const [apps, setApps] = useState(initial);
  const [copied, setCopied] = useState(false);
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return (
    <Card
      title="Claude (MCP)"
      hint="Connect Claude to your board: in claude.ai, Settings › Connectors › Add custom connector; in Claude Code, claude mcp add --transport http morethanemail followed by this address. You sign in here and allow it."
    >
      <div className="flex gap-2">
        <input readOnly value={url} className="field min-w-0 flex-1 rounded-lg px-2 py-1 text-sm" onFocus={(e) => e.currentTarget.select()} aria-label="MCP server address" />
        <button
          className="btn"
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {apps.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing connected.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {apps.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-walnut">{a.name}</span>
                <span className="block text-xs text-muted">
                  Connected {day(a.since)}
                  {a.lastUsed ? ` · last used ${day(a.lastUsed)}` : ""}
                </span>
              </span>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  await revokeMcpGrant(a.id);
                  setApps((prev) => prev.filter((x) => x.id !== a.id));
                }}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
