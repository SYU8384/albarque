import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useDurableChatComposer } from "./use-durable-chat-composer";
afterEach(() => { cleanup(); sessionStorage.clear(); });

it("preserves edits even when a draft is changed back to its original text", () => {
  const { result } = renderHook(() => useDurableChatComposer("draft"));
  act(() => result.current.setDraft("Submitted"));
  const submitted = result.current.snapshot();
  act(() => { result.current.setDraft("New text"); result.current.setDraft("Submitted"); result.current.clearSubmitted(submitted); });
  expect(result.current.draft).toBe("Submitted");
  expect(sessionStorage.getItem("draft")).toBe("Submitted");
});
it("clears an unchanged accepted revision and appends notes to current edits", () => {
  const { result } = renderHook(() => useDurableChatComposer("draft"));
  act(() => result.current.setDraft("Submitted"));
  const submitted = result.current.snapshot();
  act(() => result.current.clearSubmitted(submitted));
  expect(result.current.draft).toBe("");
  act(() => { result.current.setDraft("New text"); result.current.appendNotes(submitted, "Notes"); });
  expect(result.current.draft).toBe("New text\n\nNotes");
  expect(() => result.current.appendNotes(submitted, "X".repeat(24000))).toThrow("Notes too long");
});
it("isolates scope changes from late submission and attachment results", () => {
  const { result, rerender } = renderHook(({ scope }) => useDurableChatComposer(scope), { initialProps: { scope: "one" } });
  act(() => result.current.setDraft("First"));
  const old = result.current.snapshot();
  sessionStorage.setItem("two", "Second"); rerender({ scope: "two" });
  act(() => { result.current.clearSubmitted(old); result.current.appendNotes(old, "Late notes"); });
  expect(result.current.draft).toBe("Second");
  expect(sessionStorage.getItem("one")).toBe("First");
});
