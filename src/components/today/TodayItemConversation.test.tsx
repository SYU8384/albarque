import {act,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({send:vi.fn(),owner:"owner"}));
vi.mock("next-intl",()=>({useLocale:()=>"en"}));
vi.mock("@/lib/api/client",()=>({apiSend:m.send}));
vi.mock("../manager-workspace/ManagerWorkspaceProvider",()=>({useManagerWorkspace:()=>({userId:m.owner})}));
vi.mock("../manager-workspace/UpdateItemDetail",()=>({UpdateItemDetail:({noteActions,...p}:any)=><div data-testid="conversation">{JSON.stringify(p)}{noteActions}{p.opening?.failed&&<><p role="alert">Your item is unchanged.</p><button onClick={p.opening.retry}>Retry</button></>}</div>}));
vi.mock("../manager-workspace/inbox/mailbox-panel",()=>({StandaloneMailboxPanel:({suggestionOpen,subjectGenerating,onCancelSubject,subjectGenerationError}:any)=>suggestionOpen?<div role="dialog">{subjectGenerating && <button onClick={onCancelSubject}>Cancel subject generation</button>}{subjectGenerationError && <p role="status">{subjectGenerationError}</p>}</div>:null}));
import {TodayItemConversation} from "./TodayItemConversation";
const result={conversationId:"canonical",message:{id:"seed",role:"assistant",body:"Explanation"},standalone:false,proposalId:"proposal"};
beforeEach(()=>{vi.clearAllMocks();m.owner="owner";m.send.mockResolvedValue(result);});
it("passes the same canonical conversation and explicit review boundary from both entry points",async()=>{
 const view=render(<TodayItemConversation target={{kind:"update",id:"update"}}/>);
 await waitFor(()=>expect(screen.getByTestId("conversation")).toHaveTextContent('"conversationId":"canonical"'));
 expect(screen.getByTestId("conversation")).toHaveTextContent('"reviewOnly":true');
 expect(screen.getByTestId("conversation")).toHaveTextContent('"readMessageId":"update"');
 view.rerender(<TodayItemConversation target={{kind:"proposal",id:"proposal"}}/>);
 await waitFor(()=>expect(m.send).toHaveBeenLastCalledWith("/api/today/conversation?kind=proposal&id=proposal","POST",{target:{kind:"proposal",id:"proposal"},locale:"en"}));
 await waitFor(()=>expect(screen.getByTestId("conversation")).toHaveTextContent('"initialProposalId":"proposal"'));
});
it("rejects a late response after the owner changes",async()=>{
 let resolve!:(value:typeof result)=>void;m.send.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 const view=render(<TodayItemConversation target={{kind:"email",id:"email"}}/>);
 m.owner="other";view.rerender(<TodayItemConversation target={{kind:"email",id:"email"}}/>);
 await waitFor(()=>expect(screen.getByTestId("conversation")).toBeInTheDocument());
 await act(async()=>resolve({...result,conversationId:"previous-owner"}));
 expect(screen.getByTestId("conversation")).not.toHaveTextContent("previous-owner");
});
it("keeps the item unchanged on failure and retries resolution",async()=>{
 m.send.mockRejectedValueOnce(new Error("offline"));
 render(<TodayItemConversation target={{kind:"email",id:"email"}}/>);
 expect(await screen.findByRole("alert")).toHaveTextContent("Your item is unchanged.");
 fireEvent.click(screen.getByRole("button",{name:"Retry"}));
 expect(await screen.findByTestId("conversation")).toBeInTheDocument();
});

it("passes known source references into the shared reader without listing every attachment", async () => {
 m.send.mockImplementation(() => new Promise(() => {}));
 render(<TodayItemConversation target={{kind:"email",id:"email"}} preview={{
  title:"Contract review",summary:"Check the terms before replying.",sources:[{id:"email",title:"Original contract request"}],
 }} />);
 const reader = screen.getByTestId("conversation");
 expect(reader).toHaveTextContent("Check the terms before replying.");
 expect(reader).toHaveTextContent('"itemSources":[{"id":"email","title":"Original contract request"}]');
 expect(reader).toHaveTextContent('"latestFirst":true');
});

it("preserves the actual review destination for a non-calendar proposal",async()=>{
 render(<TodayItemConversation target={{kind:"proposal",id:"person"}} preview={{title:"Save Sam",summary:"Review the person.",sources:[],proposalKind:"create_contact"}}/>);
 expect(await screen.findByTestId("conversation")).toHaveTextContent('"initialProposalKind":"create_contact"');
});

it("uses Latest first for an email request, including while its conversation opens", async () => {
 let resolve!: (value: typeof result) => void;
 m.send.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
 render(<TodayItemConversation target={{kind:"email",id:"mail"}} preview={{
  title:"Contract amendment",summary:"Review the attached contract.",sources:[{id:"mail",title:"Contract amendment"}],
 }} />);
 const reader = screen.getByTestId("conversation");
 expect(reader).toHaveTextContent('"latestFirst":true');
 expect(reader).toHaveTextContent("Review the attached contract.");
 expect(reader).toHaveTextContent('"conversationId":""');
 await act(async () => resolve(result));
 expect(screen.getByTestId("conversation")).toBe(reader);
 expect(reader).toHaveTextContent('"conversationId":"canonical"');
});


it("opens the composer immediately and cancels subject generation", async () => {
 m.send.mockImplementation(() => new Promise(() => {}));
 render(<TodayItemConversation target={{kind:"email",id:"mail"}} preview={{
  title:"Confirm the details", summary:"Email your confirmation once you’ve checked.",
  sources:[{id:"mail",title:"Confirm the details"}],
 }} />);
 fireEvent.click(screen.getByRole("button",{name:"Compose email"}));
 expect(screen.getByRole("dialog")).toBeInTheDocument();
 const call = m.send.mock.calls.find(([path])=>path.includes("email-draft"));
 expect(call?.[2]).toMatchObject({subjectOnly:true});
 const signal = call?.[4].signal as AbortSignal;
 fireEvent.click(screen.getByRole("button",{name:"Cancel subject generation"}));
 expect(signal.aborted).toBe(true);
 expect(screen.getByRole("dialog")).toBeInTheDocument();
});
