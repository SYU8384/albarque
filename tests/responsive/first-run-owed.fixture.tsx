import { createRoot } from "react-dom/client";
import { ManagerFirstRunOwedView } from "../../src/components/manager-workspace/ManagerFirstRunOwedView";
import type { InboxMessageListItem } from "../../src/lib/types";

const query = new URLSearchParams(window.location.search);
const status = (query.get("status") || "ready") as "syncing" | "reading" | "failed" | "empty" | "ready";
const long = "Please send the signed enrolment form and the supporting transcripts for the autumn exchange programme before the registrar closes";

const message = (id: string, action: string): InboxMessageListItem => ({
  id, subject: "Subject " + id, fromEmail: id + "@example.com", sender: "A sender with a rather long display name " + id, receivedAt: new Date().toISOString(),
  replyState: id === "a" ? "draft_ready" : "none",
  triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "They asked for it in the last message", summary: "", suggestedAction: action },
} as unknown as InboxMessageListItem);

const rows = [
  { message: message("a", long), kind: "draft" as const },
  { message: message("b", "Pay the fee"), kind: "reply" as const },
  { message: message("c", "Book a room"), kind: "task" as const },
  { message: message("d", "Confirm attendance"), kind: "reply" as const },
  { message: message("e", "Return the form"), kind: "task" as const },
];

createRoot(document.getElementById("root")!).render(
  <div style={{ padding: 16, display: "flex", justifyContent: "center" }}>
    <ManagerFirstRunOwedView status={status} count={status === "empty" || status === "syncing" || status === "failed" ? 0 : 9}
      rows={status === "ready" || status === "reading" ? rows : []} reading={4} settled={new Set()}
      onDone={() => undefined} onUndo={() => undefined} onRetry={() => undefined} onDismiss={() => undefined} />
  </div>,
);
