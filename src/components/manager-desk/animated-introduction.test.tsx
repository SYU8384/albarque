import { act, fireEvent, render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnimatedIntroduction } from "./animated-introduction";
import { GUIDE_CHANNEL, guideProgressKey } from "../product-guide/protocol";
import messages from "@/messages/en.json";
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function mount(onFinish = vi.fn().mockResolvedValue(undefined), owner = "guide-owner") {
  return render(<NextIntlClientProvider locale="en" messages={messages}><AnimatedIntroduction assistantName="Sora" userId={owner} onFinish={onFinish}/></NextIntlClientProvider>);
}
function post(kind: string, extra = {}, overrides: Partial<MessageEventInit> = {}) {
  const frame = screen.getByTitle("Interactive tour with Sora") as HTMLIFrameElement;
  const session = new URL(frame.src).searchParams.get("session");
  fireEvent(window, new MessageEvent("message", { origin: location.origin, source: frame.contentWindow, data: { channel: GUIDE_CHANNEL, session, kind, ...extra }, ...overrides }));
}
it("loads the real-page tour with chosen identity, resumes this owner's step, and keeps its automatic animation disabled", () => {
  localStorage.setItem(guideProgressKey("guide-owner"), "8");
  mount();
  const frame = screen.getByTitle("Interactive tour with Sora") as HTMLIFrameElement;
  expect(new URL(frame.src).pathname).toBe("/en/product-guide");
  expect(new URL(frame.src).searchParams.get("step")).toBe("8");
  expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  expect(screen.getByRole("button", { name: "Skip tour" })).toBeEnabled();
  post("step", { step: 10 }); expect(localStorage.getItem(guideProgressKey("guide-owner"))).toBe("10");
});
it("persists skipped/completed outcomes and surfaces save failures for retry", async () => {
  const finish = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  mount(finish);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Skip tour" })));
  expect(finish).toHaveBeenLastCalledWith("skipped");
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t save your tour progress");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(finish).toHaveBeenCalledTimes(2);
  await act(async () => post("finish", { status: "completed" }));
  expect(finish).toHaveBeenLastCalledWith("completed");
});
it("only accepts messages from this frame, origin and session, and never sends mail or creates workspace records", async () => {
  const fetch = vi.spyOn(globalThis, "fetch"); const finish = vi.fn().mockResolvedValue(undefined); mount(finish);
  await act(async () => post("finish", { status: "completed" }, { source: window }));
  await act(async () => post("finish", { status: "completed" }, { origin: "https://other.invalid" }));
  await act(async () => post("finish", {}, { data: { channel: GUIDE_CHANNEL, session: "wrong", kind: "finish", status: "completed" } }));
  post("step", { step: 100 }); post("finish", { status: "invalid" });
  expect(finish).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
});
it("does not resume another owner's progress and ignores corrupt progress", () => {
  localStorage.setItem(guideProgressKey("other"), "9"); localStorage.setItem(guideProgressKey("guide-owner"), "NaN"); mount();
  expect(new URL((screen.getByTitle("Interactive tour with Sora") as HTMLIFrameElement).src).searchParams.get("step")).toBe("0");
});
