import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ReplyPresentationEditor } from "./reply-presentation-editor";
import type { PendingEmailDraft } from "@/lib/types";
const mocks=vi.hoisted(()=>({patch:vi.fn(),refresh:vi.fn(),preferences:{closingPhrase:"Best,",signatureName:"Wen",languageOverrides:{ja:{closingPhrase:"よろしくお願いいたします。",signatureName:"林文"}},senderOverrides:{} as Record<string,unknown>}}));
vi.mock("../ManagerWorkspaceProvider",()=>({useManagerWorkspace:()=>({workspace:{emailDraftingPreferences:mocks.preferences},patchWorkspaceSettings:mocks.patch,refreshEmailState:mocks.refresh})}));
const api=vi.hoisted(()=>({save:vi.fn()}));vi.mock("@/lib/api/email-drafts",()=>({upsertComposeDraft:api.save}));
const draft:PendingEmailDraft={id:"draft-1",provider:"gmail",fromEmail:"hale@example.com",toEmail:"hale@example.com",subject:"Research",summary:"Reply",suggestedReply:"Ruohale様\n\n何先生\n\nご指摘ありがとうございます。\n\nBest,\nWen",replyLanguage:"ja",state:"draft",actionItems:[],attachments:[],receivedAt:"2026-10-13",updatedAt:"2026-10-13T00:00:00Z"};
describe("explicit reply presentation",()=>{
  beforeEach(()=>{vi.clearAllMocks();mocks.preferences.senderOverrides={};mocks.patch.mockResolvedValue(undefined);mocks.refresh.mockResolvedValue(undefined);api.save.mockResolvedValue({draft:{...draft,suggestedReply:"何先生\n\nご指摘ありがとうございます。",composeSignature:{closingPhrase:"よろしくお願いいたします。",signatureName:"林文"}}});});
  it("previews and cancels repair without writing or calling inference",()=>{
    render(<ReplyPresentationEditor draft={draft} onSaved={vi.fn()}/>);
    fireEvent.click(screen.getByText("Greeting & signature"));fireEvent.change(screen.getByLabelText("Closing phrase"),{target:{value:"敬具"}});
    expect(api.save).not.toHaveBeenCalled();expect(mocks.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Fix greeting & signature"}));
    const preview=screen.getByRole("region",{name:"Proposed greeting and signature correction"});
    expect(preview).toHaveTextContent("何先生");expect(preview).not.toHaveTextContent("Ruohale様");expect(preview).toHaveTextContent("林文");
    fireEvent.click(screen.getByRole("button",{name:"Cancel"}));expect(api.save).not.toHaveBeenCalled();
  });
  it("applies only after confirmation with an exact draft version",async()=>{
    const saved=vi.fn();render(<ReplyPresentationEditor draft={draft} onSaved={saved}/>);
    fireEvent.click(screen.getByRole("button",{name:"Fix greeting & signature"}));expect(api.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Apply to this draft"}));
    await waitFor(()=>expect(api.save).toHaveBeenCalledWith("draft-1",{suggestedReply:"何先生\n\nご指摘ありがとうございます。",composeSignature:{closingPhrase:"よろしくお願いいたします。",signatureName:"林文"},expectedUpdatedAt:draft.updatedAt}));
    expect(saved).toHaveBeenCalled();expect(mocks.patch).not.toHaveBeenCalled();
  });
  it("saves a sender-language rule explicitly without rewriting the draft",async()=>{
    render(<ReplyPresentationEditor draft={draft} onSaved={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText("Greeting"),{target:{value:"何先生"}});
    fireEvent.change(screen.getByLabelText("Closing phrase"),{target:{value:"敬具"}});
    fireEvent.click(screen.getByRole("button",{name:"Save for this sender"}));
    await waitFor(()=>expect(mocks.patch).toHaveBeenCalledWith({emailDraftingPreferences:expect.objectContaining({senderOverrides:{"hale@example.com":{ja:{greeting:"何先生",closingPhrase:"敬具",signatureName:"林文"}}}})}));
    expect(api.save).not.toHaveBeenCalled();
  });
  it("removes only the matching sender and language override",async()=>{
    mocks.preferences.senderOverrides={"hale@example.com":{ja:{greeting:"何先生",closingPhrase:"敬具",signatureName:"林"},en:{greeting:"Dear Hale,"}}};
    render(<ReplyPresentationEditor draft={draft} onSaved={vi.fn()}/>);fireEvent.click(screen.getByRole("button",{name:"Remove sender override"}));
    await waitFor(()=>expect(mocks.patch).toHaveBeenCalledWith({emailDraftingPreferences:expect.objectContaining({senderOverrides:{"hale@example.com":{en:{greeting:"Dear Hale,"}}}})}));expect(api.save).not.toHaveBeenCalled();
  });
  it("leaves an ambiguous signature for manual editing",()=>{
    render(<ReplyPresentationEditor draft={{...draft,suggestedReply:"何先生\n\n本文\n\nBest,\nAn unknown name"}} onSaved={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Fix greeting & signature"}));
    expect(screen.getByText(/existing signature is ambiguous/)).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Apply to this draft"})).not.toBeInTheDocument();expect(api.save).not.toHaveBeenCalled();
  });
  it("keeps changes visible when a concurrent update rejects the save",async()=>{
    api.save.mockRejectedValue(new Error("Draft changed. Refresh and review before saving."));render(<ReplyPresentationEditor draft={draft} onSaved={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Fix greeting & signature"}));fireEvent.click(screen.getByRole("button",{name:"Apply to this draft"}));
    await screen.findByText("Draft changed. Refresh and review before saving.");expect(screen.getByRole("region",{name:"Proposed greeting and signature correction"})).toBeInTheDocument();
  });
});
