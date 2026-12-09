import { NextIntlClientProvider } from "next-intl";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import { NavigationSections, Sidebar, TopNavigation } from "./Sidebar";

describe("Sidebar", () => {
  it("renders Sidebar wrapper with data-collapsed attribute", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <Sidebar active="today" collapsed={true} onSelect={vi.fn()} />
      </NextIntlClientProvider>
    );

    const aside = container.querySelector("aside.om-sidebar");
    expect(aside).toHaveAttribute("data-collapsed", "true");
  });

  it("has no admin section", () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <NavigationSections active="today" onSelect={vi.fn()} />
      </NextIntlClientProvider>
    );

    expect(screen.queryByRole("button", { name: /admin/i })).toBeNull();
    expect(screen.getByRole("button", { name: enMessages.nav.inbox })).toBeVisible();
  });

  it("keeps only mail in the desktop sidebar and hides it when collapsed", () => {
    const { container, rerender } = render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <Sidebar active="today" onSelect={vi.fn()} />
      </NextIntlClientProvider>
    );
    const aside = container.querySelector("aside.om-sidebar") as HTMLElement;
    expect(aside.querySelectorAll(".om-nav-item")).toHaveLength(1);
    expect(screen.getByRole("button", { name: enMessages.nav.inbox })).toBeInTheDocument();
    rerender(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <Sidebar active="today" collapsed onSelect={vi.fn()} />
      </NextIntlClientProvider>
    );
    expect(aside).not.toBeVisible();
  });

  it("lists the pages, then Feedback and Settings, in the top bar", () => {
    const onSelect = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TopNavigation active="settings-email" counts={{ today: 3 }} onSelect={onSelect} />
      </NextIntlClientProvider>
    );
    const pages = screen.getByRole("navigation", { name: "Primary workspace functions" });
    expect(Array.from(pages.querySelectorAll("button")).map(button => button.dataset.guideNav))
      .toEqual(["today", "manager", "projects", "calendar", "relationships", "knowledge"]);
    expect(screen.getByRole("button", { name: "Today · 3 unread items" })).toBeInTheDocument();
    const settings = screen.getByRole("button", { name: enMessages.nav.settings });
    expect(settings).toHaveAttribute("aria-current", "page");
    settings.click();
    expect(onSelect).toHaveBeenCalledWith("settings-account");
  });
});
