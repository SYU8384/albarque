import { beforeEach, describe, expect, it } from "vitest";
import { claimFirstRun, firstRunStatus, noteMailboxConnected, readFirstRun, writeFirstRun, type FirstRunInput } from "./first-run-owed";
import type { MailAccount } from "./email-accounts";

const account = (patch: Partial<MailAccount> = {}): MailAccount => ({
  id: "m1", provider: "gmail", transport: "gmail_api" as MailAccount["transport"], email: "a@example.com", status: "connected",
  sync_actions: false, import_since: "2026-10-22", last_sync_at: "2026-11-22T11:59:00Z", retry_at: null, last_error: null, generation: 1, ...patch,
});
const input = (patch: Partial<FirstRunInput> = {}): FirstRunInput => ({
  armed: true, accountsLoaded: true, accounts: [account()], inboxLoading: false, inboxFailed: false, owed: 0, reading: 0, ...patch,
});

describe("firstRunStatus", () => {
  it("stays hidden unless a mailbox was just connected", () => {
    expect(firstRunStatus(input({ armed: false }))).toBe("hidden");
  });
  it("is progress, not empty, before the first sync finishes or the inbox loads", () => {
    expect(firstRunStatus(input({ accounts: [account({ last_sync_at: null })] }))).toBe("syncing");
    expect(firstRunStatus(input({ inboxLoading: true }))).toBe("syncing");
    expect(firstRunStatus(input({ accountsLoaded: false }))).toBe("syncing");
  });
  it("fails honestly when the inbox or the first sync failed", () => {
    expect(firstRunStatus(input({ inboxFailed: true }))).toBe("failed");
    expect(firstRunStatus(input({ accounts: [account({ last_sync_at: null, last_error: "boom" })] }))).toBe("failed");
    expect(firstRunStatus(input({ accounts: [account({ status: "reauth_required" })] }))).toBe("failed");
  });
  it("is ready or empty only once read, and reading while triage is unfinished", () => {
    expect(firstRunStatus(input({ owed: 2 }))).toBe("ready");
    expect(firstRunStatus(input())).toBe("empty");
    expect(firstRunStatus(input({ reading: 4 }))).toBe("reading");
    expect(firstRunStatus(input({ owed: 2, reading: 4 }))).toBe("reading");
  });
});

describe("first-run storage", () => {
  beforeEach(() => window.localStorage.clear());
  it("arms for the next signed-in workspace once, and never after dismissal", () => {
    expect(claimFirstRun("u1")).toBeUndefined();
    noteMailboxConnected();
    expect(claimFirstRun("u1")).toBe("armed");
    writeFirstRun("u1", "dismissed");
    noteMailboxConnected();
    expect(claimFirstRun("u1")).toBe("dismissed");
    expect(readFirstRun("u2")).toBeUndefined();
  });
});
