import { NextIntlClientProvider } from "next-intl";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreferencesProvider } from "@/lib/hooks/usePreferences";
import enMessages from "@/messages/en.json";
import { useState, type ReactNode } from "react";
import { TodayUnseenCountContext } from "../today/today-projection-context";
import { AppShell, hasClientNavigationPathMismatch } from "./AppShell";
import { NavigationSections } from "./Sidebar";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "../manager-workspace/ManagerWorkspaceProvider";
import { clearInboxCacheForUser } from "../manager-workspace/inbox-cache";
import { initialWorkspace } from "@/lib/sample-workspace";
import { inboxChipStorageKey, saveInboxChipSelections } from "../manager-workspace/inbox/inbox-startup";
import { regularMailStatuses } from "@/lib/inbox-query";
import { runBulkMessageAction, runEmailMessageCommand } from "@/lib/api/email-messages";
import type { Workspace } from "@/lib/types";

const commonMessages = enMessages.common;
const inboxBadgeUrl = "/api/email/inbox/counts?workflow=suggestions&workflow=important&includeOutgoing=true&conversations=true&bundle=true";

const navigationMocks = vi.hoisted(() => ({
  prefetch: vi.fn(),
  push: vi.fn(),
  pathname: "/manager"
}));

const navigationCounts = vi.hoisted(() => ({ updates: 0 }));
vi.mock("./Sidebar", async () => {
  const actual = await vi.importActual<typeof import("./Sidebar")>("./Sidebar");
  return {
    ...actual,
    NavigationSections: (props: React.ComponentProps<typeof actual.NavigationSections>) => {
      navigationCounts.updates = props.counts?.updates ?? 0;
      return <actual.NavigationSections {...props} />;
    }
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: navigationMocks.prefetch, push: navigationMocks.push }),
  usePathname: () => navigationMocks.pathname
}));

function mockMatchMedia(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    media: "(min-width: 1024px)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn()
  }));
}

function makeManagerValue(workspaceOverrides: Partial<Workspace> = {}): ManagerWorkspaceValue {
  const workspace: Workspace = {
    ...initialWorkspace,
    onboardingComplete: true,
    ...workspaceOverrides
  };
  return {
    userId: "user-1",
    workspace,
    loadedWorkspace: workspace
  } as ManagerWorkspaceValue;
}

// The nav badge reads the Today projection's unseen count from context.
let setTodayBadge: (badge: { owner: string; count: number }) => void = () => {};
function TodayBadgeSource({ children }: { children: ReactNode }) {
  const [badge, setBadge] = useState<{ owner: string; count: number }>();
  setTodayBadge = setBadge;
  return <TodayUnseenCountContext.Provider value={badge}>{children}</TodayUnseenCountContext.Provider>;
}

function renderShell(manager?: ManagerWorkspaceValue) {
  const shell = (
    <TodayBadgeSource>
      <AppShell>
        <div>Shell content</div>
      </AppShell>
    </TodayBadgeSource>
  );
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <PreferencesProvider>
        {manager ? (
          <ManagerWorkspaceContext.Provider value={manager}>
            {shell}
          </ManagerWorkspaceContext.Provider>
        ) : shell}
      </PreferencesProvider>
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  window.history.replaceState(null, "", "/manager");
  navigationMocks.prefetch.mockClear();
  navigationMocks.push.mockClear();
  navigationMocks.pathname = "/manager";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ isAdmin: false }), { status: 200 })));
});

afterEach(() => {
  clearInboxCacheForUser("user-1");
  window.localStorage.removeItem(inboxChipStorageKey("user-1", ""));
  vi.unstubAllGlobals();
});

describe("Marketplace retirement", () => {
  it("keeps the regular navigation available without Marketplace entries", () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <NavigationSections active="today" onSelect={vi.fn()} />
      </NextIntlClientProvider>
    );

    const workspace = screen.getByRole("navigation", { name: "Primary workspace functions" });
    expect(within(workspace).getByRole("button", { name: enMessages.nav.today })).toBeVisible();
    // Inbox has its own Mail section, apart from the workspace pages.
    const mail = screen.getByRole("navigation", { name: enMessages.nav.mailSection });
    expect(within(mail).getByRole("button", { name: enMessages.nav.inbox })).toBeVisible();
    expect(screen.queryByRole("button", { name: /marketplace/i })).not.toBeInTheDocument();
  });
});

describe("AppShell navigation toggle", () => {
  it.each(["/today", "/projects", "/calendar", "/settings/account", "/inbox", "/inbox/mailing-lists"])("uses the expected button density on %s", (pathname) => {
    navigationMocks.pathname = pathname;
    window.history.replaceState(null, "", pathname);
    renderShell();
    expect(document.querySelector(".om-app-shell")).toHaveAttribute("data-button-density", pathname.startsWith("/inbox") ? "inbox" : "compact");
  });

  it("opens Manager directly from the logo through client navigation", async () => {
    renderShell();
    const logo = screen.getByRole("link", { name: commonMessages.brandHome });
    expect(logo).toHaveAttribute("href", "/manager");
    const listener = vi.fn();
    window.addEventListener("albarque:client-navigation", listener);
    try {
      await userEvent.click(logo);
      expect(listener).toHaveBeenCalledOnce();
      expect(window.location.pathname).toBe("/manager");
      expect(navigationMocks.push).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("albarque:client-navigation", listener);
    }
  });

  it("detects when native primary-surface navigation has diverged from the App Router pathname", () => {
    expect(hasClientNavigationPathMismatch("/manager", "/inbox")).toBe(true);
    expect(hasClientNavigationPathMismatch("/inbox", "/inbox")).toBe(false);
    expect(hasClientNavigationPathMismatch(null, "/inbox")).toBe(false);
  });

  it("collapses the desktop sidebar instead of opening the duplicate drawer", async () => {
    mockMatchMedia(true);
    const user = userEvent.setup();
    const { container } = renderShell();

    await user.click(screen.getByRole("button", { name: commonMessages.openMenu }));

    expect(container.querySelector(".om-app-shell")).toHaveClass("om-app-shell-sidebar-collapsed");
    expect(container.querySelector(".om-app-shell > .om-sidebar")).toHaveAttribute("data-collapsed", "true");
    expect(container.querySelector(".om-drawer")).toBeNull();
  });

  it("opens the navigation drawer on mobile", async () => {
    mockMatchMedia(false);
    const user = userEvent.setup();
    const { container } = renderShell();
    const trigger = screen.getByRole("button", { name: commonMessages.openMenu });

    await user.click(trigger);

    expect(container.querySelector(".om-app-shell")).not.toHaveClass("om-app-shell-sidebar-collapsed");
    expect(container.querySelector(".om-app-shell > .om-sidebar")).toHaveAttribute("data-collapsed", "false");
    expect(container.querySelector(".om-drawer")).toHaveAttribute("data-open", "true");
    expect(container.querySelector(".om-drawer .om-sidebar")).toBeNull();
    expect(container.querySelector(".om-mobile-tabs")).toBeNull();
    expect(within(container.querySelector(".om-drawer") as HTMLElement).getByRole("button", { name: "Calendar" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Close navigation" })).toHaveFocus());

    await user.keyboard("{Escape}");

    expect(container.querySelector(".om-drawer")).toBeNull();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("navigates to secondary destinations from the drawer and closes it", async () => {
    mockMatchMedia(false);
    const user = userEvent.setup();
    const { container } = renderShell();

    await user.click(screen.getByRole("button", { name: commonMessages.openMenu }));
    await user.click(within(container.querySelector(".om-drawer") as HTMLElement).getByRole("button", { name: "Calendar" }));

    expect(window.location.pathname).toBe("/calendar");
    expect(navigationMocks.push).not.toHaveBeenCalled();
    expect(container.querySelector(".om-drawer")).toBeNull();
  });

  it("does not issue route-prefetch requests for client-owned primary surfaces", async () => {
    mockMatchMedia(true);
    renderShell();

    await waitFor(() => expect(navigationMocks.prefetch).toHaveBeenCalledWith("/settings/email/categories"));
    expect(navigationMocks.prefetch).not.toHaveBeenCalledWith("/inbox");
    expect(navigationMocks.prefetch).not.toHaveBeenCalledWith("/manager");
    expect(navigationMocks.prefetch).not.toHaveBeenCalledWith("/proposals");
    expect(navigationMocks.prefetch).not.toHaveBeenCalledWith("/work");
  });

  it.each([false, true])("warms the visible Inbox query with saved filters present: %s", async (savedFilters) => {
    if (savedFilters) saveInboxChipSelections("user-1", "", ["important"], ["!github", "hollin"]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/admin/me")) {
        return new Response(JSON.stringify({ isAdmin: false }), { status: 200 });
      }
      if (url.startsWith("/api/email/labels/counts")) {
        return new Response(JSON.stringify({ labels: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    mockMatchMedia(true);
    renderShell(makeManagerValue({
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token"
      }
    }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/email/labels/counts"))).toBe(true);
    });
    const requests = fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/email/messages?"));
    expect(requests).toHaveLength(1);
    const { searchParams } = new URL(String(requests[0][0]), "https://local.test");
    expect(searchParams.get("inbox")).toBe("true");
    expect(searchParams.get("includeCounts")).toBe("false");
    expect(searchParams.get("includeOutgoing")).toBe("true");
    expect(searchParams.get("conversations")).toBe("true");
    expect(searchParams.getAll("workflow")).toEqual(savedFilters ? ["important"] : regularMailStatuses);
    expect(searchParams.getAll("category")).toEqual(savedFilters ? ["!github", "hollin"] : []);
  });

  it("does not warm the Inbox page before forwarding is verified, though the sidebar lists load", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ isAdmin: false }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    mockMatchMedia(true);
    renderShell(makeManagerValue({
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token"
      }
    }));

    await waitFor(() => expect(navigationMocks.prefetch).toHaveBeenCalledWith("/settings/email/categories"));
    // The sidebar is all mail now, so its own lists (labels, folders) load on every page.
    const sidebarLists = new Set([inboxBadgeUrl, "/api/email/folders", "/api/email/labels/counts"]);
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/email/") && !sidebarLists.has(String(input)))).toBe(false);
  });

  it("counts unread mail in Needs action and For review and refreshes after reads and moves", async () => {
    const user = userEvent.setup();
    let pending = 101;
    let unread = 3;
    let badgeRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === inboxBadgeUrl) {
        badgeRequests++;
        return Response.json({
          counts: { suggestions: pending, important: 58 },
          unreadCounts: { suggestions: unread, important: 4 },
        });
      }
      if (url === "/api/email/messages/message-1/commands") {
        pending--;
        unread--;
        return Response.json({ message: { id: "message-1" } });
      }
      if (url === "/api/email/messages/message-2/commands") {
        return Response.json({ error: "Could not archive message." }, { status: 409 });
      }
      if (url === "/api/email/messages/bulk") {
        if (JSON.parse(String(init?.body)).action === "mark_read") unread--;
        else pending--;
        return Response.json({ updatedCount: 1 });
      }
      if (url.startsWith("/api/admin/me")) {
        return new Response(JSON.stringify({ isAdmin: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    mockMatchMedia(false);
    const { container } = renderShell(makeManagerValue({
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token"
      }
    }));

    const sidebar = container.querySelector(".om-app-shell > .om-sidebar") as HTMLElement;
    const inboxName = (count: number) => `${enMessages.nav.inbox} · ${count} unread in Needs action and For review`;
    // Unread in Needs action (3) plus For review (4), shown as a plain count with no filter link.
    expect(await within(sidebar).findByRole("button", { name: inboxName(7) })).toBeInTheDocument();
    expect(within(sidebar).queryByRole("link", { name: /Needs action/i })).toBeNull();

    await act(async () => { await runBulkMessageAction({ action: "mark_read", messageIds: ["message-1"] }); });
    expect(await within(sidebar).findByRole("button", { name: inboxName(6) }, { timeout: 3000 })).toBeInTheDocument();
    expect(badgeRequests).toBe(2);

    await user.click(screen.getByRole("button", { name: commonMessages.openMenu }));
    const drawer = within(container.querySelector(".om-drawer") as HTMLElement);
    expect(drawer.getByRole("button", { name: inboxName(6) })).toBeInTheDocument();

    await act(async () => { await runEmailMessageCommand("message-1", "archive", undefined); });
    expect(await drawer.findByRole("button", { name: inboxName(5) })).toBeInTheDocument();
    await expect(runEmailMessageCommand("message-2", "archive", undefined)).rejects.toThrow("Could not archive message.");
    expect(drawer.getByRole("button", { name: inboxName(5) })).toBeInTheDocument();
    expect(badgeRequests).toBe(3);
    expect(container.querySelector(".om-mobile-tabs")).toBeNull();
  });

  it("hides the Inbox badge until an exact Needs Action count is available", () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === inboxBadgeUrl) {
        return new Promise<Response>(() => undefined);
      }
      return new Response(JSON.stringify({ isAdmin: false }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    mockMatchMedia(true);
    const { container } = renderShell(makeManagerValue({
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token"
      }
    }));

    expect(container.querySelector(".om-app-shell > .om-sidebar .om-nav-item-count")).toBeNull();
    expect(container.querySelector(".om-mobile-tabs")).toBeNull();
  });

  it("keeps settings navigation on the Next router", async () => {
    mockMatchMedia(true);
    const user = userEvent.setup();
    const { container } = renderShell();
    const topBar = container.querySelector(".om-app-shell > .om-brand-header");

    expect(topBar).toBeTruthy();
    await user.click(within(topBar as HTMLElement).getByRole("button", { name: "Settings" }));

    expect(navigationMocks.push).toHaveBeenCalledWith("/settings/account");
  });

  it("navigates from the persistent Inbox client surface to Settings via router.push instead of client history", async () => {
    mockMatchMedia(true);
    navigationMocks.pathname = "/inbox";
    window.history.replaceState(null, "", "/inbox");
    const user = userEvent.setup();
    const { container } = renderShell();
    const topBar = container.querySelector(".om-app-shell > .om-brand-header") as HTMLElement;

    expect(window.location.pathname).toBe("/inbox");
    const pushStateSpy = vi.spyOn(window.history, "pushState");

    await user.click(within(topBar).getByRole("button", { name: "Settings" }));

    expect(navigationMocks.push).toHaveBeenCalledWith("/settings/account");
    expect(pushStateSpy).not.toHaveBeenCalled();
  });

  it("switches primary destinations through browser history without a Next route request", async () => {
    mockMatchMedia(true);
    const user = userEvent.setup();
    const pushState = vi.spyOn(window.history, "pushState");
    const { container } = renderShell();
    const sidebar = container.querySelector(".om-app-shell > .om-sidebar");

    await user.click(within(sidebar as HTMLElement).getByRole("button", { name: "Inbox" }));

    expect(window.location.pathname).toBe("/inbox");
    expect(pushState).toHaveBeenCalledWith(null, "", "/inbox");
    expect(navigationMocks.push).not.toHaveBeenCalled();
  });

  it("counts only personal-memory suggestions and deep-links Knowledge to review", async () => {
    mockMatchMedia(true);
    const user = userEvent.setup();
    const personalSuggestion = {
      id: "memory-personal",
      section: "preferences" as const,
      bodyMd: "Prefers concise replies.",
      normalizedKey: "preferences-prefers-concise-replies",
      status: "suggested" as const,
      confidence: "high" as const,
      sensitivity: "normal" as const,
      sourceType: "chat" as const,
      sourceLabel: "OpenClaw chat",
      reason: "Needs approval.",
      createdBy: "agent" as const,
      firstObservedAt: "2026-07-11T00:00:00.000Z",
      lastObservedAt: "2026-07-11T00:00:00.000Z",
      createdAt: "2026-07-11T00:00:00.000Z",
      updatedAt: "2026-07-11T00:00:00.000Z"
    };
    const hiddenSuggestion = { ...personalSuggestion, id: "memory-hidden", section: "operating_rules" as const };
    const { container } = renderShell(makeManagerValue({
      canonicalMemoryEntries: [personalSuggestion, hiddenSuggestion]
    }));
    const topBar = container.querySelector(".om-app-shell > .om-brand-header") as HTMLElement;

    const knowledgeButton = within(topBar).getByRole("button", { name: /Knowledge/ });
    expect(knowledgeButton).toHaveTextContent("1");
    await user.click(knowledgeButton);

    expect(`${window.location.pathname}${window.location.search}`).toBe("/knowledge?view=memory&memoryView=review");
    expect(navigationMocks.push).not.toHaveBeenCalled();
  });

  it("has no admin navigation", () => {
    mockMatchMedia(true);
    const { container } = renderShell();
    const topBar = container.querySelector(".om-app-shell > .om-brand-header");

    expect(topBar).toBeTruthy();
    expect(fetch).not.toHaveBeenCalledWith("/api/admin/me", expect.anything());
    expect(container.querySelector(".om-app-shell")).not.toHaveTextContent("Admins");
    expect(within(topBar as HTMLElement).getByRole("button", { name: "Settings" })).toBeInTheDocument();
  });
});

it("keeps account settings accessible without duplicate Subscription navigation", async () => {
  mockMatchMedia(true);
  const user = userEvent.setup();
  renderShell();
  await user.click(screen.getByRole("button", { name: "Settings" }));
  expect(navigationMocks.push).toHaveBeenCalledWith("/settings/account");
  expect(screen.queryByRole("button", { name: "Subscription" })).not.toBeInTheDocument();
});

it("marks Subscription current on the plan route", () => {
  mockMatchMedia(true);
  navigationMocks.pathname = "/settings/plan";
  window.history.replaceState(null, "", "/settings/plan");
  renderShell();
  expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-current", "page");
});

it("keeps a fresh Updates unread count when an older request completes later", async () => {
 let completeOlder!: (response:Response)=>void;
 let count=0;
 vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
   if(String(input).startsWith("/api/manager/updates?")) {
     count++;
     if(count===1) return new Promise<Response>(resolve=>{completeOlder=resolve;});
     return new Response(JSON.stringify({unread:0}),{status:200});
   }
   return new Response(JSON.stringify({isAdmin:false}),{status:200});
 }));
 mockMatchMedia(true);
 renderShell(makeManagerValue());
 await waitFor(()=>expect(count).toBe(1));
 act(()=>window.dispatchEvent(new Event("albarque:updates-changed")));
 await waitFor(()=>expect(count).toBe(2));
 await act(async()=>{completeOlder(new Response(JSON.stringify({unread:7}),{status:200}));});
 // Updates is integrated into Today, so observe the real navigation boundary
 // rather than querying a retired standalone button. Stale responses must
 // still never replace the newer zero count.
 expect(navigationCounts.updates).toBe(0);
});

it.each([true, false])("shows the owner's unread Today count only off Today (desktop: %s)", async (desktop) => {
  mockMatchMedia(desktop);
  const manager = makeManagerValue();
  const { container } = renderShell(manager);
  const menu = screen.getByRole("button", { name: commonMessages.openMenu });
  const getNav = () => desktop
    ? container.querySelector<HTMLElement>(".om-app-shell > .om-brand-header")!
    : screen.getByRole("dialog", { name: "Navigation menu" });
  const signal = (owner: string, count: number) => act(() => setTodayBadge({ owner, count }));
  if (!desktop) await userEvent.click(menu);
  signal("another-user", 2);
  expect(getNav().querySelector(".om-nav-today-count")).toBeNull();
  signal(manager.userId, 2);
  const today = within(getNav()).getByRole("button", { name: "Today · 2 unread items" });
  expect(today.querySelector(".om-nav-today-count")).toHaveTextContent("2");

  await userEvent.click(today);
  if (!desktop) await userEvent.click(menu);
  expect(within(getNav()).getByRole("button", { name: "Today" })).toHaveAttribute("aria-current", "page");
  expect(getNav().querySelector(".om-nav-today-count")).toBeNull();

  await userEvent.click(within(getNav()).getByRole("button", { name: "Manager" }));
  if (!desktop) await userEvent.click(menu);
  expect(within(getNav()).getByRole("button", { name: "Today · 2 unread items" })).toBeInTheDocument();
  signal(manager.userId, 0);
  expect(getNav().querySelector(".om-nav-today-count")).toBeNull();
});
