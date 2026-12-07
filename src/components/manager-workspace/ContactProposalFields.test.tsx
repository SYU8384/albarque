import {fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ContactProposalFields} from "./ContactProposalFields";
import {ProposalReviewSheet} from "./ProposalReviewSheet";
import {NextIntlClientProvider} from "next-intl";
import {useState} from "react";
import messages from "../../../messages/en.json";
import type {WorkspaceContact,ReviewPacketSummary} from "@/lib/types";
import {ProductTransportProvider} from "@/lib/product-transport/context";
import {createMemoryTransport} from "@/lib/product-transport/memory";
const mocks=vi.hoisted(()=>({contacts:[{id:"emi",label:"Emi Kurata",entityType:"person"}] as WorkspaceContact[]}));
vi.mock("./ManagerWorkspaceProvider",()=>({useManagerWorkspace:()=>({workspace:{contacts:mocks.contacts}})}));
const packet={id:"proposal",updatedAt:"2026-10-15",mutations:[{id:"mutation",kind:"create_contact",contact:{label:"Prof. Emi Kurata",relationshipSummary:"Joint seminar participant"}}]} as ReviewPacketSummary;
/** The shared in-memory transport stands in for the product's routes; a test replaces it to seed or steer them. */
const seeded = (seed: Parameters<typeof createMemoryTransport>[0] = {}) => {
 const memory = createMemoryTransport(seed);
 // The mocked workspace has no `updateWorkspaceState`, so the workspace refresh answers with no workspace.
 memory.respond("workspaceOps.workspace.get", () => ({}));
 return memory;
};
const defaultTransport = () => seeded();
let transport = defaultTransport();
const wrap = (element: React.ReactNode) => (
 <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProductTransportProvider transport={transport}>{element}</ProductTransportProvider></NextIntlClientProvider>
);
const renderEnglish = (element: React.ReactNode) => {
 const view = render(wrap(element));
 return {...view, rerender: (next: React.ReactNode) => view.rerender(wrap(next))};
};
beforeEach(()=>{transport = defaultTransport();});
afterEach(()=>{sessionStorage.clear();vi.unstubAllGlobals();mocks.contacts=[{id:"emi",label:"Emi Kurata",entityType:"person"}] as WorkspaceContact[];});
describe("contact proposal duplicate review",()=>{
 it("rechecks after a card is created while another suggestion is open",async()=>{
  mocks.contacts=[];const gate=vi.fn();const props={packet,onSaved:vi.fn(),onEditingChange:gate};
  const view=renderEnglish(<ContactProposalFields {...props}/>);
  await waitFor(()=>expect(gate).toHaveBeenLastCalledWith(false));
  mocks.contacts=[{id:"emi",label:"Emi Kurata",entityType:"person"}] as WorkspaceContact[];
  view.rerender(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo">
   <ContactProposalFields {...props}/>
  </NextIntlClientProvider>);
  await waitFor(()=>expect(gate).toHaveBeenLastCalledWith(true));
 });
 it("matches a saved alternate email even when labels differ",async()=>{
  mocks.contacts=[{id:"emi",label:"Kurata",entityType:"person",identities:[{type:"email",value:"emi@example.org"}]}] as WorkspaceContact[];
  const emailed={...packet,mutations:[{id:"mutation",kind:"create_contact",contact:{label:"Professor Emi",email:"EMI@example.org"}}]} as ReviewPacketSummary;
  const gate=vi.fn();renderEnglish(<ContactProposalFields packet={emailed} onSaved={vi.fn()} onEditingChange={gate}/>);
  expect(screen.getByRole("link",{name:"Kurata"})).toHaveAttribute("href","/relationships/emi");
  expect(screen.getByText("Check identity")).toBeInTheDocument();
  await waitFor(()=>expect(gate).toHaveBeenLastCalledWith(true));
 });
 it("surfaces an existing person and keeps creation blocked pending an evidence-checked answer",async()=>{
  const gate=vi.fn();renderEnglish(<ContactProposalFields packet={packet} onSaved={vi.fn()} onEditingChange={gate}/>);
  expect(screen.getByText("Check identity")).toBeInTheDocument();
  expect(screen.getByRole("link",{name:"Emi Kurata"})).toHaveAttribute("href","/relationships/emi");
  await waitFor(()=>expect(gate).toHaveBeenLastCalledWith(true));
  expect(screen.queryByRole("button",{name:"Create a separate person"})).not.toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Submit answer"})).toBeDisabled();
  expect(gate).toHaveBeenLastCalledWith(true);
 });
 it("still offers matching while editing a name-only suggestion without submitting an impossible email link",()=>{
  renderEnglish(<ContactProposalFields packet={packet} onSaved={vi.fn()} onEditingChange={vi.fn()}/>);
  fireEvent.click(screen.getByRole("button",{name:"Edit"}));
  expect(screen.queryByRole("button",{name:"Choose contact"})).not.toBeInTheDocument();
  expect(screen.getByRole("link",{name:"Emi Kurata"})).toHaveAttribute("href","/relationships/emi");
  expect(screen.queryByLabelText("Existing contact")).not.toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Submit answer"})).toBeDisabled();
 });
});
describe("organization proposal fields",()=>{
 it("uses an organization label and exposes saved parents without person matching",async()=>{
  mocks.contacts=[{id:"hollin",label:"Hollin",entityType:"organization"},{id:"person",label:"GSPS",entityType:"person"}] as WorkspaceContact[];
  const org={...packet,mutations:[{id:"o",kind:"create_contact",contact:{label:"GSPS",entityType:"organization",parentOrganizationId:"hollin",organizationParentName:"Hollin"}}]} as ReviewPacketSummary;
  const gate=vi.fn();renderEnglish(<ContactProposalFields packet={org} onSaved={vi.fn()} onEditingChange={gate}/>);
  expect(screen.getByText("Organization",{exact:true})).toBeInTheDocument();
  expect(screen.queryByText("Check identity")).not.toBeInTheDocument();
  await waitFor(()=>expect(gate).toHaveBeenLastCalledWith(false));
  fireEvent.click(screen.getByRole("button",{name:"Edit"}));
  expect(screen.getByLabelText("Parent organization",{exact:true})).toHaveValue("hollin");
  expect(screen.queryByRole("option",{name:"GSPS"})).not.toBeInTheDocument();
 });
});

it("keeps source evidence collapsed and waits for the saved identity decision before offering Add contact", async () => {
 const pending: ReviewPacketSummary = {
  ...packet, title: "Emi Kurata", status: "pending", summary: "Contact suggestion",
  reason: "The email mentions a joint seminar.", source: {type: "email", messageId: "email-1"},
  selectedMutationIds: [], canApproveSelected: false, dependencies: [],
 };
 const refreshed: ReviewPacketSummary = {
  ...pending, updatedAt: "2026-10-16", selectedMutationIds: ["mutation"], canApproveSelected: true,
  mutations: [{...pending.mutations[0], contactReconciliation: {
   classification: "new_person", candidateContactIds: [], changes: {}, conflicts: [], evidence: [],
   reason: "The owner confirmed this is a different person.",
  }}],
 };
 transport = seeded({ proposals: { packets: { proposal: refreshed as never } } });
 const answerGate = transport.hold("proposals.answer");
 transport.respond("proposals.answer", () => ({ ok: true, status: 200, value: { receipt: { status: "new_person" } } }), { once: true });
 const onPatch = vi.fn();
 const onOpenEmail = vi.fn();
 const noop = () => {};
 function Review() {
  const [current, setCurrent] = useState(pending);
  return <ProposalReviewSheet packet={current} focusedConversationKey={null} contextual
   busy={false} editingMutationId={null} editingTitle="" onClose={noop} onOpenEmail={onOpenEmail}
   onEditMutation={noop} onEditingTitleChange={noop} onPatch={onPatch} onRevise={noop}
   approveLabel="Add contact" dismissLabel="Dismiss" contactCard={{
    hideApproval: current === pending,
    render: evidence => <ContactProposalFields packet={current} suggestionEvidence={evidence}
     onSaved={setCurrent} onEditingChange={noop}/>,
   }}/>;
 }
 renderEnglish(<Review/>);
 const dialog = screen.getByRole("dialog", {name: "Contact suggestion"});
 const evidence = within(dialog).getByText("Source evidence").closest("details");
 expect(evidence).not.toHaveAttribute("open");
 expect(within(dialog).queryByRole("button", {name: "Add contact"})).not.toBeInTheDocument();
 expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
 const email = within(dialog).getByText("Open email");
 fireEvent.click(email);
 expect(onOpenEmail).toHaveBeenCalledWith("email-1");
 fireEvent.click(within(dialog).getByRole("button", {name: "Different person"}));
 await waitFor(() => expect(answerGate.waiting).toBe(1));
 expect(transport.callsOf("proposals.answer")[0].args).toMatchObject(["proposal", {answer: "Different person"}]);
 expect(within(dialog).queryByRole("button", {name: "Add contact"})).not.toBeInTheDocument();
 answerGate.release();
 const add = await within(dialog).findByRole("button", {name: "Add contact"});
 expect(onPatch).not.toHaveBeenCalled();
 fireEvent.click(add);
 expect(onPatch).toHaveBeenCalledWith("approve_selected", undefined, undefined, {acceptedDependencyProposalIds: []});
});

it("shows the actual differing field once and does not repeat the returned question", async()=>{
 const question="Which conflicting information should be kept?";
 const pending={...packet,mutations:[{...packet.mutations[0],contactReconciliation:{classification:"clarification",identityConfirmed:true,targetContactId:"emi",candidateContactIds:["emi"],changes:{},conflicts:[{field:"organization",existingValue:"SPSE",incomingValue:"GSPS"}],evidence:[],reason:"Different affiliations",question}}]} as ReviewPacketSummary;
 transport=seeded({proposals:{packets:{proposal:pending as never}}});transport.respond("proposals.answer",()=>({ok:true,status:200,value:{receipt:{status:"question",reconciliation:{question}}}}));
 renderEnglish(<ContactProposalFields packet={pending} suggestionEvidence={<span>Evidence</span>} onSaved={vi.fn()} onEditingChange={vi.fn()}/>);
 expect(screen.getByText("Review differences")).toBeInTheDocument();
 expect(within(screen.getByRole("region",{name:"Differences to review"})).getByText("Saved: SPSE")).toBeInTheDocument();
 expect(screen.getByText("Incoming: GSPS")).toBeInTheDocument();
 const prompt="Which details should be kept for the differences shown above?";
 fireEvent.change(screen.getByRole("textbox",{name:prompt}),{target:{value:"Keep SPSE"}});
 fireEvent.click(screen.getByRole("button",{name:"Submit answer"}));
 await waitFor(()=>expect(transport.callsOf("proposals.get")).toHaveLength(1));
 expect(screen.getAllByText(prompt)).toHaveLength(1);expect(screen.queryByText(question)).not.toBeInTheDocument();
});
it("keeps the owner's answer and explains when it did not settle the suggestion", async()=>{
 const question="Which conflicting information should be kept?";
 const pending={...packet,mutations:[{...packet.mutations[0],contactReconciliation:{classification:"clarification",identityConfirmed:true,targetContactId:"emi",candidateContactIds:["emi"],changes:{},conflicts:[{field:"organization",existingValue:"SPSE",incomingValue:"GSPS"}],evidence:[],reason:"Different affiliations",question}}]} as ReviewPacketSummary;
 transport=seeded({proposals:{packets:{proposal:pending as never}}});transport.respond("proposals.answer",()=>({ok:true,status:200,value:{receipt:{status:"question"}}}));
 renderEnglish(<ContactProposalFields packet={pending} suggestionEvidence={<span>Evidence</span>} onSaved={vi.fn()} onEditingChange={vi.fn()}/>);
 const box=screen.getByRole("textbox",{name:"Which details should be kept for the differences shown above?"});
 fireEvent.change(box,{target:{value:"Keep SPSE"}});
 fireEvent.click(screen.getByRole("button",{name:"Submit answer"}));
 expect(await screen.findByText(/didn’t settle this suggestion yet/)).toBeInTheDocument();
 expect(box).toHaveValue("Keep SPSE");
});
it("does not display legacy domain and alternate-email conflicts as differing facts",()=>{
 const pending={...packet,mutations:[{...packet.mutations[0],contact:{label:"Emi",email:"emi@gmail.com",organization:"gmail.com"},contactReconciliation:{classification:"clarification",candidateContactIds:["emi"],changes:{},conflicts:[{field:"organization",existingValue:"SPSE",incomingValue:"gmail.com"},{field:"email",existingValue:"primary@example.org",incomingValue:"emi@gmail.com"}],evidence:[],reason:"Check person"}}]} as ReviewPacketSummary;
 renderEnglish(<ContactProposalFields packet={pending} suggestionEvidence={<span>Evidence</span>} onSaved={vi.fn()} onEditingChange={vi.fn()}/>);
 expect(screen.queryByRole("region",{name:"Differences to review"})).not.toBeInTheDocument();
 expect(screen.queryByText("Incoming: gmail.com")).not.toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Same person"})).toBeInTheDocument();
});