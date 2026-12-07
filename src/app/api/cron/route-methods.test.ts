import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const mocks = vi.hoisted(() => ({
 deny: vi.fn(), tasks: vi.fn(), chats: vi.fn(), contacts: vi.fn(), memory: vi.fn(), updates: vi.fn(), notifications: vi.fn(), calendar: vi.fn(),
}));
vi.mock("@/lib/server/route-envelope", () => ({ requireCronSecret: mocks.deny }));
vi.mock("@/lib/server/agent-background-tasks", () => ({ processAgentTaskBatch: mocks.tasks }));
vi.mock("@/lib/server/manager-chat-runs", () => ({ processManagerChatRun: mocks.chats }));
vi.mock("@/lib/server/memory-contact-proposals", () => ({ processMemoryContactJobs: mocks.contacts }));
vi.mock("@/lib/server/memory-reconciliation", () => ({ processMemoryReconciliationJobs: mocks.memory }));
vi.mock("@/lib/server/connected-updates", () => ({ processConnectedUpdates: mocks.updates }));
vi.mock("@/lib/server/updates-notifications", () => ({ processUpdateNotifications: mocks.notifications }));
vi.mock("@/lib/server/updates-calendar-reconciliation", () => ({ processCalendarReviews: mocks.calendar }));
import * as tasks from "./agent-tasks/route";
import * as chats from "./manager-chats/route";
import * as contacts from "./memory-contacts/route";
import * as memory from "./memory-reconciliation/route";
import * as updates from "./connected-updates/route";
const routes = [["agent-tasks",tasks,mocks.tasks],["manager-chats",chats,mocks.chats],["memory-contacts",contacts,mocks.contacts],["memory-reconciliation",memory,mocks.memory],["connected-updates",updates,mocks.updates]] as const;
beforeEach(() => {
 vi.resetAllMocks();
 for (const worker of [mocks.tasks,mocks.chats,mocks.contacts,mocks.memory,mocks.updates,mocks.notifications,mocks.calendar]) worker.mockResolvedValue({processed:1});
});
it.each(routes)("%s retains authorized execution on GET and POST", async (path,route,worker) => {
 for (const method of ["GET","POST"] as const) {
  const request = new NextRequest("https://app.example/api/cron/"+path,{method});
  const response = await route[method](request);
  expect(response.status).toBe(200);
  expect(mocks.deny).toHaveBeenLastCalledWith(request,...(path.startsWith("memory-")?[{allowInternalJobToken:true}]:[]));
 }
 expect(worker).toHaveBeenCalledTimes(2);
});
it.each(routes)("%s rejects both methods before running a worker", async (path,route) => {
 mocks.deny.mockImplementation(() => NextResponse.json({error:"Unauthorized"},{status:401}));
 for (const method of ["GET","POST"] as const) expect((await route[method](new NextRequest("https://app.example/api/cron/"+path,{method}))).status).toBe(401);
 for (const worker of [mocks.tasks,mocks.chats,mocks.contacts,mocks.memory,mocks.updates,mocks.notifications,mocks.calendar]) expect(worker).not.toHaveBeenCalled();
});
