import { describe, expect, it } from "vitest";
import { matchRelationships } from "./chat-relationship-lookup";
import type { WorkspaceContact } from "./types";

const card = (over: Partial<WorkspaceContact>): WorkspaceContact => ({
  id: over.label ?? "x", label: "x", kind: "other", status: "active", notes: "", updatedAt: "2026-11-01T00:00:00Z", ...over,
});
const icc = card({ id: "icc", label: "ICC", entityType: "organization", notes: "International Community Center at Waseda." });
const tang = card({ id: "tang", label: "Tang", relationshipToUser: "Professor I TA for", localizedLabels: { ja: "唐先生" },
  affiliations: [{ id: "a", personId: "tang", organizationId: "waseda", title: "Professor", status: "current", isPrimary: true, updatedAt: "2026-11-01T00:00:00Z" }] });
const waseda = card({ id: "waseda", label: "Waseda University", entityType: "organization" });
const old = card({ id: "old", label: "Tang Archive", status: "archived" });
const contacts = [icc, tang, waseda, old];

describe("matchRelationships", () => {
  it("finds organizations as well as people", () => {
    expect(matchRelationships("ICC", contacts).matches.map(m => [m.name, m.type])).toEqual([["ICC", "organization"]]);
  });
  it("matches localized names and leaves archived cards out", () => {
    expect(matchRelationships("唐先生", contacts).matches.map(m => m.id)).toEqual(["tang"]);
    expect(matchRelationships("Tang", contacts).matches.map(m => m.id)).toEqual(["tang"]);
  });
  it("finds people by their role at an organization and lists an organization's members", () => {
    expect(matchRelationships("professor waseda", contacts).matches.map(m => m.id)).toContain("tang");
    const person = matchRelationships("Tang", contacts).matches[0];
    expect(person.roles).toEqual([{ organization: "Waseda University", title: "Professor", department: undefined, status: "current" }]);
    expect(matchRelationships("Waseda University", contacts).matches[0].members).toEqual(["Tang"]);
  });
  it("ranks a name match above a match in notes and returns nothing for an empty query", () => {
    expect(matchRelationships("waseda", contacts).matches[0].id).toBe("waseda");
    expect(matchRelationships("  ", contacts)).toEqual({ matches: [], total: 0 });
  });
  it("matches a role by the organization's name in another language", () => {
    const wasedaJa = card({ id: "waseda", label: "早稲田大学", entityType: "organization", localizedLabels: { en: "Waseda University" } });
    expect(matchRelationships("professor waseda", [tang, wasedaJa]).matches.map(m => m.id)).toContain("tang");
    expect(matchRelationships("Tang", [tang, wasedaJa]).matches[0].roles?.[0].organization).toBe("早稲田大学");
  });
  it("counts a saved primary organization link as membership unless an affiliation says otherwise", () => {
    const linked = card({ id: "li", label: "Li", organizationContactId: "waseda" });
    const former = card({ id: "mo", label: "Mo", organizationContactId: "waseda",
      affiliations: [{ id: "b", personId: "mo", organizationId: "waseda", status: "former", isPrimary: true, updatedAt: "2026-11-01T00:00:00Z" }] });
    expect(matchRelationships("Waseda University", [waseda, tang, linked, former]).matches[0].members).toEqual(["Tang", "Li"]);
  });
});
