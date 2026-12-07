import { afterEach, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { emptyBootstrapAnswers } from "./shared";
import { BootstrapScreen } from "./bootstrap";

afterEach(() => vi.unstubAllGlobals());

function renderSetup(providerResponse: () => Response) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input: RequestInfo | URL) =>
    String(input).endsWith("/catalog") ? Response.json({ providers: [] }) : providerResponse()));
  renderWithIntl(<BootstrapScreen answers={emptyBootstrapAnswers} busy={false} step="creator" status=""
    onChange={() => {}} onStep={() => {}} onUseBasicSetup={() => {}} onSubmit={() => {}} onPersonalChange={() => {}} />);
}

it("starts setup with the AI connection and lets you skip it", async () => {
  renderSetup(() => Response.json({ configured: false }));
  await userEvent.setup().click(await screen.findByRole("button", { name: "Skip for now" }));
  expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
});

it("leaves the AI step out where there is no provider setting", async () => {
  renderSetup(() => Response.json({ error: "not_desktop" }, { status: 404 }));
  expect(await screen.findByRole("button", { name: "Next" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /AI$/ })).not.toBeInTheDocument();
});
