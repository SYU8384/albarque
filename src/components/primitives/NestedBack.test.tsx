import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { nestedBack, nestedBackDestinations, nestedBackHref } from "@/lib/nested-back";
import { NestedBackButton, NestedBackLink } from "./NestedBack";

describe("nestedBack", () => {
  it("registers deterministic parents for every route-based drill-down", () => {
    expect(nestedBack("settingsEmail")).toEqual({ label: "Back to Connectors", href: "/settings/connectors" });
    expect(nestedBack("settingsCalendar")).toEqual({ label: "Back to Connectors", href: "/settings/connectors" });
  });

  it("requires stateful drill-downs to declare contextual Back labels", () => {
    expect(nestedBack("categoryManagerList").label).toBe("Back to Categories & Rules");
    expect(nestedBack("categoryManagerProposal").label).toBe("Back to proposed rule");
    expect(nestedBack("inboxMessage").label).toBe("Back to Inbox");
    expect(Object.keys(nestedBackDestinations)).toContain("proposalSourceEmail");
  });
});

describe("NestedBack controls", () => {
  it("renders the registered parent link", () => {
    render(<NestedBackLink destination="settingsEmail" />);
    expect(screen.getByRole("link", { name: "Back to Connectors" })).toHaveAttribute("href", "/settings/connectors");
  });

  it("runs the supplied immediate-parent handler", () => {
    const onBack = vi.fn();
    render(<NestedBackButton destination="categoryManagerList" onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to Categories & Rules" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
