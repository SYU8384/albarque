import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m=vi.hoisted(()=>({state:vi.fn(),available:vi.fn(),read:vi.fn(),thread:vi.fn(),preserve:vi.fn(),after:vi.fn(),bearer:false}));
vi.mock("next/server",async original=>({...await original<typeof import("next/server")>(),after:m.after}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(handler:Function,options:any)=>{m.bearer=options?.bearer;return(request:NextRequest)=>handler({id:"owner"},request);}}));
vi.mock("@/lib/server/manager-updates",()=>({getUpdatesFeed:m.state,available:m.available}));
vi.mock("@/lib/server/manager-conversations",()=>({getManagerUpdateThread:m.thread}));
vi.mock("@/lib/server/updates-history",async original=>({...await original<typeof import("@/lib/server/updates-history")>(),preserveCalendarGapUpdates:m.preserve}));
vi.mock("@/lib/server/update-threads",()=>({readUpdateThreadHistory:m.read}));
import { GET } from "./route";
beforeEach(()=>{vi.clearAllMocks();m.state.mockResolvedValue({conversation_id:"owned-feed",read_at:"now",paused:false});m.read.mockResolvedValue({messages:[],nextCursor:null});m.thread.mockResolvedValue([]);});
it("loads only the authenticated owner's feed and schedules bounded discovery after the response",async()=>{
 expect((await GET(new NextRequest("https://app.test/api/manager/updates/history?userId=other"))).status).toBe(200);
 expect(m.bearer).toBe(true);expect(m.read).toHaveBeenCalledWith("owner","owned-feed",undefined);expect(m.after).toHaveBeenCalledOnce();expect(m.preserve).not.toHaveBeenCalled();expect(m.available).not.toHaveBeenCalled();
});
it("validates cursors before loading state and keeps source-thread reads owner-scoped",async()=>{
 expect((await GET(new NextRequest("https://app.test/api/manager/updates/history?before=invalid"))).status).toBe(400);expect(m.state).not.toHaveBeenCalled();
 const id="10000000-0000-4000-8000-000000000901";
 await GET(new NextRequest("https://app.test/api/manager/updates/history?message="+id+"&userId=other"));
 expect(m.thread).toHaveBeenCalledWith("owner","owned-feed",id);expect(m.after).not.toHaveBeenCalled();
});
it("does not publish newly discovered updates while monitoring is paused",async()=>{
 m.state.mockResolvedValue({conversation_id:"owned-feed",read_at:"now",paused:true});
 await GET(new NextRequest("https://app.test/api/manager/updates/history"));expect(m.read).toHaveBeenCalledOnce();expect(m.after).not.toHaveBeenCalled();
});

it("defers the connection check and skips discovery for disconnected accounts", async () => {
  await GET(new NextRequest("https://app.test/api/manager/updates/history"));
  const discover = m.after.mock.calls[0][0];
  m.available.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await discover();
  expect(m.preserve).not.toHaveBeenCalled();
  await discover();
  expect(m.preserve).toHaveBeenCalledWith("owner", "owned-feed");
});
