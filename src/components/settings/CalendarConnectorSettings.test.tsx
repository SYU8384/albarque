import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { CalendarConnectorSettings } from "./CalendarConnectorSettings";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CalendarConnectorSettings", () => {
  it("returns to the Connectors hub", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );

    renderWithIntl(<CalendarConnectorSettings />, { locale: "en" });

    expect(
      screen.getByRole("link", { name: /Back to Connectors/i }),
    ).toHaveAttribute("href", "/settings/connectors");
  });

  it("distinguishes a failed status check from a disconnected calendar", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ connected: false, reauthRequired: false, proposalEventSyncEnabled: true }))));
    renderWithIntl(<CalendarConnectorSettings />, { locale: "en" });

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check the Google Calendar connection.");
    expect(screen.queryByRole("button", { name: /^Connect/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^Connect/ })).toBeEnabled();
  });

  it("asks users with an older calendar grant to reconnect for colour metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true,
      email: "calendar@example.com",
      reauthRequired: true,
      proposalEventSyncEnabled: true
    }))));

    renderWithIntl(<CalendarConnectorSettings />, { locale: "en" });

    expect(await screen.findByText("Reconnect with Google to refresh access.")).toBeInTheDocument();
    expect(screen.getByText("Reauth needed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
  });
});
