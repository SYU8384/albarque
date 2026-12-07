import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { PendingEmailDraft } from "@/lib/types";
const mocks=vi.hoisted(()=>({get:vi.fn(),save:vi.fn(),cache:vi.fn(),accounts:{loaded:true,error:false,enabled:true,primaryAccountId:"account",accounts:[{id:"account",email:"owner@example.com",status:"connected",enabled:true}]}}));
vi.mock("@/components/email/use-mail-accounts",()=>({useMailAccounts:()=>mocks.accounts}));
vi.mock("@/lib/api/email-drafts",()=>({getStandaloneDraft:mocks.get,upsertComposeDraft:mocks.save}));
vi.mock("@/lib/mailbox-cache",()=>({cacheMailboxDraft:mocks.cache}));
vi.mock("@/lib/chat-email-editor",async original=>({...await original<typeof import("@/lib/chat-email-editor")>(),chatEmailDraftId:async(owner:string)=>owner==="owner"?"11111111-1111-5111-8111-111111111111":"22222222-2222-5222-8222-222222222222"}));
import {ChatEmailMessage} from "./ChatEmailMessage";
const id="11111111-1111-5111-8111-111111111111";
const body="```email\nSubject: Meeting\nTo: professor@example.com\n\n先生\n\n元の本文\n\n署名\n大学院\n```\n";
const base: PendingEmailDraft = {fromEmail:"owner@example.com",summary:"New email",actionItems:[],receivedAt:"now",id,accountId:"account",draftKind:"new",state:"draft",provider:"gmail",toEmail:"professor@example.com",toEmails:["professor@example.com"],ccEmails:[],bccEmails:[],subject:"Meeting",suggestedReply:"先生\n\n元の本文\n\n署名\n大学院",composeSignature:{closingPhrase:"",signatureName:""},updatedAt:"v1",attachments:[]};
function mount(owner="owner"){return renderWithIntl(<ChatEmailMessage ownerId={owner} sourceKey="message" body={body}/>);}
async function edit(){fireEvent.click(screen.getByRole("button",{name:"Edit"}));await waitFor(()=>expect(mocks.get).toHaveBeenCalled());await waitFor(()=>expect(screen.getByRole("textbox",{name:"Email body"})).toBeEnabled());}
beforeEach(()=>{
 sessionStorage.clear();vi.clearAllMocks();mocks.accounts.primaryAccountId="account";mocks.accounts.error=false;
 mocks.get.mockResolvedValue(null);mocks.save.mockImplementation(async(existing,payload)=>({draft:{...base,subject:payload.subject,suggestedReply:payload.body??payload.suggestedReply,toEmails:payload.toEmails,ccEmails:payload.ccEmails,bccEmails:payload.bccEmails,updatedAt:existing?"v2":"v1"}}));
});
describe("editing chat emails and saving to Inbox",()=>{
 it("saves exact edited fields and signature, then updates the same versioned draft",async()=>{
  mount();await edit();fireEvent.change(screen.getByRole("textbox",{name:"Subject"}),{target:{value:"Edited meeting"}});
  fireEvent.change(screen.getByRole("textbox",{name:"Email body"}),{target:{value:"Edited\n\n署名\n大学院"}});
  fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));
  await screen.findByRole("link",{name:"Review in Inbox"});
  expect(mocks.save).toHaveBeenNthCalledWith(1,undefined,expect.objectContaining({clientDraftId:id,expectedOwnerId:"owner",accountId:"account",subject:"Edited meeting",body:"Edited\n\n署名\n大学院",composeSignature:{closingPhrase:"",signatureName:""}}));
  fireEvent.change(screen.getByRole("textbox",{name:"Email body"}),{target:{value:"Second edit\n\n署名"}});
  fireEvent.click(screen.getByRole("button",{name:"Save changes"}));
  await waitFor(()=>expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save).toHaveBeenNthCalledWith(2,id,expect.objectContaining({suggestedReply:"Second edit\n\n署名",expectedUpdatedAt:"v1"}));
  expect(screen.queryByRole("button",{name:/^Send/})).not.toBeInTheDocument();
 });
 it("retains edits on failure and reuses the same request ID",async()=>{
  mocks.save.mockRejectedValueOnce(new Error("Network unavailable"));mount();await edit();
  fireEvent.change(screen.getByRole("textbox",{name:"Email body"}),{target:{value:"Keep my changes"}});
  fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByRole("alert");expect(screen.getByRole("textbox",{name:"Email body"})).toHaveValue("Keep my changes");
  fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByRole("link",{name:"Review in Inbox"});
  expect(mocks.save.mock.calls.map(call=>call[1].clientDraftId)).toEqual([id,id]);
 });
 it("reopens a saved card after remount rather than creating a duplicate",async()=>{
  const view=mount();await edit();fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByRole("link",{name:"Review in Inbox"});view.unmount();
  mocks.get.mockResolvedValue(base);mount();await edit();expect(screen.getByRole("button",{name:"Saved to Inbox drafts"})).toBeDisabled();expect(mocks.save).toHaveBeenCalledTimes(1);
 });
 it("preserves local edits when Inbox has a newer version until explicit reload",async()=>{
  const view=mount();await edit();fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByRole("link",{name:"Review in Inbox"});
  fireEvent.change(screen.getByRole("textbox",{name:"Email body"}),{target:{value:"Unsaved local edit"}});view.unmount();
  mocks.get.mockResolvedValue({...base,updatedAt:"v2",suggestedReply:"Changed in Inbox"});mount();await edit();await screen.findByRole("alert");expect(screen.getByRole("textbox",{name:"Email body"})).toHaveValue("Unsaved local edit");expect(screen.getByRole("button",{name:"Save changes"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Reload saved draft (replaces these edits)"}));await waitFor(()=>expect(screen.getByRole("textbox",{name:"Email body"})).toHaveValue("Changed in Inbox"));
 });
 it("requires an available sender and rejects invalid recipients without dropping them",async()=>{
  mocks.accounts.primaryAccountId="";mount();await edit();fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByText("Choose a sending account before saving.");expect(mocks.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox",{name:"From account"}),{target:{value:"account"}});fireEvent.change(screen.getByRole("textbox",{name:"To"}),{target:{value:"not-an-address"}});fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await screen.findByRole("alert");expect(mocks.save).not.toHaveBeenCalled();expect(screen.getByRole("textbox",{name:"To"})).toHaveValue("not-an-address");
 });
 it("does not publish a late save result into the next owner's mailbox cache",async()=>{
  let finish!:(value:unknown)=>void;mocks.save.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));const view=mount();await edit();fireEvent.click(screen.getByRole("button",{name:"Save to Inbox drafts"}));await waitFor(()=>expect(mocks.save).toHaveBeenCalled());view.unmount();mount("other");await act(async()=>finish({draft:base}));expect(mocks.cache).not.toHaveBeenCalled();
 });
 it("keeps a sent draft read-only for sending purposes",async()=>{
  mocks.get.mockResolvedValue({...base,state:"sent"});mount();await edit();await screen.findByRole("alert");expect(screen.getByRole("button",{name:"Saved to Inbox drafts"})).toBeDisabled();expect(mocks.save).not.toHaveBeenCalled();
 });
});