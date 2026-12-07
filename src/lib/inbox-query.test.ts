import { describe, expect, it } from "vitest";
import { inboxCountScopeKey, inboxQueryKey, normalizeInboxQuery, normalizeSavedInboxQuery, resolveInboxStatusSelection, storedInboxWorkflows, serializeInboxQuery } from "./inbox-query";

describe("Inbox Query", () => {
  it("normalizes equivalent workflow and category sets into one identity", () => {
    const first = normalizeInboxQuery({ workflows: ["waiting", "important"], category: ["hollin", "urbanism"], priority: "all", flag: "all", flagged: false, q: "  hello ", sort: "newest" })!;
    const second = normalizeInboxQuery({ workflows: ["important", "waiting"], category: ["urbanism", "hollin"], priority: "all", flag: "all", flagged: false, q: "hello", sort: "newest" })!;
    expect(inboxQueryKey(first)).toBe(inboxQueryKey(second));
    expect(inboxCountScopeKey("user-1", first)).toBe(inboxCountScopeKey("user-1", second));
    expect(serializeInboxQuery(first).toString()).toContain("workflow=important");
  });

  it("rejects unsupported workflow and oversized category input", () => {
    expect(normalizeInboxQuery({ workflows: ["unknown" as never], category: [], priority: "all", flag: "all", flagged: false, q: "", sort: "newest" })).toBeNull();
    expect(normalizeInboxQuery({ workflows: [], category: Array.from({ length: 17 }, (_, index) => `category-${index}`), priority: "all", flag: "all", flagged: false, q: "", sort: "newest" })).toBeNull();
  });
});

it("isolates account inbox cache and request identities",()=>{
 const base=normalizeInboxQuery({})!;
 const account=normalizeInboxQuery({accountId:"11111111-1111-4111-8111-111111111111"})!;
 expect(inboxQueryKey(base)).not.toBe(inboxQueryKey(account));
 expect(serializeInboxQuery(account).get("accountId")).toBe(account.accountId);
 expect(normalizeInboxQuery({accountId:"invalid"})).toBeNull();
});

it("canonicalizes multiple accounts across cache, counts and request serialization", () => {
 const a="11111111-1111-4111-8111-111111111111", b="22222222-2222-4222-8222-222222222222";
 const first=normalizeInboxQuery({accountIds:[b,a,a]})!;
 const second=normalizeInboxQuery({accountIds:[a,b]})!;
 expect(inboxQueryKey(first)).toBe(inboxQueryKey(second));
 expect(inboxCountScopeKey("owner",first)).toBe(inboxCountScopeKey("owner",second));
 expect(serializeInboxQuery(first).getAll("accountId")).toEqual([a,b]);
 expect(inboxQueryKey(first)).not.toBe(inboxQueryKey(normalizeInboxQuery({accountId:a})!));
 expect(inboxQueryKey(normalizeInboxQuery({accountIds:[a]})!)).toBe(inboxQueryKey(normalizeInboxQuery({accountId:a})!));
 expect(normalizeInboxQuery({accountId:a,accountIds:[b]})).toBeNull();
 expect(normalizeInboxQuery({accountIds:[a,"invalid"]})).toBeNull();
 expect(normalizeInboxQuery({accountIds:[null] as never})).toBeNull();
 expect(normalizeInboxQuery({accountIds:Array(101).fill(a)})).toBeNull();
});

it("restores a legacy Waiting filter as FYI and includes both stored queues", () => {
  expect(normalizeSavedInboxQuery({ workflows: ["waiting"], statusSelection: ["waiting"] })).toMatchObject({ workflows: ["fyi"], statusSelection: ["fyi"] });
  expect(storedInboxWorkflows(resolveInboxStatusSelection(["fyi"]))).toEqual(["fyi", "waiting"]);
  expect(storedInboxWorkflows(resolveInboxStatusSelection(["!fyi"]))).not.toContain("waiting");
});

describe("the Snoozed view query", () => {
  it("keeps a separate identity and round-trips through the URL", () => {
    const base = normalizeInboxQuery({ workflows: ["suggestions"] })!;
    const snoozed = normalizeInboxQuery({ workflows: ["suggestions"], snoozed: true })!;
    expect(inboxQueryKey(snoozed)).not.toBe(inboxQueryKey(base));
    expect(serializeInboxQuery(snoozed).get("snoozed")).toBe("true");
    expect(serializeInboxQuery(base).has("snoozed")).toBe(false);
  });
});

it("gives the Muted view its own cache identity and request flag", () => {
 const inbox=normalizeInboxQuery({ conversations: true })!;
 const muted=normalizeInboxQuery({ conversations: true, muted: true })!;
 expect(muted.muted).toBe(true);
 expect(inboxQueryKey(muted)).not.toBe(inboxQueryKey(inbox));
 expect(serializeInboxQuery(muted).get("muted")).toBe("true");
 expect(serializeInboxQuery(inbox).has("muted")).toBe(false);
});
