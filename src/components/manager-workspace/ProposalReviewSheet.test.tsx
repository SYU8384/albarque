import {describe,expect,it,vi} from "vitest";
import {render,screen,fireEvent,waitFor,within} from "@testing-library/react";
import {NextIntlClientProvider} from "next-intl";
import {AssistantIdentityProvider} from "../primitives/assistant-identity";
import {ProposalReviewSheet} from "./ProposalReviewSheet";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import zh from "../../../messages/zh-CN.json";
import type {ReviewPacketSummary} from "@/lib/types";
const packet={id:"calendar",title:"Meet Seito",reason:"",summary:"",status:"pending",createdAt:"2026-11-07",updatedAt:"2026-11-07",source:{type:"chat"},proposalRevision:2,sources:[],mutations:[{id:"event",kind:"create_calendar_item",calendarItem:{title:"Meet Seito",kind:"other",startsAt:"2026-11-08T12:00:00Z",allDay:true}}],selectedMutationIds:["event"],canApproveSelected:true,dependencies:[],knowledgeSuggestions:[]} as ReviewPacketSummary;
it.each([["en",en,"Ask Aoi to revise","Tell Aoi what to change…"],["ja",ja,"Aoiに修正を依頼","Aoiに変更点を伝えてください…"],["zh-CN",zh,"请Aoi修订","告诉Aoi需要修改什么……"]] as const)("uses the configured name and keeps revision inside the scrolling body: %s",(locale,messages,label,placeholder)=>{
 render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Tokyo"><AssistantIdentityProvider name="Aoi"><ProposalReviewSheet packet={packet} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle="" onClose={vi.fn()} onOpenEmail={vi.fn()} onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={vi.fn()} onRevise={vi.fn()}/></AssistantIdentityProvider></NextIntlClientProvider>);
 expect(screen.getByRole("button",{name:label})).toBeDisabled();
 const textbox=screen.getByPlaceholderText(placeholder);expect(textbox.closest(".om-proposal-sheet-body")).not.toBeNull();
 expect(screen.queryByText(/Ask manager to revise/i)).not.toBeInTheDocument();
 expect(document.querySelector(".om-proposal-item-brief dd")?.textContent).not.toMatch(/\d{1,2}:\d{2}/);
});

it("shows both dates and times for a proposed hotel stay", () => {
  const stay: ReviewPacketSummary = {
    ...packet, title: "Hotel stay", calendarTimeZone: "Asia/Bangkok",
    mutations: [{
      id: "event", kind: "create_calendar_item",
      calendarItem: {
        title: "Hotel stay", kind: "travel", allDay: false,
        startsAt: "2026-12-24T14:00:00+07:00", endsAt: "2026-12-30T12:00:00+07:00",
      },
    }],
  };
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <AssistantIdentityProvider name="Aoi">
      <ProposalReviewSheet packet={stay} focusedConversationKey={null} busy={false}
        editingMutationId={null} editingTitle="" onClose={vi.fn()} onOpenEmail={vi.fn()}
        onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={vi.fn()} onRevise={vi.fn()} />
    </AssistantIdentityProvider>
  </NextIntlClientProvider>);

  expect(screen.getByText("When").nextElementSibling).toHaveTextContent(/Dec 24, 2026.*2:00.*Dec 30, 2026.*12:00/);
});

it("groups field evidence under each source email and leaves unresolved quotes unattributed", () => {
  const onOpenEmail = vi.fn();
  const originalId = "c1a2af97-4567-4234-8b2c-ff5187da580b";
  const replyId = "00000000-0000-4000-8000-000000000002";
  const missingId = "00000000-0000-4000-8000-000000000003";
  const receivedAt = "2026-11-29T06:34:00Z";
  const source = { id: "source", type: "email", sourceKey: originalId, emailMessageId: originalId, label: "Organizer", relation: "source", receivedAt } as const;
  const field = { proposalId: packet.id, sourceId: source.id, field: "reason" };
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Tokyo">
    <AssistantIdentityProvider name="Aoi">
      <ProposalReviewSheet packet={{...packet, proposalSources: [source], fieldEvidence: [
        { ...field, id: "original", excerpt: "The date is confirmed." },
        { ...field, id: "time", field: "time", excerpt: "Arrive before noon." },
        { ...field, id: "repeat", field: "summary", excerpt: "The date is confirmed." },
        { ...field, id: "reply", excerpt: replyId + ': "I can join."', quotedEmail: { id: replyId, sender: "Attendee", receivedAt } },
        { ...field, id: "missing", excerpt: missingId + ': "Time to be confirmed."' },
      ]}} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle=""
        onClose={vi.fn()} onOpenEmail={onOpenEmail} onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={vi.fn()} onRevise={vi.fn()} />
    </AssistantIdentityProvider>
  </NextIntlClientProvider>);

  const region = screen.getByRole("region", { name: "Field evidence" });
  const link = within(region).getByRole("button", { name: /Attendee.*Nov 29, 2026.*3:34 PM/ });
  const reply = link.closest("li")!;
  expect(within(reply).getByRole("list")).toHaveTextContent("I can join.");
  expect(reply).not.toHaveTextContent("Arrive before noon.");
  const organizer = within(region).getByRole("button", { name: /Organizer.*Nov 29, 2026/ });
  const originalQuotes = within(organizer.closest("li")!).getByRole("list");
  expect(within(originalQuotes).getAllByRole("listitem")).toHaveLength(2);
  expect(originalQuotes).toHaveTextContent(/The date is confirmed.*Arrive before noon/);
  expect(link.querySelector("time")).toHaveAttribute("datetime", receivedAt);
  fireEvent.click(link);
  expect(onOpenEmail).toHaveBeenLastCalledWith(replyId);
  fireEvent.click(organizer);
  expect(onOpenEmail).toHaveBeenLastCalledWith(originalId);
  const missing = within(region).getByText("Time to be confirmed.").closest("li")!;
  expect(within(missing).queryByRole("button")).toBeNull();
  expect(region).not.toHaveTextContent(replyId);
  expect(region).not.toHaveTextContent(missingId);
  expect(region).not.toHaveTextContent("reason");
});

it.each(["Same", "Keep separate"])("refreshes the resolved proposal without closing after %s", async (choice) => {
 const onClose=vi.fn(), onRefresh=vi.fn();
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify({proposalId:"merged-calendar"}))));
 const duplicateGroup={id:"duplicates",version:1,state:"unresolved" as const,leaderId:packet.id,explanation:"Are these emails for the same event?",members:[{id:packet.id,title:packet.title,updatedAt:packet.updatedAt,status:"pending"}]};
 render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Tokyo"><AssistantIdentityProvider name="Aoi"><ProposalReviewSheet packet={{...packet,duplicateGroup}} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle="" onClose={onClose} onRefresh={onRefresh} onOpenEmail={vi.fn()} onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={vi.fn()} onRevise={vi.fn()}/></AssistantIdentityProvider></NextIntlClientProvider>);
 fireEvent.click(screen.getByRole("button",{name:choice}));
 await waitFor(()=>expect(onRefresh).toHaveBeenCalledWith("merged-calendar"));
 expect(onClose).not.toHaveBeenCalled();
 expect(screen.getByRole("dialog")).toBeInTheDocument();
 vi.unstubAllGlobals();
});

it.each([true, false])("shows a proposed reschedule at the top when current event availability is %s", (hasCurrent) => {
  const source = { id: "source", type: "email", sourceKey: "notice", emailMessageId: "notice", label: "Organizer <a@example.com>", relation: "source", subject: "Gathering moved" } as const;
  const onOpenEmail = vi.fn();
  const onPatch = vi.fn();
  const updated: ReviewPacketSummary = {
    ...packet, calendarTimeZone: "Asia/Tokyo", source: { type: "email" }, reason: "Repeated reason", summary: "Repeated summary",
    proposalSources: [source, { ...source, id: "duplicate" }],
    fieldEvidence: [{ id: "field", proposalId: packet.id, mutationId: "event", sourceId: source.id, field: "time", excerpt: "Lunch starts at 11:45." }],
    currentCalendarItems: hasCurrent ? [{ id: "saved", title: "Gathering dinner", startsAt: "2026-12-18T12:00:00Z", allDay: true, location: "Old venue" }] : [],
    mutations: [{ id: "event", kind: "update_calendar_item", calendarItemId: "saved", evidence: ["Lunch starts at 11:45."],
      patch: { title: "Gathering lunch", allDay: false, startsAt: "2026-12-15T02:45:00Z", endsAt: "2026-12-15T04:45:00Z", location: "New venue" } }],
  };
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><AssistantIdentityProvider name="Aoi">
    <ProposalReviewSheet packet={updated} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle=""
      onClose={vi.fn()} onOpenEmail={onOpenEmail} onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={onPatch} onRevise={vi.fn()} />
  </AssistantIdentityProvider></NextIntlClientProvider>);
  const dialog = screen.getByRole("dialog", { name: "Calendar change" });
  const before = screen.getByText("Current calendar").parentElement!;
  const after = screen.getByText("Proposed change").parentElement!;
  expect(before).toHaveTextContent(hasCurrent ? /Dec 18, 2026.*All day.*Old venue/ : /Current event details are unavailable/);
  expect(after).toHaveTextContent(/Dec 15, 2026.*11:45.*1:45.*New venue/);
  expect(dialog).not.toHaveTextContent(/Repeated reason|Repeated summary|Why|Field evidence|Integrated source/i);
  const original = within(dialog).getByRole("button", {name: "Gathering moved"});
  fireEvent.click(original);
  expect(onOpenEmail).toHaveBeenCalledExactlyOnceWith("notice");
  const quotes = within(dialog).getByText("Supporting quotes").closest("details");
  expect(quotes).not.toHaveAttribute("open");
  expect(quotes?.querySelectorAll("q")).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Approve calendar change" }));
  expect(onPatch).toHaveBeenCalledWith("approve_selected", undefined, undefined, { acceptedDependencyProposalIds: [] });
});

describe("a suggested note edit", () => {
  const noteEdit = (changed: boolean, withNote = true): ReviewPacketSummary => ({
    ...packet, id: "note-edit", title: "Weekly plan",
    mutations: [{ id: "edit", kind: "update_note", noteId: "note-1", patch: { title: "Week plan", bodyMd: "Monday: write\nTuesday: review drafts" } } as never],
    selectedMutationIds: ["edit"],
    currentNotes: withNote ? [{ id: "note-1", title: "Weekly plan", folderPath: "Projects", noteType: "research", bodyMd: "Monday: write\nTuesday: read", updatedAt: "2026-12-07T00:00:00Z", changed }] : [],
  });
  const show = (value: ReviewPacketSummary) => render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <AssistantIdentityProvider name="Aoi">
      <ProposalReviewSheet packet={value} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle=""
        onClose={vi.fn()} onOpenEmail={vi.fn()} onEditMutation={vi.fn()} onEditingTitleChange={vi.fn()} onPatch={vi.fn()} onRevise={vi.fn()} />
    </AssistantIdentityProvider>
  </NextIntlClientProvider>);

  it("shows the title change and the changed lines, and can be approved", () => {
    show(noteEdit(false));
    const change = screen.getByLabelText("Suggested edit");
    expect(within(change).getByText("Weekly plan")).toBeInTheDocument();
    expect(within(change).getByText("Week plan")).toBeInTheDocument();
    expect(within(change).getByLabelText("Removed")).toHaveTextContent("Tuesday: read");
    expect(within(change).getByLabelText("Added")).toHaveTextContent("Tuesday: review drafts");
    expect(within(change).getByText(/Monday: write/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve selected" })).toBeEnabled();
  });

  it("warns and blocks approval when the note changed since the suggestion, or is gone", () => {
    const { unmount } = show(noteEdit(true));
    expect(screen.getByRole("alert")).toHaveTextContent(/changed after the edit was suggested/);
    expect(screen.getByRole("button", { name: "Approve selected" })).toBeDisabled();
    unmount();
    show(noteEdit(false, false));
    expect(screen.getByText("This note is no longer available.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve selected" })).toBeDisabled();
  });
});
