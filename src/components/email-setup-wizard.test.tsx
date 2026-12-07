import React from "react";
import { screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EmailSetupWizard } from "./email-setup-wizard";
import type { EmailForwardingConfirmationSummary, EmailRouteSummary } from "@/lib/types";
import { renderWithIntl } from "../../tests/utils/renderWithIntl";

const baseRoute: EmailRouteSummary = {
  agentEmail: "om-rte_abcdef0123456789abcdef@albarque.com",
  routeKey: "rte_abcdef0123456789abcdef",
  forwardingVerified: false,
  verificationToken: "verify-123456"
};

const gmailConfirmation: EmailForwardingConfirmationSummary = {
  provider: "gmail",
  receivedAt: "2026-06-09T03:30:00Z",
  subject: "Gmail Forwarding Confirmation",
  code: "123456789",
  confirmationUrl: "https://mail-settings.google.com/mail/vf-abc123"
};

describe("EmailSetupWizard", () => {
  it("does not render when closed", () => {
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@gmail.com"
        busy={false}
        open={false}
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders step 1 with detected provider for gmail", () => {
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@gmail.com"
        busy={false}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Connect your email/)).toBeInTheDocument();
    expect(screen.getByText(/We detected/)).toBeInTheDocument();
  });

  it("shows warning when auth email looks personal", () => {
    renderWithIntl(
      <EmailSetupWizard
        authEmail="personal.me@gmail.com"
        busy={false}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.getByText(/This looks like a personal email/)).toBeInTheDocument();
  });

  it("advances to step 2 (credentials) when Next is clicked", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    await user.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByText(/Sign in with Microsoft and approve mailbox access/)).toBeInTheDocument();
  });

  it("shows the Google sign-in panel for gmail instead of an app password form", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@gmail.com"
        busy={false}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    await user.click(screen.getByRole("button", { name: /Next/ }));

    expect(screen.getByText(/Google sign-in/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Connect with Google/ })).toBeEnabled();
    expect(screen.queryByPlaceholderText(/16-character/)).not.toBeInTheDocument();
  });

  it("does not show the Gmail 2-Step Verification prerequisite for Outlook", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    await user.click(screen.getByRole("button", { name: /Next/ }));

    expect(screen.queryByRole("link", { name: /Google Account Security/i })).not.toBeInTheDocument();
  });

  it("offers Microsoft sign-in without asking for a password when setup is unavailable", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderWithIntl(<EmailSetupWizard authEmail="creator@outlook.com" initialProvider="outlook" busy={false} open route={baseRoute} status="" onClose={() => {}} onSave={onSave} onSendTestEmail={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByRole("button", { name: "Continue with Microsoft" })).toBeDisabled();
    expect(screen.queryByPlaceholderText(/16-character/)).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("calls onClose when close button is clicked", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@gmail.com"
        busy={false}
        open
        route={baseRoute}
        status=""
        onClose={onClose}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows forwarding address on step 4 with copy button", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.getByText(baseRoute.agentEmail)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Copy/ }).length).toBeGreaterThanOrEqual(1);
    // Accordion cards should be visible
    expect(screen.getByText(/Connect sending/)).toBeInTheDocument();
    expect(screen.getByText("This forwarding setup brings mail into Albarque only. Actions you take here do not sync back to your original email service.")).toBeInTheDocument();
    expect(screen.getByText(/Copy Albarque forwarding address/)).toBeInTheDocument();
    expect(screen.getByText(/Add forwarding address in Gmail/)).toBeInTheDocument();
    expect(screen.getByText(/Confirm forwarding address/)).toBeInTheDocument();
    expect(screen.getByText(/Turn forwarding on and verify/)).toBeInTheDocument();
  });

  it("shows Gmail's forwarding confirmation code when Albarque has received it", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        forwardingConfirmation={gmailConfirmation}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onRefreshForwardingConfirmation={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.getByText(/Address confirmation received, but forwarding is not on yet/)).toBeInTheDocument();
    expect(screen.getByText(/This Gmail confirmation only approves the Albarque address/)).toBeInTheDocument();
    expect(screen.getAllByText(/Forward a copy of incoming mail to/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Save Changes/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("123456789")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Click to confirm forwarding address/ })).toHaveAttribute(
      "href",
      "https://mail-settings.google.com/mail/vf-abc123"
    );
    expect(screen.getAllByRole("link", { name: /Open Gmail Forwarding settings/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("shows forwarding verified state when route.forwardingVerified is true", async () => {
    const user = userEvent.setup();
    const verifiedRoute: EmailRouteSummary = { ...baseRoute, forwardingVerified: true };
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        open
        route={verifiedRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.getByText(/Forwarding verified!/)).toBeInTheDocument();
    // Card 3 should be expanded showing the success state
    expect(screen.getByRole("button", { name: /Done/ })).toBeInTheDocument();
  });

  it("requires the user to confirm Gmail forwarding is turned on before verification", async () => {
    const onSendTestEmail = vi.fn();
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        forwardingConfirmation={gmailConfirmation}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={onSendTestEmail}
      />
    );
    expect(onSendTestEmail).not.toHaveBeenCalled();
    const verifyButton = screen.getByRole("button", { name: /I turned forwarding on - verify now/ });
    expect(verifyButton).toBeDisabled();

    await user.click(screen.getByLabelText(/I selected "Forward a copy of incoming mail to"/));
    expect(verifyButton).toBeDisabled();
    await user.click(screen.getByLabelText(/I clicked Gmail's "Save Changes" button/));
    expect(verifyButton).toBeEnabled();

    await user.click(verifyButton);
    expect(onSendTestEmail).toHaveBeenCalled();
  });

  it("shows a pending forwarding status after the Albarque test email is sent", async () => {
    const onSendTestEmail = vi.fn().mockResolvedValue(undefined);
    const onRefreshForwardingConfirmation = vi.fn();
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        forwardingConfirmation={gmailConfirmation}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onRefreshForwardingConfirmation={onRefreshForwardingConfirmation}
        onSave={() => {}}
        onSendTestEmail={onSendTestEmail}
      />
    );
    await user.click(screen.getByLabelText(/I selected "Forward a copy of incoming mail to"/));
    await user.click(screen.getByLabelText(/I clicked Gmail's "Save Changes" button/));
    await user.click(screen.getByRole("button", { name: /I turned forwarding on - verify now/ }));

    expect(onSendTestEmail).toHaveBeenCalled();
    expect(await screen.findByText(/Test email sent/)).toBeInTheDocument();
    expect(screen.getAllByText(baseRoute.agentEmail).length).toBeGreaterThan(0);
    expect(screen.getByText(/No need to use the verification token manually/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Check forwarding status/ }));
    expect(onRefreshForwardingConfirmation).toHaveBeenCalled();
  });

  it("replaces the pending forwarding status with success once forwarding is verified", async () => {
    const onSendTestEmail = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { rerender } = renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        forwardingConfirmation={gmailConfirmation}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={onSendTestEmail}
      />
    );
    await user.click(screen.getByLabelText(/I selected "Forward a copy of incoming mail to"/));
    await user.click(screen.getByLabelText(/I clicked Gmail's "Save Changes" button/));
    await user.click(screen.getByRole("button", { name: /I turned forwarding on - verify now/ }));

    expect(await screen.findByText(/Waiting for Gmail to forward the test email/)).toBeInTheDocument();

    rerender(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        forwardingConfirmation={gmailConfirmation}
        open
        route={{ ...baseRoute, forwardingVerified: true }}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={onSendTestEmail}
      />
    );

    expect(screen.getByText(/Forwarding verified!/)).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for Gmail to forward the test email/)).not.toBeInTheDocument();
  });

  it("address confirmation step does not expose forwarding verification controls", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={2}
        open
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={() => {}}
      />,
      { locale: "en" }
    );
    expect(screen.queryByRole("button", { name: /I turned forwarding on - verify now/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Rotate token/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Need a new link/ })).not.toBeInTheDocument();
  });

it("step 4 verify button is not affected by the background refreshing poll", async () => {
    const onSendTestEmail = vi.fn();
    const user = userEvent.setup();
    renderWithIntl(
      <EmailSetupWizard
        authEmail="creator@outlook.com"
        busy={false}
        initialProvider="outlook"
        initialStep={3}
        open
        forwardingConfirmation={gmailConfirmation}
        refreshing
        route={baseRoute}
        status=""
        onClose={() => {}}
        onSave={() => {}}
        onSendTestEmail={onSendTestEmail}
      />
    );
    await user.click(screen.getByLabelText(/I selected "Forward a copy of incoming mail to"/));
    await user.click(screen.getByLabelText(/I clicked Gmail's "Save Changes" button/));
    const verifyButton = screen.getByRole("button", { name: /I turned forwarding on - verify now/ });
    expect(verifyButton).toBeEnabled();
    expect(verifyButton).not.toHaveTextContent(/Sending/);
    await user.click(verifyButton);
    expect(onSendTestEmail).toHaveBeenCalled();
  });

  describe("locale handling", () => {
    it("renders the step pill in English by default", () => {
      renderWithIntl(
        <EmailSetupWizard
          authEmail="creator@gmail.com"
          busy={false}
          open
          route={baseRoute}
          status=""
          onClose={() => {}}
          onSave={() => {}}
          onSendTestEmail={() => {}}
        />
      );
      expect(screen.getByRole("button", { name: /^1\s*Choose$/ })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /Connect your email/ })).toBeInTheDocument();
    });

    it("renders the wizard title and step pill in Chinese when locale is zh-CN", () => {
      renderWithIntl(
        <EmailSetupWizard
          authEmail="creator@gmail.com"
          busy={false}
          open
          route={baseRoute}
          status=""
          onClose={() => {}}
          onSave={() => {}}
          onSendTestEmail={() => {}}
        />,
        { locale: "zh-CN" }
      );
      expect(screen.getByRole("heading", { name: /连接你的邮箱/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^1\s*选择$/ })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: /Connect your email/ })).not.toBeInTheDocument();
    });

    it("renders the Gmail provider option in Chinese when locale is zh-CN", () => {
      renderWithIntl(
        <EmailSetupWizard
          authEmail="creator@gmail.com"
          busy={false}
          open
          route={baseRoute}
          status=""
          onClose={() => {}}
          onSave={() => {}}
          onSendTestEmail={() => {}}
        />,
        { locale: "zh-CN" }
      );
      expect(screen.getByText(/检测到/)).toBeInTheDocument();
      expect(screen.queryByText(/We detected/)).not.toBeInTheDocument();
    });
  });
});

it("dismisses setup from its backdrop and keeps content clicks inside", () => {
  const close = vi.fn();
  renderWithIntl(<EmailSetupWizard authEmail="creator@gmail.com" busy={false} open route={baseRoute} status=""
    onClose={close} onSave={() => {}} onSendTestEmail={() => {}} />, { locale: "en" });
  fireEvent.click(screen.getByText(/Connect your email/));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector(".wizard-modal-overlay")!);
  expect(close).toHaveBeenCalledOnce();
});