import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock=vi.hoisted(()=>({from:vi.fn(),connector:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({from:mock.from})}));
vi.mock("./email-connectors",()=>({getFirstConfiguredConnector:mock.connector,getConnector:mock.connector}));
import {createStandaloneEmailDraft,getStandaloneEmailDraft} from "./email-drafts";
const id="11111111-1111-5111-8111-111111111111";
let stored:any;let inserts:any[];let reads:any[];
const wrappedKeys = new Map<unknown, string>();
function query(table:string){const filters:Record<string,unknown>={};let insertion:any;const q:any={};
 for(const name of ["select","in","order"])q[name]=vi.fn(()=>q);
 q.eq=vi.fn((name,value)=>{filters[name]=value;return q;});
 if (table === "user_data_keys") {
  const readKey = async () => {
   const wrapped = wrappedKeys.get(filters.user_id);
   return { data: wrapped ? { wrapped_dek: wrapped } : null, error: null };
  };
  q.single = q.maybeSingle = readKey;
  q.upsert = async (row: { user_id: string; wrapped_dek: string }) => {
   if (!wrappedKeys.has(row.user_id)) wrappedKeys.set(row.user_id, row.wrapped_dek);
   return { error: null };
  };
  return q;
 }

 q.insert=vi.fn(value=>{insertion=value;inserts.push(value);return q;});
 q.single=async()=>{if(stored)return {data:null,error:{code:"23505",message:"duplicate"}};stored={...insertion,created_at:"2026-10-24T00:00:00Z",email_messages:null};return {data:stored,error:null};};
 q.maybeSingle=async()=>{reads.push({...filters});return {data:stored&&stored.user_id===filters.user_id&&stored.id===filters.id&&stored.draft_kind===filters.draft_kind?stored:null,error:null};};
 q.then=(resolve:any,reject:any)=>Promise.resolve({data:[],error:null}).then(resolve,reject);return q;
}
beforeEach(() => {
 stored = undefined;
 inserts = [];
 reads = [];
 wrappedKeys.clear();
 mock.from.mockImplementation(query);
 mock.connector.mockResolvedValue({ provider: "gmail", from_email: "owner@example.com" });
 vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
 vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
});
afterEach(()=>vi.unstubAllEnvs());
const input={userId:"owner",clientDraftId:id,toEmails:["prof@example.com"],ccEmails:[],bccEmails:[],subject:"Meeting",body:"先生\n\n本文\n\n署名",composeSignature:{closingPhrase:"",signatureName:""}};
describe("chat-created standalone drafts",()=>{
 it("does not insert a draft when encryption is unavailable", async () => {
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", undefined);
  await expect(createStandaloneEmailDraft(input)).rejects.toThrow("Encryption key is required for user content.");
  expect(inserts).toHaveLength(0);
 });
 it("reuses the unique draft ID on a repeated accepted create without sending",async()=>{
  const first=await createStandaloneEmailDraft(input);const replay=await createStandaloneEmailDraft(input);
  expect(first.id).toBe(id);
  expect(replay.id).toBe(id);
  expect(stored.state).toBe("draft");
  expect(first.suggestedReply).toBe(input.body);
  expect(replay.suggestedReply).toBe(input.body);
  expect(stored.suggested_reply).toMatch(/^om_enc:v1:/);
  expect(stored.suggested_reply).not.toContain(input.body);
  expect(stored.compose_signature).toEqual(input.composeSignature);
  expect(inserts).toHaveLength(2);expect(reads[0]).toMatchObject({user_id:"owner",id,draft_kind:"new"});expect(mock.from.mock.calls.every(([table])=>["email_drafts","email_draft_attachments","user_data_keys"].includes(table))).toBe(true);
 });
 it("rejects changed-content retries rather than overwriting an existing draft",async()=>{
  await createStandaloneEmailDraft(input);
  const savedCiphertext = stored.suggested_reply;
  await expect(createStandaloneEmailDraft({...input,body:"Different"})).rejects.toThrow("already exists or has changed");
  expect(stored.suggested_reply).toBe(savedCiphertext);
 });
 it("does not reopen another owner's draft or leak its body on ID collision",async()=>{
  await createStandaloneEmailDraft(input);expect(await getStandaloneEmailDraft("other",id)).toBeNull();await expect(createStandaloneEmailDraft({...input,userId:"other"})).rejects.toThrow("already exists or has changed");expect(stored.user_id).toBe("owner");
 });
 it("never reuses sent/rejected drafts as a new sendable draft",async()=>{
  await createStandaloneEmailDraft(input);stored.state="sent";await expect(createStandaloneEmailDraft(input)).rejects.toThrow("already exists or has changed");expect(stored.state).toBe("sent");
 });
});