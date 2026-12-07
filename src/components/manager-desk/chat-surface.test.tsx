import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { managerChatStarters } from "@/lib/manager-chat-starters";
import { ChatSurface } from "./chat-surface";
import { visibleUserNotes } from "./helpers";
import type {
  CanonicalMemoryEntry,
  Workspace,
} from "@/lib/types";

it("renders scannable Today advice and usable sources with missing labels", async () => {
  const id = "dbe11e95-941b-4e79-9688-223575bdf2a6";
  render(<ChatSurface assistantName="Mina" busy={false} input="" memoryEntries={[]} onboardingChecklistCollapsed onboardingTodos={[]}
    onAsk={vi.fn()} onInput={vi.fn()} status="" onChecklistCollapse={vi.fn()} onChecklistItemClick={vi.fn()}
    onChecklistReopen={vi.fn()} onInlineMessageAction={vi.fn()} showSetupGuideButtonGlow={false}
    messages={[
      { id: "prompt", role: "user", body: "Review my current Today view.\n\nDo next:\n- Review the handoff" },
      { id: "reply", role: "assistant", body: `- **Check billing.** Verify the alert. [${id}]`,
        citations: [{ id, sourceType: "email", label: "", excerpt: "Billing is past due.", capturedAt: "2026-11-05" }] },
    ]} />);
  expect(screen.getByText("Today context shared with Mina")).toBeInTheDocument();
  expect(screen.getByText("Check billing.").tagName).toBe("STRONG");
  expect(screen.queryByText(id, { exact: false })).not.toBeInTheDocument();
  await userEvent.click(screen.getByText("Sources (1)"));
  expect(screen.getByRole("link", { name: "Source email 1" })).toHaveAttribute("href", "/inbox?message=" + id);
  expect(screen.getByText("Billing is past due.")).toBeInTheDocument();
});

describe("visibleUserNotes", () => {
  it("hides exact OMR-003 smoke fixture notes", () => {
    const notes: Workspace["notes"] = [
      {
        id: "approved-smoke",
        folderPath: "Memory/OMR-003",
        title: "OMR-003 approved recall f79f6e33",
        noteType: "memory",
        bodyMd: "The approved OMR-003 product recall runId is f79f6e33.",
        frontmatter: { source: "omr-003-smoke", trustState: "approved" },
        trustState: "approved",
        tags: ["memory", "approved", "qmd-recall", "omr-003"],
        sourceRefs: [],
        updatedAt: "2026-06-30T00:00:00.000Z",
      },
      {
        id: "real-note",
        folderPath: "Memory/OMR-003",
        title: "OMR-003 operator notes",
        noteType: "memory",
        bodyMd: "Human operator notes about the rollout.",
        frontmatter: { source: "manual" },
        trustState: "approved",
        tags: ["memory", "omr-003"],
        sourceRefs: [],
        updatedAt: "2026-06-30T00:00:00.000Z",
      },
    ];

    expect(visibleUserNotes(notes).map((note) => note.id)).toEqual([
      "real-note",
    ]);
  });
});

describe("ChatSurface inline memory", () => {
  const suggestedEntry: CanonicalMemoryEntry = {
    id: "memory-suggested",
    section: "preferences",
    bodyMd: "Prefers polite, concise replies.",
    normalizedKey: "preferences-prefers-polite-concise-replies",
    status: "suggested",
    confidence: "high",
    sensitivity: "normal",
    sourceType: "chat",
    sourceLabel: "OpenClaw chat",
    reason: "Needs approval.",
    createdBy: "agent",
    firstObservedAt: "2026-07-11T00:00:00.000Z",
    lastObservedAt: "2026-07-11T00:00:00.000Z",
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
  };

  function renderChat(entry: CanonicalMemoryEntry, onPatch = vi.fn()) {
    return {
      onPatch,
      ...render(
        <ChatSurface
          assistantName="Mina"
          busy={false}
          input=""
          memoryEntries={[entry]}
          messages={[
            {
              id: "assistant-1",
              role: "assistant",
              body: "I can remember that.",
              memoryEntryIds: [entry.id],
            },
          ]}
          onboardingChecklistCollapsed
          onboardingTodos={[]}
          onAsk={vi.fn()}
          onChecklistCollapse={vi.fn()}
          onChecklistItemClick={vi.fn()}
          onChecklistReopen={vi.fn()}
          onInput={vi.fn()}
          onInlineMessageAction={vi.fn()}
          onInlineMemoryAction={onPatch}
          showSetupGuideButtonGlow={false}
          status=""
        />,
      ),
    };
  }

  it("uses a persisted conversation title in the active chat header", () => {
    render(
      <ChatSurface
        assistantName="Mina"
        busy={false}
        conversationTitle="Plan sponsor outreach"
        input=""
        messages={[]}
        onboardingChecklistCollapsed
        onboardingTodos={[]}
        onAsk={vi.fn()}
        onChecklistCollapse={vi.fn()}
        onChecklistItemClick={vi.fn()}
        onChecklistReopen={vi.fn()}
        onInput={vi.fn()}
        onInlineMessageAction={vi.fn()}
        showSetupGuideButtonGlow={false}
        status=""
      />,
    );

    expect(screen.getByRole("heading", { name: "Plan sponsor outreach" })).toBeInTheDocument();
  });
  it("approves, edits, and rejects an ask-first proposal inline", async () => {
    const user = userEvent.setup();
    const { onPatch } = renderChat(suggestedEntry);

    expect(screen.getByText("Remember this?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remember" }));
    expect(onPatch).toHaveBeenCalledWith("memory-suggested", {
      status: "active",
    });

    await user.click(screen.getByRole("button", { name: /Edit/ }));
    const editor = screen.getByRole("textbox", { name: "Memory wording" });
    await user.clear(editor);
    await user.type(editor, "Prefers warm, polite replies.");
    const topic = screen.getByRole("textbox", { name: "Memory topic" });
    await user.clear(topic);
    await user.type(topic, "Communication style");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onPatch).toHaveBeenCalledWith("memory-suggested", {
      bodyMd: "Prefers warm, polite replies.",
      topicTitle: "Communication style",
      status: "active",
    });

    await user.click(screen.getByRole("button", { name: "Don’t save" }));
    expect(onPatch).toHaveBeenCalledWith("memory-suggested", {
      status: "deleted",
    });
  });

  it("shows Manager category proposals as only name, definition, approve, and reject", async () => {
    const user = userEvent.setup();
    const onProposal = vi.fn();
    render(<ChatSurface
      assistantName="Mina"
      busy={false}
      input=""
      messages={[{
        id: "assistant-category",
        role: "assistant",
        body: "I can create this category.",
        inlineProposal: {
          labelId: "label-1",
          name: "Clients",
          description: "Client and account mail",
          routingInstructions: "Client and account mail",
          counterexamples: "Newsletters",
          applicationMode: "suggest",
          defaultPriority: "high",
          isPinned: true,
          reason: "Requested by user."
        }
      }]}
      onboardingChecklistCollapsed
      onboardingTodos={[]}
      onAsk={vi.fn()}
      onChecklistCollapse={vi.fn()}
      onChecklistItemClick={vi.fn()}
      onChecklistReopen={vi.fn()}
      onInput={vi.fn()}
      onInlineMessageAction={vi.fn()}
      onInlineProposalAction={onProposal}
      showSetupGuideButtonGlow={false}
      status=""
    />);

    expect(screen.getByText("Clients")).toBeInTheDocument();
    expect(screen.getByText("Client and account mail")).toBeInTheDocument();
    expect(screen.queryByText(/Mode:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Min priority/)).not.toBeInTheDocument();
    expect(screen.queryByText("Pinned")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create category" }));
    expect(onProposal).toHaveBeenCalledWith("assistant-category", "approve");
    await user.click(screen.getByRole("button", { name: "Reject" }));
    expect(onProposal).toHaveBeenCalledWith("assistant-category", "reject");
  });

  it("keeps resolved state visible after reload and offers Undo for active auto-saves", async () => {
    const user = userEvent.setup();
    const onPatch = vi.fn();
    const { rerender } = renderChat(
      { ...suggestedEntry, status: "active" },
      onPatch,
    );

    expect(screen.getByText("Saved to Memory")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Undo/ }));
    expect(onPatch).toHaveBeenCalledWith("memory-suggested", {
      status: "archived",
    });

    rerender(
      <ChatSurface
        assistantName="Mina"
        busy={false}
        input=""
        memoryEntries={[{ ...suggestedEntry, status: "deleted" }]}
        messages={[
          {
            id: "assistant-1",
            role: "assistant",
            body: "I can remember that.",
            memoryEntryIds: [suggestedEntry.id],
          },
        ]}
        onboardingChecklistCollapsed
        onboardingTodos={[]}
        onAsk={vi.fn()}
        onChecklistCollapse={vi.fn()}
        onChecklistItemClick={vi.fn()}
        onChecklistReopen={vi.fn()}
        onInput={vi.fn()}
        onInlineMessageAction={vi.fn()}
        onInlineMemoryAction={onPatch}
        showSetupGuideButtonGlow={false}
        status=""
      />,
    );
    expect(screen.getByText("Not saved")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remember" }),
    ).not.toBeInTheDocument();
  });
});


it("offers an enabled Inbox drafts link for a saved standalone Manager draft",()=>{
 render(<ChatSurface assistantName="Mina" busy={false} input="" memoryEntries={[]} onboardingChecklistCollapsed onboardingTodos={[]}
  onAsk={vi.fn()} onInput={vi.fn()} status="" onChecklistCollapse={vi.fn()} onChecklistItemClick={vi.fn()} onChecklistReopen={vi.fn()} onInlineMessageAction={vi.fn()} showSetupGuideButtonGlow={false}
  messages={[{id:"saved",role:"assistant",body:"Saved email draft: Hi.",emailDraftId:"draft"}]} />);
 expect(screen.getByRole("link",{name:"Review draft"})).toHaveAttribute("href","/inbox?mailbox=drafts");
});

describe("personalized Manager welcome", () => {
  function Welcome({ name = "Kei", busy = false, messages = [], welcome = true, onSend }: { onSend?: () => void; name?: string; busy?: boolean; messages?: import("@/lib/types").ChatMessage[]; welcome?: boolean }) {
    const [input, onInput] = React.useState("");
    return <ChatSurface assistantName={name} modernChat welcome={welcome} busy={busy} input={input} onInput={onInput} messages={messages}
      onAsk={event => { event.preventDefault(); onSend?.(); }} onboardingChecklistCollapsed onboardingTodos={[]} onChecklistCollapse={vi.fn()} onChecklistItemClick={vi.fn()}
      onChecklistReopen={vi.fn()} onInlineMessageAction={vi.fn()} showSetupGuideButtonGlow={false} />;
  }
  it("uses the current identity and clears the previous user's identity on rerender", () => {
    const {rerender} = render(<Welcome name="Kei" />);
    expect(screen.getByRole("heading", {name:"Hi, I’m Kei."})).toBeInTheDocument();
    expect(screen.queryByText(/Mina/)).not.toBeInTheDocument();
    rerender(<Welcome name="Sora" />);
    expect(screen.getByRole("heading", {name:"Hi, I’m Sora."})).toBeInTheDocument();
    expect(screen.queryByText(/Kei/)).not.toBeInTheDocument();
  });
  for (const locale of ["en", "zh-CN", "ja"] as const) it(`prefills the verified ${locale} prompt without sending or overwriting a draft`, async () => {
    render(<Welcome />, {locale});
    const starter = managerChatStarters(locale)[0];
    await userEvent.click(screen.getByRole("button", {name:starter.label}));
    const composer = screen.getByRole("textbox");
    expect(composer).toHaveValue(starter.prompt);
    expect(composer).toHaveFocus();
    expect(screen.getAllByRole("button").filter(button => button.textContent === managerChatStarters(locale)[1].label)[0]).toBeDisabled();
    expect(screen.queryByText(starter.prompt, {selector:"article p"})).not.toBeInTheDocument();
  });
  it.each([{busy:true},{welcome:false},{messages:[{id:"one",role:"user" as const,body:"Hello"}]}])("hides the greeting outside a ready empty new chat (%j)", props => {
    render(<Welcome {...props} />);
    expect(screen.queryByRole("heading", {name:/Hi, I’m/})).not.toBeInTheDocument();
    expect(screen.queryByRole("button", {name:"Today's schedule"})).not.toBeInTheDocument();
  });
  it("sends with Ctrl+Enter while keeping newlines and IME composition", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<Welcome onSend={onSend} />);
    const composer = screen.getByRole("textbox");
    await user.type(composer, "First{Enter}Second");
    expect(composer).toHaveValue("First\nSecond");
    fireEvent.keyDown(composer, {key:"Enter", ctrlKey:true, isComposing:true});
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, {key:"Enter", ctrlKey:true, isComposing:false});
    expect(onSend).toHaveBeenCalledTimes(1);
  });
  it("marks chat-surface with data-empty when there are no messages, and removes it when messages exist", () => {
    const { container, rerender } = render(<Welcome messages={[]} />);
    expect(container.querySelector(".chat-surface")).toHaveAttribute("data-empty", "true");
    rerender(<Welcome messages={[{ id: "one", role: "user", body: "Hello" }]} />);
    expect(container.querySelector(".chat-surface")).not.toHaveAttribute("data-empty");
  });
});
