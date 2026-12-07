import React from "react";
import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ToastProvider, useOptionalToast, useToast } from "./Toast";

function Controls() {
  const { toast } = useToast();
  return <><button onClick={() => toast({ tone: "success", body: "Draft discarded." })}>Discard</button><button onClick={() => toast({ tone: "error", body: "Request failed." })}>Fail</button></>;
}
afterEach(() => vi.useRealTimers());
describe("temporary notifications", () => {
  it("keeps the optional handler stable across renders without a provider", () => {
    const { result, rerender } = renderHook(() => useOptionalToast());
    const original = result.current;
    rerender();
    expect(result.current).toBe(original);
  });
  it("expires confirmations at four seconds and errors at six seconds", () => {
    vi.useFakeTimers();
    renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    fireEvent.click(screen.getByRole("button", { name: "Fail" }));
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.getByText("Draft discarded.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Draft discarded.")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Request failed.");
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByText("Request failed.")).not.toBeInTheDocument();
  });
  it("allows immediate manual dismissal", () => {
    renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Draft discarded.")).not.toBeInTheDocument();
  });
});

it("cancels notification expiry timers on unmount", () => {
  vi.useFakeTimers();
  const view = renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
  const before = vi.getTimerCount();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  fireEvent.click(screen.getByRole("button", { name: "Fail" }));
  expect(vi.getTimerCount()).toBe(before + 2);
  view.unmount();
  expect(vi.getTimerCount()).toBe(before);
});
it("pauses expiry while hovered or focused",()=>{
 vi.useFakeTimers();
 renderWithIntl(<ToastProvider><Controls/></ToastProvider>);
 fireEvent.click(screen.getByText("Discard"));
 const toast=screen.getByText("Draft discarded.").closest(".om-toast")!;
 act(()=>vi.advanceTimersByTime(1000));fireEvent.mouseEnter(toast);
 act(()=>vi.advanceTimersByTime(10000));expect(screen.getByText("Draft discarded.")).toBeVisible();
 fireEvent.mouseLeave(toast);act(()=>vi.advanceTimersByTime(2999));expect(screen.getByText("Draft discarded.")).toBeVisible();
 act(()=>vi.advanceTimersByTime(1));expect(screen.queryByText("Draft discarded.")).not.toBeInTheDocument();
});

it("fades during the final 300ms and restores opacity when hovered", () => {
  vi.useFakeTimers();
  renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
  fireEvent.click(screen.getByText("Discard"));
  const notice = screen.getByRole("status");
  act(() => vi.advanceTimersByTime(3699));
  expect(notice).not.toHaveAttribute("data-fading");
  act(() => vi.advanceTimersByTime(1));
  expect(notice).toHaveAttribute("data-fading", "true");
  fireEvent.mouseEnter(notice);
  expect(notice).not.toHaveAttribute("data-fading");
  act(() => vi.advanceTimersByTime(10000));
  expect(notice).toBeInTheDocument();
  fireEvent.mouseLeave(notice);
  act(() => vi.advanceTimersByTime(299));
  expect(notice).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1));
  expect(notice).not.toBeInTheDocument();
});

it("waits for both hover and keyboard focus to leave before resuming", () => {
  vi.useFakeTimers();
  renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
  fireEvent.click(screen.getByText("Discard"));
  const notice = screen.getByRole("status");
  const close = screen.getByRole("button", { name: "Dismiss notification" });
  act(() => vi.advanceTimersByTime(1000));
  fireEvent.mouseEnter(notice);
  fireEvent.focus(close);
  fireEvent.mouseLeave(notice);
  act(() => vi.advanceTimersByTime(10000));
  expect(notice).not.toHaveAttribute("data-fading");
  expect(notice).toBeInTheDocument();
  fireEvent.blur(close);
  act(() => vi.advanceTimersByTime(2700));
  expect(notice).toHaveAttribute("data-fading", "true");
  act(() => vi.advanceTimersByTime(300));
  expect(notice).not.toBeInTheDocument();
});

it("does not resume a hovered toast when keyboard focus leaves", () => {
  vi.useFakeTimers();
  renderWithIntl(<ToastProvider><Controls /></ToastProvider>);
  fireEvent.click(screen.getByText("Discard"));
  const notice = screen.getByRole("status");
  const close = screen.getByRole("button", { name: "Dismiss notification" });
  fireEvent.focus(close);
  fireEvent.mouseEnter(notice);
  fireEvent.blur(close);
  act(() => vi.advanceTimersByTime(10000));
  expect(notice).not.toHaveAttribute("data-fading");
  expect(notice).toBeInTheDocument();
  fireEvent.mouseLeave(notice);
  act(() => vi.advanceTimersByTime(4000));
  expect(notice).not.toBeInTheDocument();
});
