import { NextIntlClientProvider } from "next-intl";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import { NavigationSections, Sidebar } from "./Sidebar";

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
});
