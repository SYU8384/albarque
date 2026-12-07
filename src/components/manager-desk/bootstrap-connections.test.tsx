import { afterEach, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { BootstrapConnections } from "./bootstrap-connections";

afterEach(() => vi.unstubAllGlobals());

it.each(["en", "ja", "zh-CN"] as const)("explains the first-connect mail choice in %s", async locale => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ connected: false })));
  const copy = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")).bootstrap.connections;
  renderWithIntl(<BootstrapConnections emailConnected={false} onConnectEmail={() => {}} onContinue={() => {}} />, { locale });
  expect(screen.getByText(copy.emailDescription)).toBeInTheDocument();
  expect(copy.emailDescription).toMatch(locale === "en" ? /Sort my last 7 days.*Just connect/ : locale === "ja" ? /過去7日分を整理する.*接続だけする/ : /整理最近 7 天的邮件.*仅连接/);
  expect(screen.getByRole("button", { name: copy.connectEmail })).toBeInTheDocument();
});
