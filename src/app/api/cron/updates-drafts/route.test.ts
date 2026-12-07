import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m=vi.hoisted(()=>({auth:vi.fn(),work:vi.fn()}));
vi.mock("@/lib/server/route-envelope",()=>({requireCronSecret:m.auth}));
vi.mock("@/lib/server/manager-updates-drafts",()=>({processProactiveDraftJobs:m.work}));
import { GET } from "./route";
import { GET as legacyGET } from "../for-you-drafts/route";
beforeEach(()=>{vi.clearAllMocks();m.auth.mockReturnValue(null);m.work.mockResolvedValue([]);});
it("shares the authenticated draft worker with the legacy cron path",async()=>{
 expect(legacyGET).toBe(GET);expect((await GET(new NextRequest("https://app.test/api/cron/updates-drafts"))).status).toBe(200);expect(m.work).toHaveBeenCalledTimes(1);
});
it("rejects unauthorized dispatch without running the worker",async()=>{
 m.auth.mockReturnValue(new Response("Unauthorized",{status:401}));expect((await legacyGET(new NextRequest("https://app.test/api/cron/for-you-drafts"))).status).toBe(401);expect(m.work).not.toHaveBeenCalled();
});
