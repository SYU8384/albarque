import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { navigateClient } from "@/lib/client-navigation";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import { TodayProjectionControlContext } from "../today/today-projection-context";
import { PrimarySurfaceHost } from "./PrimarySurfaceHost";

vi.mock("next/navigation", () => ({
  usePathname: () => "/manager",
  useSearchParams: () => new URLSearchParams()
}));

vi.mock("./route-surfaces", () => ({
  InboxRouteSurface: () => <div>Inbox client surface</div>,
  KnowledgeRouteSurface: () => <div>Knowledge client surface</div>,
  ObjectRouteSurface: ({ surface }: { surface: string }) => <div>{surface} client surface</div>,
  RelationshipsRouteSurface: () => <div>Relationships client surface</div>,
  ReviewRouteSurface: () => <div>Review client surface</div>
}));

vi.mock("./InboxRouteSurface", () => ({ InboxRouteSurface: ({ active }: {active?:boolean}) => <div data-active={String(active)}>Inbox client surface</div> }));
vi.mock("./LegacyReviewRedirect", () => ({ LegacyReviewRedirect: () => <div>Review client surface</div> }));

vi.mock("./ChatRouteSurface", () => ({
  ChatRouteSurface: () => <div>Manager client surface</div>,
  UpdatesRouteSurface: () => <div>Updates client surface</div>
}));

vi.mock("../today/GlobalTodaySurface", () => ({
  GlobalTodaySurface: () => <div>Today client surface</div>
}));

vi.mock("./CalendarRouteSurface", () => ({ CalendarRouteSurface: () => <div>Calendar client surface</div> }));

vi.mock("./ProjectsSurface", () => ({
  ProjectsSurface: () => <div>Projects client surface</div>
}));

describe("PrimarySurfaceHost", () => {
  it("passes page activity into the retained Inbox",async()=>{
    render(<PrimarySurfaceHost><div>Server route child</div></PrimarySurfaceHost>);
    await screen.findByText("Manager client surface");
    act(()=>navigateClient("/inbox"));expect(await screen.findByText("Inbox client surface")).toHaveAttribute("data-active","true");
    act(()=>navigateClient("/projects"));await screen.findByText("Projects client surface");
    expect(screen.getByText("Inbox client surface")).toHaveAttribute("data-active","false");
    act(()=>navigateClient("/inbox"));expect(screen.getByText("Inbox client surface")).toHaveAttribute("data-active","true");
  });
  beforeEach(() => {
    window.history.replaceState(null, "", "/manager");
  });

  it("retires a legacy Notes visit and leaves later navigation alone", async () => {
    render(<PrimarySurfaceHost><div>Server route child</div></PrimarySurfaceHost>);
    await screen.findByText("Manager client surface");
    act(() => navigateClient("/work?view=notes&legacy=1"));
    expect(await screen.findByText("Knowledge client surface")).toBeVisible();
    expect(window.location.pathname + window.location.search).toBe("/knowledge?view=notes");
    act(() => navigateClient("/inbox"));
    expect(await screen.findByText("Inbox client surface")).toBeVisible();
    expect(window.location.pathname).toBe("/inbox");
    act(() => { window.history.replaceState(null, "", "/knowledge?view=memory"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(screen.getByText("Knowledge client surface")).toBeVisible();
    expect(window.location.search).toBe("?view=memory");
  });

  it("mounts Today on first visit and tells the Today projection whether Today is open", async () => {
    const control = vi.fn();
    render(<TodayProjectionControlContext.Provider value={control}>
      <PrimarySurfaceHost><div>Server route child</div></PrimarySurfaceHost>
    </TodayProjectionControlContext.Provider>);
    await screen.findByText("Manager client surface");
    // The projection runs in the background for the nav badge; the surface itself is not loaded.
    expect(screen.queryByText("Today client surface")).toBeNull();
    expect(control).toHaveBeenLastCalledWith({ open: false });
    act(() => navigateClient("/today"));
    expect(await screen.findByText("Today client surface")).toBeVisible();
    expect(control).toHaveBeenLastCalledWith({ open: true });
    act(() => navigateClient("/inbox"));
    await screen.findByText("Inbox client surface");
    expect(control).toHaveBeenLastCalledWith({ open: false });
  });

  it("opens Global Today as a persistent primary surface", async () => {
    render(<PrimarySurfaceHost><div>Server route child</div></PrimarySurfaceHost>);
    await screen.findByText("Manager client surface");
    act(() => navigateClient("/today"));
    expect(await screen.findByText("Today client surface")).toBeVisible();
    expect(screen.getByText("Today client surface").closest("section")).toHaveAttribute("data-primary-surface", "today");
    act(() => navigateClient("/updates"));
    expect(await screen.findByText("Updates client surface")).toBeVisible();
    expect(screen.getByText("Today client surface")).not.toBeVisible();
    act(() => navigateClient("/projects?project=paper"));
    expect(await screen.findByText("Projects client surface")).toBeVisible();
    expect(screen.getByText("Today client surface")).not.toBeVisible();
    act(() => navigateClient("/calendar"));
    expect(await screen.findByText("Calendar client surface")).toBeVisible();
    expect(screen.getByText("Projects client surface")).not.toBeVisible();
  });

  it("switches the visible primary surface without remounting the route child", async () => {
    render(
      <PrimarySurfaceHost>
        <div>Server route child</div>
      </PrimarySurfaceHost>
    );

    expect(await screen.findByText("Manager client surface")).toBeVisible();
    const managerSurface = screen.getByText("Manager client surface").closest("section");
    expect(managerSurface).toHaveClass("om-primary-surface");
    expect(managerSurface).not.toHaveAttribute("hidden");
    expect(screen.queryByText("Server route child")).toBeNull();

    act(() => navigateClient("/updates"));
    expect(await screen.findByText("Updates client surface")).toBeVisible();
    expect(managerSurface).toHaveAttribute("hidden");
    act(() => navigateClient("/inbox"));

    expect(await screen.findByText("Inbox client surface")).toBeVisible();
    const inboxSurface = screen.getByText("Inbox client surface").closest("section");
    expect(inboxSurface).toHaveClass("om-primary-surface");
    expect(inboxSurface).not.toHaveAttribute("hidden");
    expect(managerSurface).toHaveAttribute("hidden");
    expect(screen.getByText("Manager client surface")).not.toBeVisible();

    act(() => {
      window.history.replaceState(null, "", "/manager");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(screen.getByText("Manager client surface")).toBeVisible();
    expect(screen.getByText("Inbox client surface")).not.toBeVisible();
  });
});
