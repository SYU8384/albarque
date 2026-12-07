import { initialWorkspace } from "../../src/lib/sample-workspace";
import { createRoot } from "react-dom/client";
import { GlobalTodaySurface } from "../../src/components/today/GlobalTodaySurface";

const now = new Date();
const isoAt = (hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour).toISOString();
const workspace = {
  ...initialWorkspace,
  tasks: [
    { id: "task-1", title: "Prepare the research outline", status: "open", priority: "high", updatedAt: now.toISOString() },
    { id: "task-2", title: "Send the revised workshop abstract", status: "open", deadlineAt: isoAt(17), updatedAt: now.toISOString() },
  ],
  calendarItems: [
    { id: "event-1", title: "Research sync", kind: "call", startsAt: isoAt(13), endsAt: isoAt(14), location: "Seminar room 4", updatedAt: now.toISOString() },
  ],
  notes: [],
  contacts: [],
};

(window as unknown as { __todayManager: unknown }).__todayManager = {
  userId: "fixture-user",
  assistantName: "Mina",
  workspace,
  setWorkHelpRequest: () => undefined,
  updateWorkspaceState: () => undefined,
  persistWorkspaceMutation: async () => undefined,
};

document.documentElement.lang = new URLSearchParams(location.search).get("locale") ?? "en";
createRoot(document.getElementById("root")!).render(<GlobalTodaySurface />);
