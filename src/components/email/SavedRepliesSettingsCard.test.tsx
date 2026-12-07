import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import type { SavedReply } from "@/lib/email-saved-replies";
import { SavedRepliesSettingsCard } from "./SavedRepliesSettingsCard";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
let users = 0;
const reply = (id: string, patch: Partial<SavedReply> = {}): SavedReply =>
  ({ id, accountId: null, language: null, name: id, body: `${id} text`, position: 0, updatedAt: "2026-12-06T00:00:00Z", ...patch });

function renderCard(seed: SavedReply[], accountId: string | null = null, locale: "en" | "ja" | "zh-CN" = "en") {
  const transport = createMemoryTransport({ emailTools: { savedReplies: seed } });
  const userId = `settings-user-${++users}`;
  render(
    <NextIntlClientProvider locale={locale} messages={{ en, ja, "zh-CN": zh }[locale]} timeZone="UTC">
      <ProductTransportProvider transport={transport}>
        <SavedRepliesSettingsCard userId={userId} accountId={accountId} accountEmail={accountId ? "me@example.org" : undefined} />
      </ProductTransportProvider>
    </NextIntlClientProvider>,
  );
  return { transport, userId };
}

describe("SavedRepliesSettingsCard", () => {
  it("lists only the chosen scope's replies, in their saved order", async () => {
    renderCard([reply("Second", { position: 1 }), reply("First", { position: 0 }), reply("Mailbox", { accountId: ACCOUNT })].sort((a, b) => a.position - b.position));
    const list = await screen.findByRole("list", { name: "Saved replies" });
    expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual([expect.stringContaining("First"), expect.stringContaining("Second")]);
    expect(within(list).queryByText("Mailbox")).toBeNull();
    expect(screen.getByText("These replies are offered in every mail account.")).toBeInTheDocument();
    expect(screen.getByText("3 of 50 saved replies")).toBeInTheDocument();
  });

  it("adds a reply to the mailbox scope and explains {name}", async () => {
    const { transport } = renderCard([reply("Shared")], ACCOUNT);
    expect(await screen.findByText("No saved replies here yet.")).toBeInTheDocument();
    expect(screen.getByText(/only when you write from me@example.org/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add saved reply" }));
    const form = screen.getByRole("form", { name: "New saved reply" });
    expect(within(form).getByText(/\{name\} becomes the recipient's name/)).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Follow up" } });
    fireEvent.change(within(form).getByLabelText("Text"), { target: { value: "Hi {name}, following up." } });
    fireEvent.change(within(form).getByLabelText("Language (optional)"), { target: { value: "en" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved “Follow up”.");
    expect(transport.callsOf("emailTools.savedReplies.create")[0]?.args[0]).toMatchObject({ name: "Follow up", body: "Hi {name}, following up.", accountId: ACCOUNT, language: "en", position: 0, expectedOwnerId: expect.stringMatching(/^settings-user-/) });
    expect(within(screen.getByRole("list", { name: "Saved replies" })).getByText("Follow up")).toBeInTheDocument();
  });

  it("edits, reorders and deletes after confirmation", async () => {
    const { transport } = renderCard([reply("Alpha", { position: 0 }), reply("Beta", { position: 1 })]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Alpha" }));
    const form = screen.getByRole("form", { name: "Edit saved reply" });
    fireEvent.change(within(form).getByLabelText("Text"), { target: { value: "Updated text" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await screen.findByText("Updated text");
    expect(transport.callsOf("emailTools.savedReplies.update")[0]?.args).toEqual(["Alpha", expect.objectContaining({ body: "Updated text", position: 0, accountId: null })]);

    fireEvent.click(screen.getByRole("button", { name: "Move Alpha down" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Saved replies" })).getAllByRole("listitem")[0]).toHaveTextContent("Beta"));
    expect(transport.callsOf("emailTools.savedReplies.update").slice(1).map(call => [call.args[0], (call.args[1] as { position: number }).position])).toEqual([["Beta", 0], ["Alpha", 1]]);

    fireEvent.click(screen.getByRole("button", { name: "Delete Beta" }));
    expect(transport.callsOf("emailTools.savedReplies.remove")).toHaveLength(0);
    fireEvent.click(within(screen.getByRole("group", { name: "Delete “Beta”?" })).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Deleted “Beta”.")).toBeInTheDocument();
    expect(transport.callsOf("emailTools.savedReplies.remove")[0]?.args[0]).toBe("Beta");
  });

  it("stops adding at 50 replies", async () => {
    renderCard(Array.from({ length: 50 }, (_, index) => reply(`R${index}`, { position: index })));
    expect(await screen.findByText("50 of 50 saved replies")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add saved reply" })).toBeDisabled();
  });

  it.each([["ja", "定型返信を追加"], ["zh-CN", "添加常用回复"]] as const)("is translated in %s", async (locale, add) => {
    renderCard([], null, locale);
    expect(await screen.findByRole("button", { name: add })).toBeInTheDocument();
  });
});
