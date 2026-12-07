import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { PlanBadge } from "@/components/chrome/PlanBadge";
import messages from "@/messages/en.json";

describe("paid-first bounded trial UI", () => {
  it("shows the bounded trial end supplied by the server", () => {
    render(<NextIntlClientProvider locale="en" messages={messages}>
      <PlanBadge details plan={{
        tier: "pro", source: "temporary_trial", status: "trial",
        trialEndsAt: "2030-10-20T12:00:00Z"
      }} />
    </NextIntlClientProvider>);
    expect(screen.getByText("Trial access · Trial until 10/20/2030")).toBeVisible();
    expect(screen.getByLabelText("Current plan: Pro")).toBeVisible();
  });
});