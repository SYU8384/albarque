import {afterEach,beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({lookup:vi.fn(),plans:[] as Array<Error|"ok"|"hang"|{emitted:Error;thrown:Error}>,clients:[] as any[]}));
vi.mock("node:dns/promises",()=>({lookup:m.lookup,default:{lookup:m.lookup}}));
vi.mock("./mail-accounts",async original=>({...await original<typeof import("./mail-accounts")>(),accountCredentials:()=>({username:"owner",password:"private",imapHost:"imap.example.com",imapPort:993})}));
vi.mock("./mail-senders",()=>({requireMailSender:async()=>"owner@example.com"}));
vi.mock("imapflow",async()=>{
 const {EventEmitter}=await import("node:events");
 const transportModule={ImapFlow:class extends EventEmitter {
  usable=false; options:any; constructor(options:any){super();this.options=options;m.clients.push(this);}
  connect=vi.fn(async()=>{const plan=m.plans.shift();if(plan==="hang")return await new Promise(()=>{});if(plan instanceof Error)throw plan;if(plan && typeof plan==="object" && "emitted" in plan){this.emit("error",plan.emitted);throw plan.thrown;}this.usable=true;});
  mailbox={uidValidity:7};getMailboxLock=vi.fn(async()=>({release:vi.fn()}));messageFlagsAdd=vi.fn();
  list=vi.fn(async()=>{if(!this.usable)throw Object.assign(new Error("closed"),{code:"NoConnection"});return [{path:"INBOX",name:"Inbox",flags:new Set()}];});
  logout=vi.fn(async()=>{this.usable=false;});close=vi.fn(()=>{this.usable=false;});
 }};return {...transportModule,default:transportModule};
});
import {createMailAdapter} from "./mail-adapters";
import {type StoredMailAccount} from "./mail-accounts";
const account={id:"account",user_id:"owner",provider:"163",transport:"imap_smtp",email:"owner@example.com",status:"connected"} as StoredMailAccount;
beforeEach(()=>{vi.clearAllMocks();m.clients.length=0;m.plans.length=0;m.lookup.mockResolvedValue([{address:"8.8.8.8",family:4},{address:"1.1.1.1",family:4}]);});
afterEach(()=>vi.useRealTimers());
it("lists folders through another validated address when the first endpoint times out",async()=>{
 m.plans.push(Object.assign(new Error("private provider prose"),{code:"CONNECT_TIMEOUT"}),"ok");
 const adapter=await createMailAdapter(account);
 await expect(adapter.folders()).resolves.toEqual([{id:"INBOX",name:"Inbox",path:"Inbox",role:"inbox"}]);
 expect(m.clients.map(c=>c.options.host)).toEqual(["8.8.8.8","1.1.1.1"]);
 expect(m.lookup).toHaveBeenCalledTimes(1);
 for(const client of m.clients)expect(client.options.tls).toEqual({servername:"imap.example.com",rejectUnauthorized:true});
 expect(m.clients[0].close).toHaveBeenCalled();await adapter.close();
});
it("bounds a hung connection and tries the healthy address without a manual retry",async()=>{
 vi.useFakeTimers();m.plans.push("hang","ok");const adapter=await createMailAdapter(account);const result=adapter.folders();
 const checked=expect(result).resolves.toEqual([{id:"INBOX",name:"Inbox",path:"Inbox",role:"inbox"}]);
 await vi.advanceTimersByTimeAsync(15000);await checked;expect(m.clients).toHaveLength(2);expect(m.clients[0].close).toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);await adapter.close();
});
it("replaces a closed client instead of reusing its dead session",async()=>{
 m.plans.push("ok","ok");const adapter=await createMailAdapter(account);await adapter.folders();m.clients[0].usable=false;m.clients[0].emit("close");
 await expect(adapter.folders()).resolves.toHaveLength(1);expect(m.clients).toHaveLength(2);await adapter.close();
});
it.each(["ERR_TLS_CERT_ALTNAME_INVALID","CERT_HAS_EXPIRED","UNABLE_TO_VERIFY_LEAF_SIGNATURE"])("fails closed on TLS validation error %s",async code=>{
 const error=Object.assign(new Error("private"),{code});m.plans.push(error,"ok");const adapter=await createMailAdapter(account);await expect(adapter.folders()).rejects.toBe(error);expect(m.clients).toHaveLength(1);
});
it("never retries rejected credentials",async()=>{
 m.plans.push(Object.assign(new Error("private"),{code:"ECONNRESET",authenticationFailed:true}),"ok");const adapter=await createMailAdapter(account);await expect(adapter.folders()).rejects.toMatchObject({status:401});expect(m.clients).toHaveLength(1);
});
it("caps endpoint attempts and closes every failed client",async()=>{
 m.lookup.mockResolvedValue([{address:"8.8.8.8",family:4},{address:"1.1.1.1",family:4},{address:"9.9.9.9",family:4}]);const error=Object.assign(new Error("private"),{code:"ECONNRESET"});m.plans.push(error,error,"ok");const adapter=await createMailAdapter(account);await expect(adapter.folders()).rejects.toBe(error);expect(m.clients).toHaveLength(2);for(const client of m.clients)expect(client.close).toHaveBeenCalled();
});
it("rejects a mixed public/private DNS answer before opening any socket",async()=>{
 m.lookup.mockResolvedValue([{address:"8.8.8.8",family:4},{address:"127.0.0.1",family:4}]);const adapter=await createMailAdapter(account);await expect(adapter.folders()).rejects.toThrow("public");expect(m.clients).toHaveLength(0);
});
it("does not retry programming errors as network failures",async()=>{
 const error=new TypeError("private");m.plans.push(error,"ok");const adapter=await createMailAdapter(account);await expect(adapter.folders()).rejects.toBe(error);expect(m.clients).toHaveLength(1);
});

it("handles a post-connect socket error and replaces the failed session",async()=>{
 m.plans.push("ok","ok");const adapter=await createMailAdapter(account);await adapter.folders();
 expect(()=>m.clients[0].emit("error",Object.assign(new Error("private"),{code:"ECONNRESET"}))).not.toThrow();
 expect(m.clients[0].close).toHaveBeenCalled();await expect(adapter.folders()).resolves.toHaveLength(1);expect(m.clients).toHaveLength(2);await adapter.close();
});
it("reconnects after explicit close instead of retaining a logged-out client",async()=>{
 m.plans.push("ok","ok");const adapter=await createMailAdapter(account);await adapter.folders();await adapter.close();await expect(adapter.folders()).resolves.toHaveLength(1);expect(m.clients).toHaveLength(2);await adapter.close();
});

it("bounds two stalled endpoints to thirty seconds and leaves no timer behind",async()=>{
 vi.useFakeTimers();m.plans.push("hang","hang");const adapter=await createMailAdapter(account);const result=adapter.folders();const checked=expect(result).rejects.toMatchObject({code:"CONNECT_TIMEOUT"});
 await vi.advanceTimersByTimeAsync(30000);await checked;expect(m.clients).toHaveLength(2);for(const c of m.clients)expect(c.close).toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it("does not replay a mail mutation after its command fails",async()=>{
 m.plans.push("ok");const adapter=await createMailAdapter(account);await adapter.folders();const error=Object.assign(new Error("private"),{code:"ECONNRESET"});m.clients[0].messageFlagsAdd.mockRejectedValue(error);
 await expect(adapter.action({id:"INBOX",name:"Inbox",path:"Inbox",role:"inbox"},"SU5CT1g:7:5","read")).rejects.toBe(error);expect(m.clients[0].messageFlagsAdd).toHaveBeenCalledTimes(1);expect(m.clients).toHaveLength(1);await adapter.close();
});

it("shares one connection attempt across simultaneous folder requests",async()=>{
 m.plans.push("ok");const adapter=await createMailAdapter(account);await Promise.all([adapter.folders(),adapter.folders()]);expect(m.clients).toHaveLength(1);expect(m.clients[0].connect).toHaveBeenCalledTimes(1);await adapter.close();
});

it.each(["authentication","certificate"])("a socket error must not hide a simultaneous %s failure",async kind=>{
 const emitted=Object.assign(new Error("private"),{code:"ECONNRESET"});const thrown=kind==="authentication"?Object.assign(new Error("private"),{authenticationFailed:true}):Object.assign(new Error("private"),{code:"ERR_TLS_CERT_ALTNAME_INVALID"});
 m.plans.push({emitted,thrown},"ok");const adapter=await createMailAdapter(account);
 if(kind==="authentication")await expect(adapter.folders()).rejects.toMatchObject({status:401});else await expect(adapter.folders()).rejects.toBe(thrown);
 expect(m.clients).toHaveLength(1);
});
