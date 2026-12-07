import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emailApiErrorResponse } from "./email-api-error";
import { DraftingUnavailableError, EmailServiceConfigError } from "./email-config";
import { EmailServiceConflictError, EmailServiceDeliveryError, EmailServiceNotFoundError, GmailMirrorFailedError } from "./email-service-types";
import { EmailLabelConflictError, EmailTriageConflictError } from "./email-triage-types";

describe("emailApiErrorResponse", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 503 setupRequired for EmailServiceConfigError", () => {
    const response = emailApiErrorResponse(new EmailServiceConfigError("SMTP not configured."));
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      setupRequired: true,
      error: "SMTP not configured."
    });
  });

  it("returns 503 retryable for DraftingUnavailableError (fail-closed runtime failure)", () => {
    const cause = new Error("gateway 502");
    const error = new DraftingUnavailableError("Drafting runtime failed.", cause);
    const response = emailApiErrorResponse(error);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      setupRequired: false,
      retryable: true,
      error: "Drafting runtime failed."
    });
  });

  it("returns a safe, actionable message for email delivery failures", () => {
    const response = emailApiErrorResponse(
      new EmailServiceDeliveryError("Email delivery is temporarily unavailable. Please try again in a moment.")
    );

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      setupRequired: false,
      retryable: true,
      error: "Email delivery is temporarily unavailable. Please try again in a moment."
    });
  });

  it("sanitizes unknown 500 errors", () => {
    const response = emailApiErrorResponse(new Error("kaboom"));
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "Request failed." });
  });

  it("returns 404 for missing email draft resources", () => {
    const response = emailApiErrorResponse(new EmailServiceNotFoundError("Draft not found."));
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Draft not found." });
  });

  it("returns 409 for EmailServiceConflictError", () => {
    const response = emailApiErrorResponse(new EmailServiceConflictError("Draft is sent and cannot be edited."));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "Draft is sent and cannot be edited." });
  });

  it("returns a specific error when an enabled Gmail mirror action fails", () => {
    const response = emailApiErrorResponse(new GmailMirrorFailedError("Reconnect with Google to continue."));
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      error: "Reconnect with Google to continue.",
      code: "GMAIL_SYNC_FAILED"
    });
  });

  it("returns 409 for EmailTriageConflictError", () => {
    const response = emailApiErrorResponse(new EmailTriageConflictError("This message changed. Refresh Inbox and try again."));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: "This message changed. Refresh Inbox and try again.",
      code: "TRIAGE_RULE_CONFLICT"
    });
  });

  it("returns 409 for EmailLabelConflictError", () => {
    const response = emailApiErrorResponse(new EmailLabelConflictError('A label named "Foo" (active) already uses this identifier.'));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: 'A label named "Foo" (active) already uses this identifier.',
      code: "EMAIL_LABEL_CONFLICT"
    });
  });
});
