// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const apply = vi.hoisted(() => vi.fn());
vi.mock("./email-triage-settlement", () => ({ writeEmailTriage: apply }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("db must be injected"); } }));
import { closeMailArchivedInGmail, closeMailRemovedFromOutlookInbox, closeMailRemovedFromProviderInbox, messagesLeftInbox, reopenMailBackInProviderInbox } from "./email-gmail-archive";

const removed = (id: string, labels: string[]) => ({ labelsRemoved: [{ message: { id }, labelIds: labels }] });
const added = (id: string, labels: string[]) => ({ labelsAdded: [{ message: { id }, labelIds: labels }] });

describe("messagesLeftInbox", () => {
  it("lists messages that lost INBOX", () => {
    expect(messagesLeftInbox([removed("a", ["INBOX"]), removed("b", ["UNREAD"])])).toEqual(["a"]);
  });
  it("forgets a message that came back to the Inbox later in the run", () => {
    expect(messagesLeftInbox([removed("a", ["INBOX"]), added("a", ["INBOX"]), removed("b", ["INBOX"])])).toEqual(["b"]);
  });
  it("keeps a message archived again after it returned", () => {
    expect(messagesLeftInbox([removed("a", ["INBOX"]), added("a", ["INBOX"]), removed("a", ["INBOX"])])).toEqual(["a"]);
  });
  it("includes mail that arrived outside the Inbox, and not mail that arrived in it", () => {
    expect(messagesLeftInbox([
      { messagesAdded: [{ message: { id: "skipped", labelIds: ["CATEGORY_UPDATES"] } }] },
      { messagesAdded: [{ message: { id: "kept", labelIds: ["INBOX", "UNREAD"] } }] },
    ])).toEqual(["skipped"]);
  });
  it("ignores other label changes and entries without ids", () => {
    expect(messagesLeftInbox([added("a", ["STARRED"]), { labelsRemoved: [{ labelIds: ["INBOX"] }] }, {}])).toEqual([]);
  });
});

function fakeDb(rows: unknown[]) {
  const chain = (): unknown => new Proxy({}, {
    get: (_, prop) => prop === "then" ? (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }) : () => chain(),
  });
  return { from: () => ({ select: () => chain() }) } as never;
}

describe("closeMailArchivedInGmail", () => {
  beforeEach(() => apply.mockReset());
  it("archives open mail with the reason written on it", async () => {
    const db = fakeDb([{ id: "m1", triage_user_locked_fields: [], direction: "incoming" }]);
    expect(await closeMailArchivedInGmail("user-1", ["g1"], db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", "m1", { disposition: "archived", reason: "Archived in Gmail." }, "system", db);
  });
  it("skips the User's own sent mail and manual queue choices", async () => {
    const db = fakeDb([
      { id: "sent", triage_user_locked_fields: [], direction: "outgoing" },
      { id: "locked", triage_user_locked_fields: ["queue"], direction: "incoming" },
    ]);
    expect(await closeMailArchivedInGmail("user-1", ["g1", "g2"], db)).toEqual({ closed: 0 });
    expect(apply).not.toHaveBeenCalled();
  });
  it("looks up Gmail ids in chunks of one hundred", async () => {
    const calls: number[] = [];
    const chain = (): unknown => new Proxy({}, {
      get: (_, prop) => prop === "in" ? (_column: string, values: string[]) => { if (values.length > 4) calls.push(values.length); return chain(); }
        : prop === "then" ? (resolve: (value: unknown) => void) => resolve({ data: [], error: null })
        : () => chain(),
    });
    const db = { from: () => ({ select: () => chain() }) } as never;
    await closeMailArchivedInGmail("user-1", Array.from({ length: 250 }, (_, index) => "g" + index), db);
    expect(calls).toEqual([100, 100, 50]);
  });
  it("tolerates a message that changed meanwhile", async () => {
    apply.mockRejectedValueOnce(new Error("[conflict]"));
    const db = fakeDb([{ id: "a", triage_user_locked_fields: [], direction: "incoming" }, { id: "b", triage_user_locked_fields: [], direction: "incoming" }]);
    expect(await closeMailArchivedInGmail("user-1", ["g"], db)).toEqual({ closed: 1 });
  });
});

describe("closeMailRemovedFromOutlookInbox", () => {
  beforeEach(() => apply.mockReset());
  function recordingDb(rows: unknown[]) {
    const filters: Array<[string, string, unknown]> = [];
    const chain = (): unknown => new Proxy({}, {
      get: (_, prop) => prop === "then" ? (resolve: (value: unknown) => void) => resolve({ data: rows, error: null })
        : (column: string, value: unknown) => { filters.push([String(prop), column, value]); return chain(); },
    });
    return { db: { from: () => ({ select: () => chain() }) } as never, filters };
  }
  it("closes open Outlook mail by Albarque id with the Outlook reason", async () => {
    const { db, filters } = recordingDb([{ id: "m1", triage_user_locked_fields: null, direction: "incoming" }]);
    expect(await closeMailRemovedFromOutlookInbox("user-1", ["m1"], db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", "m1", { disposition: "archived", reason: "Moved out of the Inbox in Outlook." }, "system", db);
    expect(filters).toContainEqual(["in", "id", ["m1"]]);
  });
  it("closes open Inbox mail, FYI and rule-routed mail included, but not pinned mail", async () => {
    const { db, filters } = recordingDb([]);
    await closeMailRemovedFromOutlookInbox("user-1", ["m1"], db);
    expect(filters).toEqual(expect.arrayContaining([
      ["eq", "user_id", "user-1"],
      ["eq", "triage_disposition", "inbox"],
      ["in", "triage_queue", ["needs_reply", "to_do", "review", "fyi"]],
      ["is", "user_pinned_at", null],
    ]));
    expect(filters.some(([, column]) => column === "matched_rule_id")).toBe(false);
  });
  it("leaves sent mail and manual disposition choices open", async () => {
    const { db } = recordingDb([
      { id: "sent", triage_user_locked_fields: [], direction: "outgoing" },
      { id: "locked", triage_user_locked_fields: ["disposition"], direction: "incoming" },
    ]);
    expect(await closeMailRemovedFromOutlookInbox("user-1", ["sent", "locked"], db)).toEqual({ closed: 0 });
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("mail deleted or junked in the mailbox", () => {
  beforeEach(() => apply.mockReset());
  it("moves it to Trash or Spam here, and archives the rest", async () => {
    const db = fakeDb([
      { id: "t", triage_user_locked_fields: [], direction: "incoming" },
      { id: "s", triage_user_locked_fields: [], direction: "incoming" },
      { id: "a", triage_user_locked_fields: [], direction: "incoming" },
    ]);
    await closeMailRemovedFromProviderInbox("user-1", "gmail_api", ["t", "s", "a"], db, new Map([["t", "trash"], ["s", "spam"]]));
    expect(apply.mock.calls.map(([, id, patch]) => [id, patch.disposition])).toEqual([["t", "trash"], ["s", "spam"], ["a", "archived"]]);
  });
});

describe("reopenMailBackInProviderInbox", () => {
  beforeEach(() => apply.mockReset());
  it("returns mail Albarque filed to the Inbox, but not mail the User filed", async () => {
    const filters: Array<[string, string, unknown]> = [];
    const rows = [
      { id: "filed", triage_user_locked_fields: [], direction: "incoming" },
      { id: "mine", triage_user_locked_fields: ["disposition"], direction: "incoming" },
    ];
    const chain = (): unknown => new Proxy({}, {
      get: (_, prop) => prop === "then" ? (resolve: (value: unknown) => void) => resolve({ data: rows, error: null })
        : (column: string, value: unknown) => { filters.push([String(prop), column, value]); return chain(); },
    });
    const db = { from: () => ({ select: () => chain() }) } as never;
    expect(await reopenMailBackInProviderInbox("user-1", "graph", ["filed", "mine"], db)).toEqual({ reopened: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", "filed", { disposition: "inbox", reason: "Back in the Inbox in Outlook." }, "system", db);
    expect(filters).toEqual(expect.arrayContaining([["eq", "triage_disposition", "archived"], ["eq", "triage_source", "system"], ["is", "matched_rule_id", null]]));
  });
});
