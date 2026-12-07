import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRef, useState } from "react";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import type { SavedReply } from "@/lib/email-saved-replies";
import { EmailFormatEditor } from "@/components/manager-workspace/inbox/email-format-editor";
import { SavedRepliesMenu, insertIntoTextarea } from "./saved-replies";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
let users = 0;
const seed: SavedReply[] = [
  { id: "thanks", accountId: null, language: null, name: "Thanks", body: "Thanks {name}, I'll reply by Friday.", position: 0, updatedAt: "2026-12-06T00:00:00Z" },
  { id: "mine", accountId: ACCOUNT, language: null, name: "Mailbox reply", body: "From this mailbox.", position: 1, updatedAt: "2026-12-06T00:00:00Z" },
  { id: "elsewhere", accountId: OTHER, language: null, name: "Other mailbox", body: "Not here.", position: 2, updatedAt: "2026-12-06T00:00:00Z" },
];

function wrap(ui: React.ReactNode, replies = seed) {
  const transport = createMemoryTransport({ emailTools: { savedReplies: replies } });
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><ProductTransportProvider transport={transport}>{ui}</ProductTransportProvider></NextIntlClientProvider>);
  return transport;
}

function ReplyHarness({ userId, initial, recipientName }: { userId: string; initial: string; recipientName?: string }) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  return <>
    <textarea aria-label="Reply" ref={ref} value={text} onChange={event => setText(event.target.value)} />
    <SavedRepliesMenu userId={userId} accountId={ACCOUNT} recipientName={recipientName} text={text} onInsert={inserted => insertIntoTextarea(ref, text, setText, inserted)} />
  </>;
}

async function openMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Saved replies" }));
  fireEvent.click(screen.getByRole("button", { name: "Saved replies" }));
  await screen.findByRole("menuitem", { name: "Insert saved reply Thanks" });
}

describe("SavedRepliesMenu in the reply composer", () => {
  it("does not load replies until the menu is used", () => {
    const transport = wrap(<ReplyHarness userId={`menu-${++users}`} initial="" />);
    expect(transport.callsOf("emailTools.savedReplies.list")).toHaveLength(0);
  });

  it("offers shared and this mailbox's replies and inserts at the caret with the recipient's name", async () => {
    wrap(<ReplyHarness userId={`menu-${++users}`} initial="Hi Dana,Best" recipientName="Dana Lee" />);
    const reply = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
    reply.setSelectionRange(8, 8);
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Insert saved reply Mailbox reply" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Other mailbox/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Insert saved reply Thanks" }));
    expect(reply.value).toBe("Hi Dana,\n\nThanks Dana Lee, I'll reply by Friday.\nBest");
    await waitFor(() => expect(reply.selectionStart).toBe(8 + 2 + "Thanks Dana Lee, I'll reply by Friday.".length));
  });

  it("keeps {name} when the recipient is unknown, so the send guard blocks it", async () => {
    wrap(<ReplyHarness userId={`menu-${++users}`} initial="" />);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Insert saved reply Thanks" }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" }).value).toBe("Thanks {name}, I'll reply by Friday.");
  });

  it("saves the current text as a saved reply for this mailbox", async () => {
    const transport = wrap(<ReplyHarness userId={`menu-${++users}`} initial={"Sounds good, see you then.\nMore"} />);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as saved reply…" }));
    const name = screen.getByRole("textbox", { name: "Saved reply name" });
    expect(name).toHaveValue("Sounds good, see you then.");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved “Sounds good, see you then.”.");
    expect(transport.callsOf("emailTools.savedReplies.create")[0]?.args[0]).toMatchObject({ name: "Sounds good, see you then.", body: "Sounds good, see you then.\nMore", accountId: ACCOUNT });
  });

  it("hides itself when saved replies are not available", async () => {
    const transport = wrap(<ReplyHarness userId={`menu-${++users}`} initial="" />);
    transport.emailTools.savedReplies.list = async () => ({ ok: true, status: 200, value: { enabled: false, replies: [] } });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Saved replies" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saved replies" })).toBeNull());
  });
});

describe("Saved replies in the new-mail editor", () => {
  it("inserts through the editor's own replace helper at the caret", async () => {
    function Compose() {
      const [value, setValue] = useState("Hello,\n");
      return <EmailFormatEditor value={value} onChange={setValue} placeholder="Write" disabled={false}
        savedReplies={{ userId: `compose-${users}`, accountId: null, recipientName: "Kai" }} />;
    }
    users += 1;
    wrap(<Compose />);
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    editor.setSelectionRange(7, 7);
    expect(screen.getByRole("group", { name: "Message formatting" })).toContainElement(screen.getByRole("button", { name: "Saved replies" }));
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: /Mailbox reply/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Insert saved reply Thanks" }));
    await waitFor(() => expect(editor.value).toBe("Hello,\nThanks Kai, I'll reply by Friday."));
  });
});
