import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { processConnectedDiscovery } from "./connected-updates-discovery";
import type { createSupabaseAdmin } from "./supabase-admin";

const m=vi.hoisted(()=>({reconcile:vi.fn(),canRun:vi.fn()}));
vi.mock("./ai-capabilities",()=>({canRunAiJob:m.canRun}));
vi.mock("./connected-updates",()=>({ reconcileConnectedUpdateSources:m.reconcile }));
vi.mock("./connected-update-source",()=>({
 updateData:async (result:PromiseLike<{data:unknown;error?:{message:string}}>)=>{
  const {data,error}=await result;
  if(error)throw new Error(error.message);
  return data;
 },
}));
type DB=ReturnType<typeof createSupabaseAdmin>;
const phase={kind:"reconcile",owner:"owner",token:"lease",windowEnd:"2026-11-16T01:00:00+09:00"};
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES","shadow");
 vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL","true");
 m.canRun.mockResolvedValue(true);
});
afterEach(()=>vi.unstubAllEnvs());

it("bounds normal pages and reserves a backfill discovery page independently",async()=>{
 const rpc=vi.fn().mockResolvedValueOnce({data:{kind:"page",scanned:50}})
  .mockResolvedValueOnce({data:{kind:"page",scanned:6}}).mockResolvedValueOnce({data:{pages:1,scanned:50}});
 expect(await processConnectedDiscovery({rpc} as unknown as DB)).toMatchObject({
  normalPages:2,scanned:56,reconciled:0,backfill:{pages:1,scanned:50},errors:[],
 });
 expect(rpc.mock.calls.map(([name])=>name)).toEqual([
  "om_discover_connected_updates","om_discover_connected_updates","om_discover_connected_backfill",
 ]);
});

it("leaves the frontier resumable and runs backfill discovery after reconciliation fails",async()=>{
 const rpc=vi.fn().mockResolvedValueOnce({data:phase}).mockResolvedValueOnce({data:true})
  .mockResolvedValueOnce({data:{pages:1,scanned:5}});
 const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{user_id:phase.owner,paused:false}})};
 m.reconcile.mockRejectedValue(new Error("fixture-private-details"));
 const result=await processConnectedDiscovery({rpc,from:()=>query} as unknown as DB);
 expect(rpc).toHaveBeenCalledWith("om_finish_connected_discovery",{
  p_owner:phase.owner,p_token:phase.token,p_completed:false,p_error:null,
 });
 expect(result).toMatchObject({backfill:{pages:1,scanned:5},errors:["source_reconciliation_unavailable"],reconciled:0});
 expect(JSON.stringify(result)).not.toContain("fixture-private-details");
});
