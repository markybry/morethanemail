"use client";

import { useEffect, useMemo, useState } from "react";
import { startNavigation } from "./NavProgress";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createWorkspace, deleteLabel, moveLabel } from "@/app/actions";
import type { MailLabel } from "@/lib/mail";
import { useMail } from "./MailContext";
import { LabelDot } from "./LabelDot";
import { AllDot } from "./AllDot";
import { LineIcon } from "./LineIcon";
import { TRIAGE_DRAG, TRIAGE_DROP, type TriageDrop } from "@/lib/inbox";
import { ThemeIcon, useTheme } from "./ThemeContext";
import { makeLabelIcon } from "@/lib/labelColors";
import { ARCHIVE_DROP, DELETE_DROP, IGNORE_DROP, useFileDragging, useFileOver } from "@/lib/fileDrop";

type Node = { segment: string; path: string; label?: MailLabel; children: Node[] };

// Gmail nests labels by name ("Clients/Acme"), so the tree is built from the names.
// A parent that isn't itself a label still shows, but only opens its level.
function buildTree(labels: MailLabel[]): Node[] {
  const root: Node = { segment: "", path: "", children: [] };
  for (const l of labels) {
    const parts = l.name.split("/");
    let cur = root;
    parts.forEach((segment, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let child = cur.children.find((c) => c.path === path);
      if (!child) {
        child = { segment, path, children: [] };
        cur.children.push(child);
      }
      if (i === parts.length - 1) child.label = l;
      cur = child;
    });
  }
  return root.children;
}

function findNode(nodes: Node[], path: string): Node | undefined {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (path.startsWith(`${n.path}/`)) return findNode(n.children, path);
  }
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const lastOf = (path: string) => path.split("/").pop() ?? path;
const hrefFor = (labelId: string) => `/l/${encodeURIComponent(labelId)}`;
// A label being dragged in the sidebar, to reorganise (a browser drag, apart from the board's).
const LABEL_DRAG = "application/x-mte-label";
// Every row lines up in two columns: an icon (a top-level label's, Inbox's, All's),
// then a label dot (or the same space), so the names all start at one edge.
const ICON_SLOT = "flex w-5 shrink-0 items-center justify-center text-base leading-none";
const DOT_SPACE = "mx-1.5 w-2.5 shrink-0";

// Cards on the board under this label with a new reply waiting: seen from the
// sidebar without opening the label.
function RepliesBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="rounded-full bg-terracotta px-1.5 text-[0.6875rem] font-extrabold whitespace-nowrap text-cream shadow-sm"
      title={`${count} card${count === 1 ? "" : "s"} with a new reply`}
    >
      ↩ {count}
    </span>
  );
}

// The workflow first, then the user's labels one level at a time: a label with
// sub-labels has a › that steps into them, and the heading steps back out.
// A label is a lens: opening it shows the workflow filtered to that label.
export function MailNav() {
  const { labels, labelsLoading, reloadLabels, pinned, togglePin, openCount, replyCount, replyTotal, reloadPins, colorOf, recentLabels, inboxCount } = useMail();
  // Labels applied lately (on this device), below the pinned ones.
  const recent = recentLabels.filter((id) => !pinned.includes(id)).slice(0, 5);
  const pathname = usePathname();
  // Counts change as cards move; refresh them when moving between pages.
  useEffect(() => reloadPins(), [pathname, reloadPins]);
  const router = useRouter();
  // Moving to another page shows the loading bar at once.
  const go = (href: string) => {
    startNavigation();
    router.push(href);
  };
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  // Drag a label onto another to put it inside, or onto All for the top. Gmail renames it.
  // Dropped back on the label it's already in, it comes out of it, one level up.
  const move = async (labelId: string, parentPath: string) => {
    setCreateError("");
    const name = labels.find((l) => l.id === labelId)?.name;
    const to = name && parentPath && parentOf(name) === parentPath ? parentOf(parentPath) : parentPath;
    const res = await moveLabel(labelId, to);
    if (res.error) return setCreateError(res.error);
    reloadLabels(undefined, { fresh: true });
    router.refresh();
  };
  // Delete a label, and those under it, in Gmail. If it's open, go back to All.
  const remove = async (labelId: string) => {
    setCreateError("");
    const name = labels.find((l) => l.id === labelId)?.name;
    const res = await deleteLabel(labelId);
    if (res.error) return setCreateError(res.error);
    reloadLabels(undefined, { fresh: true, removed: res.deleted });
    reloadPins();
    if (name && activePath && (activePath === name || activePath.startsWith(`${name}/`))) go(hrefFor("INBOX"));
    router.refresh();
  };
  const [filter, setFilter] = useState("");
  const tree = useMemo(() => buildTree(labels), [labels]);
  // The level being shown: "" for the top, else the parent label's path.
  const [level, setLevel] = useState("");
  const [backOver, setBackOver] = useState(false);

  const activeId = pathname.startsWith("/l/") ? decodeURIComponent(pathname.slice(3)) : null;
  const activePath = labels.find((l) => l.id === activeId)?.name;
  // Follow the open label: show the level it sits in.
  useEffect(() => {
    if (activePath !== undefined) setLevel(parentOf(activePath));
  }, [activePath]);

  const levelNode = level ? findNode(tree, level) : undefined;
  // A level that no longer exists (label renamed or deleted) falls back to the top.
  const shown = levelNode ? level : "";
  const rows = levelNode?.children ?? tree;
  // A label's › opens its level; on the level already open, it folds it back up.
  const openLevel = (path: string) => setLevel((cur) => (cur === path ? parentOf(path) : path));

  const q = filter.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? labels.filter((l) => l.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name)) : []),
    [labels, q],
  );

  // Open a new label straight away (an empty view of the workflow through it).
  const create = async (name: string) => {
    setCreating(false);
    setCreateError("");
    if (!name.trim()) return;
    const res = await createWorkspace(shown ? `${shown}/${name}` : name);
    if (res.error || !res.label) return setCreateError(res.error ?? "Couldn't create the label.");
    reloadLabels(res.label);
    go(hrefFor(res.label.id));
  };

  // Back up a level, inside the open top-level label. A label dropped here moves up to that level.
  const back = (
    <div className="mt-1 px-3 pb-1">
      <button
        onClick={() => setLevel(parentOf(shown))}
        // A label dropped here moves up to the level this goes back to.
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(LABEL_DRAG)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setBackOver(true);
        }}
        onDragLeave={() => setBackOver(false)}
        onDrop={(e) => {
          setBackOver(false);
          const id = e.dataTransfer.getData(LABEL_DRAG);
          if (!id) return;
          e.preventDefault();
          move(id, parentOf(shown));
        }}
        className={`flex max-w-full min-w-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-bold tracking-widest text-side-muted uppercase transition hover:bg-white/10 hover:text-side-accent ${
          backOver ? "bg-side-accent/25 text-side-strong ring-2 ring-side-accent" : ""
        }`}
        title="Back (drop a label here to move it up a level)"
      >
        <span aria-hidden className="text-sm leading-none">
          <span className="glyph">‹</span>
        </span>
        <span className="truncate">{shown.includes("/") ? lastOf(parentOf(shown)) : "All labels"}</span>
      </button>
    </div>
  );

  return (
    <div>
      <DeleteDrop />
      {/* The Inbox: new mail to triage, before it has a label. Not a label itself, so first of all. */}
      <div className="mt-2">
        <NavRow href="/inbox" active={pathname === "/inbox"} primary>
          <span className={ICON_SLOT}>
            <LineIcon name="inbox" size={17} />
          </span>
          <span className={DOT_SPACE} />
          <span className="text-side-strong">Inbox</span>
          {inboxCount !== null && inboxCount > 0 && (
            <span className="ml-auto rounded-full bg-terracotta px-2 text-xs font-extrabold text-cream shadow-sm" title="Left to triage">
              {inboxCount}
            </span>
          )}
        </NavRow>
      </div>
      {pinned.length > 0 && (
        <>
          <p className="mt-3 px-5 pb-1 text-xs font-bold tracking-widest text-side-muted uppercase">Pinned</p>
          {pinned.map((id) => {
            const label = labels.find((l) => l.id === id);
            if (!label) return null;
            const count = openCount(id);
            const color = colorOf(id);
            return (
              <NavRow key={id} labelId={id} href={hrefFor(id)} active={activeId === id} activeColor={color}>
                <span className={ICON_SLOT} />
                <LabelDot color={color} className="mx-1.5 h-2.5 w-2.5" />
                <span className="truncate font-semibold text-side-strong" title={label.name}>
                  {label.name.split("/").join(" › ")}
                </span>
                <span className="ml-auto flex items-center gap-1 pl-2">
                  <RepliesBadge count={replyCount(id)} />
                  {count > 0 && (
                    <span className="rounded-full px-1.5 text-[0.6875rem] font-bold text-side-strong ring-1 ring-side-strong/30" title="Open cards">
                      {count}
                    </span>
                  )}
                  <PinButton pinned onToggle={() => togglePin(id)} />
                </span>
              </NavRow>
            );
          })}
        </>
      )}

      {recent.length > 0 && (
        <>
          <p className="mt-3 px-5 pb-1 text-xs font-bold tracking-widest text-side-muted uppercase">Recent</p>
          {recent.map((id) => {
            const label = labels.find((l) => l.id === id);
            if (!label) return null;
            const color = colorOf(id);
            return (
              <NavRow key={id} labelId={id} href={hrefFor(id)} active={activeId === id} activeColor={color}>
                <span className={ICON_SLOT} />
                <LabelDot color={color} className="mx-1.5 h-2.5 w-2.5" />
                <span className="truncate text-side-strong" title={label.name}>
                  {label.name.split("/").join(" › ")}
                </span>
                <span className="ml-auto flex items-center gap-1 pl-2">
                  <PinButton pinned={false} onToggle={() => togglePin(id)} />
                </span>
              </NavRow>
            );
          })}
        </>
      )}

      {labels.length > 6 && (
        <div className="mx-2 mt-3 mb-1">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setFilter("");
              if (e.key === "Enter" && matches[0]) {
                setFilter("");
                go(hrefFor(matches[0].id));
              }
            }}
            placeholder="Find a label (L)"
            aria-label="Find a label"
            className="w-full rounded-xl bg-black/20 px-3 py-1 text-sm text-side-strong shadow-[inset_0_2px_4px_rgb(0_0_0/0.3)] outline-none ring-1 ring-side-strong/15 placeholder:text-side-muted/70 focus:ring-side-accent/50"
          />
        </div>
      )}

      {/* All: every card, whatever its label (the whole workflow). */}
      <NavRow
        labelId="INBOX"
        href={hrefFor("INBOX")}
        active={activeId === "INBOX"}
        onLabelDrop={(id) => move(id, "")}
        dropHint="Drop a label here to move it to the top level"
        primary
      >
        <span className={ICON_SLOT}>
          <AllDot className="h-4 w-4" />
        </span>
        <span className={DOT_SPACE} />
        <span className="text-side-strong">All</span>
        <span className="ml-auto flex items-center gap-1 pl-2">
          {/* Asking Gmail for the labels (they may have changed): a spinner while it does. */}
          {labelsLoading && labels.length > 0 && <SideSpinner label="Checking labels" />}
          <RepliesBadge count={replyTotal} />
        </span>
      </NavRow>
      {labelsLoading && !labels.length && (
        <p role="status" className="flex items-center gap-2 px-5 py-2 text-sm text-side-muted">
          <SideSpinner label="Loading labels" />
          Loading labels…
        </p>
      )}
      {q ? (
        <div key="filter" className="animate-fade-in">
          {matches.map((l) => (
            <LabelRow
              key={l.id}
              node={{ segment: l.name, path: l.name, label: l, children: [] }}
              fullPath
              activeId={activeId}
              onOpenLevel={setLevel}
              onNavigate={() => setFilter("")}
              onMove={move}
              onDelete={remove}
            />
          ))}
          {matches.length === 0 && <p className="px-5 py-1 text-sm text-side-muted">No labels match.</p>}
        </div>
      ) : (
        // The top-level labels always show; the one being looked into opens
        // under itself, one level at a time.
        <div className="animate-fade-in">
          {tree.map((top) => (
            <div key={top.path}>
              <LabelRow node={top} activeId={activeId} onOpenLevel={openLevel} onMove={move} onDelete={remove} />
              {shown && top.path === shown.split("/")[0] && (
                <div key={shown} className="animate-fade-in ml-5 border-l border-side-strong/15">
                  {shown.includes("/") && back}
                  {shown.includes("/") && levelNode && (
                    <LabelRow node={{ ...levelNode, children: [] }} heading activeId={activeId} onOpenLevel={openLevel} onMove={move} onDelete={remove} />
                  )}
                  {rows.map((n) => (
                    <LabelRow key={n.path} node={n} activeId={activeId} onOpenLevel={openLevel} onMove={move} onDelete={remove} />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {!q &&
        (creating ? (
          <NewLabelInput placeholder={shown ? `New label in ${lastOf(shown)}` : "Label name, e.g. Clients/JR"} onSubmit={create} />
        ) : (
          <button
            onClick={() => setCreating(true)}
            className="btn btn-side mx-2 mt-2 w-[calc(100%-1rem)] justify-start truncate rounded-xl px-3 py-1 text-sm"
          >
            + New label{shown ? ` in ${lastOf(shown)}` : ""}
          </button>
        ))}
      {createError && <p className="mx-4 mt-1 text-xs text-red-400">{createError}</p>}
    </div>
  );
}

// One label in the list. `heading` marks the label whose level is open (it sits
// above its sub-labels); `fullPath` shows "Clients › Acme" for filter results.
function LabelRow({
  node,
  activeId,
  onOpenLevel,
  onNavigate,
  heading,
  fullPath,
  onMove,
  onDelete,
}: {
  node: Node;
  activeId: string | null;
  onOpenLevel: (path: string) => void;
  onNavigate?: () => void;
  onMove: (labelId: string, parentPath: string) => void; // a label dropped on this one goes inside it
  onDelete: (labelId: string) => Promise<void>; // delete it in Gmail, with the labels under it
  heading?: boolean;
  fullPath?: boolean;
}) {
  const { colorOfPath, labels, pinned, togglePin, replyCount } = useMail();
  const { theme } = useTheme();
  const iconOf = useMemo(() => makeLabelIcon(labels, theme.icons.labels), [labels, theme]);
  const color = colorOfPath(node.path);
  const active = !!node.label && node.label.id === activeId;
  const topLevel = !node.path.includes("/");
  const hasChildren = node.children.length > 0;
  const name = fullPath ? node.path.split("/").join(" › ") : node.segment;
  // Deleting asks first, under the row: it can't be undone.
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const under = labels.filter((l) => l.name.startsWith(`${node.path}/`)).length;

  const content = (
    <>
      {topLevel && (
        <span className={`${ICON_SLOT} group-hover:animate-wiggle`} aria-hidden>
          <ThemeIcon icon={iconOf(node.path)} size={16} />
        </span>
      )}
      <LabelDot color={color} className="mx-1.5 h-2.5 w-2.5" />
      <span
        className={`truncate ${node.label?.unread || topLevel || heading ? "font-bold text-side-strong" : ""}`}
        title={node.path.split("/").join(" › ")}
      >
        {name}
      </span>
      <span className="ml-auto flex items-center gap-1 pl-2">
        {node.label && <RepliesBadge count={replyCount(node.label.id)} />}
        {!!node.label?.unread && (
          <span className="rounded-full px-1.5 text-[0.6875rem] font-extrabold text-shadow" style={{ background: color }}>
            {node.label.unread}
          </span>
        )}
        {node.label && !pinned.includes(node.label.id) && <PinButton pinned={false} onToggle={() => togglePin(node.label!.id)} />}
        {node.label && (
          <span
            role="button"
            aria-label={`Delete ${node.segment}`}
            title="Delete this label"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setConfirming(true);
            }}
            className="hidden w-6 text-center text-xs text-side-muted group-hover:inline hover:text-red-400 max-md:inline"
          >
            <span className="glyph">🗑</span>
          </span>
        )}
        {hasChildren && (
          <span
            role="button"
            aria-label={`Show labels in ${node.segment}`}
            title={`Show labels in ${node.segment}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenLevel(node.path);
            }}
            className="-my-1 -mr-2 rounded-lg px-2 py-0.5 text-base leading-none text-side-muted hover:bg-white/10 hover:text-side-accent"
          >
            <span className="glyph">›</span>
          </span>
        )}
      </span>
    </>
  );
  const row = node.label ? (
    <NavRow
      labelId={node.label.id}
      href={hrefFor(node.label.id)}
      onClick={onNavigate}
      active={active}
      activeColor={color}
      dragLabel={node.label.id}
      onLabelDrop={(id) => onMove(id, node.path)}
      dropHint="Drag onto another label to put it inside, back onto its own label to take it out, or onto All for the top level"
    >
      {content}
    </NavRow>
  ) : (
    // A parent that isn't itself a label just opens its level.
    <NavRow onClick={() => (hasChildren ? onOpenLevel(node.path) : undefined)} active={false} onLabelDrop={(id) => onMove(id, node.path)}>
      {content}
    </NavRow>
  );
  const confirm = confirming && node.label && (
    <div className="mx-2 mb-1 rounded-xl bg-black/20 p-2 text-xs text-side-strong ring-1 ring-red-400/40">
      <p>
        Delete <b>{node.path.split("/").join(" › ")}</b>
        {under > 0 && ` and the ${under} label${under === 1 ? "" : "s"} under it`} in Gmail? The mail stays, without the label. This can&apos;t be undone.
      </p>
      <div className="mt-2 flex gap-2">
        <button
          disabled={deleting}
          onClick={async () => {
            setDeleting(true);
            await onDelete(node.label!.id);
            setDeleting(false);
            setConfirming(false);
          }}
          className="btn btn-danger"
        >
          {deleting ? "Deleting…" : "Delete"}
        </button>
        <button disabled={deleting} onClick={() => setConfirming(false)} className="btn">
          Keep it
        </button>
      </div>
    </div>
  );
  const withConfirm = (
    <>
      {row}
      {confirm}
    </>
  );
  return heading ? <div className="mb-1 border-b border-side-strong/10 pb-1">{withConfirm}</div> : withConfirm;
}

function NavRow({
  labelId,
  href,
  onClick,
  active,
  activeColor,
  dragLabel,
  onLabelDrop,
  dropHint,
  primary,
  children,
}: {
  primary?: boolean; // Inbox and All: the main places, raised and a little bigger
  labelId?: string; // a label: mail dropped on it is filed under it
  dragLabel?: string; // a label that can be picked up and dropped on another, to move it
  onLabelDrop?: (labelId: string) => void; // a label dropped here
  dropHint?: string;
  href?: string;
  onClick?: () => void;
  active: boolean;
  activeColor?: string;
  children: React.ReactNode;
}) {
  // A label files what's dropped on it (All takes nothing: deleting has its own target).
  const drop = labelId?.startsWith("Label_") ? labelId : undefined;
  const fileOver = useFileOver(drop);
  const [labelOver, setLabelOver] = useState(false);
  const over = fileOver || labelOver;
  const dnd = {
    ...(dragLabel
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.setData(LABEL_DRAG, dragLabel);
            e.dataTransfer.effectAllowed = "move";
          },
        }
      : {}),
    // A label dropped here (to move it inside), or an email from the Inbox (to triage under it).
    ...(onLabelDrop || drop
      ? {
          onDragOver: (e: React.DragEvent) => {
            const takes = (onLabelDrop && e.dataTransfer.types.includes(LABEL_DRAG)) || (drop && e.dataTransfer.types.includes(TRIAGE_DRAG));
            if (!takes) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setLabelOver(true);
          },
          onDragLeave: () => setLabelOver(false),
          onDrop: (e: React.DragEvent) => {
            setLabelOver(false);
            const threadId = drop ? e.dataTransfer.getData(TRIAGE_DRAG) : "";
            if (threadId && drop) {
              e.preventDefault();
              window.dispatchEvent(new CustomEvent<TriageDrop>(TRIAGE_DROP, { detail: { threadId, labelId: drop } }));
              return;
            }
            const id = onLabelDrop ? e.dataTransfer.getData(LABEL_DRAG) : "";
            if (!id) return;
            e.preventDefault();
            if (id !== dragLabel) onLabelDrop?.(id);
          },
        }
      : {}),
  };
  const className = `group mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-xl pr-3 pl-3 text-left transition hover:translate-x-0.5 hover:bg-white/10 ${
    primary
      ? `my-0.5 py-1.5 text-[0.9375rem] font-bold ${active || over ? "" : "bg-white/[0.06] shadow-[inset_0_1px_0_rgb(255_255_255/0.08),0_2px_5px_-2px_rgb(0_0_0/0.45)] ring-1 ring-side-strong/10"}`
      : "py-1 text-sm"
  } ${active || over ? "text-side-strong" : ""} ${over ? "bg-side-accent/25 ring-2 ring-side-accent" : ""}`;
  // Inbox and All have no colour of their own: open, they take the sidebar's accent.
  const lit = active && !activeColor && primary;
  // The open label is raised off the felt: its colour, a lit top edge and a shadow under it.
  const style =
    active && activeColor
      ? { background: `${activeColor}33`, boxShadow: `inset 3px 0 0 ${activeColor}, inset 0 1px 0 rgb(255 255 255 / 0.1), 0 3px 8px -3px rgb(0 0 0 / 0.45)` }
      : lit
        ? {
            background: "color-mix(in srgb, var(--color-side-accent) 22%, transparent)",
            boxShadow: "inset 3px 0 0 var(--color-side-accent), inset 0 1px 0 rgb(255 255 255 / 0.1), 0 3px 8px -3px rgb(0 0 0 / 0.45)",
          }
        : undefined;
  return href ? (
    <Link href={href} onClick={onClick} className={className} style={style} data-file-drop={drop} title={dropHint} {...dnd}>
      {children}
      <LinkPending />
    </Link>
  ) : (
    <button onClick={onClick} className={className} style={style} {...dnd}>
      {children}
    </button>
  );
}

// While a card or email is dragged from the board: targets at the top of the
// sidebar (kept in sight as it scrolls) to delete it or ignore its sender.
// Labels below take it off the board under them.
function DeleteDrop() {
  const dragging = useFileDragging();
  const over = useFileOver(DELETE_DROP);
  const overIgnore = useFileOver(IGNORE_DROP);
  const overArchive = useFileOver(ARCHIVE_DROP);
  if (!dragging) return null;
  const target = "animate-fade-in flex items-center justify-center gap-2 rounded-xl border-2 border-dashed px-3 text-sm font-bold transition";
  const idle = "border-side-strong/40 bg-black/25 text-side-strong";
  return (
    <div className="sticky top-0 z-10 px-2 pt-2 pb-1">
      <div data-file-drop={DELETE_DROP} className={`${target} py-3 ${over ? "border-bad-ink bg-bad-bg text-bad-ink" : idle}`}>
        <span className="glyph">🗑</span> Delete
      </div>
      <div
        data-file-drop={IGNORE_DROP}
        title="Their mail stays out of To do from now on. Nothing changes in Gmail; undo in Settings."
        className={`${target} mt-1.5 py-2 ${overIgnore ? "border-warn-ink bg-warn-bg text-warn-ink" : idle}`}
      >
        <span className="glyph">🔕</span> Ignore sender
      </div>
      <div
        data-file-drop={ARCHIVE_DROP}
        title="Out of the Inbox in Gmail and off the board. It comes back if a newer message arrives."
        className={`${target} mt-1.5 py-2 ${overArchive ? "border-act-file bg-info-bg text-act-file" : idle}`}
      >
        <span className="glyph">📥</span> Archive
      </div>
      <p className="mt-1 px-1 text-center text-[0.6875rem] text-side-muted">or drop on a label to remove it from the board, under that label</p>
    </div>
  );
}

// A small spinner on the label just clicked, until its board is there.
function LinkPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <SideSpinner className="ml-1.5" />;
}

function SideSpinner({ className = "", label = "Loading" }: { className?: string; label?: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className={`inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-side-strong/25 border-t-side-accent ${className}`}
    />
  );
}

// Pin a label to the top of the sidebar, or unpin it.
function PinButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <span
      role="button"
      aria-label={pinned ? "Unpin" : "Pin to the top"}
      title={pinned ? "Unpin" : "Pin to the top"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={`w-6 text-center text-xs text-muted hover:text-side-accent hidden group-hover:inline max-md:inline`}
    >
      <span className="glyph">{pinned ? "✕" : "📌"}</span>
    </span>
  );
}

// Inline input for a new label; Enter creates it, Escape or leaving cancels.
function NewLabelInput({ placeholder, onSubmit }: { placeholder: string; onSubmit: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="mx-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(name);
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => onSubmit("")}
        onKeyDown={(e) => e.key === "Escape" && onSubmit("")}
        placeholder={placeholder}
        className="w-full rounded-xl bg-black/20 px-3 py-1 text-sm text-side-strong shadow-[inset_0_2px_4px_rgb(0_0_0/0.3)] outline-none ring-1 ring-side-accent/50 placeholder:text-side-muted/70"
      />
    </form>
  );
}

// A label's colour, the same dot wherever a label is listed.
