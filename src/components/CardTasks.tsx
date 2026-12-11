"use client";

import { useEffect, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { addTask, deleteTask, fetchTaskOwners, reorderTasks, updateTask } from "@/app/actions";
import { AGENT, ME, normaliseOwner, ownerLabel, suggestOwner } from "@/lib/owners";
import type { BoardEmail, TaskDTO, ThreadSnapshot } from "@/lib/types";
import { DueChips, DuePicker, type Due } from "./DuePicker";
import { InlineEdit, Section } from "./ui";

const NO_DUE: Due = { dueDate: null, dueTime: false };

type Props = { email: BoardEmail; snapshot: ThreadSnapshot; onChange: (e: BoardEmail) => void };

function useTaskEdits({ email, onChange }: Props) {
  const setTasks = (tasks: TaskDTO[]) => onChange({ ...email, tasks });
  const patch = async (id: string, p: Partial<Pick<TaskDTO, "done" | "title" | "dueDate" | "dueTime" | "owner">>) => {
    const clean = p.owner !== undefined ? { ...p, owner: normaliseOwner(p.owner) } : p;
    setTasks(email.tasks.map((x) => (x.id === id ? { ...x, ...clean } : x)));
    await updateTask(id, clean);
  };
  const remove = async (id: string) => {
    setTasks(email.tasks.filter((x) => x.id !== id));
    await deleteTask(id);
  };
  return { setTasks, patch, remove };
}

// Names given to tasks before, for choosing an owner: asked for once per page.
let ownersAsked: Promise<string[]> | null = null;
function useKnownOwners() {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    ownersAsked ??= fetchTaskOwners().catch(() => []);
    let live = true;
    void ownersAsked.then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, []);
  return names;
}

// Every task on the card, in order. Drag to reorder; each can have an owner.
export function TaskList(p: Props) {
  const { email, snapshot } = p;
  const { setTasks, patch, remove } = useTaskEdits(p);
  const open = email.tasks.filter((t) => !t.done);
  const done = email.tasks.filter((t) => t.done);
  const [showDone, setShowDone] = useState(false);
  // A little "done!" floats up when the next action is ticked off.
  const [cheer, setCheer] = useState(0);
  useEffect(() => {
    if (!cheer) return;
    const t = setTimeout(() => setCheer(0), 1100);
    return () => clearTimeout(t);
  }, [cheer]);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<Due>(NO_DUE);
  const known = useKnownOwners();
  const listId = `owners-${email.threadId}`;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reorder = async (ids: string[]) => {
    const byId = new Map(email.tasks.map((t) => [t.id, t]));
    const tasks = [...ids.map((id) => byId.get(id)!), ...done];
    setTasks(tasks);
    await reorderTasks(tasks.map((t) => t.id));
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = open.map((t) => t.id);
    void reorder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
  };

  return (
    <Section id="tasks" title={`Tasks${email.tasks.length ? ` · ${done.length}/${email.tasks.length} done` : ""}`}>
      <div className="relative">
      {cheer > 0 && (
        <span key={cheer} className="animate-cheer pointer-events-none absolute -top-3 left-3 z-10 rounded-full bg-moss px-2 py-0.5 text-xs font-bold text-cream shadow">
          ✓ Done!
        </span>
      )}
      <DndContext id={`tasks-${email.threadId}`} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={open.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          <ul className="space-y-1">
            {open.map((t, i) => (
              <SortableTask
                key={t.id}
                task={t}
                ownersList={listId}
                onPatch={(x) => {
                  if (x.done) setCheer(Date.now());
                  void patch(t.id, x);
                }}
                onRemove={() => remove(t.id)}
                onToTop={i > 0 ? () => reorder([t.id, ...open.map((o) => o.id).filter((id) => id !== t.id)]) : undefined}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      </div>

      <form
        className="mt-2 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!title.trim()) return;
          const task = await addTask(snapshot, title, due.dueDate, due.dueTime);
          setTasks([...email.tasks, task]);
          setTitle("");
          setDue(NO_DUE);
        }}
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={open.length ? "Add a task…" : email.tasks.length ? "All done. Add another?" : "Add a task…"}
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
        />
        <DuePicker value={due} onChange={setDue} variant="field" />
        <button className="btn-press rounded-xl btn-add px-3 text-sm font-bold">Add</button>
      </form>
      {title.trim() && <DueChips value={due} onChange={setDue} />}
      <datalist id={listId}>
        {[...new Set([ME, AGENT, ...known])].map((n) => (
          <option key={n} value={ownerLabel(n)} />
        ))}
      </datalist>

      {done.length > 0 && (
        <div className="mt-2">
          <button onClick={() => setShowDone((v) => !v)} className="btn" aria-expanded={showDone}>
            {showDone ? "▾" : "▸"} {done.length} done
          </button>
          {showDone && (
            <ul className="mt-1 space-y-0.5">
              {done.map((t) => (
                <li key={t.id} className="group flex items-center gap-2 rounded px-1 py-0.5 pl-6 hover:bg-oat">
                  <input
                    type="checkbox"
                    checked
                    onChange={() => patch(t.id, { done: false })}
                    className="h-4 w-4 shrink-0 accent-moss"
                    aria-label={`Not done: ${t.title}`}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-muted line-through">{t.title}</span>
                  <RemoveButton onClick={() => remove(t.id)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

function SortableTask({
  task: t,
  ownersList,
  onPatch,
  onRemove,
  onToTop,
}: {
  task: TaskDTO;
  ownersList: string; // the id of the list of names to offer
  onPatch: (p: Partial<Pick<TaskDTO, "done" | "title" | "dueDate" | "dueTime" | "owner">>) => void;
  onRemove: () => void;
  onToTop?: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: t.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`list-row group animate-rise flex items-center gap-2 px-1.5 py-1.5 ${isDragging ? "relative z-10 shadow-lg" : ""}`}
    >
      <button
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        className="cursor-grab touch-none px-0.5 text-faint hover:text-bark active:cursor-grabbing"
        aria-label={`Reorder: ${t.title}`}
        title="Drag to reorder"
      >
        ⠿
      </button>
      <input
        type="checkbox"
        checked={false}
        onChange={() => onPatch({ done: true })}
        className="h-4 w-4 shrink-0 accent-moss transition active:scale-125"
        aria-label={`Done: ${t.title}`}
      />
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-walnut">
        <InlineEdit value={t.title} onSave={(title) => onPatch({ title })} />
      </div>
      <Owner task={t} list={ownersList} onSet={(owner) => onPatch({ owner })} />
      {onToTop && (
        <button
          onClick={onToTop}
          className="btn btn-icon shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
          title="Move to the top of the list"
          aria-label={`Move to the top: ${t.title}`}
        >
          ↑
        </button>
      )}
      <DuePicker
        value={{ dueDate: t.dueDate, dueTime: t.dueTime }}
        onChange={onPatch}
        className={t.dueDate ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-100"}
      />
      <RemoveButton onClick={onRemove} />
    </li>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="btn btn-icon btn-danger shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
      title="Delete task"
      aria-label="Delete task"
    >
      <span className="glyph">✕</span>
    </button>
  );
}

// Who does the task: a chip to change it. With none set, a name at the start of
// the title ("Sini to send…") is offered as a suggestion, taken only when clicked.
function Owner({ task, list, onSet }: { task: TaskDTO; list: string; onSet: (owner: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const suggested = !task.owner ? suggestOwner(task.title) : null;
  if (editing)
    return (
      <input
        autoFocus
        list={list}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (normaliseOwner(draft) !== task.owner) onSet(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setEditing(false);
        }}
        placeholder="Who? (Me, a name, Agent)"
        className="field w-32 shrink-0 rounded-full px-2 py-0.5 text-xs"
        aria-label={`Owner of ${task.title}`}
      />
    );
  if (task.owner)
    return (
      <button
        onClick={() => {
          setDraft(ownerLabel(task.owner));
          setEditing(true);
        }}
        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${task.owner === ME ? "bg-accent-soft text-accent-ink" : "bg-info-bg text-info-ink"}`}
        title="Who does it: click to change (empty to clear)"
      >
        👤 {ownerLabel(task.owner)}
      </button>
    );
  if (suggested)
    return (
      <button
        onClick={() => onSet(suggested)}
        className="shrink-0 rounded-full border border-dashed border-line-strong px-2 py-0.5 text-xs text-muted hover:border-solid hover:text-ink"
        title={`Suggested from the title: make ${suggested} the owner`}
      >
        👤 {suggested}?
      </button>
    );
  return (
    <button
      onClick={() => {
        setDraft("");
        setEditing(true);
      }}
      className="btn btn-icon shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
      title="Who does it?"
      aria-label={`Set an owner for ${task.title}`}
    >
      👤
    </button>
  );
}
