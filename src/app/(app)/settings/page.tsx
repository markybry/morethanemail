import { requireUser } from "@/lib/session";
import { db } from "@/lib/db";
import { customisedBoards, loadLaneTemplates } from "@/lib/board";
import { CloseSettings, SettingsForm } from "@/components/SettingsForm";

// Settings: appearance, lists and templates, senders, pinned labels, WhatsApp import and the account.
export default async function SettingsPage() {
  const user = await requireUser();
  const [templates, customised] = await Promise.all([loadLaneTemplates(user), customisedBoards(user)]);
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
        />
      </div>
    </div>
  );
}
