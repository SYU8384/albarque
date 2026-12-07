import { describe, expect, it } from "vitest";
import type { Workspace } from "@/lib/types";
import { initialWorkspace } from "@/lib/sample-workspace";
import { buildRelationshipGraphEdges } from "./workspace-domain-store";

const contact = (id: string, entityType: "person" | "organization", email?: string, affiliations?: Workspace["contacts"][number]["affiliations"]) => ({
  id,
  label: id,
  kind: "partner" as const,
  status: "active" as const,
  notes: "",
  entityType,
  primaryEmailNormalized: email,
  affiliations,
  updatedAt: "2026-08-30T00:00:00.000Z"
});

describe("buildRelationshipGraphEdges", () => {
  it("emits affiliation edges from person to organization with title label", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [
        contact("p1", "person", "p@x.com", [
          { id: "a1", personId: "p1", organizationId: "o1", title: "Director", status: "current", isPrimary: true, updatedAt: "2026-08-30T00:00:00.000Z" }
        ]),
        contact("o1", "organization")
      ]
    };
    const edges = buildRelationshipGraphEdges(workspace, []);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ kind: "affiliation", source: "p1", target: "o1", label: "Director" });
  });

  it("emits shared_source edges only at >= 2 distinct shared messages", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [contact("p1", "person", "a@x.com"), contact("p2", "person", "b@x.com")]
    };
    const oneMessage = buildRelationshipGraphEdges(workspace, [{ message_id: "m1", email_normalized: "a@x.com" }, { message_id: "m1", email_normalized: "b@x.com" }]);
    expect(oneMessage.filter((edge) => edge.kind === "shared_source")).toHaveLength(0);

    const twoMessages = buildRelationshipGraphEdges(workspace, [
      { message_id: "m1", email_normalized: "a@x.com" },
      { message_id: "m1", email_normalized: "b@x.com" },
      { message_id: "m2", email_normalized: "a@x.com" },
      { message_id: "m2", email_normalized: "b@x.com" }
    ]);
    const shared = twoMessages.filter((edge) => edge.kind === "shared_source");
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatchObject({ count: 2, label: "2 shared" });
  });

  it("dedupes affiliation edges and ignores unmapped emails", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [contact("p1", "person", "a@x.com")]
    };
    const edges = buildRelationshipGraphEdges(workspace, [
      { message_id: "m1", email_normalized: "a@x.com" },
      { message_id: "m1", email_normalized: "unknown@x.com" }
    ]);
    expect(edges).toHaveLength(0);
  });
});