import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import { navigateClient } from "@/lib/client-navigation";
import { getMenuPageHelpKey, MENU_PAGE_HELP_PATHS, PageHelp } from "./PageHelp";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh-CN.json";
import ja from "../../../messages/ja.json";

vi.mock("next/navigation", () => ({ usePathname: () => "/manager" }));
beforeEach(() => window.history.replaceState(null, "", "/manager"));
const messages = { en, "zh-CN": zh, ja };
const usefulRoutes = ["/manager", "/inbox", "/knowledge", "/settings/email/drafting", "/settings/email/categories"];
const withoutHeaderHelp = ["/today", "/projects", "/calendar", "/work", "/proposals", "/review",
  "/relationships", "/settings", "/settings/account", "/settings/manager", "/settings/email", "/settings/connectors",
  "/settings/connectors/calendar", "/settings/plan", "/settings/runtime", "/settings/appearance", "/settings/updates",
  "/settings/language", "/settings/danger", "/admin/users", "/admin/feedbacks",
  "/admin/access-requests", "/admin/monitor", "/admin/llms", "/admin/triage"];

describe("PageHelp", () => {
  it.each(usefulRoutes)("resolves useful help on %s including locale, query, fragment and trailing slash", path => {
    const key = getMenuPageHelpKey(path);
    expect(key).toBeDefined();
    for (const locale of ["en", "zh-CN", "ja"]) {
      expect(getMenuPageHelpKey(`/${locale}${path}/?tab=details#help`)).toBe(key);
    }
  });
  it.each(withoutHeaderHelp)("omits redundant or retired header help on %s", path => {
    expect(getMenuPageHelpKey(path)).toBeUndefined();
    render(<PageHelp pathname={`/ja${path}`} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
  it.each([null, undefined, "", "/", "/ja", "/managerial", "/manager/unknown", "/fr/manager", "toString", "__proto__"])("fails closed for %s", path => {
    expect(getMenuPageHelpKey(path)).toBeUndefined();
  });
  it.each(Object.keys(messages) as (keyof typeof messages)[])("renders every registered guide in %s without stale entries or missing translations", locale => {
    const copy = messages[locale].pageHelp;
    expect(Object.keys(copy.pages).sort()).toEqual(Object.values(MENU_PAGE_HELP_PATHS).sort());
    for (const path of usefulRoutes) {
      const view = render(<PageHelp pathname={path} />, { locale });
      fireEvent.focus(screen.getByRole("button"));
      const panel = screen.getByRole("dialog");
      const key = getMenuPageHelpKey(path)!;
      expect(within(panel).getByRole("heading")).toHaveTextContent(copy.pages[key].title);
      expect(within(panel).getAllByRole("listitem")).toHaveLength(copy.pages[key].tips.length);
      expect(panel.querySelector("strong")).not.toBeNull();
      view.unmount();
    }
  });
  it.each([
    ["en", "Notes", "Memory", "Sources and corrections", "Recall"],
    ["zh-CN", "Notes", "Memory", "来源与纠正", "调用记忆"],
    ["ja", "ノート", "メモリー", "出典と修正", "参照"],
  ] as const)("explains Knowledge without promising a running daily/weekly schedule in %s", (locale, ...labels) => {
    render(<PageHelp pathname="/knowledge" />, { locale });
    fireEvent.focus(screen.getByRole("button"));
    const panel = screen.getByRole("dialog");
    for (const label of labels) expect(within(panel).getByText(label).tagName).toBe("STRONG");
    expect(panel).not.toHaveTextContent("Daily learning");
    expect(panel).not.toHaveTextContent("Weekly organization");
  });
  it("tracks client navigation and dismisses the previous guide", () => {
    render(<PageHelp />);
    fireEvent.click(screen.getByRole("button", { name: "Help for Manager" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Reviewing changes");
    act(() => navigateClient("/ja/inbox?view=all"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Help for Inbox" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Routing");
    act(() => navigateClient("/ja/settings/appearance"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
