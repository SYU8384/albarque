import { describe, expect, it } from "vitest";
import { matchOrganizationByDomain, matchOrganizationCard, organizationDomainStem, organizationTextMatchesCard, parentInstitutionName } from "./organization-match";

const spse = { id: "spse", label: "Faculty of Urban Studies and Economics (SPSE)" };
const gsps = { id: "gsps", label: "Graduate School of Urban Studies (GSPS)" };
const hollin = { id: "hollin", label: "Hollin University" };

describe("organization matching", () => {
  it.each([
    "School of Urban Studies & Economics, Hollin University",
    "Faculty of Urban Studies and Economics",
    "Professor, SPSE",
    "the faculty of urban studies and economics",
  ])("recognizes %s as the SPSE card", text => {
    expect(organizationTextMatchesCard(text, spse)).toBe(true);
  });

  it("keeps a Graduate School distinct from the School or Faculty of a similar name", () => {
    expect(organizationTextMatchesCard("Graduate School of Urban Studies and Economics", spse)).toBe(false);
    expect(organizationTextMatchesCard("School of Urban Studies", gsps)).toBe(false);
    expect(organizationTextMatchesCard("Graduate School of Urban Studies, Hollin University", gsps)).toBe(true);
  });

  it("does not treat a parent university alone as one of its units", () => {
    expect(organizationTextMatchesCard("Hollin University", spse)).toBe(false);
    expect(matchOrganizationCard("Hollin University", [spse, hollin])?.id).toBe("hollin");
  });

  it("prefers the unit named first over the university named after it", () => {
    expect(matchOrganizationCard("School of Urban Studies & Economics, Hollin University", [hollin, spse])?.id).toBe("spse");
  });

  it("prefers a unit over its recorded ancestor and refuses other ambiguity", () => {
    const child = { ...spse, parentOrganizationId: "hollin" };
    expect(matchOrganizationCard("SPSE / Hollin University", [hollin, child])?.id).toBe("spse");
    const twin = { id: "other-spse", label: "School of Urban Studies and Economics, Meiji University" };
    expect(matchOrganizationCard("School of Urban Studies and Economics", [spse, twin])).toBeUndefined();
  });

  it("matches localized card names and ignores empty text", () => {
    const localized = { id: "seikei", label: "SPSE", localizedLabels: { ja: "桜庭大学都市経済学術院" } };
    expect(matchOrganizationCard("桜庭大学都市経済学術院", [localized])?.id).toBe("seikei");
    expect(matchOrganizationCard("", [spse])).toBeUndefined();
    expect(matchOrganizationCard(undefined, [spse])).toBeUndefined();
  });
});

describe("parent institutions and mail domains", () => {
  it("reads the parent institution named after a unit", () => {
    expect(parentInstitutionName("School of Urban Studies & Economics, Hollin University")).toBe("Hollin University");
    expect(parentInstitutionName("大学院都市科学研究科、桜庭大学")).toBe("桜庭大学");
    expect(parentInstitutionName("Hollin University")).toBeUndefined();
    expect(parentInstitutionName("Faculty of Urban Studies and Economics (SPSE)")).toBeUndefined();
    expect(parentInstitutionName("Institute of Developing Economies, School of Law")).toBeUndefined();
  });

  it("reads the distinctive label of a bare domain only", () => {
    expect(organizationDomainStem("hollin.jp")).toBe("hollin");
    expect(organizationDomainStem("mail.hollin.ac.jp")).toBe("hollin");
    expect(organizationDomainStem("Hollin University")).toBeUndefined();
    expect(organizationDomainStem("gmail.com")).toBe("gmail");
    expect(organizationDomainStem("a.jp")).toBeUndefined();
  });

  it("matches a domain to the single top-level card carrying its name", () => {
    expect(matchOrganizationByDomain("hollin.jp", [spse, hollin])?.id).toBe("hollin");
    expect(matchOrganizationByDomain("hollin.jp", [spse, { id: "unit", label: "Hollin Business School", parentOrganizationId: "hollin" }, hollin])?.id).toBe("hollin");
    expect(matchOrganizationByDomain("hollin.jp", [hollin, { id: "wias", label: "Hollin Institute for Advanced Study" }])).toBeUndefined();
    expect(matchOrganizationByDomain("hollin.jp", [spse])).toBeUndefined();
    expect(matchOrganizationByDomain("Hollin University", [hollin])).toBeUndefined();
  });
});
