import { describe, expect, it } from "vitest";
import { policyEvaluationCacheKey } from "./email-policy-engine";
import { senderOrganizations } from "./email-sender-organizations";

const message = { id: "mail", sender: "Professor <Personal@example.org>", subject: "Seminar" };
const person = { user_id: "u", id: "p", entity_type: "person", organization: "Legacy", notes: "private" };
const alias = { user_id: "u", contact_id: "p", identity_type: "email", identity_value: "personal@example.org", source: "user_explicit" };
const affiliation = { user_id: "u", person_id: "p", organization_id: "dept", status: "current" };
const department = { user_id: "u", entity_type: "organization", id: "dept", label: "Political Science", parent_organization_id: "uni" };
const university = { user_id: "u", entity_type: "organization", id: "uni", label: "Waseda University" };

type Row = Record<string, unknown>;
function db(contacts: Row[], identities: Row[] = [], affiliations: Row[] = []) {
  const tables: Record<string, Row[]> = {
    workspace_contacts: contacts,
    workspace_contact_identities: identities,
    workspace_relationship_affiliations: affiliations
  };
  return { from(table: string) {
    let rows = tables[table];
    return {
      select() { return this; },
      order() { return this; },
      eq(key: string, value: string) { rows = rows.filter(row => row[key] === value); return this; },
      neq(key: string, value: string) { rows = rows.filter(row => row[key] !== value); return this; },
      in(key: string, values: string[]) { rows = rows.filter(row => values.includes(String(row[key]))); return this; },
      limit(n: number) { return { data: rows.slice(0, n), error: null }; }
    };
  } } as unknown as Parameters<typeof senderOrganizations>[2];
}

describe("saved sender organizations", () => {
  it("recognizes a personal address and includes only current organizations and their parents", async () => {
    const organizations = await senderOrganizations("u", message, db([person, department, university,
      { ...university, user_id: "other", label: "unrelated" }], [alias], [affiliation]));
    expect(organizations).toEqual(["Political Science", "Waseda University"]);
    const original = policyEvaluationCacheKey({ message, policies: [] });
    expect(policyEvaluationCacheKey({ message: { ...message, senderOrganizations: organizations }, policies: [] })).not.toBe(original);
  });

  it("bounds the primary contact's legacy organization and declines ambiguous identities", async () => {
    const primary = { ...person, primary_email_normalized: alias.identity_value, organization: "x".repeat(200) };
    expect(await senderOrganizations("u", message, db([primary]))).toEqual(["x".repeat(120)]);
    expect(await senderOrganizations("u", message, db([primary, { ...primary, id: "p2" }]))).toBeUndefined();
  });

  it("ignores archived, unconfirmed, former and cross-owner associations", async () => {
    for (const source of [
      db([{ ...person, status: "archived" }], [alias]),
      db([person], [{ ...alias, source: "email_extraction", verified: false }]),
      db([person], [alias], [{ ...affiliation, status: "former" }]),
      db([person], [{ ...alias, user_id: "other" }]),
      db([person], [alias], [{ ...affiliation, user_id: "u" }, { ...affiliation, user_id: "other" }])
    ]) expect(await senderOrganizations("u", message, source)).toBeUndefined();
  });
});
