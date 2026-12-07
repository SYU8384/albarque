import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { MoreHorizontal } from "lucide-react";
import { ActionMenu } from "./action-menu";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function mockRect(element: HTMLElement, value: DOMRect) {
  element.getBoundingClientRect = vi.fn(() => value);
}

function setup(triggerRect: DOMRect) {
  const onSelect = vi.fn();
  render(
    <ActionMenu
      className="om-card-more-menu"
      label="More"
      viewportAnchor="end"
      items={[
        {
          key: "delete",
          label: "Delete",
          className: "om-button om-email-card-action",
          onSelect,
        },
      ]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "More" });
  const menu = screen.getByRole("menu", { hidden: true });
  mockRect(trigger, triggerRect);
  mockRect(menu, rect(0, 0, 240, 280));
  return { trigger, menu, onSelect };
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

it("opens directly below and right-aligned to the More trigger", async () => {
  const { trigger, menu, onSelect } = setup(rect(300, 100, 60, 32));
  fireEvent.click(trigger);
  await waitFor(() => {
    expect(menu).toHaveStyle({
      position: "fixed",
      visibility: "visible",
      left: "120px",
      top: "136px",
    });
  });
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(onSelect).toHaveBeenCalledOnce();
});

it("clamps horizontally and flips above the trigger near viewport edges", async () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 300 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 740 });
  const { trigger, menu } = setup(rect(4, 690, 40, 32));
  fireEvent.click(trigger);
  await waitFor(() => {
    expect(menu).toHaveStyle({ left: "8px", top: "406px" });
  });
});

it("keeps the compact action sheet open during viewport changes", () => {
  render(
    <ActionMenu
      compact
      label="More"
      viewportAnchor="end"
      items={[{ key: "details", label: "Details", className: "om-button", onSelect: vi.fn() }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  const dialog = screen.getByRole("dialog", { name: "More actions" });
  expect(dialog).toBeVisible();
  act(() => {
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
  });
  expect(dialog).toBeVisible();
});

it("keeps the icon-only trigger named, with a tooltip and focus restoration", () => {
  render(<ActionMenu iconOnly icon={<MoreHorizontal aria-hidden="true" />} label="More"
    items={[{ key: "details", label: "Details", className: "om-button", onSelect: vi.fn() }]} />);
  const trigger = screen.getByRole("button", { name: "More" });
  expect(trigger).toHaveAttribute("title", "More");
  expect(trigger).toHaveTextContent("");
  expect(trigger.querySelector("svg")).not.toBeNull();
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("menuitem", { name: "Details" })).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(trigger).toHaveFocus();
});
