import React from "react";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { onManagerComposerKeyDown } from "./manager-composer-keyboard";

afterEach(cleanup);
function mount(disabled = false, readOnly = false) {
  const send = vi.fn();
  render(<form onSubmit={event => { event.preventDefault(); send(); }}>
    <textarea aria-label="Message" onKeyDown={onManagerComposerKeyDown} readOnly={readOnly} />
    <button type="button">Attach</button>
    <button type="submit" disabled={disabled}>Send</button>
  </form>);
  return { send, input: screen.getByRole("textbox") };
}
it("sends exactly once with Ctrl+Enter through the enabled Send button", () => {
  const { send, input } = mount();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(send).toHaveBeenCalledTimes(1);
});
it.each([
  { key: "Enter" },
  { key: "Enter", shiftKey: true },
  { key: "Enter", ctrlKey: true, shiftKey: true },
  { key: "Enter", ctrlKey: true, altKey: true },
  { key: "Enter", ctrlKey: true, isComposing: true },
  { key: "Enter", ctrlKey: true, keyCode: 229 },
  { key: "Enter", ctrlKey: true, repeat: true },
])("does not submit for %j", keys => {
  const { send, input } = mount();
  fireEvent.keyDown(input, keys);
  expect(send).not.toHaveBeenCalled();
});
it.each([[true, false], [false, true]])("respects disabled Send and read-only inputs (%j, %j)", (disabled, readOnly) => {
  const { send, input } = mount(disabled, readOnly);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(send).not.toHaveBeenCalled();
});
