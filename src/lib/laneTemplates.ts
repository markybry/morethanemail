import type { LaneTemplateDTO, TemplateLane } from "./types";

// Ready-made lane sets, copied in once as the user's own templates to edit
// (Settings). The first is what a new board starts with until another is chosen.
export const BUILT_IN_TEMPLATES: LaneTemplateDTO[] = [
  {
    id: "builtin:kanban",
    name: "Everyday",
    builtIn: true,
    lanes: [
      { name: "Not started", reopenOnReply: false },
      { name: "Active", reopenOnReply: false },
      { name: "Waiting", reopenOnReply: false },
      { name: "Paused", reopenOnReply: false },
      { name: "Done", reopenOnReply: true, finished: true },
    ],
  },
  {
    id: "builtin:triage",
    name: "Triage",
    builtIn: true,
    lanes: [
      { name: "Action needed", reopenOnReply: false },
      { name: "Waiting on reply", reopenOnReply: true },
      { name: "Done", reopenOnReply: true, finished: true },
    ],
  },
  {
    id: "builtin:support",
    name: "Support",
    builtIn: true,
    lanes: [
      { name: "New", reopenOnReply: false },
      { name: "In progress", reopenOnReply: false },
      { name: "Waiting on customer", reopenOnReply: true },
      { name: "Resolved", reopenOnReply: true, finished: true },
    ],
  },
  {
    id: "builtin:sales",
    name: "Sales",
    builtIn: true,
    lanes: [
      { name: "Lead", reopenOnReply: false },
      { name: "Quoted", reopenOnReply: true },
      { name: "Won", reopenOnReply: false, finished: true },
      { name: "Lost", reopenOnReply: true, finished: true },
    ],
  },
];

// Stored template lanes come back as JSON; keep only well-formed entries.
export function parseTemplateLanes(value: unknown): TemplateLane[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((l): l is { name: string; reopenOnReply?: unknown; finished?: unknown } => typeof l?.name === "string" && l.name.trim() !== "")
    .map((l) => ({ name: l.name.trim().slice(0, 80), reopenOnReply: l.reopenOnReply === true, finished: l.finished === true }))
    .slice(0, 20);
}
