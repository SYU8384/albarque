import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import type { InboxMessageDetail } from "@/lib/types";
import { EmailSourcePreviewSheet } from "./EmailSourcePreviewSheet";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: ({ items }: any) => <p>{items[0]?.bodyText}</p> }));
afterEach(cleanup);
const email = (id: string, sender: string, subject: string, bodyText: string) => ({ id, sender, subject, bodyText }) as unknown as InboxMessageDetail;
it("does not show a cancelled source response under the next selected email", async () => {
  const transport = createMemoryTransport({ email: { messages: [
    email("old", "Previous sender", "Previous email", "Stale source body"),
    email("new", "Current sender", "Current email", "Current source body"),
  ] } });
  // Each email's response is held until the test lets it arrive.
  const oldReply = transport.hold("email.message", (id: string) => id === "old");
  const newReply = transport.hold("email.message", (id: string) => id === "new");
  const onBack = vi.fn();
  const sheet = (emailId: string) => <ProductTransportProvider transport={transport}><EmailSourcePreviewSheet emailId={emailId} onBack={onBack} closeLabel="Close" /></ProductTransportProvider>;
  const view = renderWithIntl(sheet("old"));
  view.rerender(sheet("new"));
  await act(async () => { oldReply.release(); });
  expect(screen.queryByText("Stale source body")).not.toBeInTheDocument();
  expect(screen.queryByText("Previous email")).not.toBeInTheDocument();
  await act(async () => { newReply.release(); });
  expect(screen.getByText("Current source body")).toBeInTheDocument();
});
