import { describe, expect, it } from "vitest";
import type { Workspace } from "@/lib/types";
import { initialWorkspace } from "@/lib/sample-workspace";
import { buildCalendarViewItems, buildWorkspaceObjectDetailContext, deriveRelatedContactsBySharedSource, buildRelationshipGraphEdges, relationshipProjectsFromCorrespondence } from "./workspace-domain-store";

describe("relationshipProjectsFromCorrespondence", () => {
  it("links only projects containing the person's reviewed source emails", () => {
    const rows = [
      {
        id: "project-1",
        title: "Research workshop",
        status: "active" as const,
        updated_at: "2026-11-03T00:00:00Z",
        correspondence: { messages: [{ id: "mail-1" }, { id: "mail-2" }, { id: "other" }] },
      },
      {
        id: "project-2",
        title: "Unrelated project",
        status: "active" as const,
        updated_at: "2026-11-04T00:00:00Z",
        correspondence: { messages: [{ id: "other" }] },
      },
      {
        id: "project-3",
        title: "Archived project",
        status: "archived" as const,
        updated_at: "2026-11-05T00:00:00Z",
        correspondence: { messages: [{ id: "mail-1" }] },
      },
    ];
    expect(relationshipProjectsFromCorrespondence(rows, ["mail-1", "mail-2"])).toEqual([{
      id: "project-1",
      title: "Research workshop",
      status: "active",
      updatedAt: "2026-11-03T00:00:00Z",
      sharedEmailCount: 2,
    }]);
    expect(relationshipProjectsFromCorrespondence(rows, [])).toEqual([]);
  });
});

describe("buildCalendarViewItems", () => {
  it("projects dated work without duplicating canonical rows", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      calendarItems: [
        {
          id: "event-1",
          title: "Kickoff call",
          kind: "call",
          startsAt: "2026-06-20T09:00:00.000Z",
          updatedAt: "2026-06-19T00:00:00.000Z"
        }
      ],
      tasks: [
        {
          id: "task-1",
          title: "Send proposal",
          status: "open",
          priority: "high",
          owner: "user",
          dueAt: "2026-06-21T09:00:00.000Z",
          blockedReason: "",
          updatedAt: "2026-06-19T00:00:00.000Z"
        }
      ],
      opportunities: [
        {
          id: "opp-1",
          title: "Campaign decision",
          kind: "sponsor_deal",
          status: "open",
          stage: "decision",
          decisionAt: "2026-06-22T09:00:00.000Z",
          notes: "",
          updatedAt: "2026-06-19T00:00:00.000Z"
        }
      ],
      plans: [
        {
          id: "project-1",
          title: "Launch project",
          kind: "launch_plan",
          status: "active",
          goalIds: [],
          summary: "",
          targetAt: "2026-06-23T09:00:00.000Z",
          milestones: [
            {
              id: "milestone-1",
              projectId: "project-1",
              title: "Draft complete",
              status: "open",
              dueAt: "2026-06-24T09:00:00.000Z",
              sortOrder: 1,
              updatedAt: "2026-06-19T00:00:00.000Z"
            }
          ],
          updatedAt: "2026-06-19T00:00:00.000Z"
        }
      ],
      contacts: [
        {
          id: "rel-1",
          label: "Aki",
          kind: "partner",
          status: "active",
          notes: "",
          nextFollowUpAt: "2026-06-25T09:00:00.000Z",
          updatedAt: "2026-06-19T00:00:00.000Z"
        }
      ]
    };

    expect(buildCalendarViewItems(workspace).map((item) => [item.sourceType, item.sourceId])).toEqual([
      ["calendar_item", "event-1"],
      ["task", "task-1"],
      ["opportunity", "opp-1"],
      ["project", "project-1"],
      ["milestone", "milestone-1"],
      ["relationship_follow_up", "rel-1"]
    ]);
  });

  it("builds bounded detail context with source evidence, linked work, and timeline events", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      proposalBatches: [
        {
          id: "packet-1",
          sourceType: "email",
          sourceMessageId: "message-1",
          title: "Manage Fenty inquiry",
          summary: "Create relationship, opportunity, and next task.",
          reason: "Email contains durable work.",
          dedupeKey: "email-work:v2:message-1",
          status: "approved",
          createdAt: "2026-06-20T09:00:00.000Z",
          updatedAt: "2026-06-20T09:15:00.000Z",
          resolvedAt: "2026-06-20T09:20:00.000Z"
        }
      ],
      contacts: [
        {
          id: "rel-1",
          label: "Fenty Beauty",
          kind: "sponsor",
          status: "lead",
          notes: "",
          sourceRefs: [
            {
              id: "source-1",
              objectType: "relationship",
              objectId: "rel-1",
              emailMessageId: "message-1",
              proposalBatchId: "packet-1",
              relation: "origin",
              createdAt: "2026-06-20T09:10:00.000Z"
            }
          ],
          updatedAt: "2026-06-20T09:10:00.000Z"
        }
      ],
      opportunities: [
        {
          id: "opp-1",
          title: "Fenty summer campaign",
          kind: "sponsor_deal",
          contactId: "rel-1",
          status: "open",
          stage: "qualifying",
          nextAction: "Confirm usage rights.",
          notes: "",
          updatedAt: "2026-06-20T09:11:00.000Z"
        }
      ],
      tasks: [
        {
          id: "task-1",
          title: "Reply with rate card",
          status: "open",
          priority: "high",
          owner: "user",
          contactId: "rel-1",
          opportunityId: "opp-1",
          dueAt: "2026-06-21T09:00:00.000Z",
          updatedAt: "2026-06-20T09:12:00.000Z"
        }
      ]
    };

    const detail = buildWorkspaceObjectDetailContext(workspace, "relationship", "rel-1", [
      {
        id: "message-1",
        sender: "Aki <aki@example.com>",
        subject: "Fenty summer campaign",
        summary: "Potential sponsorship inquiry.",
        receivedAt: "2026-06-20T08:55:00.000Z"
      }
    ]);

    expect(detail.sourceRefs).toHaveLength(1);
    expect(detail.sourceEmails[0]).toMatchObject({ id: "message-1", subject: "Fenty summer campaign" });
    expect(detail.linked.opportunities[0]).toMatchObject({ id: "opp-1", title: "Fenty summer campaign" });
    expect(detail.linked.tasks[0]).toMatchObject({ id: "task-1", title: "Reply with rate card" });
    expect(detail.timeline.map((event) => event.kind)).toEqual(expect.arrayContaining(["email", "source", "review", "task", "opportunity", "update"]));
  });
});

describe("deriveRelatedContactsBySharedSource", () => {
  const baseContact = {
    id: "rel-target",
    label: "Target Person",
    kind: "partner",
    status: "active",
    notes: "",
    entityType: "person",
    primaryEmailNormalized: "target@example.com",
    updatedAt: "2026-08-30T00:00:00.000Z"
  } as const;

  const contactA = {
    id: "rel-a",
    label: "Alice",
    kind: "partner",
    status: "active",
    notes: "",
    entityType: "person",
    primaryEmailNormalized: "alice@example.com",
    updatedAt: "2026-08-30T00:00:00.000Z"
  } as const;

  const contactB = {
    id: "rel-b",
    label: "Bob",
    kind: "partner",
    status: "active",
    notes: "",
    entityType: "person",
    primaryEmailNormalized: "bob@example.com",
    updatedAt: "2026-08-30T00:00:00.000Z"
  } as const;

  const workspace: Workspace = {
    ...initialWorkspace,
    contacts: [baseContact, contactA, contactB]
  };

  it("returns contacts that share at least 2 distinct messages with the target", () => {
    const result = deriveRelatedContactsBySharedSource(baseContact, workspace, [
      { message_id: "msg-1", email_normalized: "alice@example.com" },
      { message_id: "msg-2", email_normalized: "alice@example.com" },
      { message_id: "msg-3", email_normalized: "bob@example.com" },
      { message_id: "msg-4", email_normalized: "bob@example.com" },
      { message_id: "msg-5", email_normalized: "target@example.com" }
    ]);

    expect(result.map((entry) => entry.contactId).sort()).toEqual(["rel-a", "rel-b"]);
    expect(result.find((entry) => entry.contactId === "rel-a")?.sharedConversations).toBe(2);
    expect(result.find((entry) => entry.contactId === "rel-b")?.sharedConversations).toBe(2);
  });

  it("excludes contacts that share fewer than 2 distinct messages", () => {
    const result = deriveRelatedContactsBySharedSource(baseContact, workspace, [
      { message_id: "msg-1", email_normalized: "alice@example.com" }
    ]);
    expect(result).toEqual([]);
  });

  it("deduplicates message ids per contact even if the same message has multiple roles", () => {
    const result = deriveRelatedContactsBySharedSource(baseContact, workspace, [
      { message_id: "msg-1", email_normalized: "alice@example.com" },
      { message_id: "msg-1", email_normalized: "alice@example.com" },
      { message_id: "msg-2", email_normalized: "alice@example.com" }
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.sharedConversations).toBe(2);
  });

  it("ignores co-participants whose email is not mapped to a known contact", () => {
    const result = deriveRelatedContactsBySharedSource(baseContact, workspace, [
      { message_id: "msg-1", email_normalized: "unknown@example.com" },
      { message_id: "msg-2", email_normalized: "unknown@example.com" }
    ]);
    expect(result).toEqual([]);
  });

  it("returns empty when the target has no normalized email", () => {
    const target = { ...baseContact, primaryEmailNormalized: undefined };
    const result = deriveRelatedContactsBySharedSource(target, workspace, [
      { message_id: "msg-1", email_normalized: "alice@example.com" },
      { message_id: "msg-2", email_normalized: "alice@example.com" }
    ]);
    expect(result).toEqual([]);
  });
  it("matches alternate participant addresses and never makes a self edge",()=>{
    const target={...baseContact,identities:[{type:"email" as const,value:"target-alt@example.com"}]};
    const alice={...contactA,identities:[{type:"email" as const,value:"alice-alt@example.com"}]};
    const aliases:Workspace={...workspace,contacts:[target,alice]};
    const rows=["msg-1","msg-2"].flatMap(message_id=>["target@example.com","target-alt@example.com","alice-alt@example.com"].map(email_normalized=>({message_id,email_normalized})));
    expect(deriveRelatedContactsBySharedSource(target,aliases,rows)).toMatchObject([{contactId:"rel-a",sharedConversations:2}]);
    expect(buildRelationshipGraphEdges(aliases,rows).filter(e=>e.kind==="shared_source")).toMatchObject([{source:"rel-a",target:"rel-target",count:2}]);
  });

  it("sorts results by descending shared conversation count", () => {
    const result = deriveRelatedContactsBySharedSource(baseContact, workspace, [
      { message_id: "msg-1", email_normalized: "alice@example.com" },
      { message_id: "msg-2", email_normalized: "alice@example.com" },
      { message_id: "msg-3", email_normalized: "bob@example.com" },
      { message_id: "msg-4", email_normalized: "bob@example.com" },
      { message_id: "msg-5", email_normalized: "bob@example.com" }
    ]);
    expect(result[0]?.contactId).toBe("rel-b");
    expect(result[1]?.contactId).toBe("rel-a");
  });
});

describe("organization hierarchy graph", () => {
 it("keeps hierarchy separate from person affiliations and shared sources", () => {
  const contacts: Workspace["contacts"] = [
   {id:"w",label:"Hollin",entityType:"organization",kind:"other",status:"active",notes:"",updatedAt:"v1"},
   {id:"g",label:"GSPS",entityType:"organization",parentOrganizationId:"w",kind:"other",status:"active",notes:"",updatedAt:"v1"},
   {id:"s",label:"SPSE",entityType:"organization",parentOrganizationId:"w",kind:"other",status:"active",notes:"",updatedAt:"v1"},
  ];
  const edges=buildRelationshipGraphEdges({...initialWorkspace,contacts},[]);
  expect(edges).toHaveLength(2);
  expect(edges).toContainEqual(expect.objectContaining({source:"g",target:"w",kind:"organization_parent"}));
  expect(edges).not.toContainEqual(expect.objectContaining({source:"g",target:"s"}));
 });
});

describe("saved relationship graph connections",()=>{
 it("shows a saved primary organization ID without requiring a second affiliation row",()=>{
  const contacts:Workspace["contacts"]=[
   {id:"org",label:"GSPS",entityType:"organization",kind:"other",status:"active",notes:"",updatedAt:"v1"},
   {id:"p",label:"Person",organizationContactId:"org",kind:"other",status:"active",notes:"",updatedAt:"v1"},
   {id:"text",label:"Unconfirmed person",organization:"GSPS",kind:"other",status:"active",notes:"",updatedAt:"v1"}
  ];
  const edges=buildRelationshipGraphEdges({...initialWorkspace,contacts},[]);
  expect(edges).toContainEqual(expect.objectContaining({source:"p",target:"org",kind:"affiliation",isPrimary:true}));
  expect(edges.some(e=>e.source==="text")).toBe(false);
 });
 it("prefers current affiliation labels over former rows and avoids duplicate primary links",()=>{
  const contacts:Workspace["contacts"]=[
   {id:"org",label:"GSPS",entityType:"organization",kind:"other",status:"active",notes:"",updatedAt:"v1"},
   {id:"p",label:"Person",organizationContactId:"org",kind:"other",status:"active",notes:"",updatedAt:"v1",affiliations:[
    {id:"old",personId:"p",organizationId:"org",title:"Former role",status:"former",isPrimary:false,updatedAt:"v2"},
    {id:"now",personId:"p",organizationId:"org",title:"Professor",status:"current",isPrimary:true,updatedAt:"v1"}
   ]}
  ];
  const edges=buildRelationshipGraphEdges({...initialWorkspace,contacts},[]);
  expect(edges).toHaveLength(1);expect(edges[0]).toMatchObject({label:"Professor",status:"current"});
 });
});
