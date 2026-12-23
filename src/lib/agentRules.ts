// What agents may do straight away and what they must propose for the user to
// approve, per kind of change. No server code here: Settings shows it too.

export const RULE_KINDS = ["move", "merge", "archive", "relabel", "tasks", "brief", "notes", "relate"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export type Rule = "propose" | "act";
export type AgentRules = Record<RuleKind, Rule>;

export const DEFAULT_RULES: AgentRules = {
  move: "propose",
  merge: "propose",
  archive: "propose",
  relabel: "propose",
  tasks: "act",
  brief: "act",
  notes: "act",
  relate: "act",
};

export const RULE_NAMES: Record<RuleKind, string> = {
  move: "Move cards between lists",
  merge: "Link (merge) or split cards",
  archive: "Archive cards",
  relabel: "Add or remove labels",
  tasks: "Add or change tasks",
  brief: "Change the brief",
  notes: "Add or change notes",
  relate: "Relate cards and attach emails",
};

// The stored rules over the defaults; anything unknown is ignored.
export function readRules(stored: unknown): AgentRules {
  const out = { ...DEFAULT_RULES };
  if (stored && typeof stored === "object")
    for (const k of RULE_KINDS) {
      const v = (stored as Record<string, unknown>)[k];
      if (v === "propose" || v === "act") out[k] = v;
    }
  return out;
}

// The changes an agent can propose, and the kind of rule each falls under.
export const CHANGE_KIND = {
  move: "move",
  link: "merge",
  split: "merge",
  archive: "archive",
  add_label: "relabel",
  remove_label: "relabel",
  group: "relabel",
  add_task: "tasks",
  update_task: "tasks",
  update_brief: "brief",
} as const satisfies Record<string, RuleKind>;
export type ChangeAction = keyof typeof CHANGE_KIND;
