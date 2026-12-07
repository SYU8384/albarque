import { expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
const m = vi.hoisted(() => ({ state: "pending", ensure: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useOptionalManagerWorkspace: () => ({ workspaceContentState: m.state, ensureWorkspaceContent: m.ensure }) }));
import { WorkspaceContentBoundary } from "./WorkspaceContentBoundary";
it("shows loading and retry without rendering a false empty child or replacing siblings", () => {
  const Child = vi.fn(() => <p>Loaded notes</p>);
  function View() { return <><input aria-label="Retained draft" defaultValue="draft text" /><WorkspaceContentBoundary><Child /></WorkspaceContentBoundary></>; }
  const view = renderWithIntl(<View />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  expect(Child).not.toHaveBeenCalled();
  m.state = "failed"; view.rerender(<View />);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load this page");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(m.ensure).toHaveBeenCalled();
  m.state = "loaded"; view.rerender(<View />);
  expect(screen.getByText("Loaded notes")).toBeVisible();
  expect(screen.getByLabelText("Retained draft")).toHaveValue("draft text");
});
