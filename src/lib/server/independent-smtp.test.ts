import { beforeEach, afterEach, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import PostalMime from "postal-mime";
import { createHash } from "node:crypto";
import { authorizedSmtpSender, configureSmtp, smtpSettings, submitIndependentMail } from "./independent-smtp";
import { decryptSecret, encryptSecret } from "./secret-crypto";

const mocks = vi.hoisted(() => ({
  from:vi.fn(), client:vi.fn(), verify:vi.fn(), sendMail:vi.fn(), close:vi.fn(), challengeMail:vi.fn(), limit:vi.fn()
}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({from:mocks.from})}));
vi.mock("./mail-adapters",()=>({smtpClient:mocks.client}));
vi.mock("./resend-inbound",()=>({createResendClient:()=>({emails:{send:mocks.challengeMail}})}));
vi.mock("./rate-limit",()=>({checkFixedWindowRateLimit:mocks.limit}));
type Row = Record<string,unknown>;
let profiles:Row[], identities:Row[];
const user = "owner", mailbox = "mailbox";
const message = {to:["customer@example.net"],cc:[],bcc:[],subject:"Re: Request",text:"Thanks",references:["<original@example.net>"],inReplyTo:"<original@example.net>",attachments:[]};
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY","12345678901234567890123456789012");
  vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP","true");
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL","true");
  profiles=[{user_id:user,id:"server",revision:"first",enabled:true,verified_at:"verified",hostname:"smtp.example.org",port:465,encrypted_credentials:encryptSecret(JSON.stringify({username:"test",password:"private-key"}))}];
  identities=[{user_id:user,id:"sender",account_id:mailbox,profile_id:"server",email:"support@example.org",display_name:"Support",enabled:true,ownership_verified_at:"verified",accepted_revision:"first"}];
  mocks.from.mockImplementation((table:string)=>{
    let rows = table === "email_smtp_profiles" ? profiles : identities;
    let updates:Row|undefined, columns="*";
    const execute=()=>{
      if (updates) rows.forEach(r=>Object.assign(r,updates));
      return rows.map(r=>columns === "*" ? {...r} : Object.fromEntries(columns.split(",").map(k=>[k,r[k]])));
    };
    const query={
      select(c:string){columns=c;return query;},
      update(v:Row){updates=v;return query;},
      insert(v:Row){const row={id:"created",...v};rows.push(row);rows=[row];return query;},
      eq(k:string,v:unknown){rows=rows.filter(r=>r[k]===v);return query;},
      gt(k:string,v:string){rows=rows.filter(r=>String(r[k])>v);return query;},
      order(){return Promise.resolve({data:execute()});},
      single(){const data=execute();return Promise.resolve(data.length===1 ? {data:data[0]} : {error:{}});},
      then(resolve:(v:unknown)=>void){resolve({data:execute()});}
    };
    return query;
  });
  mocks.limit.mockResolvedValue({allowed:true});
  mocks.client.mockResolvedValue({verify:mocks.verify,sendMail:mocks.sendMail,close:mocks.close});
  mocks.sendMail.mockResolvedValue({accepted:["customer@example.net"],messageId:"<accepted@example.org>"});
  mocks.challengeMail.mockResolvedValue({data:{id:"transaction"}});
});
afterEach(()=>vi.unstubAllEnvs());

it("rotates credentials and freezes old drafts until reviewed",async()=>{
  const before=profiles[0].revision;
  const update={action:"saveProfile",id:"server",hostname:"smtp.changed.example",port:587,name:"Support",username:"account"};
  await expect(configureSmtp(user,update)).rejects.toThrow("Enter credentials");
  expect(profiles[0].hostname).toBe("smtp.example.org");
  await configureSmtp(user,{...update,password:"new-private-key"});
  expect(profiles[0].revision).not.toBe(before);
  expect(profiles[0].verified_at).toBeNull();
  expect(profiles[0].encrypted_credentials).not.toContain("new-private-key");
  expect(JSON.parse(decryptSecret(String(profiles[0].encrypted_credentials))).password).toBe("new-private-key");
  await expect(authorizedSmtpSender(user,"sender",mailbox,"support@example.org","first")).rejects.toThrow();
});
it("preserves verified address and mailbox on edits and requires re-verification after a relay change",async()=>{
  await configureSmtp(user,{action:"editIdentity",id:"sender",email:"changed@example.org",accountId:"other",profileId:"different",displayName:"Support",signature:"Support team"});
  expect(identities[0]).toMatchObject({email:"support@example.org",account_id:mailbox,profile_id:"different",enabled:false,accepted_revision:null,signature:"Support team"});
});
it("clears stale connection success when verification fails",async()=>{
  mocks.verify.mockRejectedValue(new Error("private-key"));
  await expect(configureSmtp(user,{action:"verifyProfile",id:"server"})).rejects.toThrow("SMTP connection or authentication failed.");
  expect(profiles[0].verified_at).toBeNull();
});
it("keeps SMTP credentials out of settings responses",async()=>{
  expect(JSON.stringify(await smtpSettings(user))).not.toMatch(/password|private-key|encrypted_credentials|challenge_digest/);
});
it("sends with the selected profile credentials, branded headers and original thread",async()=>{
  const binding=await authorizedSmtpSender(user,"sender",mailbox,"support@example.org","first");
  expect(await submitIndependentMail(binding,message)).toEqual({accepted:true,id:"<accepted@example.org>"});
  expect(mocks.client).toHaveBeenCalledWith({smtpHost:"smtp.example.org",smtpPort:465,username:"test",password:"private-key"});
  expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({...message,from:{name:"Support",address:"support@example.org"},replyTo:undefined}));
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.challengeMail).not.toHaveBeenCalled();
});
it.each([["other owner","other",mailbox,"support@example.org","first"],["different mailbox",user,"other","support@example.org","first"],["different From",user,mailbox,"other@example.org","first"],["profile rotated",user,mailbox,"support@example.org","old"]])("blocks %s before transport",async(_,owner,account,email,revision)=>{
  await expect(authorizedSmtpSender(owner,"sender",account,email,revision)).rejects.toThrow();
  expect(mocks.client).not.toHaveBeenCalled();
});
it("sends from either verified domain through one shared profile and incoming mailbox",async()=>{
  identities.push({...identities[0],id:"second",display_name:"Second Support",email:"support@second.example"});
  for (const selected of identities) {
    const binding=await authorizedSmtpSender(user,String(selected.id),mailbox,String(selected.email),"first");
    await submitIndependentMail(binding,message);
  }
  expect(mocks.sendMail.mock.calls.map(([mail])=>mail.from)).toEqual([
    {name:"Support",address:"support@example.org"},{name:"Second Support",address:"support@second.example"}
  ]);
  expect(profiles).toHaveLength(1);
});
it("requires both verification steps and a currently enabled profile",async()=>{
  identities[0].ownership_verified_at=null;
  await expect(authorizedSmtpSender(user,"sender",mailbox,"support@example.org")).rejects.toThrow();
  identities[0].ownership_verified_at="verified";profiles[0].enabled=false;
  await expect(authorizedSmtpSender(user,"sender",mailbox,"support@example.org")).rejects.toThrow();
});
it("keeps connection success separate from sender approval",async()=>{
  identities[0].ownership_verified_at=null;identities[0].accepted_revision=null;
  await configureSmtp(user,{action:"verifyProfile",id:"server"});
  await expect(configureSmtp(user,{action:"verifySender",id:"sender"})).rejects.toThrow();
  expect(mocks.verify).toHaveBeenCalledOnce(); expect(mocks.sendMail).not.toHaveBeenCalled();
});
it("uses a trusted channel for ownership, consumes its owner-bound token once and separately checks relay acceptance",async()=>{
  identities[0].ownership_verified_at=null;identities[0].accepted_revision=null;identities[0].enabled=false;
  await configureSmtp(user,{action:"challenge",id:"sender"});
  const mail=mocks.challengeMail.mock.calls[0][0];
  const code=mail.text.match(/[a-f0-9]{40}/)[0];
  expect(mail.to).toBe("support@example.org");
  expect(identities[0].challenge_digest).toBe(createHash("sha256").update(code).digest("hex"));
  expect(mocks.client).not.toHaveBeenCalled();
  await expect(configureSmtp("other",{action:"confirm",id:"sender",code})).rejects.toThrow();
  await configureSmtp(user,{action:"confirm",id:"sender",code});
  await expect(configureSmtp(user,{action:"confirm",id:"sender",code})).rejects.toThrow();
  expect(identities[0].enabled).toBe(false);
  await configureSmtp(user,{action:"verifySender",id:"sender"});
  expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({to:"support@example.org",from:{name:"Support",address:"support@example.org"}}));
  expect(identities[0].accepted_revision).toBe("first");
});
it("rejects expired challenges and throttles issuance",async()=>{
  await configureSmtp(user,{action:"challenge",id:"sender"});
  const code=mocks.challengeMail.mock.calls[0][0].text.match(/[a-f0-9]{40}/)[0];
  identities[0].challenge_expires_at="2000-01-01";
  await expect(configureSmtp(user,{action:"confirm",id:"sender",code})).rejects.toThrow(/expired/);
  mocks.limit.mockResolvedValue({allowed:false});
  await expect(configureSmtp(user,{action:"challenge",id:"sender"})).rejects.toThrow(/attempts/);
  expect(mocks.challengeMail).toHaveBeenCalledOnce();
});
it("produces a branded RFC message with threaded headers and an inline attachment",async()=>{
  let wire:Buffer|undefined;
  const memoryTransport = nodemailer.createTransport({streamTransport:true,buffer:true});
  mocks.sendMail.mockImplementation(async options => {
    const result = await memoryTransport.sendMail(options);
    if (!Buffer.isBuffer(result.message)) throw new Error("Expected a buffered MIME message.");
    wire = result.message;
    expect(result.envelope.from).toBe("support@example.org");
    expect(result.envelope.to).toContain("audit@example.net");
    return {accepted:result.envelope.to,messageId:result.messageId};
  });
  identities[0].reply_to="help@example.org";
  const binding=await authorizedSmtpSender(user,"sender",mailbox,"support@example.org");
  const receipt=await submitIndependentMail(binding,{...message,cc:["team@example.net"],bcc:["audit@example.net"],html:'<img src="cid:logo">',attachments:[{filename:"logo.png",content:Buffer.from("fixture"),contentType:"image/png",contentId:"logo"}]});
  const parsed=await PostalMime.parse(new Uint8Array(wire!));
  expect(parsed.messageId).toBe(receipt.id);
  expect(parsed.from).toMatchObject({name:"Support",address:"support@example.org"});
  expect(parsed.replyTo?.[0].address).toBe("help@example.org");
  expect(parsed.inReplyTo).toBe(message.inReplyTo);
  expect(parsed.references).toContain(message.references[0]);
  expect(parsed.cc).toBeDefined();
  expect(parsed.attachments[0].contentId).toContain("logo");
});
it("marks partial recipient acceptance uncertain without another submission",async()=>{
  mocks.sendMail.mockResolvedValue({accepted:["one@example.net"],rejected:["two@example.net"],messageId:"id"});
  const b=await authorizedSmtpSender(user,"sender",mailbox,"support@example.org");
  await expect(submitIndependentMail(b,message)).rejects.toThrow(/could not be confirmed/);
  expect(mocks.sendMail).toHaveBeenCalledOnce();
});
it("redacts raw provider responses on authentication failure",async()=>{
  mocks.sendMail.mockRejectedValue(Object.assign(new Error("private-key"),{code:"EAUTH"}));
  const b=await authorizedSmtpSender(user,"sender",mailbox,"support@example.org");
  await expect(submitIndependentMail(b,message)).rejects.toThrow("SMTP authentication failed.");
  expect(mocks.sendMail).toHaveBeenCalledOnce();
});
it("rejects injected headers during configuration",async()=>{
  await expect(configureSmtp(user,{action:"createIdentity",email:"support@example.org\r\nBcc: victim@example.org",displayName:"Support",profileId:"server"})).rejects.toThrow();
});
