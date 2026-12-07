import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
const mocks = vi.hoisted(() => ({ detail: vi.fn(), generate: vi.fn(), update: vi.fn(), patch: vi.fn(), signature: vi.fn(), refresh: vi.fn(), card: vi.fn() }));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ userId: "owner", workspace: { emailDraftingPreferences: { signatureName: "Shared", languageOverrides: { ja: { signatureName: "共有" }, zh: { signatureName: "中文" } } } }, patchWorkspaceSettings: mocks.patch, updateWorkspaceState: mocks.update, generateDraftForEmailMessage: mocks.generate }) }));
vi.mock("@/components/email/use-mail-accounts", () => ({ useMailAccounts: () => ({ accounts: [{ id: "work", draftingOverrides: { languageOverrides: { ja: { signatureName: "仕事", greeting: "先生" }, zh: { signatureName: "工作" } } } }], refresh: mocks.refresh }) }));
vi.mock("@/lib/api/email-drafts", () => ({ saveAccountSignature: mocks.signature }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageDetail: mocks.detail }));
vi.mock("./inbox/email-message-card", () => ({ EmailMessageCard: (props: import("react").ComponentProps<typeof import("./inbox/email-message-card").EmailMessageCard>) => { mocks.card(props); const { message } = props; const [text, setText] = useState(""); return <article><h2>{message.subject}</h2><textarea aria-label={`Reply ${message.subject}`} value={text} onChange={event => setText(event.target.value)} /></article>; } }));
import BriefingEmailPanel from "./BriefingEmailPanel";
beforeEach(() => {
  mocks.detail.mockReset(); mocks.generate.mockReset();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  mocks.detail.mockImplementation(async (id: string) => ({ id, subject: id, triage: { labels: [] }, drafts: [] }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("briefing email panel", () => {
  it("reads mail without inference, closes with Escape, restores focus and preserves drafts", async () => {
    const close = vi.fn();
    const opener = document.createElement("button"); document.body.append(opener); opener.focus();
    const view = render(<BriefingEmailPanel messageId="one" open onClose={close} />);
    await screen.findByRole("heading", { name: "one" });
    expect(mocks.generate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Reply one"), { target: { value: "Retain this draft" } });
    fireEvent.keyDown(document, { key: "Escape" }); expect(close).toHaveBeenCalledOnce();
    view.rerender(<BriefingEmailPanel messageId="one" open={false} onClose={close} />);
    expect(opener).toHaveFocus();
    view.rerender(<BriefingEmailPanel messageId="one" open onClose={close} />);
    expect(screen.getByLabelText("Reply one")).toHaveValue("Retain this draft");
    view.rerender(<BriefingEmailPanel messageId="two" open onClose={close} />);
    await screen.findByRole("heading", { name: "two" });
    view.rerender(<BriefingEmailPanel messageId="one" open onClose={close} />);
    expect(screen.getByLabelText("Reply one")).toHaveValue("Retain this draft");
    opener.remove();
  });
  it("ignores stale selections and supports unavailable-email retry", async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.detail.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const view = render(<BriefingEmailPanel messageId="old" open onClose={() => {}} />);
    view.rerender(<BriefingEmailPanel messageId="new" open onClose={() => {}} />);
    await screen.findByRole("heading", { name: "new" });
    resolveOld({ id: "old", subject: "Stale result", triage: { labels: [] } });
    await waitFor(() => expect(screen.queryByText("Stale result")).toBeNull());
    mocks.detail.mockRejectedValueOnce(new Error("gone"));
    view.rerender(<BriefingEmailPanel messageId="gone" open onClose={() => {}} />);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "gone" });
  });
});

it.each([undefined, "work"])("saves the reply language at the correct workspace/account scope (%s)", async accountId => {
 mocks.detail.mockResolvedValueOnce({ id: "scope", accountId, subject: "scope", triage: { labels: [] }, drafts: [] });
 render(<BriefingEmailPanel messageId="scope" open onClose={() => {}}/>);
 await screen.findByRole("heading", { name: "scope" });
 const card = mocks.card.mock.calls.at(-1)![0];
 expect(card.draftingPreferences.languageOverrides.ja.signatureName).toBe(accountId ? "仕事" : "共有");
 const signature = { closingPhrase: "敬具", signatureName: "新しい名前" };
 await act(async () => { await card.onSaveForwardSignature(signature, "ja"); });
 if (accountId) {
   expect(mocks.signature).toHaveBeenCalledWith("work", signature, { language: "ja", languageOverrides: { ja: { signatureName: "仕事", greeting: "先生" }, zh: { signatureName: "工作" } } });
 } else {
   expect(mocks.patch).toHaveBeenCalledWith({ emailDraftingPreferences: expect.objectContaining({ signatureName: "Shared", languageOverrides: { ja: signature, zh: { signatureName: "中文" } } }) });
 }
});

it("closes on outside interaction, preserves the draft, and ignores nested modals", async () => {
  const close = vi.fn();
  const view = render(<BriefingEmailPanel messageId="outside" open onClose={close} />);
  const input = await screen.findByLabelText("Reply outside");
  fireEvent.change(input, { target: { value: "Keep my draft" } });
  fireEvent.pointerDown(input);
  expect(close).not.toHaveBeenCalled();
  const modal = document.createElement("dialog");
  modal.setAttribute("open", ""); document.body.append(modal);
  fireEvent.pointerDown(modal);
  expect(close).not.toHaveBeenCalled();
  modal.remove();
  fireEvent.pointerDown(document.body);
  expect(close).toHaveBeenCalledOnce();
  view.rerender(<BriefingEmailPanel messageId="outside" open={false} onClose={close} />);
  view.rerender(<BriefingEmailPanel messageId="outside" open onClose={close} />);
  expect(screen.getByLabelText("Reply outside")).toHaveValue("Keep my draft");
});