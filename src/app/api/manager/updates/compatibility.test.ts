import { expect, it, vi } from "vitest";
vi.mock("@/lib/server/route-envelope", () => ({ withRouteAuth: (handler: unknown) => handler }));
vi.mock("@/lib/server/manager-updates", () => ({ getUpdatesState: vi.fn(), patchUpdates: vi.fn() }));
vi.mock("@/lib/server/manager-updates-actions", () => ({ getProactiveActions: vi.fn(), prepareProactiveAction: vi.fn(), confirmProactiveAction: vi.fn() }));
vi.mock("@/lib/server/manager-updates-drafts", () => ({ enqueueProactiveDraft: vi.fn(), listProactiveDraftJobs: vi.fn(), processProactiveDraftJobs: vi.fn() }));
import * as updates from "./route";
import * as legacy from "../for-you/route";
import * as drafts from "./draft-jobs/route";
import * as legacyDrafts from "../for-you/draft-jobs/route";
import * as eventDrafts from "./events/[eventId]/draft-jobs/route";
import * as legacyEventDrafts from "../for-you/events/[eventId]/draft-jobs/route";
import * as actions from "./events/[eventId]/actions/route";
import * as legacyActions from "../for-you/events/[eventId]/actions/route";
it("keeps all legacy API methods on the same authenticated canonical handlers", () => {
 expect(legacy.GET).toBe(updates.GET); expect(legacy.PATCH).toBe(updates.PATCH);
 expect(legacyDrafts.GET).toBe(drafts.GET);
 expect(legacyEventDrafts.GET).toBe(eventDrafts.GET); expect(legacyEventDrafts.POST).toBe(eventDrafts.POST);
 expect(legacyActions.GET).toBe(actions.GET); expect(legacyActions.POST).toBe(actions.POST);
 expect(legacyEventDrafts.maxDuration).toBe(eventDrafts.maxDuration); expect(legacyActions.maxDuration).toBe(actions.maxDuration);
});

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
import { redirect } from "next/navigation";
import LegacyUpdatesRedirect from "@/app/[locale]/(app)/for-you/page";
it("redirects the legacy page to the canonical Updates destination", () => {
 LegacyUpdatesRedirect(); expect(redirect).toHaveBeenCalledWith("/updates");
});
