import { requireUser } from "@/lib/session";
import { InboxView } from "@/components/InboxView";

// The Inbox: new mail, each item archived onto labels or put on the board.
// Not bound to a label, so it sits above All rather than as a label's tab.
export default async function InboxPage() {
  const user = await requireUser();
  return <InboxView ignoredSenders={user.ignoredSenders} allowedSenders={user.allowedSenders} />;
}
