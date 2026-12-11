import { describe, expect, it } from "vitest";
import { addressOf, comparableName, displayNameOf, nameFromAddress, suggestPeopleFromMail, type SuggestionMailRow } from "./relationship-people-suggestions";

const me = "me@example.com";
const sent = (to: string[], at: string, cc: string[] = []): SuggestionMailRow => ({ direction: "outgoing", sender: `Me <${me}>`, recipients: to, cc, received_at: at });
const got = (from: string, at: string, extra: Partial<SuggestionMailRow> = {}): SuggestionMailRow => ({ direction: "incoming", sender: from, recipients: [me], received_at: at, ...extra });
const options = { ownEmails: [me], knownEmails: [], dismissedEmails: [] };

describe("suggestPeopleFromMail", () => {
  it("offers two-way correspondents first, with their newest name", () => {
    const people = suggestPeopleFromMail([
      sent(["Tang Wei <tang@uni.example>"], "2026-12-01T00:00:00Z"),
      got("Wei Tang <TANG@uni.example>", "2026-12-02T00:00:00Z"),
      got("\"Tang Wei (Prof.)\" <tang@uni.example>", "2026-12-03T00:00:00Z"),
      sent(["ana@x.example"], "2026-11-01T00:00:00Z"),
      sent(["ana@x.example"], "2026-11-02T00:00:00Z"),
    ], options);
    expect(people).toEqual([
      { email: "tang@uni.example", name: "Tang Wei (Prof.)", sent: 1, received: 2, lastAt: "2026-12-03T00:00:00Z" },
      { email: "ana@x.example", name: "Ana", sent: 2, received: 0, lastAt: "2026-11-02T00:00:00Z" },
    ]);
  });

  it("needs the owner to have written to them", () => {
    const people = suggestPeopleFromMail([got("Bo <bo@x.example>", "2026-12-01T00:00:00Z"), got("Bo <bo@x.example>", "2026-12-02T00:00:00Z"), sent(["cy@x.example"], "2026-12-01T00:00:00Z")], options);
    expect(people).toEqual([]);
  });

  it("leaves out newsletters, no-reply senders, broadcasts, own, saved and dismissed addresses", () => {
    const many = Array.from({ length: 11 }, (_, i) => `p${i}@x.example`);
    const people = suggestPeopleFromMail([
      sent(["news@shop.example"], "2026-12-01T00:00:00Z"), sent(["news@shop.example"], "2026-12-02T00:00:00Z"),
      got("Shop <news@shop.example>", "2026-12-03T00:00:00Z", { list_unsubscribe: "<mailto:u@shop.example>" }),
      sent(["no-reply@bank.example"], "2026-12-01T00:00:00Z"), sent(["no-reply@bank.example"], "2026-12-02T00:00:00Z"),
      sent(many, "2026-12-01T00:00:00Z"), sent(many, "2026-12-02T00:00:00Z"),
      sent([me, "alias@example.com"], "2026-12-01T00:00:00Z"), sent([me, "alias@example.com"], "2026-12-02T00:00:00Z"),
      sent(["saved@x.example"], "2026-12-01T00:00:00Z"), got("saved@x.example", "2026-12-02T00:00:00Z"),
      sent(["gone@x.example"], "2026-12-01T00:00:00Z"), got("gone@x.example", "2026-12-02T00:00:00Z"),
    ], { ownEmails: [me, "alias@example.com"], knownEmails: ["SAVED@x.example"], dismissedEmails: ["gone@x.example"] });
    expect(people).toEqual([]);
  });

  it("keeps a colleague who also sends a list digest", () => {
    const people = suggestPeopleFromMail([
      sent(["lee@x.example"], "2026-12-01T00:00:00Z"),
      got("Lee <lee@x.example>", "2026-12-02T00:00:00Z", { list_id: "<lab.x.example>" }),
      got("Lee <lee@x.example>", "2026-12-03T00:00:00Z"),
    ], options);
    expect(people.map(person => [person.email, person.received])).toEqual([["lee@x.example", 1]]);
  });

  it("counts Cc and caps the list", () => {
    const rows = Array.from({ length: 40 }, (_, i) => [sent([`a${i}@x.example`], "2026-12-01T00:00:00Z", [`c${i}@x.example`]), sent([`a${i}@x.example`], "2026-12-02T00:00:00Z")]).flat();
    const people = suggestPeopleFromMail(rows, { ...options, limit: 5 });
    expect(people).toHaveLength(5);
    expect(people.every(person => person.email.startsWith("a"))).toBe(true);
  });
});

describe("broadcasts, role addresses and apostrophes", () => {
  it("ignores mail to a crowd in either direction, and support@ that never wrote back", () => {
    const crowd = Array.from({ length: 11 }, (_, i) => `p${i}@x.example`);
    const people = suggestPeopleFromMail([
      sent(["lee@x.example"], "2026-12-01T00:00:00Z"),
      got("Lee <lee@x.example>", "2026-12-02T00:00:00Z", { recipients: [me, ...crowd] }),
      { ...sent(["kim@x.example"], "2026-12-01T00:00:00Z"), bcc: crowd }, sent(["kim@x.example"], "2026-12-02T00:00:00Z"),
      sent(["support@vendor.example"], "2026-12-01T00:00:00Z"), sent(["support@vendor.example"], "2026-12-02T00:00:00Z"),
      sent(["O'Connor <o'connor@uni.example>"], "2026-12-01T00:00:00Z"), got("O'Connor <o'connor@uni.example>", "2026-12-02T00:00:00Z"),
    ], options);
    expect(people.map(person => [person.email, person.name, person.sent, person.received])).toEqual([["o'connor@uni.example", "O'Connor", 1, 1]]);
  });

  it("counts a personal reply from a role address, but not its newsletter", () => {
    const people = suggestPeopleFromMail([
      sent(["support@vendor.example"], "2026-12-01T00:00:00Z"),
      got("Mia <support@vendor.example>", "2026-12-02T00:00:00Z", { triage_queue: "review" }),
      sent(["info@club.example"], "2026-12-01T00:00:00Z"),
      got("Club <info@club.example>", "2026-12-02T00:00:00Z", { list_unsubscribe: "<https://club.example/u>" }),
    ], options);
    expect(people.map(person => [person.email, person.received])).toEqual([["support@vendor.example", 1]]);
  });

  it("reads only a header-sized string", () => {
    const started = performance.now();
    expect(addressOf("a".repeat(50_000) + "@x")).toBe("");
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("compares names the way saved-record matching does", () => {
    expect(comparableName("Dr. Ana  Ruiz")).toBe(comparableName("ana ruiz"));
    expect(comparableName("ＡＮＡ")).toBe("ana");
  });
});

describe("names", () => {
  it("reads display names and falls back to the address", () => {
    expect(displayNameOf("\"Sato, Ken\" <ken@x.example>")).toBe("Sato, Ken");
    expect(displayNameOf("ken@x.example")).toBe("");
    expect(displayNameOf("'Ken' <ken@x.example>")).toBe("Ken");
    expect(addressOf("<'alex@example.com>")).toBe("'alex@example.com");
    expect(addressOf("'alex@example.com'")).toBe("alex@example.com");
    expect(addressOf("O'Connor <o'connor@uni.example>")).toBe("o'connor@uni.example");
    expect(nameFromAddress("tang.wei+lab@x.example")).toBe("Tang Wei");
    expect(nameFromAddress("12345@x.example")).toBe("12345@x.example");
  });
});
