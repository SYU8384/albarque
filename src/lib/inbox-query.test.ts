import { describe, expect, it } from "vitest";
import { inboxCountFilters, inboxCountScopeKey, inboxQueryFilters, inboxQueryKey, normalizeInboxQuery, normalizeSavedInboxQuery, parseInboxQueryBody, parseInboxQueryParams, readInboxQueryParams, resolveInboxStatusSelection, splitLegacyStatusTokens, storedInboxWorkflows, serializeInboxQuery, type InboxQuery } from "./inbox-query";
import { encodeEmailSearch } from "./email-search";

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

describe("parsing an Inbox query", () => {
  const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
  const full = normalizeInboxQuery({
    accountIds: [b, a], workflows: ["fyi", "important"], category: ["clients", "!newsletters"],
    priority: "high", flag: "deadline", flagged: true, unread: true, q: "contract", sort: "priority",
    includeOutgoing: true, conversations: true, snoozed: true, muted: true,
  })!;
  const variants: Array<[string, Partial<InboxQuery>]> = [
    ["default", {}],
    ["every field", full],
    ["one account", { accountId: a }],
    ["spam folder", { workflows: ["spam"] }],
    ["waiting", { workflows: ["waiting"] }],
    ["structured search", { q: encodeEmailSearch({ text: "合同", fileType: "pdf" }) }],
    ["snoozed only", { snoozed: true, conversations: true }],
    ["muted only", { muted: true }],
    ["outgoing only", { includeOutgoing: true }],
  ];

  it.each(variants)("round-trips %s through request parameters and JSON", (_name, input) => {
    const query = normalizeInboxQuery(input)!;
    const fromParams = parseInboxQueryParams(serializeInboxQuery(query));
    expect(fromParams).toEqual({ ok: true, query: expect.anything() });
    expect(fromParams.ok && inboxQueryKey(fromParams.query)).toBe(inboxQueryKey(query));
    const fromBody = parseInboxQueryBody(JSON.parse(JSON.stringify(query)));
    expect(fromBody && inboxQueryKey(fromBody)).toBe(inboxQueryKey(query));
    expect(inboxQueryKey(readInboxQueryParams(serializeInboxQuery(query)))).toBe(inboxQueryKey(query));
  });

  it("gives every field its own place in the key", () => {
    const keys = new Set([
      {}, { workflows: ["fyi"] }, { category: ["clients"] }, { priority: "low" }, { flag: "vip" }, { flagged: true },
      { unread: true }, { q: "x" }, { sort: "priority" }, { accountId: a }, { includeOutgoing: true },
      { conversations: true }, { snoozed: true }, { muted: true },
    ].map(input => inboxQueryKey(normalizeInboxQuery(input as Partial<InboxQuery>)!)));
    expect(keys.size).toBe(14);
  });

  it.each([
    "workflow=retired", "view=retired", "view=", "category=q:retired", "priority=urgent", "flag=marketing",
    "sort=sender", "accountId=invalid", `q=${"om-search-v9:broken"}`,
    Array.from({ length: 17 }, (_, index) => `category=c${index}`).join("&"),
  ])("rejects %s", (params) => {
    expect(parseInboxQueryParams(new URLSearchParams(params)).ok).toBe(false);
  });

  it("reads a page address leniently, keeping the valid parts", () => {
    const query = readInboxQueryParams(new URLSearchParams(`workflow=retired&workflow=important&priority=urgent&flag=vip&sort=sender&accountId=invalid&accountId=${a}`));
    expect(query).toMatchObject({ workflows: ["important"], priority: "all", flag: "vip", sort: "newest", accountId: a });
    expect(readInboxQueryParams(new URLSearchParams("q=om-search-v9:broken")).q).toBe("");
  });

  it("rejects malformed JSON queries", () => {
    expect(parseInboxQueryBody(null)).toBeNull();
    expect(parseInboxQueryBody([])).toBeNull();
    expect(parseInboxQueryBody({ workflows: ["retired"] })).toBeNull();
    expect(parseInboxQueryBody({ flagged: "yes" })).toBeNull();
    expect(parseInboxQueryBody({ priority: 3 })).toBeNull();
    expect(parseInboxQueryBody({ priority: "urgent" })).toBeNull();
    expect(parseInboxQueryBody({ category: [1] })).toBeNull();
    expect(parseInboxQueryBody({ accountIds: ["invalid"] })).toBeNull();
    expect(parseInboxQueryBody({ snoozed: 1 })).toBeNull();
  });

  it("translates the older view, label and q: spellings into Mail statuses", () => {
    const legacy = parseInboxQueryParams(new URLSearchParams("view=suggestions&category=q:important&category=hollin"));
    expect(legacy.ok && legacy.query).toMatchObject({ workflows: ["suggestions", "important"], category: ["hollin"] });
    const label = parseInboxQueryParams(new URLSearchParams("label=q:fyi,clients"));
    expect(label.ok && label.query).toMatchObject({ workflows: ["fyi"], category: ["clients"] });
    expect(parseInboxQueryBody({ view: "fyi", category: "q:important,brand-deals" })).toMatchObject({ workflows: ["fyi", "important"], category: ["brand-deals"] });
    expect(splitLegacyStatusTokens(["q:waiting", "clients"])).toEqual({ statuses: ["waiting"], categories: ["clients"] });
  });

  it("keeps Waiting as its own Mail status; only the Inbox view selection folds it into FYI", () => {
    const parsed = parseInboxQueryParams(new URLSearchParams("workflow=waiting"));
    expect(parsed.ok && parsed.query.workflows).toEqual(["waiting"]);
    expect(resolveInboxStatusSelection(readInboxQueryParams(new URLSearchParams("workflow=waiting")).workflows)).toEqual(["fyi"]);
  });

  it("derives list, count and selection filters from one query", () => {
    expect(inboxQueryFilters(full)).toEqual({
      accountIds: [a, b], workflows: ["fyi", "important"], label: ["clients", "!newsletters"], priority: "high", flag: "deadline",
      flagged: true, unread: true, query: "contract", includeOutgoing: true, conversations: true, snoozed: true, muted: true,
    });
    expect(inboxCountFilters(full)).not.toHaveProperty("unread");
    expect(inboxCountFilters(full)).not.toHaveProperty("snoozed");
    expect(inboxQueryFilters(normalizeInboxQuery({})!)).toEqual({ workflows: [], label: [], flagged: false, unread: false, includeOutgoing: false });
  });
});
