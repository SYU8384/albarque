import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StandaloneMailboxPanel } from "./mailbox-panel";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import { clearMailboxCacheForUser } from "@/lib/mailbox-cache";
import { EmailSendSafetyContext, type EmailSendSafety } from "@/components/email/email-send-safety-context";
import { RecipientInput } from "./recipient-input";
const mocks = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn(), context: vi.fn(), save: vi.fn(), signature: vi.fn(), list: vi.fn(), accounts: [{id:"work",provider:"gmail",email:"work@example.com",status:"connected",draftingOverrides:{closingPhrase:"Best,",signatureName:"Work EN",languageOverrides:{ja:{closingPhrase:"よろしくお願いいたします。",signatureName:"林"}}}}] }));
vi.mock("next-intl", async () => {
  const en = (await import("../../../../messages/en.json")).default as unknown as Record<string, Record<string, string>>;
  return {useLocale:()=>"en",useTranslations:(namespace: string)=>(key: string, values: Record<string, string> = {})=>(en[namespace]?.[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string)=>values[name] ?? "")};
});
const sendSafety = (overrides: Partial<EmailSendSafety> = {}): EmailSendSafety => ({enabled:true,sends:[],isSending:()=>false,cancel:async()=>false,...overrides});
vi.mock("@/components/email/use-mail-accounts", () => ({useMailAccounts:()=>({enabled:true,accounts:mocks.accounts,refresh:vi.fn()})}));
vi.mock("../ManagerWorkspaceProvider", () => ({useManagerWorkspace:()=>({userId:"compose-test",workspace:{emailDraftingPreferences:{closingPhrase:"Best,",signatureName:"Personal"}},patchWorkspaceSettings:vi.fn()})}));
vi.mock("../ApprovalInbox", () => ({ApprovalInbox:()=>null}));
vi.mock("@/lib/api/email-drafts", () => ({sendEmailDraft:mocks.send,getStandaloneDraft:mocks.get,getComposeContext:mocks.context,upsertComposeDraft:mocks.save,saveAccountSignature:mocks.signature,listMailboxDrafts:mocks.list}));
beforeEach(()=>{clearMailboxCacheForUser("compose-test");clearClientResourceCacheForUser("compose-test");vi.clearAllMocks();mocks.context.mockImplementation(async ({accountId}: {accountId?: string})=>({signature:{closingPhrase:"Best,",signatureName:accountId === "work" ? "Work EN" : "Personal"},recipients:[]}));mocks.save.mockResolvedValue({draft:{id:"saved",state:"draft",attachments:[],toEmail:"alice@example.com",toEmails:["alice@example.com"],subject:"",suggestedReply:"ありがとうございます。",composeSignature:{closingPhrase:"よろしくお願いいたします。",signatureName:"林"}}});});
beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ groups: mocks.accounts.map(account => ({ accountId: account.id, accountEmail: account.email, senders: [{ email: account.email, verified: true, isPrimary: true }] })) }))));
afterEach(() => vi.unstubAllGlobals());
const fromPicker = () => screen.getByRole("button", { name: /^From / });
async function chooseSender(id: string) {
  fireEvent.click(fromPicker());
  const email = mocks.accounts.find(account => account.id === id)!.email;
  const choice = within(screen.getByRole("dialog", { name: "Choose a sender" })).getByRole("button", { name: new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
  fireEvent.click(choice);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose a sender" })).not.toBeInTheDocument());
}
function compose(){render(<StandaloneMailboxPanel initialMode="compose" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);}
beforeEach(() => sessionStorage.clear());
it("opens Compose with a relationship recipient without sending or replacing the message",()=>{
 render(<StandaloneMailboxPanel initialMode="compose" initialRecipient={{email:"prescott@hollin.jp",displayName:"Clara Prescott"}} onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 expect(screen.getByText("Clara Prescott")).toBeInTheDocument();
 expect(screen.getByTitle("Clara Prescott <prescott@hollin.jp>")).toBeInTheDocument();
 expect(screen.getByLabelText("Message")).toHaveValue("");
 expect(mocks.send).not.toHaveBeenCalled();
});
it.each(["delivery_unknown", "sending"])("blocks another send after a lost response when persisted state is %s", async (state) => {
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  mocks.get.mockResolvedValue({ id: "saved", state, attachments: [] });
  compose();
  await waitFor(() => expect(mocks.context).toHaveBeenCalled());
  await chooseSender("work");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Reviewed message" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("saved"));
  await waitFor(() => expect(screen.getByRole("button", { name: /^Send$/ })).toBeDisabled());
  expect(mocks.send).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Refresh send status" })).toBeEnabled();
});
it("keeps an unconfirmed outcome blocked when status lookup fails, and unlocks only after a confirmed failure", async () => {
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  mocks.get.mockRejectedValue(new Error("Offline"));
  compose();
  await waitFor(() => expect(mocks.context).toHaveBeenCalled());
  await chooseSender("work");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Keep my reviewed text" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await screen.findByText("Send result pending confirmation");
  expect(screen.getByLabelText("Message")).toHaveValue("Keep my reviewed text");
  expect(screen.getByRole("button", { name: /^Send$/ })).toBeDisabled();
  mocks.get.mockResolvedValue({ id: "saved", state: "failed", attachments: [] });
  fireEvent.click(screen.getByRole("button", { name: "Refresh send status" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^Send$/ })).toBeEnabled());
  expect(screen.getByLabelText("Message")).toHaveValue("Keep my reviewed text");
  expect(mocks.send).toHaveBeenCalledOnce();
});
it("hides recipient choices on empty focus and arrow keys, filters stale results, and hides after clearing",()=>{
 const search=vi.fn(); const change=vi.fn();
 render(<RecipientInput label="To" recipients={[]} onChange={change} onSearch={search} suggestions={[{email:"alice@example.com",displayName:"Alice"},{email:"bob@example.com",displayName:"Bob"}]}/>);
 const input=screen.getByRole("combobox");fireEvent.focus(input);
 expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
 fireEvent.keyDown(input,{key:"ArrowDown"});fireEvent.keyDown(input,{key:"Enter"});expect(change).not.toHaveBeenCalled();
 fireEvent.change(input,{target:{value:"ali"}});expect(screen.getAllByRole("option")).toHaveLength(1);
 fireEvent.change(input,{target:{value:" "}});expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});
it("switches the selected account signature with Japanese text including a kanji-only salutation and saves the visible signature",async()=>{
 compose();await waitFor(()=>expect(mocks.context).toHaveBeenCalled());
 await chooseSender("work");
 await waitFor(()=>expect(screen.getByLabelText("Signature name")).toHaveValue("Work EN"));
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"栗田　先生"}});
 await waitFor(()=>expect(screen.getByLabelText("Signature name")).toHaveValue("林"));
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Thank you."}});
 await waitFor(()=>expect(screen.getByLabelText("Signature name")).toHaveValue("Work EN"));
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"ありがとうございます。"}});
 fireEvent.change(screen.getByLabelText("To"),{target:{value:"alice@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith(undefined,expect.objectContaining({accountId:"work",toEmails:["alice@example.com"],composeSignature:{closingPhrase:"よろしくお願いいたします。",signatureName:"林"}})));
});
it("preserves an explicitly edited signature when language changes",async()=>{
 compose();await waitFor(()=>expect(mocks.context).toHaveBeenCalled());
 fireEvent.change(screen.getByLabelText("Signature name"),{target:{value:"My custom name"}});
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"ありがとうございます。"}});
 expect(screen.getByLabelText("Signature name")).toHaveValue("My custom name");
});

it("saves a manual Japanese default into the account language profile",async()=>{
 compose();await chooseSender("work");
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"ありがとうございます。"}});
 await waitFor(()=>expect(screen.getByLabelText("Signature name")).toHaveValue("林"));
 fireEvent.change(screen.getByLabelText("Signature name"),{target:{value:"林 奇默"}});
 fireEvent.click(screen.getByText("Signature", { selector: "summary" }));
 fireEvent.click(screen.getByRole("button",{name:"Save as default"}));
 await waitFor(()=>expect(mocks.signature).toHaveBeenCalledWith("work",expect.objectContaining({signatureName:"林 奇默"}),expect.objectContaining({language:"ja"})));
});

it("keeps a saved draft signature frozen when the body language changes",async()=>{
 mocks.list.mockResolvedValue([{id:"saved",subject:"Saved subject",toEmail:"alice@example.com",toEmails:["alice@example.com"],suggestedReply:"Hello",composeSignature:{closingPhrase:"Reviewed closing",signatureName:"Reviewed name"},attachments:[],state:"draft"}]);
 render(<StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 fireEvent.click(await screen.findByText("Saved subject"));
 await waitFor(()=>expect(screen.getByLabelText("Signature name")).toHaveValue("Reviewed name"));
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"ありがとうございます。"}});
 expect(screen.getByLabelText("Signature name")).toHaveValue("Reviewed name");
});

it("shows a scheduled draft's send time with a Cancel button that cancels the queued send",async()=>{
 const sendAt="2030-01-02T09:30:00.000Z";
 const scheduled={id:"queue-1",draftId:"later",subject:"Later",sendAt,undoUntil:"2030-01-01T00:00:10.000Z",state:"pending" as const,completedAt:null};
 const cancel=vi.fn(async()=>true);
 mocks.list.mockResolvedValue([
  {id:"later",subject:"Later",toEmail:"alice@example.com",suggestedReply:"Hi",attachments:[],state:"draft"},
  {id:"plain",subject:"Plain",toEmail:"bob@example.com",suggestedReply:"Hi",attachments:[],state:"draft"},
 ]);
 render(<EmailSendSafetyContext.Provider value={sendSafety({sends:[scheduled],cancel})}><StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/></EmailSendSafetyContext.Provider>);
 const row=(await screen.findByText("Later")).closest("[data-mailbox-row]") as HTMLElement;
 expect(within(row).getByText(`Scheduled · ${new Date(sendAt).toLocaleString("en")}`)).toBeInTheDocument();
 fireEvent.click(within(row).getByRole("button",{name:"Cancel scheduled send: Later"}));
 expect(cancel).toHaveBeenCalledWith(scheduled);
 const plain=screen.getByText("Plain").closest("[data-mailbox-row]") as HTMLElement;
 expect(within(plain).queryByRole("button",{name:/Cancel scheduled send/})).not.toBeInTheDocument();
});

it("marks a draft that is sending now and hides its delete button",async()=>{
 mocks.list.mockResolvedValue([{id:"now",subject:"Now",toEmail:"alice@example.com",suggestedReply:"Hi",attachments:[],state:"draft"}]);
 render(<EmailSendSafetyContext.Provider value={sendSafety({isSending:id=>id==="now"})}><StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/></EmailSendSafetyContext.Provider>);
 const row=(await screen.findByText("Now")).closest("[data-mailbox-row]") as HTMLElement;
 expect(within(row).getByText("Sending…")).toBeInTheDocument();
 expect(within(row).queryByRole("button",{name:/Delete draft/})).not.toBeInTheDocument();
});

it("lets an unassigned saved draft select and persist its matching sending account",async()=>{
 mocks.list.mockResolvedValue([{id:"legacy",provider:"gmail",fromEmail:"alice@example.com",senderEmail:"work@example.com",subject:"Legacy reply",toEmail:"alice@example.com",suggestedReply:"Hello",attachments:[],state:"draft"}]);
 render(<StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 fireEvent.click(await screen.findByText("Legacy reply"));
 const select=fromPicker();
 expect(select).toBeEnabled();
 await chooseSender("work");
 fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith("legacy",expect.objectContaining({accountId:"work"})));
});

it("keeps an assigned draft locked to its sending account",async()=>{
 mocks.list.mockResolvedValue([{id:"assigned",accountId:"work",provider:"gmail",fromEmail:"work@example.com",subject:"Assigned reply",toEmail:"alice@example.com",suggestedReply:"Hello",attachments:[],state:"draft"}]);
 render(<StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 fireEvent.click(await screen.findByText("Assigned reply"));
 await waitFor(()=>expect(fromPicker()).toHaveTextContent("work@example.com"));
 expect(fromPicker()).toBeDisabled();
});

it("disables accounts that do not match an unassigned draft's sender",async()=>{
 mocks.list.mockResolvedValue([{id:"legacy",provider:"gmail",fromEmail:"other@example.com",subject:"Other sender",toEmail:"alice@example.com",suggestedReply:"Hello",attachments:[],state:"draft"}]);
 render(<StandaloneMailboxPanel initialMode="drafts" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 fireEvent.click(await screen.findByText("Other sender"));
 fireEvent.click(fromPicker());
 expect(screen.getByRole("button",{name:/work@example.com Account address/})).toBeDisabled();
});

it.each([{selectedAccountIds:[]},{selectedAccountIds:["other","third"]},{selectedAccountIds:["work"]}])("initializes a new draft sender from its opening scope: %j",async ({selectedAccountIds})=>{
 render(<StandaloneMailboxPanel initialMode="compose" selectedAccountIds={selectedAccountIds} primaryAccountId="work" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 await waitFor(()=>expect(fromPicker()).toHaveTextContent("work@example.com"));
});
it("keeps the open draft's sender when the parent view or primary preference changes",async()=>{
 const callbacks={onClose:vi.fn(),onDraftSaved:vi.fn()};
 const view=render(<StandaloneMailboxPanel initialMode="compose" selectedAccountIds={["work"]} primaryAccountId={null} {...callbacks}/>);
 await waitFor(()=>expect(fromPicker()).toHaveTextContent("work@example.com"));
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Do not lose my draft"}});
 view.rerender(<StandaloneMailboxPanel initialMode="compose" selectedAccountIds={["other"]} primaryAccountId="other" {...callbacks}/>);
 expect(fromPicker()).toHaveTextContent("work@example.com");
 expect(screen.getByLabelText("Message")).toHaveValue("Do not lose my draft");
});
it("does not fall back to primary when the selected mailbox is unavailable",async()=>{
 render(<StandaloneMailboxPanel initialMode="compose" selectedAccountIds={["missing"]} primaryAccountId="work" onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 await waitFor(()=>expect(screen.getByText(/The default sender is disconnected/)).toBeInTheDocument());
 expect(fromPicker()).toHaveTextContent("Choose a sender");
 fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Keep this text"}});
 fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
 expect(mocks.save).not.toHaveBeenCalled();
 expect(screen.getByLabelText("Message")).toHaveValue("Keep this text");
});

it.each(["sent", "delivered"])("opens Sent after a lost response when the saved outcome is %s", async (state) => {
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  mocks.get.mockResolvedValue({ id: "saved", state, subject: "Confirmed message", suggestedReply: "Final body", attachments: [] });
  compose();
  await waitFor(() => expect(mocks.context).toHaveBeenCalled());
  await chooseSender("work");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Reviewed message" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  expect(await screen.findByRole("button", { name: "View sent conversation" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: /^Send$/ })).not.toBeInTheDocument();
  expect(screen.queryByText("Connection lost")).not.toBeInTheDocument();
  expect(mocks.send).toHaveBeenCalledOnce();
});

it.each(["manual", "focus", "poll"])("moves a pending send to Sent after %s status refresh", async (trigger) => {
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  mocks.get.mockResolvedValue({ id: "saved", state: "delivery_unknown", attachments: [] });
  compose();
  await waitFor(() => expect(mocks.context).toHaveBeenCalled());
  await chooseSender("work");
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Reviewed message" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await screen.findByText("Send result pending confirmation");
  mocks.get.mockResolvedValue({ id: "saved", state: "sent", subject: "Confirmed message", suggestedReply: "Final body", attachments: [] });
  if (trigger === "manual") fireEvent.click(screen.getByRole("button", { name: "Refresh send status" }));
  else if (trigger === "focus") fireEvent(window, new Event("focus"));
  expect(await screen.findByRole("button", { name: "View sent conversation" }, { timeout: 6500 })).toBeEnabled();
  expect(mocks.send).toHaveBeenCalledOnce();
}, 10000);

it("uses prefetched recipient matches without waiting for remote search", async () => {
  mocks.context.mockImplementation(async ({ recipientLookup }) => {
    if (recipientLookup === "search") return new Promise(() => {});
    return { recipients: [{ email: "takumi@example.com", displayName: "Takumi Ito" }] };
  });
  compose();
  await waitFor(() => expect(mocks.context).toHaveBeenCalledWith(expect.objectContaining({ recipientLookup: "prefetch" })));
  const to = screen.getByRole("combobox", { name: "To" });
  await waitFor(() => {
    fireEvent.change(to, { target: { value: "ta" } });
    expect(screen.getByRole("option", { name: /Takumi Ito/ })).toBeInTheDocument();
  });
  fireEvent.click(screen.getByRole("option", { name: /Takumi Ito/ }));
  expect(screen.getByRole("button", { name: "Remove Takumi Ito" })).toBeInTheDocument();
});

it("sends a pasted recipient list with exact contact names and keeps invalid entries editable", async () => {
  mocks.context.mockImplementation(async () => ({
    recipients: [
      { email: "takumi@example.com", displayName: "Takumi Ito" },
      { email: "takumi-other@example.com", displayName: "Different contact" },
    ],
  }));
  mocks.send.mockResolvedValue({ sent: true });
  compose();
  await chooseSender("work");
  const to = screen.getByRole<HTMLInputElement>("combobox", { name: "To" });
  fireEvent.change(to, { target: { value: "takumi@example.com" } });
  await screen.findByRole("option", { name: /Takumi Ito/ });

  const paste = (value: string) => fireEvent.paste(to, {
    clipboardData: { getData: () => value },
  });
  to.setSelectionRange(0, to.value.length);
  paste("takumi@example.com invalid");
  expect(to).toHaveValue("takumi@example.com invalid");
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid To email address");
  expect(screen.queryByRole("button", { name: "Remove Takumi Ito" })).not.toBeInTheDocument();

  to.setSelectionRange(0, to.value.length);
  paste("TAKUMI@example.com; teammate@example.com takumi@example.com");
  expect(screen.getByTitle("Takumi Ito <takumi@example.com>")).toHaveTextContent("Takumi Ito");
  expect(screen.getByRole("button", { name: "Remove teammate@example.com" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Remove Takumi Ito" })).toHaveLength(1);

  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Review requested" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({ toEmails: ["takumi@example.com", "teammate@example.com"] }),
  ));
  await waitFor(() => expect(mocks.send).toHaveBeenCalled());
});

it("reviews and applies a Compose revision without saving or sending", async () => {
  vi.mocked(fetch).mockImplementation(async input => String(input) === "/api/email/revise"
    ? Response.json({ revision: "Please review the notes." }) : Response.json({ groups: [] }));
  compose();
  const revise = screen.getByRole("button", { name: "Revise with AI" });
  expect(revise).toBeDisabled();
  const body = screen.getByLabelText("Message");
  fireEvent.change(body, { target: { value: "Review the notes." } });
  fireEvent.click(revise);
  const preview = await screen.findByRole("region", { name: "Suggested revision" });
  expect(body).toHaveValue("Review the notes.");
  fireEvent.click(within(preview).getByRole("button", { name: "Use revision" }));
  expect(body).toHaveValue("Please review the notes.");
  expect(mocks.send).not.toHaveBeenCalled();
});

it("saves recipient-visible high priority with the compose draft",async()=>{
 render(<StandaloneMailboxPanel initialMode="compose" initialRecipient={{email:"alice@example.com",displayName:"Alice"}} onClose={vi.fn()} onDraftSaved={vi.fn()}/>);
 await chooseSender("work");fireEvent.change(screen.getByRole("textbox",{name:"Message"}),{target:{value:"Review requested"}});
 fireEvent.click(screen.getByRole("checkbox",{name:"High priority"}));
 fireEvent.click(screen.getByRole("button",{name:"Save draft"}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith(undefined,expect.objectContaining({highPriority:true})));
 expect(mocks.send).not.toHaveBeenCalled();
});

it("schedules a saved high-priority draft using the reviewed version",async()=>{
 mocks.save.mockImplementation(async (_id,body)=>({draft:{id:"scheduled",state:"draft",attachments:[],toEmail:"alice@example.com",toEmails:["alice@example.com"],subject:"Review",suggestedReply:body.body??body.suggestedReply,highPriority:body.highPriority,composeSignature:body.composeSignature,updatedAt:"reviewed"}}));
 mocks.send.mockResolvedValue({queuedSend:{id:"queue",state:"pending"}});
 render(<EmailSendSafetyContext.Provider value={sendSafety()}><StandaloneMailboxPanel initialMode="compose" initialRecipient={{email:"alice@example.com",displayName:"Alice"}} onClose={vi.fn()} onDraftSaved={vi.fn()}/></EmailSendSafetyContext.Provider>);
 await chooseSender("work");
 fireEvent.change(screen.getByRole("textbox",{name:"Message"}),{target:{value:"Review requested"}});
 fireEvent.click(screen.getByRole("checkbox",{name:"High priority"}));
 const when=new Date(Date.now()+86400000).toISOString().slice(0,16);
 expect(screen.queryByLabelText("Scheduled send time")).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("button",{name:"Schedule send options"}));
 expect(screen.getByLabelText("Scheduled send time")).toHaveFocus();
 fireEvent.change(screen.getByLabelText("Scheduled send time"),{target:{value:when}});
 fireEvent.click(screen.getByRole("button",{name:"Schedule send"}));
 await waitFor(()=>expect(mocks.send).toHaveBeenCalledWith("scheduled",undefined,expect.objectContaining({scheduledAt:new Date(when).toISOString(),expectedUpdatedAt:"reviewed"})));
 expect(mocks.save).toHaveBeenCalledWith(undefined,expect.objectContaining({highPriority:true}));
});

it("keeps user edits when generated Today content arrives late", async () => {
  const show = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  try {
    let resolve!: (text: string) => void;
    const generate = vi.fn(() => new Promise<string>(done => { resolve = done; }));
    const cancel = vi.fn();
    const initial = { toEmails: [], ccEmails: [], subject: "", body: "" };
    const common = { initialMode: "compose" as const, onClose: vi.fn(), onDraftSaved: vi.fn(), suggestionOpen: true, subjectGenerating: true, onCancelSubject: cancel, onGenerateBody: generate };
    const view = render(<StandaloneMailboxPanel {...common} suggestion={initial}/>);
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "My subject" } });
    expect(cancel).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Draft with AI" }));
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "My message" } });
    view.rerender(<StandaloneMailboxPanel {...common} suggestion={{ ...initial, subject: "Late subject", toEmails: ["alice@example.com"] }}/>);
    await act(async () => resolve("Late message"));
    expect(screen.getByLabelText("Subject")).toHaveValue("My subject");
    expect(screen.getByLabelText("Message")).toHaveValue("My message");
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    view.unmount();
  } finally {
    HTMLDialogElement.prototype.showModal = show;
    HTMLDialogElement.prototype.close = close;
  }
});
