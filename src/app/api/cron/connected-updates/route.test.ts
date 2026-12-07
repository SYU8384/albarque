import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m=vi.hoisted(()=>({auth:vi.fn(),calendar:vi.fn(),connected:vi.fn(),assessment:vi.fn(),publication:vi.fn(),discovery:vi.fn(),notifications:vi.fn()}));
vi.mock("@/lib/server/route-envelope",()=>({requireCronSecret:m.auth}));
vi.mock("@/lib/server/updates-calendar-reconciliation",()=>({processCalendarReviews:m.calendar}));
vi.mock("@/lib/server/connected-updates",()=>({processConnectedUpdates:m.connected,processConnectedAssessments:m.assessment,processDueConnectedPublications:m.publication}));
vi.mock("@/lib/server/connected-updates-discovery",()=>({
 processConnectedDiscovery:m.discovery,
 separateConnectedUpdatesDiscovery:()=>process.env.ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT==="true" &&
  process.env.ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY==="true",
}));
vi.mock("@/lib/server/updates-notifications",()=>({processUpdateNotifications:m.notifications}));
import { POST } from "./route";

const url="http://localhost/api/cron/connected-updates";
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS","");
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT","");
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY","");
});
afterEach(()=>vi.unstubAllEnvs());

it("runs only the calendar worker for a calendar timer request",async()=>{
  m.calendar.mockResolvedValue({mode:"shadow",scanned:true,processed:1});
  const result=await POST(new NextRequest(url+"?scope=calendar"));
  expect(await result.json()).toEqual({calendar:{mode:"shadow",scanned:true,processed:1}});
  expect(m.connected).not.toHaveBeenCalled();
  expect(m.notifications).not.toHaveBeenCalled();
});

it("keeps the existing worker entry point and rejects unauthenticated calendar requests",async()=>{
  await POST(new NextRequest(url));
  expect(m.connected).toHaveBeenCalledTimes(1);
  expect(m.notifications).toHaveBeenCalledTimes(1);
  m.auth.mockReturnValue(NextResponse.json({}, {status:401}));
  const result=await POST(new NextRequest(url+"?scope=calendar"));
  expect(result.status).toBe(401);
  expect(m.calendar).not.toHaveBeenCalled();
});

it("keeps publication and notifications on the default route with the assessment worker enabled",async()=>{
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT","true");
 m.connected.mockResolvedValue({published:1});
 m.notifications.mockResolvedValue({processed:2});
 const result=await POST(new NextRequest(url));
 expect(await result.json()).toEqual({updates:{published:1},notifications:{processed:2}});
 expect(m.connected).toHaveBeenCalledWith(undefined,false,true);
 expect(m.assessment).not.toHaveBeenCalled();
});

it("dispatches only assessment after auth and opt-in",async()=>{
 const request=new NextRequest(url+"?scope=assessment");
 expect((await POST(request)).status).toBe(409);
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT","true");
 m.auth.mockReturnValueOnce(NextResponse.json({}, {status:401}));
 expect((await POST(request)).status).toBe(401);
 expect(m.assessment).not.toHaveBeenCalled();
 m.assessment.mockResolvedValue({processed:2});
 expect(await (await POST(request)).json()).toEqual({assessment:{processed:2}});
 expect(m.assessment).toHaveBeenCalledWith(request.signal,undefined,false);
 expect(m.connected).not.toHaveBeenCalled();
 expect(m.notifications).not.toHaveBeenCalled();
 expect(m.calendar).not.toHaveBeenCalled();
});

it("routes discovery independently and leaves only publication and notifications on the default path",async()=>{
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY","true");
 expect((await POST(new NextRequest(url+"?scope=discovery"))).status).toBe(409);
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT","true");
 m.discovery.mockResolvedValue({normalPages:2,backfill:{pages:1}});
 expect(await (await POST(new NextRequest(url+"?scope=discovery"))).json()).toEqual({discovery:{normalPages:2,backfill:{pages:1}}});
 expect(m.connected).not.toHaveBeenCalled();
 expect(m.assessment).not.toHaveBeenCalled();
 expect(m.notifications).not.toHaveBeenCalled();
 await POST(new NextRequest(url));
 expect(m.connected).toHaveBeenCalledWith(undefined,false,false);
 expect(m.notifications).toHaveBeenCalledTimes(1);
 const assessment=new NextRequest(url+"?scope=assessment");
 await POST(assessment);
 expect(m.assessment).toHaveBeenCalledWith(assessment.signal,undefined,true);
});

it("isolates fast publication, push, and assessment, with bounded profile settings",async()=>{
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT","true");
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY","true");
 expect((await POST(new NextRequest(url+"?scope=publication"))).status).toBe(409);
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS","true");
 vi.stubEnv("ALBARQUE_UPDATES_NORMAL_SLOTS","2000");
 vi.stubEnv("ALBARQUE_UPDATES_BACKFILL_SLOTS","invalid");
 m.publication.mockResolvedValue({published:200});
 m.notifications.mockResolvedValue({processed:24});
 await POST(new NextRequest(url));
 expect(m.connected).toHaveBeenCalledWith(undefined,false,false,false);
 expect(m.notifications).not.toHaveBeenCalled();
 expect(await (await POST(new NextRequest(url+"?scope=publication"))).json()).toEqual({publication:{published:200}});
 expect(await (await POST(new NextRequest(url+"?scope=notifications"))).json()).toEqual({notifications:{processed:24}});
 expect(m.notifications).toHaveBeenCalledWith(undefined,true);
 const assessment=new NextRequest(url+"?scope=assessment&metrics=1");
 await POST(assessment);
 expect(m.assessment).toHaveBeenCalledWith(assessment.signal,undefined,true,{normal:36,backfill:2,sampleQueue:true});
});
