import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";
import HelpPage from "./page";

afterEach(() => vi.unstubAllEnvs());

it("searches localized instructions and links to the feature", () => {
  vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
  renderWithIntl(<HelpPage />, { locale: "ja" });
  const input = screen.getByRole("searchbox", { name: "ガイドを検索" });
  fireEvent.change(input, { target: { value: "ファイルマネージャー" } });
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link")).toHaveAttribute("href", "/settings/app");
  fireEvent.change(input, { target: { value: "xyzzy" } });
  expect(screen.getByRole("status")).toHaveTextContent("該当するガイドがありません。");
});

it("omits desktop-only destinations in a hosted build", () => {
  vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "");
  vi.stubEnv("ALBARQUE_DATABASE", "");
  renderWithIntl(<HelpPage />);
  expect(screen.queryByRole("link", { name: "Find your desktop data folder" })).toBeNull();
  expect(screen.getByRole("link", { name: "Create a saved reply" })).toHaveAttribute("href", "/settings/email/drafting");
});

it.each([
  ["en", "Find mail across folders"],
  ["ja", "メールを検索する"],
  ["zh-CN", "搜索邮件"],
] as const)("opens the Inbox workflow from search in %s", (locale, title) => {
  renderWithIntl(<HelpPage />, { locale });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: title } });
  expect(screen.getByRole("link", { name: title })).toHaveAttribute("href", "/inbox");
});
