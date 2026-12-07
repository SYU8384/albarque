import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m = vi.hoisted(() => ({ auth: vi.fn(), save: vi.fn(), interpret: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: m.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/manager-routines", () => ({ listManagerRoutines: vi.fn(), saveManagerRoutine: m.save }));
vi.mock("@/lib/server/briefing-selection", () => ({ briefingScopeErrorResponse: () => undefined, interpretBriefingForUser: m.interpret }));
import { POST as create } from "./route";
import { POST as interpret } from "./interpret/route";
beforeEach(() => { vi.clearAllMocks(); m.auth.mockResolvedValue({ id: "owner" }); });
it.each([
  { description: "Hollin email", selection: { confirmed: false } },
  { description: "Hollin email", selection: { confirmed: true } },
  { description: "Changed instructions", selection: { confirmed: true, instructionText: "Hollin email" } },
])("never creates a retired schedule from confirmed or changed instructions: %j", async payload => {
  for (const [handler, suffix] of [[create, ""], [interpret, "/interpret"]] as const) {
    const response = await handler(new NextRequest("https://fixture/api/manager/routines" + suffix, { method: "POST", body: JSON.stringify(payload) }));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: "Scheduled briefings have been retired." });
  }
  expect(m.auth).toHaveBeenCalledTimes(2);
  expect(m.save).not.toHaveBeenCalled();
  expect(m.interpret).not.toHaveBeenCalled();
});
