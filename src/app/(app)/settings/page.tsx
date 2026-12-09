import { requireUser } from "@/lib/session";
import { db } from "@/lib/db";
import { customisedBoards, loadLaneTemplates } from "@/lib/board";
import { CloseSettings, SettingsForm } from "@/components/SettingsForm";
import { mcpUrl } from "@/lib/oauth";

// Settings: appearance, lists and templates, senders, pinned labels, WhatsApp import and the account.
export default async function SettingsPage() {
  const user = await requireUser();
  const [templates, customised] = await Promise.all([loadLaneTemplates(user), customisedBoards(user)]);
  // Apps connected over MCP and still signed in (a code never swapped isn't listed).
  const grants = await db.oAuthGrant.findMany({
    where: { userId: user.id, revokedAt: null, refreshHash: { not: null } },
    include: { client: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  const defaultTemplateId = (await db.user.findUnique({ where: { id: user.id }, select: { defaultTemplateId: true } }))?.defaultTemplateId ?? null;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 p-4 md:p-6">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-walnut">Settings</h1>
          <CloseSettings />
        </div>
        <SettingsForm
          user={{ name: user.name ?? user.email, email: user.email, isDemo: user.isDemo }}
          ignoredSenders={user.ignoredSenders}
          allowedSenders={user.allowedSenders}
          knownSenders={user.knownSenders}
          templates={templates}
          defaultTemplateId={defaultTemplateId}
          customised={customised}
          startDate={user.startDate ? user.startDate.toISOString().slice(0, 10) : null}
          mcp={{
            url: mcpUrl(),
            connected: grants.map((g) => ({ id: g.id, name: g.client.name, since: g.createdAt.toISOString(), lastUsed: g.lastUsedAt?.toISOString() ?? null })),
          }}
        />
      </div>
    </div>
  );
}
