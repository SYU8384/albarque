import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import { useInboxShortcuts } from "./use-inbox-shortcuts";
import { InboxShortcutHelp } from "./inbox-shortcut-help";
import { availableInboxShortcuts, type InboxShortcutHandlers } from "./inbox-shortcuts";

function Harness({ handlers, enabled = true }: { handlers: InboxShortcutHandlers; enabled?: boolean }) {
  useInboxShortcuts(handlers, enabled);
  return <div>
    <input aria-label="Search mail" type="search" />
    <textarea aria-label="Reply" />
    <div aria-label="Rich reply" contentEditable suppressContentEditableWarning role="textbox" />
    <button type="button">Row</button>
  </div>;
}

afterEach(() => { document.body.innerHTML = ""; });

describe("useInboxShortcuts", () => {
  it("runs handlers from the document and prevents the default", () => {
    const archive = vi.fn();
    render(<Harness handlers={{ archive }} />);
    const event = new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(archive).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("never fires while typing in an input, textarea or rich editor", () => {
    const handlers = { archive: vi.fn(), next: vi.fn(), search: vi.fn(), help: vi.fn() };
    render(<Harness handlers={handlers} />);
    for (const field of [screen.getByLabelText("Search mail"), screen.getByLabelText("Reply"), screen.getByRole("textbox", { name: "Rich reply" })]) {
      for (const key of ["e", "j", "/", "?"]) fireEvent.keyDown(field, { key });
    }
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it("ignores IME composition and modifier chords", () => {
    const archive = vi.fn();
    render(<Harness handlers={{ archive }} />);
    const row = screen.getByRole("button", { name: "Row" });
    fireEvent.keyDown(row, { key: "e", isComposing: true });
    fireEvent.keyDown(row, { key: "e", keyCode: 229 });
    fireEvent.keyDown(row, { key: "e", ctrlKey: true });
    fireEvent.keyDown(row, { key: "e", metaKey: true });
    fireEvent.keyDown(row, { key: "e", altKey: true });
    expect(archive).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: "e" });
    expect(archive).toHaveBeenCalledOnce();
  });

  it("stays quiet while a dialog is open", () => {
    const archive = vi.fn();
    render(<Harness handlers={{ archive }} />);
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: "e" });
    expect(archive).not.toHaveBeenCalled();
    dialog.remove();
    fireEvent.keyDown(document.body, { key: "e" });
    expect(archive).toHaveBeenCalledOnce();
  });

  it("does not listen when shortcuts are off, and stops when turned off", () => {
    const archive = vi.fn();
    const { rerender } = render(<Harness handlers={{ archive }} enabled={false} />);
    fireEvent.keyDown(document.body, { key: "e" });
    expect(archive).not.toHaveBeenCalled();
    rerender(<Harness handlers={{ archive }} enabled />);
    fireEvent.keyDown(document.body, { key: "e" });
    expect(archive).toHaveBeenCalledOnce();
    rerender(<Harness handlers={{ archive }} enabled={false} />);
    fireEvent.keyDown(document.body, { key: "e" });
    expect(archive).toHaveBeenCalledOnce();
  });

  it("uses the latest handlers without re-subscribing", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Harness handlers={{ archive: first }} />);
    rerender(<Harness handlers={{ archive: second }} />);
    fireEvent.keyDown(document.body, { key: "e" });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it("leaves m untouched until mute has a handler", () => {
    render(<Harness handlers={{ mute: undefined }} />);
    const event = new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("InboxShortcutHelp", () => {
  it.each([["en", en], ["ja", ja], ["zh-CN", zh]] as const)("lists the available shortcuts in %s", (locale, messages) => {
    const rows = availableInboxShortcuts({ next: vi.fn(), archive: vi.fn(), markRead: vi.fn(), mute: undefined });
    render(<NextIntlClientProvider locale={locale} messages={messages}>
      <InboxShortcutHelp open rows={rows} onClose={vi.fn()} />
    </NextIntlClientProvider>);
    const strings = messages.inbox.shortcuts;
    expect(screen.getByRole("heading", { name: strings.title })).toBeInTheDocument();
    expect(screen.getByText(strings.actions.next)).toBeInTheDocument();
    expect(screen.getByText(strings.actions.archive)).toBeInTheDocument();
    expect(screen.getByText(strings.actions.markRead)).toBeInTheDocument();
    expect(screen.queryByText(strings.actions.mute)).not.toBeInTheDocument();
  });

  it("closes from its close button", () => {
    const onClose = vi.fn();
    render(<NextIntlClientProvider locale="en" messages={en}>
      <InboxShortcutHelp open rows={availableInboxShortcuts({ help: vi.fn() })} onClose={onClose} />
    </NextIntlClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
