import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../../tests/utils/renderWithIntl";
import SettingsLayout from "./layout";

const navigationMocks = vi.hoisted(() => ({
  pathname: "/settings/account",
  push: vi.fn()
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navigationMocks.pathname,
  useRouter: () => ({ push: navigationMocks.push })
}));

function renderLayout() {
  return renderWithIntl(
    <SettingsLayout>
      <div>Settings content</div>
    </SettingsLayout>
  );
}

beforeEach(() => {
  navigationMocks.pathname = "/settings/account";
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SettingsLayout admin tab", () => {
  it("does not include Admin as a Settings tab", () => {
    renderLayout();

    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/settings/account");
  });

  it("keeps Admin out of Settings even when the caller is admin", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ isAdmin: true }), { status: 200 })));

    renderLayout();

    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("navigates to the selected Settings route from the mobile picker", () => {
    renderLayout();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "/settings/language" } });
    expect(navigationMocks.push).toHaveBeenCalledWith("/settings/language");
  });

  it.each(["/settings/email", "/ja/settings/connectors/calendar"])("keeps Mail accounts selected on %s", pathname => {
    navigationMocks.pathname = pathname;
    renderLayout();
    expect(screen.getByRole("link", { name: "Mail accounts" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("combobox")).toHaveValue("/settings/connectors");
  });

  it("keeps Categories without the retired Email Rules destination", () => {
    navigationMocks.pathname = "/settings/email/categories";
    renderLayout();

    expect(screen.getByRole("link", { name: "Categories & Rules" })).toHaveAttribute("href", "/settings/email/categories");
    expect(screen.queryByRole("link", { name: "Triage rules" })).toBeNull();
  });
  it.each(["en", "zh-CN"] as const)("omits retired Proposal policy in %s", (locale) => {
    navigationMocks.pathname = "/settings/manager";
    renderWithIntl(<SettingsLayout><div>Settings content</div></SettingsLayout>, { locale });
    expect(screen.queryByRole("link", { name: /Proposal policy|提案策略/ })).toBeNull();
    expect(document.querySelector('a[href="/settings/proposals"]')).toBeNull();
    expect(document.querySelector('a[href="/settings/manager"]')).toHaveAttribute("aria-current", "page");
  });

  it("groups sections and shows the desktop app and AI usage, not the plan, in a local install", () => {
    vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
    renderLayout();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    for (const group of ["You", "Mail", "AI", "App"]) expect(within(nav).getByRole("group", { name: group })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI usage" })).toHaveAttribute("href", "/settings/usage");
    expect(screen.getByRole("link", { name: "Desktop app" })).toHaveAttribute("href", "/settings/app");
    expect(screen.queryByRole("link", { name: "Plan & subscription" })).toBeNull();
    vi.unstubAllEnvs();
  });

  it("keeps the plan and leaves out the desktop app in a hosted build", () => {
    vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "");
    vi.stubEnv("ALBARQUE_DATABASE", "");
    renderLayout();
    expect(screen.getByRole("link", { name: "Plan & subscription" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Desktop app" })).toBeNull();
    vi.unstubAllEnvs();
  });
});
