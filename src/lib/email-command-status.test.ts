import { describe, expect, it } from "vitest";
import {
  emailCommandForBulkAction,
  mailStatusAfterBulkAction,
  mailStatusAfterEmailCommand,
  patchForEmailMessageCommandOn,
} from "./email-command-status";

const inboxImportant = { queue: "review", disposition: "inbox" } as const;
const archivedFyi = { queue: "fyi", disposition: "archived" } as const;

describe("mailStatusAfterEmailCommand", () => {
  it.each([
    ["archive", "done"],
    ["restore", "important"],
    ["mark_fyi", "fyi"],
    ["mark_suggestions", "suggestions"],
    ["mark_important", "important"],
    ["mark_waiting", "waiting"],
    ["mark_spam", "spam"],
    ["mark_trash", "trash"],
  ] as const)("moves an Inbox message on %s to %s", (command, status) => {
    expect(mailStatusAfterEmailCommand(command, inboxImportant)).toBe(status);
  });

  it("returns a message from spam to the status its queue holds", () => {
    expect(mailStatusAfterEmailCommand("not_spam", { queue: "needs_reply", disposition: "spam" })).toBe("suggestions");
    expect(mailStatusAfterEmailCommand("not_spam", { queue: "fyi", disposition: "spam" })).toBe("fyi");
  });

  it("leaves the status alone for marker, snooze, mute and work-queue commands", () => {
    for (const command of ["flag", "pin", "snooze", "mute", "add_to_work_queue"] as const) {
      expect(mailStatusAfterEmailCommand(command, inboxImportant)).toBeNull();
    }
  });

  it("reads a missing triage as an Inbox FYI message", () => {
    expect(mailStatusAfterEmailCommand("mark_waiting", {})).toBe("waiting");
    expect(mailStatusAfterEmailCommand("not_spam", {})).toBe("fyi");
  });
});

describe("the conversation rule", () => {
  it("brings a Done conversation back to the Inbox when the User picks an Inbox status", () => {
    expect(mailStatusAfterEmailCommand("mark_waiting", archivedFyi)).toBe("done");
    expect(mailStatusAfterEmailCommand("mark_waiting", archivedFyi, { conversation: true })).toBe("waiting");
    expect(patchForEmailMessageCommandOn("mark_fyi", archivedFyi, { conversation: true }).disposition).toBe("inbox");
  });

  it("keeps a reply-needed conversation in the reply queue when moved to Suggestions", () => {
    const current = { queue: "needs_reply", disposition: "inbox" } as const;
    expect(patchForEmailMessageCommandOn("mark_suggestions", current).queue).toBe("to_do");
    expect(patchForEmailMessageCommandOn("mark_suggestions", current, { conversation: true }).queue).toBe("needs_reply");
  });

  it("does not touch commands that leave the Inbox", () => {
    expect(patchForEmailMessageCommandOn("archive", inboxImportant, { conversation: true }).disposition).toBe("archived");
  });
});

describe("bulk actions", () => {
  it.each([
    ["move_suggestions", "mark_suggestions", "suggestions"],
    ["move_important", "mark_important", "important"],
    ["move_waiting", "mark_waiting", "waiting"],
    ["move_fyi", "mark_fyi", "fyi"],
    ["move_done", "archive", "done"],
    ["mark_spam", "mark_spam", "spam"],
    ["delete", "mark_trash", "trash"],
  ] as const)("runs %s as %s, ending in %s", (action, command, status) => {
    expect(emailCommandForBulkAction(action)).toBe(command);
    expect(mailStatusAfterBulkAction(action)).toBe(status);
  });

  it("has no status command for read changes", () => {
    expect(emailCommandForBulkAction("mark_read")).toBeNull();
    expect(mailStatusAfterBulkAction("mark_unread")).toBeNull();
  });
});
