import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ToastProvider } from "@/components/primitives/Toast";
import { EmailSendSafetyProvider } from "./EmailSendSafetyProvider";
import { useEmailSendSafety } from "./email-send-safety-context";
import { EMAIL_SEND_QUEUED_EVENT, EMAIL_SEND_SETTLED_EVENT } from "@/lib/email-send-events";
import type { QueuedEmailSend } from "@/lib/email-send-queue";

const queue = vi.hoisted(() => ({ list: vi.fn(), cancel: vi.fn(), get: vi.fn(), release: vi.fn() }));
// The real transport is stable across renders; so is this one.
const transport = vi.hoisted(() => ({ emailTools: { sendQueue: queue } }));
vi.mock("@/lib/product-transport/context", () => ({ useProductTransport: () => transport }));
vi.mock("@/lib/mailbox-cache", () => ({ invalidateMailboxCaches: vi.fn() }));

const ok = <T,>(value: T) => ({ ok: true as const, value });
const immediate = (overrides: Partial<QueuedEmailSend> = {}): QueuedEmailSend => {
  const at = new Date(Date.now() + 10_000).toISOString();
  return { id: "s1", draftId: "d1", subject: "Re: Budget", sendAt: at, undoUntil: at, state: "pending", completedAt: null, ...overrides };
};

function Probe() {
  const safety = useEmailSendSafety();
  return <p data-testid="probe">{safety.isSending("d1") ? "d1 sending" : "d1 idle"}</p>;
}
function renderProvider() {
  return renderWithIntl(<ToastProvider><EmailSendSafetyProvider userId="owner"><Probe /></EmailSendSafetyProvider></ToastProvider>);
}
function queued(send: QueuedEmailSend, ownerId = "owner") {
  act(() => { window.dispatchEvent(new CustomEvent(EMAIL_SEND_QUEUED_EVENT, { detail: { ownerId, send } })); });
}
function refreshStatus() {
  act(() => { window.dispatchEvent(new Event("om-email-send-status-needed")); });
}
const settled = vi.fn();
const onSettled = (event: Event) => settled((event as CustomEvent).detail.send);

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  queue.list.mockResolvedValue(ok({ enabled: true, sends: [] }));
  queue.cancel.mockResolvedValue(ok({}));
  window.addEventListener(EMAIL_SEND_SETTLED_EVENT, onSettled);
});
afterEach(() => { window.removeEventListener(EMAIL_SEND_SETTLED_EVENT, onSettled); vi.useRealTimers(); });

it("shows an Undo toast for an immediate send instead of a pending-sends panel row", async () => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  queued(immediate());
  expect(screen.getByText("Sending email…")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Pending email sends" })).not.toBeInTheDocument();
  expect(screen.getByTestId("probe")).toHaveTextContent("d1 sending");
});

it("cancels through the queue on Undo and reports it as undone, not as an error", async () => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  const send = immediate();
  queued(send);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(queue.cancel).toHaveBeenCalledWith("s1"));
  const notice = await screen.findByText("Send undone. Your draft is saved.");
  expect(notice.closest(".om-toast")).toHaveAttribute("role", "status");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", draftId: "d1", state: "cancelled" }));
  expect(screen.getByTestId("probe")).toHaveTextContent("d1 idle");
});

it("explains when Undo is too late", async () => {
  queue.cancel.mockResolvedValue({ ok: false, status: 409 });
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  queued(immediate());
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText(/Could not undo/)).toBeInTheDocument();
  expect(settled).not.toHaveBeenCalled();
});

it("removes the Undo toast when the undo window closes, even while hovered", async () => {
  vi.useFakeTimers();
  renderProvider();
  await act(async () => { await Promise.resolve(); });
  queued(immediate());
  fireEvent.mouseEnter(screen.getByText("Sending email…").closest(".om-toast")!);
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it("keeps scheduled sends in the pending-sends panel without an Undo toast", async () => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  queued(immediate({ id: "s2", draftId: "d2", sendAt: new Date(Date.now() + 86_400_000).toISOString() }));
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  const panel = screen.getByRole("region", { name: "Pending email sends" });
  expect(within(panel).getByRole("button", { name: /Cancel send/ })).toBeInTheDocument();
});

it("ignores sends queued for another user", async () => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  queued(immediate(), "someone-else");
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it.each([
  ["completed", "Email sent.", "status"],
  ["failed", "Sending failed. Your draft is saved; review it before trying again.", "alert"],
] as const)("reads the final state once a send leaves the queue: %s", async (state, message, role) => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  const send = immediate();
  queued(send);
  queue.get.mockResolvedValue(ok({ send: { ...send, state, completedAt: new Date().toISOString() } }));
  refreshStatus();
  await waitFor(() => expect(queue.get).toHaveBeenCalledWith("s1", expect.anything()));
  const notice = await screen.findByText(message);
  expect(notice.closest(".om-toast")).toHaveAttribute("role", role);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", state }));
  expect(screen.getByTestId("probe")).toHaveTextContent("d1 idle");
});

it("keeps watching while the final state cannot be read", async () => {
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  const send = immediate();
  queued(send);
  queue.get.mockResolvedValue({ ok: false, status: 503 });
  refreshStatus();
  await waitFor(() => expect(queue.get).toHaveBeenCalled());
  expect(settled).not.toHaveBeenCalled();
  queue.get.mockResolvedValue(ok({ send: { ...send, state: "completed" } }));
  refreshStatus();
  await waitFor(() => expect(settled).toHaveBeenCalledWith(expect.objectContaining({ state: "completed" })));
});

it("does nothing when delayed sending is off", async () => {
  queue.list.mockResolvedValue(ok({ enabled: false, sends: [] }));
  renderProvider();
  await waitFor(() => expect(queue.list).toHaveBeenCalled());
  refreshStatus();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Pending email sends" })).not.toBeInTheDocument();
  expect(queue.get).not.toHaveBeenCalled();
  expect(settled).not.toHaveBeenCalled();
});

const held = () => immediate({ id: "h1", sendAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), undoUntil: new Date(Date.now() - 3 * 3_600_000).toISOString(), state: "held" });

it("offers Send now and Keep as draft for a send that missed its time while the app was closed", async () => {
  queue.list.mockResolvedValue(ok({ enabled: true, sends: [held()] }));
  renderProvider();
  const panel = await screen.findByRole("region", { name: "Pending email sends" });
  expect(within(panel).getByText(/Not sent: Albarque was closed at the scheduled time/)).toBeInTheDocument();
  expect(within(panel).queryByRole("button", { name: /Cancel send/ })).not.toBeInTheDocument();
  expect(within(panel).getByRole("button", { name: "Send now" })).toBeInTheDocument();
  expect(within(panel).getByRole("button", { name: "Keep as draft" })).toBeInTheDocument();
});

it("sends a held message on Send now and announces the outcome once", async () => {
  queue.list.mockResolvedValueOnce(ok({ enabled: true, sends: [held()] }));
  queue.release.mockResolvedValue(ok({ send: { ...held(), state: "completed", completedAt: new Date().toISOString() } }));
  renderProvider();
  fireEvent.click(await screen.findByRole("button", { name: "Send now" }));
  await waitFor(() => expect(queue.release).toHaveBeenCalledWith("h1"));
  expect(await screen.findByText("Email sent.")).toBeInTheDocument();
  expect(settled).toHaveBeenCalledTimes(1);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: "h1", state: "completed" }));
});

it("keeps a held message as a draft through the queue's cancel", async () => {
  queue.list.mockResolvedValueOnce(ok({ enabled: true, sends: [held()] }));
  renderProvider();
  fireEvent.click(await screen.findByRole("button", { name: "Keep as draft" }));
  await waitFor(() => expect(queue.cancel).toHaveBeenCalledWith("h1"));
  await waitFor(() => expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: "h1", state: "cancelled" })));
  expect(queue.release).not.toHaveBeenCalled();
});

it("says so when a held send cannot be updated", async () => {
  queue.list.mockResolvedValue(ok({ enabled: true, sends: [held()] }));
  queue.release.mockResolvedValue({ ok: false, status: 409 });
  renderProvider();
  fireEvent.click(await screen.findByRole("button", { name: "Send now" }));
  expect(await screen.findByText(/Could not update this send/)).toBeInTheDocument();
});
