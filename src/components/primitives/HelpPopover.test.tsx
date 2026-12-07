import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { HelpPopover } from "./HelpPopover";

function Example({ inline = false }: { inline?: boolean }) {
  return <><HelpPopover label="Help" inline={inline}><p>Explanation</p></HelpPopover><button>Next</button></>;
}
describe.each([false, true])("HelpPopover inline=%s", inline => {
  it("previews on hover/focus and dismisses with Escape", () => {
    render(<Example inline={inline} />);
    const button = screen.getByRole("button", { name: "Help" });
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(screen.getByRole("dialog", { name: "Help" })).toHaveTextContent("Explanation");
    fireEvent.pointerLeave(button);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.focus(button);
    expect(button).toHaveAttribute("aria-controls", screen.getByRole("dialog").id);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("pins by click/tap, toggles, and dismisses on outside pointer or focus", async () => {
    const user = userEvent.setup();
    render(<Example inline={inline} />);
    const button = screen.getByRole("button", { name: "Help" });
    await user.click(button);
    fireEvent.pointerLeave(button);
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.click(button);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(button);
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(button);
    await user.tab();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("dismisses on viewport changes", () => {
    render(<Example inline={inline} />);
    const button = screen.getByRole("button", { name: "Help" });
    fireEvent.click(button);
    fireEvent.resize(window);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(button);
    fireEvent.scroll(window);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
