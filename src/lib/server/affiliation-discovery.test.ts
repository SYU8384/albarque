import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admit: vi.fn(), agent: vi.fn(), ai: vi.fn() }));
vi.mock("./proposal-pipeline", () => ({ admitProposalCandidates: mocks.admit }));
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: mocks.agent }));
vi.mock("./ai-capabilities", () => ({ canRunAiJob: mocks.ai }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("no admin in tests"); } }));

import { discoverAffiliations, mentionLines, ownMessageText, parseAffiliationAssessment, searchableNames, sharedNewOrganizations } from "./affiliation-discovery";
import { suggestionObservationKey } from "./suggestion-admission";

type Row = Record<string, unknown>;

/** Minimal owner-scoped table fake: filters by eq/in/neq, records writes. */
function fakeDb(tables: Record<string, Row[]>) {
  const writes: Array<{ table: string; op: string; value: unknown }> = [];
  const owners: unknown[] = [];
  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let op = "select", value: unknown;
    const query = {
      select: () => query,
      eq: (field: string, expected: unknown) => { if (field === "user_id") owners.push(expected); filters.push(row => row[field] === expected); return query; },
      neq: (field: string, expected: unknown) => { filters.push(row => row[field] !== expected); return query; },
      in: (field: string, values: unknown[]) => { filters.push(row => values.includes(row[field])); return query; },
      ilike: (field: string, pattern: string) => { const needle = pattern.slice(1, -1).replace(/\\(.)/g, "$1").toLowerCase(); filters.push(row => String(row[field] ?? "").toLowerCase().includes(needle)); return query; },
      order: () => query, limit: () => query,
      insert: (next: unknown) => { op = "insert"; value = next; return query; },
      update: (next: unknown) => { op = "update"; value = next; return query; },
      upsert: (next: unknown) => { op = "upsert"; value = next; return query; },
      then: (resolve: (result: unknown) => unknown) => {
        if (op !== "select") { writes.push({ table, op, value }); for (const row of [value].flat() as Row[]) (tables[table] ??= []).push(row); return Promise.resolve({ data: [value], error: null }).then(resolve); }
        return Promise.resolve({ data: (tables[table] ?? []).filter(row => filters.every(filter => filter(row))), error: null }).then(resolve);
      },
    };
    return query;
  }
  return { db: { from } as never, writes, owners };
}

const person = (id: string, label: string, extra: Row = {}) => ({ id, user_id: "owner", label, localized_labels: {}, entity_type: "person", organization: null, email: null, primary_email_normalized: null, status: "active", parent_organization_id: null, ...extra });
const spse = { id: "spse", user_id: "owner", label: "Faculty of Urban Studies and Economics (SPSE)", localized_labels: {}, entity_type: "organization", organization: null, email: null, primary_email_normalized: null, status: "active", parent_organization_id: null };

beforeEach(() => {
  mocks.admit.mockReset().mockImplementation(async (_user: string, candidates: unknown[]) => candidates.map(() => ({ created: true })));
  mocks.agent.mockReset();
  mocks.ai.mockReset().mockResolvedValue(true);
});

describe("own message text", () => {
  it("keeps the sender's own text and signature, not quoted replies", () => {
    expect(ownMessageText("Thanks.\n\nClara Prescott\nSPSE, Hollin University\n\nOn Mon, Oct 6, 2026 at 9:00 AM Wen <wen@example.com> wrote:\n> Owner signature")).toBe("Thanks.\n\nClara Prescott\nSPSE, Hollin University");
    expect(ownMessageText("承知しました。\n松田\n\n2026年10月1日(水) 12:00 Wen <wen@example.com>:\n引用された本文")).toBe("承知しました。\n松田");
  });
});

describe("mentions in other mail", () => {
  it("searches only full names, without honorifics", () => {
    expect(searchableNames({ label: "Prof. HALE Ruo (何 若)" })).toEqual(["HALE Ruo", "何 若", "何若"]);
    expect(searchableNames({ label: "Emi Kurata", localized_labels: { ja: "栗田恵美" } })).toEqual(["Emi Kurata", "栗田恵美"]);
    expect(searchableNames({ label: "Clara" })).toEqual([]);
    expect(searchableNames({ label: "松田" })).toEqual([]);
  });

  it("extracts only lines naming the person, without mail headers", () => {
    expect(mentionLines("Program\r\n10:00 Welcome Address (Emi Kurata, IPSA President, Hollin University)\r\n> As I told Prof. Kurata", "Emi Kurata"))
      .toEqual(["10:00 Welcome Address (Emi Kurata, IPSA President, Hollin University)"]);
    expect(mentionLines("Cc: ssk <ssk@list.hollin.jp>; 'HALE Ruo' <hale@hollin.jp>\n*From:* HALE Ruo <x@y.jp>\n2026年11月20日(金) 0:31 HALE Ruo <ruohale@gmail.com>:\nTA for Prof. HALE Ruo in SPSE", "HALE Ruo"))
      .toEqual(["TA for Prof. HALE Ruo in SPSE"]);
  });

  it("does not accept a mail domain as an affiliation", () => {
    const people = [{ personId: "matsuda", label: "松田哲也", names: ["Tetsuya Matsuda"], messages: [{ id: "m#0", messageId: "m", mention: true, text: "Contact: Tetsuya Matsuda (tmatsuda@hollin.jp<mailto:tmatsuda@hollin.jp>)" }] }];
    const reply = JSON.stringify({ affiliations: [{ personId: "matsuda", messageId: "m#0", organizationName: "hollin", quote: "Tetsuya Matsuda (tmatsuda@hollin.jp" }] });
    expect(() => parseAffiliationAssessment(reply, { people, organizations: [] })).toThrow("email address");
  });

  it("requires a mention quote to name the person, not just the organization", () => {
    const people = [{ personId: "kurata", label: "Emi Kurata", names: ["Emi Kurata"], messages: [{ id: "m9#0", messageId: "m9", mention: true, text: "Panel: Emi Kurata (IPSA President, Hollin University); Airo Hino (Hollin University)" }] }];
    const reply = (quote: string) => JSON.stringify({ affiliations: [{ personId: "kurata", messageId: "m9#0", organizationName: "Hollin University", quote }] });
    expect(parseAffiliationAssessment(reply("Emi Kurata (IPSA President, Hollin University)"), { people, organizations: [] }))
      .toEqual([{ personId: "kurata", messageId: "m9", organizationName: "Hollin University", quote: "Emi Kurata (IPSA President, Hollin University)" }]);
    expect(() => parseAffiliationAssessment(reply("Airo Hino (Hollin University)"), { people, organizations: [] })).toThrow();
  });
});

describe("affiliation assessment validation", () => {
  const people = [{ personId: "matsuda", label: "松田哲也", messages: [{ id: "m1", text: "よろしくお願いします。\n松田哲也\n桜庭大学都市経済学術院 教授" }] }];
  const organizations = [{ id: "spse", label: "Faculty of Urban Studies and Economics (SPSE)" }];
  const reply = (item: Record<string, unknown>) => JSON.stringify({ affiliations: [{ personId: "matsuda", messageId: "m1", ...item }] });

  it("accepts a literal quote from the person's own message that names the organization", () => {
    expect(parseAffiliationAssessment(reply({ organizationId: "spse", organizationName: "桜庭大学都市経済学術院", quote: "桜庭大学都市経済学術院 教授" }), { people, organizations }))
      .toEqual([{ personId: "matsuda", messageId: "m1", organizationId: "spse", quote: "桜庭大学都市経済学術院 教授" }]);
    expect(parseAffiliationAssessment(JSON.stringify({ affiliations: [] }), { people, organizations })).toEqual([]);
  });

  it.each([
    ["a paraphrased quote", { organizationName: "Hollin", quote: "Hollin University professor" }],
    ["a name missing from the quote", { organizationName: "SPSE", quote: "松田哲也" }],
    ["an unknown organization", { organizationId: "invented", organizationName: "桜庭大学都市経済学術院", quote: "桜庭大学都市経済学術院" }],
    ["another person's message", { messageId: "other", organizationName: "桜庭大学都市経済学術院", quote: "桜庭大学都市経済学術院" }],
  ])("rejects %s", (_name, item) => {
    expect(() => parseAffiliationAssessment(reply(item), { people, organizations })).toThrow();
  });

  it("suggests a new organization only when two different people state it", () => {
    const one = { personId: "a", organizationName: "Institute of Developing Economies", quote: "x" };
    expect(sharedNewOrganizations([one, { ...one }])).toEqual([]);
    expect(sharedNewOrganizations([one, { ...one, personId: "b" }, { personId: "c", organizationId: "spse", quote: "y" }])).toHaveLength(1);
  });
});

describe("discoverAffiliations", () => {
  it("links saved organization text written differently to the existing card, without a model call", async () => {
    const { db, owners } = fakeDb({
      workspace_contacts: [spse, person("prescott", "Clara Prescott", { organization: "School of Urban Studies & Economics, Hollin University" })],
    });
    const result = await discoverAffiliations("owner", db, { useModel: false });
    expect(result.cardText).toBe(1);
    expect(mocks.agent).not.toHaveBeenCalled();
    const [, candidates, source, options] = mocks.admit.mock.calls.find(call => call[1][0].mutation.kind === "create_affiliation")!;
    expect(candidates[0].mutation.affiliation).toEqual({ personId: "prescott", organizationId: "spse", status: "current", isPrimary: false });
    expect(candidates[0].mutation.evidence).toEqual(["School of Urban Studies & Economics, Hollin University"]);
    expect(source).toMatchObject({ sourceType: "system", sourceId: "prescott" });
    expect(options.batchFields(candidates[0].mutation).title).toBe("Clara Prescott · Faculty of Urban Studies and Economics (SPSE)");
    expect(owners.every(owner => owner === "owner")).toBe(true);
  });

  it("suggests a new parent institution and links the unit under it, even for an affiliated person", async () => {
    const hale = person("hale", "Prof. HALE Ruo", { organization: "School of Urban Studies & Economics, Hollin University" });
    const { db } = fakeDb({
      workspace_contacts: [spse, hale],
      workspace_relationship_affiliations: [{ person_id: "hale", status: "current", user_id: "owner" }],
    });
    const result = await discoverAffiliations("owner", db, { useModel: false });
    expect(result.parents).toBe(1);
    const [, candidates, source] = mocks.admit.mock.calls.find(call => call[1][0].mutation.kind === "create_contact")!;
    const [parent, link] = candidates.map((candidate: { mutation: Record<string, unknown> }) => candidate.mutation);
    expect(parent).toMatchObject({ kind: "create_contact", contact: { label: "Hollin University", entityType: "organization" }, evidence: ["School of Urban Studies & Economics, Hollin University"] });
    expect(link).toMatchObject({ kind: "update_contact", contactId: "spse", patch: { parentOrganizationId: `mutation:${parent.id}` }, dependsOnMutationIds: [parent.id] });
    expect(candidates[1].dependencyMutationIds).toEqual([parent.id]);
    expect(source).toMatchObject({ sourceType: "system", sourceId: "spse" });
  });

  it("links a unit to an existing parent card, and leaves a unit that already has a parent alone", async () => {
    const hollin = { ...spse, id: "hollin", label: "Hollin University" };
    const prescott = person("prescott", "Clara Prescott", { organization: "School of Urban Studies & Economics, Hollin University" });
    const first = fakeDb({ workspace_contacts: [spse, hollin, prescott] });
    expect((await discoverAffiliations("owner", first.db, { useModel: false })).parents).toBe(1);
    const [, candidates] = mocks.admit.mock.calls.find(call => call[1][0].mutation.kind === "update_contact")!;
    expect(candidates[0].mutation).toMatchObject({ contactId: "spse", patch: { parentOrganizationId: "hollin" } });

    mocks.admit.mockClear();
    const second = fakeDb({ workspace_contacts: [{ ...spse, parent_organization_id: "hollin" }, hollin, prescott] });
    expect((await discoverAffiliations("owner", second.db, { useModel: false })).parents).toBe(0);
    expect(mocks.admit.mock.calls.some(call => call[1][0].mutation.kind === "update_contact" || call[1][0].mutation.kind === "create_contact")).toBe(false);
  });

  it("links a person whose organization is only a mail domain to the one top-level institution card", async () => {
    const hollin = { ...spse, id: "hollin", label: "Hollin University" };
    const ishida = person("ishida", "ISHIDA Nao", { organization: "hollin.jp" });
    const { db } = fakeDb({ workspace_contacts: [spse, hollin, ishida] });
    expect((await discoverAffiliations("owner", db, { useModel: false })).cardText).toBe(1);
    const [, candidates] = mocks.admit.mock.calls.find(call => call[1][0].mutation.kind === "create_affiliation")!;
    expect(candidates[0].mutation.affiliation).toMatchObject({ personId: "ishida", organizationId: "hollin" });
  });

  it("skips people already affiliated or already asked about, and dismissed suggestions", async () => {
    const affiliated = person("hale", "Prof. HALE Ruo", { organization: "Faculty of Urban Studies and Economics (SPSE)" });
    const asked = person("kurata", "Emi Kurata", { organization: "SPSE" });
    const dismissed = person("prescott", "Clara Prescott", { organization: "SPSE" });
    const dismissedKey = suggestionObservationKey("affiliation-discovery", { kind: "create_affiliation", affiliation: { personId: "prescott", organizationId: "spse", status: "current", isPrimary: false } });
    const { db } = fakeDb({
      workspace_contacts: [spse, affiliated, asked, dismissed],
      workspace_relationship_affiliations: [{ user_id: "owner", person_id: "hale", status: "current" }],
      pending_workspace_mutations: [{ user_id: "owner", kind: "create_affiliation", payload: { affiliation: { personId: "kurata" } } }],
      workspace_proposal_batches: [{ id: "old", user_id: "owner", status: "rejected", canonical_identity_key: dismissedKey }],
    });
    expect((await discoverAffiliations("owner", db, { useModel: false })).cardText).toBe(0);
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it("reads a person's own signature once per input, and records the assessment", async () => {
    const tables = {
      workspace_contacts: [spse, person("matsuda", "松田哲也", { email: "t.matsu.fixture@gmail.com" })],
      email_messages: [{ id: "m1", user_id: "owner", sender: "松田 <t.matsu.fixture@gmail.com>", subject: "Re", normalized_from_email: "t.matsu.fixture@gmail.com", received_at: "2026-11-01T00:00:00Z", text_body: "了解です。\n松田哲也\n桜庭大学都市経済学術院 教授\n\n2026年10月1日(水) 12:00 Wen <wen@example.com>:\n> owner text" }],
    } as Record<string, Row[]>;
    const { db } = fakeDb(tables);
    mocks.agent.mockResolvedValue({ reply: JSON.stringify({ affiliations: [{ personId: "matsuda", messageId: "m1", organizationId: "spse", organizationName: "桜庭大学都市経済学術院", quote: "桜庭大学都市経済学術院 教授" }] }) });
    const first = await discoverAffiliations("owner", db);
    expect(first).toMatchObject({ fromMail: 1, assessedPeople: 1 });
    const prompt = mocks.agent.mock.calls[0][2].backgroundPrompt as string;
    expect(prompt).toContain("桜庭大学都市経済学術院 教授");
    expect(prompt).not.toContain("owner text");
    expect(mocks.admit.mock.calls[0][2]).toMatchObject({ sourceType: "email", sourceId: "m1", emailMessageId: "m1" });
    expect(tables.runtime_job_state.some(row => String(row.job_key).startsWith("affiliation-discovery:person:owner:matsuda:"))).toBe(true);

    // Same inputs: no second model call.
    await discoverAffiliations("owner", db);
    expect(mocks.agent).toHaveBeenCalledTimes(1);
  });

  it("finds people who never emailed the owner through mail that names them, and proposes a new organization only for two people", async () => {
    const announcement = "Moderator: Emi Kurata (IPSA President, Hollin University)\nWelcome: Airo Hino (Hollin University)";
    const tables = {
      workspace_contacts: [person("kurata", "Emi Kurata"), person("hino", "Airo Hino")],
      email_messages: [{ id: "conf", user_id: "owner", sender: "QCA <qca@example.org>", subject: "Program", normalized_from_email: "qca@example.org", received_at: "2026-11-01T00:00:00Z", text_body: announcement }],
    } as Record<string, Row[]>;
    const { db } = fakeDb(tables);
    const reply = (personId: string, quote: string) => ({ personId, messageId: `conf#0`, organizationName: "Hollin University", quote });
    mocks.agent.mockImplementation(async (_user: string, _payload: unknown, options: { backgroundPrompt: string }) => {
      const packet = JSON.parse(options.backgroundPrompt.slice(options.backgroundPrompt.indexOf("\n") + 1));
      const lineFor = (id: string) => packet.people.find((p: { personId: string }) => p.personId === id).messages[0];
      expect(lineFor("kurata")).toMatchObject({ kind: "mention", text: "Moderator: Emi Kurata (IPSA President, Hollin University)" });
      return { reply: JSON.stringify({ affiliations: [
        { ...reply("kurata", "Emi Kurata (IPSA President, Hollin University)"), messageId: lineFor("kurata").messageId },
        { ...reply("hino", "Airo Hino (Hollin University)"), messageId: lineFor("hino").messageId },
      ] }) };
    });
    const result = await discoverAffiliations("owner", db);
    expect(result).toMatchObject({ newOrganizations: 1, fromMail: 0, assessedPeople: 2 });
    const [, candidates, source] = mocks.admit.mock.calls[0];
    expect(candidates.map((c: { mutation: { kind: string } }) => c.mutation.kind)).toEqual(["create_contact", "create_affiliation", "create_affiliation"]);
    expect(candidates[0].mutation.contact).toMatchObject({ label: "Hollin University", entityType: "organization" });
    expect(candidates[1].mutation.affiliation.organizationId).toBe(`mutation:${candidates[0].mutation.id}`);
    expect(candidates[1].dependencyMutationIds).toEqual([candidates[0].mutation.id]);
    expect(source).toMatchObject({ sourceType: "email", sourceId: "conf" });
  });

  it("does not call the model when AI is unavailable for the owner", async () => {
    mocks.ai.mockResolvedValue(false);
    const { db } = fakeDb({ workspace_contacts: [spse, person("matsuda", "松田哲也", { email: "k@example.com" })], email_messages: [] });
    await discoverAffiliations("owner", db);
    expect(mocks.agent).not.toHaveBeenCalled();
  });
});
