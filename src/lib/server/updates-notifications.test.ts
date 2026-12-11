import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({rpc:vi.fn(),settings:vi.fn(),fetch:vi.fn(),send:vi.fn(),patches:[] as unknown[],device:{} as unknown,finding:{} as unknown,leaseCurrent:true}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({})}));
vi.mock("./connected-update-source",()=>({connectedSettings:m.settings,updateData:async(q:PromiseLike<unknown>)=>{const r=await q as {data:unknown;error?:unknown};if(r.error)throw r.error;return r.data;}}));
vi.mock("./secret-crypto",()=>({encryptSecret:(s:string)=>s,decryptSecret:(s:string)=>s}));
vi.mock("web-push",()=>({default:{sendNotification:m.send}}));
import {defaultUpdatesPreferences} from "@/lib/updates-policy";
import {processUpdateNotifications,registerDesktopDevice,validWebSubscription} from "./updates-notifications";
const subscription={endpoint:"https://fcm.googleapis.com/fcm/send/test",keys:{p256dh:"A".repeat(87),auth:"B".repeat(22)}};
const job={id:"j",user_id:"u",device_id:"d",message_id:"m",urgent:true,attempts:1,lease_token:"lease"};
function database(){
 return {rpc:m.rpc,from:(table:string)=>{
  let updating=false;
  const q:any={select:()=>q,eq:()=>q,update:(v:unknown)=>{updating=true;m.patches.push([table,v]);return q;},gt:()=>q,maybeSingle:()=>Promise.resolve({data:table==="manager_update_notifications"?(m.leaseCurrent?{id:"j"}:null):table==="manager_update_devices"?m.device:m.finding,error:null}),then:(resolve:Function)=>Promise.resolve(resolve({data:updating?null:[],error:null}))};return q;
 }} as any;
}
beforeEach(()=>{
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES","on");vi.stubEnv("ALBARQUE_VAPID_PUBLIC_KEY","public");vi.stubEnv("ALBARQUE_VAPID_PRIVATE_KEY","private");vi.stubEnv("ALBARQUE_VAPID_SUBJECT","mailto:owner@example.test");
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-10-28T03:00:00Z"));
 m.rpc.mockReset().mockResolvedValue({data:[job],error:null});m.patches.length=0;m.leaseCurrent=true;
 m.device={transport:"webpush",encrypted_address:JSON.stringify(subscription)};
 m.finding={dismissed_at:null,sources:[]};
 m.settings.mockResolvedValue({paused:false,time_zone:"Asia/Tokyo",connected_preferences:defaultUpdatesPreferences});
 m.send.mockReset().mockResolvedValue({});
});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
it("restricts browser endpoints to known public push services",()=>{
 expect(validWebSubscription(subscription)).toBe(true);
 for(const endpoint of ["http://fcm.googleapis.com/x","https://localhost/x","https://127.0.0.1/x","https://fcm.googleapis.com.attacker.test/x","https://user:pass@fcm.googleapis.com/x","https://fcm.googleapis.com:444/x"])expect(validWebSubscription({...subscription,endpoint})).toBe(false);
});
it("sends generic text only after finding publication and deduplicates using the message id",async()=>{
 await processUpdateNotifications(database());
 expect(m.send).toHaveBeenCalledOnce();
 expect(JSON.parse(m.send.mock.calls[0][1])).toMatchObject({title:"Albarque",body:"You have a useful update.",messageId:"m",url:"/updates?message=m"});
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"sent",lease_token:null})]);
});
it.each([["ja-JP", "新しいアップデートがあります。"], ["zh-CN", "你有一条新动态。"]])("uses the designated %s language for generic push text", async (language, body) => {
 m.settings.mockResolvedValue({paused:false,time_zone:"Asia/Tokyo",locale:"en",connected_preferences:{...defaultUpdatesPreferences,languageMode:"designated",language}});
 await processUpdateNotifications(database());
 const payload = JSON.parse(m.send.mock.calls[0][1]);
 expect(payload).toMatchObject({body,messageId:"m"});
 const listeners = new Map<string, (event: unknown) => void>();
 const showNotification = vi.fn().mockResolvedValue(undefined);
 runInNewContext(readFileSync("public/updates-sw.js", "utf8"), {
  self: { addEventListener: (name: string, handler: (event: unknown) => void) => listeners.set(name, handler), registration: { showNotification } },
 });
 const waitUntil = vi.fn();
 listeners.get("push")!({data:{json:()=>({...payload,body:"Private message content"})},waitUntil});
 expect(showNotification).toHaveBeenCalledWith("Albarque",expect.objectContaining({body,tag:"update-m"}));
 expect(waitUntil).toHaveBeenCalledOnce();
});
it("holds quiet-hour deliveries without exhausting attempts",async()=>{
 vi.setSystemTime(new Date("2026-10-28T14:00:00Z"));
 await processUpdateNotifications(database());
 expect(m.send).not.toHaveBeenCalled();
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"pending",attempts:0,run_after:"2026-10-28T23:00:00.000Z"})]);
});
it.each(["dismissed","revoked","paused"])("cancels %s findings before delivery",async state=>{
 if(state==="dismissed")m.finding={dismissed_at:"now",sources:[]};
 if(state==="revoked")m.device=null;
 if(state==="paused")m.settings.mockResolvedValue({paused:true,connected_preferences:defaultUpdatesPreferences});
 await processUpdateNotifications(database());
 expect(m.send).not.toHaveBeenCalled();
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"canceled"})]);
});
it("retires expired subscriptions",async()=>{
 m.send.mockRejectedValue({statusCode:410});
 await processUpdateNotifications(database());
 expect(m.patches).toContainEqual(["manager_update_devices",{active:false}]);
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"canceled"})]);
});
it("retries transient failures and fences completion to the claimed lease",async()=>{
 m.send.mockRejectedValue(new Error("Network"));
 await processUpdateNotifications(database());
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"pending",last_error:"delivery_unavailable"})]);
});
it("keeps all device delivery off in shadow mode",async()=>{
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES","shadow");
 expect(await processUpdateNotifications(database())).toEqual({processed:0});
 expect(m.rpc).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
});

it("does not send after a delivery lease expires or another worker reclaims it",async()=>{
 m.leaseCurrent=false;
 await processUpdateNotifications(database());
 expect(m.send).not.toHaveBeenCalled();
 expect(m.patches).not.toContainEqual(["manager_update_notifications",expect.objectContaining({status:"sent"})]);
});

it("cancels a saved promotional notification even before the cleanup scan reaches it",async()=>{
 m.finding={dismissed_at:null,sources:[{type:"email",id:"sale",version:"v"}]};
 m.rpc.mockImplementation(async(name:string)=>({data:name==="om_claim_update_notifications"?[job]:{version:"v",document:{subject:"Steam wishlist games now on sale",text_body:"75% off"}},error:null}));
 await processUpdateNotifications(database());
 expect(m.send).not.toHaveBeenCalled();
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"canceled"})]);
});
it("cancels expired schedule warnings without changing notification preferences",async()=>{
 m.finding={dismissed_at:null,sources:[],assessment:{scheduleRisk:true,scheduleRisks:[{second:{endsAt:"2026-10-28T02:00:00Z"}}]}};
 await processUpdateNotifications(database());expect(m.send).not.toHaveBeenCalled();
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"canceled"})]);
});
it("shows desktop notifications through the app, with generic text and no web push",async()=>{
 const notify=vi.fn();
 (globalThis as {__albarqueDesktop?:unknown}).__albarqueDesktop={notify};
 try{
  m.device={transport:"desktop",encrypted_address:"desktop"};
  await processUpdateNotifications(database());
  expect(notify).toHaveBeenCalledWith({title:"Albarque",body:"You have a useful update.",url:"/updates?message=m"});
  expect(m.send).not.toHaveBeenCalled();
  expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"sent"})]);
 }finally{delete (globalThis as {__albarqueDesktop?:unknown}).__albarqueDesktop;}
});
it("waits rather than failing when the desktop app is not there to show a notification",async()=>{
 m.device={transport:"desktop",encrypted_address:"desktop"};
 await processUpdateNotifications(database());
 expect(m.patches).toContainEqual(["manager_update_notifications",expect.objectContaining({status:"pending",last_error:"transport_not_configured"})]);
});
it("switches the desktop device off where the system can't show notifications, so its jobs end",async()=>{
 const writes:Array<[string,Record<string,unknown>]>=[];
 const deviceDb=(existing:boolean)=>({from:()=>{const chain={eq:()=>chain,select:()=>chain,
  maybeSingle:async()=>({data:existing?{id:"d"}:null}),single:async()=>({data:{id:"d"}}),
  update:(values:Record<string,unknown>)=>(writes.push(["update",values]),chain),insert:(values:Record<string,unknown>)=>(writes.push(["insert",values]),chain)};return chain;}}) as never;
 await registerDesktopDevice("u",deviceDb(true));
 expect(writes).toEqual([["update",expect.objectContaining({active:false})]]);
 writes.length=0;
 await registerDesktopDevice("u",deviceDb(false));
 expect(writes).toEqual([]);
 (globalThis as {__albarqueDesktop?:unknown}).__albarqueDesktop={notify:vi.fn()};
 try{await registerDesktopDevice("u",deviceDb(false));expect(writes).toEqual([["insert",expect.objectContaining({active:true})]]);}
 finally{delete (globalThis as {__albarqueDesktop?:unknown}).__albarqueDesktop;}
});
