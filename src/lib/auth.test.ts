import { describe, expect, it } from "vitest";
import { isAlreadyRegisteredAuthError, isEmailAllowed, parseAllowedEmails, workspaceStorageKeyForUser } from "./auth";

describe("auth helpers", () => {
  it("parses alpha allowlist emails case-insensitively", () => {
    const allowed = parseAllowedEmails(" Wen@example.com, friend@example.com ,,");

    expect(isEmailAllowed("wen@example.com", allowed)).toBe(true);
    expect(isEmailAllowed("FRIEND@example.com", allowed)).toBe(true);
    expect(isEmailAllowed("stranger@example.com", allowed)).toBe(false);
  });

  it("builds user-scoped workspace storage keys", () => {
    expect(workspaceStorageKeyForUser("usr_123")).toBe("albarque.workspace.v1.usr_123");
  });

  it("detects Supabase already-registered signup errors", () => {
    expect(isAlreadyRegisteredAuthError("User already registered")).toBe(true);
    expect(isAlreadyRegisteredAuthError("A user with this email address has already been registered")).toBe(true);
    expect(isAlreadyRegisteredAuthError("User already exists")).toBe(true);
    expect(isAlreadyRegisteredAuthError("Password is invalid")).toBe(false);
  });
});
