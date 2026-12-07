import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import { LandingRequestAccessForm } from "./landing-request-access-form";

function renderForm() {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <LandingRequestAccessForm id="test-email" />
    </NextIntlClientProvider>
  );
}

describe("LandingRequestAccessForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the submit button disabled until a valid email is entered", async () => {
    renderForm();
    const button = screen.getByRole("button", { name: "Request access" });
    expect(button).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Work email"), "not-an-email");
    expect(button).toBeDisabled();

    await userEvent.clear(screen.getByLabelText("Work email"));
    await userEvent.type(screen.getByLabelText("Work email"), "creator@example.com");
    expect(button).toBeEnabled();
  });

  it("posts the email to the request-access endpoint and shows a success message", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    renderForm();
    await userEvent.type(screen.getByLabelText("Work email"), "creator@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() => {
      expect(screen.getByText(/we got your request/i)).toBeInTheDocument();
    });
    expect(fetch).toHaveBeenCalledWith("/api/auth/request-access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "creator@example.com" })
    });
  });

  it("surfaces the API error message when the request fails", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "Please provide a valid email address." }), {
        status: 400
      })
    );

    renderForm();
    await userEvent.type(screen.getByLabelText("Work email"), "creator@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() => {
      expect(screen.getByText("Please provide a valid email address.")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Request access" })).toBeInTheDocument();
  });
});
