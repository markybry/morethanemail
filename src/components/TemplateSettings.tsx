"use client";

import { useState } from "react";
import { deleteLaneTemplate, saveLaneTemplate, setDefaultLaneTemplate, updateLaneTemplate, putTemplateOnBoard, resetLabelBoard } from "@/app/actions";
import type { LaneTemplateDTO, TemplateLane } from "@/lib/types";
import type { CustomisedBoard } from "@/lib/board";
import { ConfirmButton } from "./ui";
import { useMail } from "./MailContext";

// Settings: the lane templates, every one editable. The starred one is what a new
// board starts with; any can be put on the board now ("Use on my board").
export function TemplateSettings({
  initial,
  initialDefault,
  initialCustomised,
}: {
  initial: LaneTemplateDTO[];
  initialDefault: string | null;
  initialCustomised: CustomisedBoard[];
}) {
  const [list, setList] = useState(initial);
  const [customised, setCustomised] = useState(initialCustomised);
  const [def, setDef] = useState(initialDefault ?? initial[0]?.id ?? null);
  const [editing, setEditing] = useState<string | null>(null); // a template's id, or "new"
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const shownDefault = list.some((t) => t.id === def) ? def : (list[0]?.id ?? null);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError("");
    setNote("");
    try {
      await fn();
    } catch {
      setError("That didn't save. Check your connection and try again.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="paper rounded-3xl border border-line p-4">
      <h2 className="text-sm font-semibold text-terracotta">Lists &amp; templates</h2>
      <p className="mt-0.5 mb-3 text-xs text-muted">
        Sets of lists for your board. ★ marks the one a new board starts with. &ldquo;Use on my board&rdquo; makes your board&rsquo;s lists match
        a template: lists with the same name stay as they are, others are renamed in order, and cards in a list that goes move to the first
        list (or to the first Done-type list).
      </p>
      <ul className="space-y-2">
        {list.map((t) =>
          editing === t.id ? (
            <li key={t.id}>
              <TemplateEditor
                template={t}
                busy={busy === `save:${t.id}`}
                onCancel={() => setEditing(null)}
                onSave={(name, lanes) =>
                  run(`save:${t.id}`, async () => {
                    const res = await updateLaneTemplate(t.id, name, lanes);
                    if (res.error || !res.template) return setError(res.error ?? "That didn't save.");
                    setList((prev) => prev.map((x) => (x.id === t.id ? res.template! : x)));
                    setEditing(null);
                  })
                }
              />
            </li>
          ) : (
            <li key={t.id} className="list-row flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <button
                onClick={() =>
                  run(`def:${t.id}`, async () => {
                    setDef(t.id);
                    await setDefaultLaneTemplate(t.id);
                  })
                }
                aria-pressed={shownDefault === t.id}
                title={shownDefault === t.id ? "New boards start with this one" : "Start new boards with this one"}
                className={`btn btn-icon ${shownDefault === t.id ? "text-mustard" : "text-faint"}`}
              >
                {shownDefault === t.id ? "★" : "☆"}
              </button>
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-walnut">{t.name}</div>
                <div className="truncate text-xs text-muted">{t.lanes.map((l) => l.name + (l.finished ? " ✓" : "")).join(" · ")}</div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1.5">
                <button onClick={() => setEditing(t.id)} className="btn">
                  Edit
                </button>
                {busy === `use:${t.id}` ? (
                  <span className="btn opacity-60">Updating…</span>
                ) : (
                  <ConfirmButton
                    label="Use on my board"
                    confirmLabel="Replace my lists?"
                    tone="warn"
                    onConfirm={() =>
                      run(`use:${t.id}`, async () => {
                        const res = await putTemplateOnBoard(t.id);
                        if (res.error) return setError(res.error);
                        if (res.customised) setCustomised(res.customised);
                        const gone = res.removed?.length ? ` Removed ${res.removed.join(", ")}` : "";
                        const moved = res.moved ? `, ${res.moved} card${res.moved === 1 ? "" : "s"} moved.` : gone ? "." : "";
                        setNote(`Your board now has ${t.lanes.map((l) => l.name).join(", ")}.${gone}${moved}`);
                      })
                    }
                  />
                )}
                <ConfirmButton
                  label="✕"
                  confirmLabel="Delete?"
                  onConfirm={() =>
                    run(`del:${t.id}`, async () => {
                      setList((prev) => prev.filter((x) => x.id !== t.id));
                      await deleteLaneTemplate(t.id);
                    })
                  }
                />
              </div>
            </li>
          ),
        )}
      </ul>
      {list.length === 0 && <p className="text-sm text-muted">No templates. New boards start with Not started, Active, Waiting, Paused and Done.</p>}
      {note && (
        <p className="mt-2 rounded-lg bg-info-bg px-2 py-1.5 text-xs text-info-ink">
          {note}
          {customised.length > 0 && ` ${customised.length} label board${customised.length === 1 ? " has" : "s have"} changes of ${customised.length === 1 ? "its" : "their"} own: check below.`}
        </p>
      )}
      {error && <p className="mt-2 text-xs text-bad-ink">{error}</p>}
      <Customised boards={customised} onChange={setCustomised} />
      <div className="mt-3">
        {editing === "new" ? (
          <TemplateEditor
            template={{ id: "new", name: "", builtIn: false, lanes: [{ name: "", reopenOnReply: false }] }}
            busy={busy === "save:new"}
            onCancel={() => setEditing(null)}
            onSave={(name, lanes) =>
              run("save:new", async () => {
                const t = await saveLaneTemplate(name, lanes);
                setList((prev) => [...prev, t]);
                setEditing(null);
              })
            }
          />
        ) : (
          <button onClick={() => setEditing("new")} className="btn btn-add">
            + New template
          </button>
        )}
      </div>
    </section>
  );
}

// Label boards that change the lists they inherit from All. "Use on my board"
// leaves these changes as they are, so they may need putting right by hand.
function Customised({ boards, onChange }: { boards: CustomisedBoard[]; onChange: (boards: CustomisedBoard[]) => void }) {
  const { labelNames } = useMail();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const reset = async (b: CustomisedBoard) => {
    setBusy(b.labelId);
    try {
      const res = await resetLabelBoard(b.labelId);
      onChange(res.customised);
      setNote(`${name(b.labelId)} follows All's lists again${res.moved ? `; ${res.moved} card${res.moved === 1 ? "" : "s"} moved out of its sections` : ""}.`);
    } catch {
      setNote("Couldn't reset it. Check your connection and try again.");
    } finally {
      setBusy("");
    }
  };
  if (boards.length === 0)
    return <p className="mt-3 text-xs text-muted">{note ? `${note} ` : ""}No label board changes its lists: they all follow All&rsquo;s.</p>;
  const name = (id: string) => labelNames.get(id)?.split("/").join(" › ") ?? "(label removed)";
  const sorted = [...boards].sort((a, b) => name(a.labelId).localeCompare(name(b.labelId)));
  return (
    <div className="mt-4">
      <h3 className="text-xs font-semibold tracking-wide text-bark uppercase">Customised label boards · {boards.length}</h3>
      <p className="mb-2 text-xs text-muted">
        These change the lists they get from All. &ldquo;Use on my board&rdquo; leaves their changes alone. &ldquo;Make standard&rdquo; puts one back to All&rsquo;s
        lists: its own names, hiding, order and sections go, and cards in its sections move up to the list they sit in.
      </p>
      {note && <p className="mb-2 rounded-lg bg-info-bg px-2 py-1.5 text-xs text-info-ink">{note}</p>}
      <ul className="space-y-1.5">
        {sorted.map((b) => (
          <li key={b.labelId} className="list-row flex items-start gap-2 px-3 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-walnut">{name(b.labelId)}</div>
              <ul className="text-xs text-muted">
                {b.renamed.map((r) => (
                  <li key={`r:${r.from}`}>
                    Renamed: {r.from} → {r.to}
                  </li>
                ))}
                {b.hidden.length > 0 && <li>Hidden: {b.hidden.join(", ")}</li>}
                {b.reordered && <li>Lists in its own order</li>}
                {b.sections.length > 0 && <li>Own sections: {b.sections.join(", ")}</li>}
              </ul>
            </div>
            <a href={`/l/${encodeURIComponent(b.labelId)}`} className="btn shrink-0">
              Open
            </a>
            <ConfirmButton
              label={busy === b.labelId ? "Resetting…" : "Make standard"}
              confirmLabel="Follow All's lists?"
              tone="warn"
              onConfirm={() => void reset(b)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

// A template's name and its lists: rename, reorder, add, remove, and mark the
// ones that mean finished (Done-type).
function TemplateEditor({
  template,
  busy,
  onSave,
  onCancel,
}: {
  template: LaneTemplateDTO;
  busy: boolean;
  onSave: (name: string, lanes: TemplateLane[]) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(template.name);
  const [lanes, setLanes] = useState<TemplateLane[]>(template.lanes);
  const set = (i: number, patch: Partial<TemplateLane>) => setLanes((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const move = (i: number, dir: -1 | 1) =>
    setLanes((prev) => {
      const next = [...prev];
      const j = i + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const kept = lanes.filter((l) => l.name.trim());
  return (
    <form
      className="card-tactile space-y-2 rounded-2xl p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (kept.length) onSave(name, kept);
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        placeholder="Template name"
        aria-label="Template name"
        className="field w-full rounded-xl px-2.5 py-1.5 font-semibold"
      />
      <ol className="space-y-1.5">
        {lanes.map((l, i) => (
          <li key={i} className="flex items-center gap-1.5">
            <input
              value={l.name}
              onChange={(e) => set(i, { name: e.target.value })}
              placeholder="List name"
              aria-label={`List ${i + 1}`}
              className="field min-w-0 flex-1 rounded-xl px-2.5 py-1"
            />
            <label className="flex shrink-0 items-center gap-1 text-xs text-bark" title="Work in this list is finished (like Done): not counted as open">
              <input type="checkbox" checked={!!l.finished} onChange={(e) => set(i, { finished: e.target.checked })} className="accent-moss" />
              Done
            </label>
            <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="btn btn-icon" title="Move up">
              ↑
            </button>
            <button type="button" disabled={i === lanes.length - 1} onClick={() => move(i, 1)} className="btn btn-icon" title="Move down">
              ↓
            </button>
            <button
              type="button"
              disabled={lanes.length === 1}
              onClick={() => setLanes((prev) => prev.filter((_, j) => j !== i))}
              className="btn btn-danger btn-icon"
              title="Remove this list"
            >
              ✕
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setLanes((prev) => [...prev, { name: "", reopenOnReply: false }])} className="btn btn-add">
          + List
        </button>
        <span className="flex-1" />
        <button type="submit" disabled={busy || !kept.length} className="btn btn-add disabled:opacity-50">
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onCancel} className="btn">
          Cancel
        </button>
      </div>
    </form>
  );
}
