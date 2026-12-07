// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const apply = vi.hoisted(() => vi.fn());
vi.mock("./email-triage-mutations", () => ({ applyEmailTriageUpdate: apply }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("db must be injected"); } }));
import { closeMailArchivedInGmail, closeMailRemovedFromOutlookInbox, messagesLeftInbox } from "./email-gmail-archive";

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
      get: (_, prop) => prop === "in" ? (_column: string, values: string[]) => { if (values.length > 3) calls.push(values.length); return chain(); }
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
  it("keeps the Gmail exemptions: pinned, rule-routed, Needs-action-only and still in the inbox", async () => {
    const { db, filters } = recordingDb([]);
    await closeMailRemovedFromOutlookInbox("user-1", ["m1"], db);
    expect(filters).toEqual(expect.arrayContaining([
      ["eq", "user_id", "user-1"],
      ["eq", "triage_disposition", "inbox"],
      ["in", "triage_queue", ["needs_reply", "to_do", "review"]],
      ["is", "user_pinned_at", null],
      ["is", "matched_rule_id", null],
      ["is", "matched_organization_rule_id", null],
    ]));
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
