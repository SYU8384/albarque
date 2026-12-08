import { afterEach, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { emptyBootstrapAnswers } from "./shared";
import { BootstrapScreen } from "./bootstrap";

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

function renderSetup(capabilities: () => Response) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input: RequestInfo | URL) =>
    String(input).endsWith("/catalog") ? Response.json({ providers: [] }) : capabilities()));
  renderWithIntl(<BootstrapScreen answers={emptyBootstrapAnswers} busy={false} step="creator" status=""
    onChange={() => {}} onStep={() => {}} onUseBasicSetup={() => {}} onSubmit={() => {}} onPersonalChange={() => {}} />);
}

it("starts setup with the AI connection and lets you skip it", async () => {
  renderSetup(() => Response.json({ ai: { reason: "not_connected", available: false, permitted: true, ownProvider: true } }));
  await userEvent.setup().click(await screen.findByRole("button", { name: "Skip for now" }));
  expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
});

it("stays past the AI step after a reload once you skipped it", async () => {
  const notConnected = () => Response.json({ ai: { reason: "not_connected", available: false, permitted: true, ownProvider: true } });
  renderSetup(notConnected);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Skip for now" }));
  document.body.innerHTML = "";
  renderSetup(notConnected);
  expect(await screen.findByRole("button", { name: /AI$/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Skip for now" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
});

it("opens the AI step again when the saved key was rejected", async () => {
  renderSetup(() => Response.json({ ai: { reason: "key_rejected", available: false, permitted: true, ownProvider: true } }));
  expect(await screen.findByRole("button", { name: "Skip for now" })).toBeInTheDocument();
});

it("offers to continue past the AI step once AI is ready", async () => {
  renderSetup(() => Response.json({ ai: { reason: "ready", available: true, permitted: true, ownProvider: true } }));
  expect(await screen.findByRole("button", { name: /AI$/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Skip for now" })).not.toBeInTheDocument();
});

it("leaves the AI step out where there is no provider setting", async () => {
  renderSetup(() => Response.json({ ai: { reason: "not_connected", available: false, permitted: true } }));
  expect(await screen.findByRole("button", { name: "Next" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /AI$/ })).not.toBeInTheDocument();
});
