import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";
import HelpPage from "./page";

afterEach(() => vi.unstubAllEnvs());

function openGuide(title: string) {
  const details = screen.getByText(title, { selector: "summary span" }).closest("details");
  expect(details).toBeInTheDocument();
  // JSDOM does not consistently simulate the browser's native disclosure action.
  details!.open = true;
  return within(details!);
}

it("searches all localized instructions, even outside the selected category", () => {
  vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
  renderWithIntl(<HelpPage />, { locale: "ja" });
  const input = screen.getByRole("searchbox", { name: "ガイドを検索" });
  fireEvent.change(input, { target: { value: "ファイルマネージャー" } });
  expect(screen.getByRole("status")).toHaveTextContent("1 件のガイド");
  openGuide("データの保存先を開く");
  expect(screen.getByRole("link", { name: "Albarqueで開く" })).toHaveAttribute("href", "/settings/app");
  fireEvent.change(input, { target: { value: "xyzzy" } });
  expect(screen.getByRole("status")).toHaveTextContent("該当するガイドがありません。");
});

it("filters by category and keeps desktop-only guides out of hosted Help", () => {
  vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "");
  vi.stubEnv("ALBARQUE_DATABASE", "");
  renderWithIntl(<HelpPage />);
  const guide = openGuide("Create a saved reply");
  expect(guide.getByRole("link", { name: "Open in Albarque" })).toHaveAttribute("href", "/settings/email/drafting");
  fireEvent.click(screen.getByRole("button", { name: "App and account" }));
  expect(screen.getByRole("button", { name: "App and account" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Edit your display name")).toBeInTheDocument();
  expect(screen.queryByText("Find your desktop data folder")).toBeNull();
  expect(screen.queryByText("Create a saved reply")).toBeNull();
});

it.each([
  ["en", "Find mail across folders", "Open in Albarque"],
  ["ja", "メールを検索する", "Albarqueで開く"],
  ["zh-CN", "搜索邮件", "在 Albarque 中打开"],
] as const)("opens the Inbox workflow from search in %s", (locale, title, label) => {
  renderWithIntl(<HelpPage />, { locale });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: title } });
  openGuide(title);
  expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", "/inbox");
});

it("matches search terms across the title and instructions", () => {
  renderWithIntl(<HelpPage />);
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "folders filters" } });
  expect(screen.getByText("Find mail across folders")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Extensions" }));
  expect(input).toHaveValue("");
  expect(screen.getByText("Install and manage extensions")).toBeInTheDocument();
});
