import { describe, expect, it, vi } from "vitest";
import type { PendingWorkspaceMutationRow } from "./workspace-store";
import {
  applyWorkspaceMutationBatchTransaction,
  approvePendingMutation,
  approvePendingMutationInBatch,
  isExplicitWorkspaceCommand,
  recordWorkspaceMutationAuditEvent,
  undoWorkspaceMutationAuditEvent
} from "./workspace-mutation-store";
import type { WorkspaceAppliedMutationRef } from "@/lib/types";

describe("workspace mutation approval graph", () => {
  it("leaves a batch-linked tag suggestion to the direct writer, since the batch transaction cannot write tag memberships", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const from = vi.fn(() => {
      const query: Record<string, unknown> = {};
      query.select = query.eq = query.neq = vi.fn(() => query);
      query.single = vi.fn(async () => ({
        data: { id: "tag-decision", proposal_batch_id: "batch", payload: { id: "tag-decision", kind: "add_contact_tag", contactTag: { contactId: "person", tagId: "tag", tagLabel: "Professor" } } },
        error: null,
      }));
      return query;
    });
    await expect(approvePendingMutationInBatch("u1", "tag-decision", { rpc, from } as never)).resolves.toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("applies a reviewed tag as a membership without making the contact an Undo target", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const from = vi.fn((table: string) => {
      const query: Record<string, unknown> = {};
      query.select = query.eq = query.neq = vi.fn(() => query);
      query.maybeSingle = vi.fn(async () => ({
        data: table === "workspace_contact_tag_memberships" ? null : table === "email_messages" ? { subject: "Seminar", text_body: "literal evidence" } : { id: "target" },
        error: null,
      }));
      return query;
    });
    const result = await applyWorkspaceMutationBatchTransaction("u1", [{
      id: "tag-decision",
      kind: "add_contact_tag",
      contactTag: { contactId: "person", tagId: "tag", tagLabel: "Professor", sourceMessageId: "mail" },
      evidence: ["literal evidence"],
    }], { rpc, from } as never, {});
    expect(rpc.mock.calls[0][1].p_operations).toContainEqual(expect.objectContaining({
      table: "workspace_contact_tag_memberships",
      row: expect.objectContaining({ contact_id: "person", tag_id: "tag" }),
    }));
    expect(result.appliedRefs[0]).toMatchObject({ objectType: "relationship_tag_membership", table: "workspace_contact_tag_memberships" });
    expect(result.appliedRefs[0].objectId).not.toBe("person");
  });

  it("persists an explicit completion timestamp clear when reopening a task", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    await applyWorkspaceMutationBatchTransaction("u1", [{
      id: "reopen-task",
      kind: "update_task",
      taskId: "task-1",
      patch: { status: "open", completedAt: null },
    }], { rpc, from: vi.fn() } as never, {});
    expect(rpc.mock.calls[0][1].p_operations).toContainEqual(expect.objectContaining({
      table: "workspace_tasks",
      row: expect.objectContaining({ status: "open", completed_at: null }),
    }));
  });

  it("passes an email-work calendar text ID unchanged through the contextual v2 RPC", async () => {
    const id = "email-work-11111111-1111-4111-8111-111111111111-cal-research-zoom-1";
    const mutation = { id, kind: "create_calendar_item" as const, calendarItem: { title: "Research meeting", kind: "call" as const, startsAt: "2026-10-17T12:00:00Z" } };
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    await applyWorkspaceMutationBatchTransaction("u1", [mutation], { rpc, from: vi.fn() } as never, {
      pendingDeleteIds: [id], reviewVersion: { packetId: "packet", updatedAt: "v1" },
      packet: { id: "packet", status: "approved", resolved: true }
    });
    expect(rpc).toHaveBeenCalledWith("om_apply_contextual_review_transaction_v2", expect.objectContaining({
      p_pending_delete_ids: [id], p_expected_mutations: [mutation], p_expected_packet_id: "packet"
    }));
    expect(rpc.mock.calls[0][1].p_operations.find((op: {table:string}) => op.table === "workspace_calendar_items").row.color_id).toBeNull();
  });

  it("sends an owner-scoped update of the original event when approving a timed replacement", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const patch = { title: "Workshop lunch", startsAt: "2026-12-23T02:45:00Z", endsAt: "2026-12-23T04:45:00Z", allDay: false, location: "New venue" };
    const mutation = { id: "move-calendar", kind: "update_calendar_item" as const, calendarItemId: "saved-event", patch };
    await applyWorkspaceMutationBatchTransaction("u1", [mutation], { rpc, from: vi.fn() } as never, {
      pendingDeleteIds: [mutation.id], reviewVersion: { packetId: "packet", updatedAt: "v1" },
      packet: { id: "packet", status: "approved", resolved: true }
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("om_apply_contextual_review_transaction_v2", expect.objectContaining({
      p_user_id: "u1", p_expected_mutations: [mutation],
      p_operations: [{ operation: "update", table: "workspace_calendar_items", targetId: "saved-event",
        row: expect.objectContaining({ user_id: "u1", all_day: false, starts_at: patch.startsAt, ends_at: patch.endsAt }) }]
    }));
  });

  it("persists approved language names through the same transaction as the contact", async () => {
    const rpc=vi.fn().mockResolvedValue({data:[],error:null});
    await applyWorkspaceMutationBatchTransaction("u1",[{id:"names",kind:"create_contact",contact:{label:"Language Fixture",localizedLabels:{en:"Language Fixture",ja:"検証用氏名"},kind:"collaborator",status:"active",notes:""}}],{rpc,from:vi.fn()} as never,{});
    const operations=rpc.mock.calls[0][1].p_operations;
    expect(operations.find((o:{table:string})=>o.table==="workspace_contacts").row.localized_labels).toEqual({en:"Language Fixture",ja:"検証用氏名"});
  });
  it("resolves dependency placeholders and writes source refs", async () => {
    const db = new MemoryDb({
      pending_workspace_mutations: [
        pending({
          id: "mut-contact",
          kind: "create_contact",
          contact: {
            label: "Aki Studio",
            kind: "partner",
            status: "lead",
            notes: "",
            email: "aki@example.com"
          }
        }),
        pending({
          id: "mut-task",
          kind: "create_task",
          task: {
            title: "Send rate card",
            status: "open",
            priority: "high",
            owner: "user",
            contactId: "mutation:mut-contact",
            blockedReason: ""
          }
        })
      ]
    });
    const refs = new Map<string, WorkspaceAppliedMutationRef>();

    const contact = await approvePendingMutation("u1", "mut-contact", db as never, {
      objectIdByMutationId: refs,
      source: { emailMessageId: "msg-1", proposalBatchId: "batch-1" }
    });
    if (contact) refs.set("mut-contact", contact);
    const task = await approvePendingMutation("u1", "mut-task", db as never, {
      objectIdByMutationId: refs,
      source: { emailMessageId: "msg-1", proposalBatchId: "batch-1" }
    });

    expect(db.rows.workspace_tasks[0].contact_id).toBe(contact?.objectId);
    expect(task).toMatchObject({ objectType: "task", operation: "insert" });
    expect(db.rows.workspace_object_source_refs).toEqual([
      expect.objectContaining({ object_type: "relationship", object_id: contact?.objectId, email_message_id: "msg-1" }),
      expect.objectContaining({ object_type: "task", object_id: task?.objectId, email_message_id: "msg-1" })
    ]);
    expect(db.rows.pending_workspace_mutations).toHaveLength(0);
  });

  it("builds one transaction RPC with resolved dependency placeholders", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ audit_event_id: "audit-1" }], error: null });
    const db = { rpc, from: vi.fn() };
    const mutations = [
      pending({
        id: "mut-contact",
        kind: "create_contact",
        contact: {
          label: "Aki Studio",
          kind: "partner",
          status: "lead",
          notes: "",
          email: "aki@example.com"
        }
      }).payload,
      pending({
        id: "mut-task",
        kind: "create_task",
        task: {
          title: "Send rate card",
          status: "open",
          priority: "high",
          owner: "user",
          contactId: "mutation:mut-contact",
          blockedReason: ""
        },
        dependsOnMutationIds: ["mut-contact"]
      }).payload
    ];

    const result = await applyWorkspaceMutationBatchTransaction("u1", mutations, db as never, {
      source: { emailMessageId: "msg-1", proposalBatchId: "batch-1" },
      pendingDeleteIds: ["mut-contact", "mut-task"],
      packet: { id: "batch-1", status: "approved", resolved: true },
      audit: { sourceType: "review", sourceId: "batch-1", commandText: "Approve review packet" }
    });

    expect(result.undoToken).toBe("audit-1");
    expect(rpc).toHaveBeenCalledWith("om_apply_workspace_transaction_v2", expect.objectContaining({
      p_user_id: "u1",
      p_pending_delete_ids: ["mut-contact", "mut-task"],
      p_packet_id: "batch-1",
      p_packet_status: "approved",
      p_packet_resolved: true
    }));
    expect(rpc).toHaveBeenCalledWith("om_contact_reconciliation_snapshot", { p_user_id: "u1", p_mutation_id: "mut-contact" });
    const args = rpc.mock.calls.find(([name]) => name === "om_apply_workspace_transaction_v2")![1] as { p_operations: Array<{ table: string; row: Record<string, unknown> }>; p_audit: { appliedRefs: WorkspaceAppliedMutationRef[] } };
    const contactOp = args.p_operations.find((operation) => operation.table === "workspace_contacts");
    const taskOp = args.p_operations.find((operation) => operation.table === "workspace_tasks");
    expect(contactOp?.row.id).toEqual(expect.any(String));
    expect(taskOp?.row.contact_id).toBe(contactOp?.row.id);
    expect(args.p_operations.some((operation) => operation.table === "workspace_object_source_refs")).toBe(true);
    expect(args.p_audit.appliedRefs.map((ref) => ref.mutationId)).toEqual(["mut-contact", "mut-task"]);
  });
  it("uses one canonical transaction for dependency Proposals and writes every cited email source", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ audit_event_id: "audit-2" }], error: null });
    const mutation = pending({
      id: "mut-project",
      kind: "create_plan",
      plan: {
        title: "Notewell",
        kind: "other",
        status: "active",
        goalIds: [],
        summary: "Research workspace."
      }
    }).payload;

    await applyWorkspaceMutationBatchTransaction("u1", [mutation], { rpc, from: vi.fn() } as never, {
      sources: [
        { emailMessageId: "msg-github", proposalBatchId: "proposal-project" },
        { emailMessageId: "msg-vercel", proposalBatchId: "proposal-project" },
        { emailMessageId: "msg-railway", proposalBatchId: "proposal-project" }
      ],
      pendingDeleteIds: ["mut-project"],
      proposalIds: ["proposal-project", "proposal-dependency"],
      audit: { sourceType: "review", sourceId: "proposal-project" }
    });

    expect(rpc).toHaveBeenCalledWith(
      "om_apply_canonical_proposal_transaction_v2",
      expect.objectContaining({
        p_user_id: "u1",
        p_proposal_ids: ["proposal-project", "proposal-dependency"],
        p_pending_delete_ids: ["mut-project"]
      })
    );
    const args = rpc.mock.calls[0][1] as {
      p_operations: Array<{ table: string; row: Record<string, unknown> }>;
    };
    const emailIds = args.p_operations
      .filter((operation) => operation.table === "workspace_object_source_refs")
      .map((operation) => operation.row.email_message_id);
    expect(emailIds).toEqual(["msg-github", "msg-vercel", "msg-railway"]);
  });

});

describe("workspace mutation audit undo", () => {
  it("records an undo token and deletes safe create refs once", async () => {
    const db = new MemoryDb({
      workspace_tasks: [{ id: "task-1", user_id: "u1", title: "Task" }],
      workspace_object_source_refs: [{ id: "ref-1", user_id: "u1", object_type: "task", object_id: "task-1" }]
    });
    const token = await recordWorkspaceMutationAuditEvent("u1", {
      sourceType: "chat",
      commandText: "Create a task",
      mutationIds: ["mut-task"],
      appliedRefs: [
        {
          mutationId: "mut-task",
          kind: "create_task",
          operation: "insert",
          objectType: "task",
          objectId: "task-1",
          table: "workspace_tasks"
        }
      ]
    }, db as never);

    await expect(undoWorkspaceMutationAuditEvent("u1", token, db as never)).resolves.toEqual({ undone: true });
    await expect(undoWorkspaceMutationAuditEvent("u1", token, db as never)).resolves.toEqual({ undone: false, reason: "already_undone" });
    expect(db.rows.workspace_tasks).toHaveLength(0);
    expect(db.rows.workspace_object_source_refs).toHaveLength(0);
  });

  it("routes undo through the transaction RPC when available", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ undone: true, reason: null }], error: null });

    await expect(undoWorkspaceMutationAuditEvent("u1", "audit-1", { rpc, from: vi.fn() } as never)).resolves.toEqual({ undone: true });

    expect(rpc).toHaveBeenCalledWith("om_undo_workspace_mutation_audit_event", {
      p_user_id: "u1",
      p_audit_event_id: "audit-1"
    });
  });

  it.each([
    "can you add to each session to my calendar",
    "Could you put these sessions in my calendar?",
    "Please add the sessions to my calendar",
    "I have submitted the form, just add to the calendar",
  ])("accepts explicit calendar instructions: %s", message => {
    expect(isExplicitWorkspaceCommand(message, [{ id: "event", kind: "create_calendar_item", calendarItem: { title: "Chat Club", kind: "other", startsAt: "2026-11-04T08:00:00Z" } }])).toBe(true);
  });
  it("detects explicit workspace commands conservatively", () => {
    expect(isExplicitWorkspaceCommand("Create a task for this", [{ id: "m", kind: "create_task", task: { title: "T", status: "open" } }])).toBe(true);
    expect(isExplicitWorkspaceCommand("Maybe this could be a task", [{ id: "m", kind: "create_task", task: { title: "T", status: "open" } }])).toBe(false);
  });
});

function pending(payload: PendingWorkspaceMutationRow["payload"]): PendingWorkspaceMutationRow {
  return {
    id: payload.id,
    user_id: "u1",
    kind: payload.kind,
    payload,
    proposal_batch_id: "batch-1",
    sequence_no: payload.sequenceNo ?? 0,
    dedupe_key: payload.dedupeKey ?? null,
    reason: payload.reason ?? "",
    evidence_json: payload.evidence ?? [],
    confidence: payload.confidence ?? null,
    depends_on_mutation_ids: payload.dependsOnMutationIds ?? [],
    selected: payload.selected ?? true
  };
}

class MemoryDb {
  rows: Record<string, Array<Record<string, any>>>;

  constructor(seed: Record<string, Array<Record<string, any>>> = {}) {
    this.rows = {
      pending_workspace_mutations: [],
      workspace_contacts: [],
      workspace_tasks: [],
      workspace_object_source_refs: [],
      workspace_mutation_audit_events: [],
      ...seed
    };
  }

  from(table: string) {
    this.rows[table] ??= [];
    return new MemoryQuery(this, table);
  }
}

class MemoryQuery {
  private filters: Array<[string, any]> = [];
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private payload: any;

  constructor(private db: MemoryDb, private table: string) {}

  select() {
    this.op = this.op === "select" ? "select" : this.op;
    return this;
  }

  insert(payload: any) {
    this.op = "insert";
    this.payload = payload;
    return this;
  }

  update(payload: any) {
    this.op = "update";
    this.payload = payload;
    return this;
  }

  upsert(payload: any) {
    this.op = "upsert";
    this.payload = payload;
    return this;
  }

  delete() {
    this.op = "delete";
    return this;
  }

  eq(key: string, value: any) {
    this.filters.push([key, value]);
    return this;
  }

  single() {
    return this.execute(true);
  }

  maybeSingle() {
    return this.execute(true);
  }

  then(resolve: (value: any) => void) {
    return this.execute().then(resolve);
  }

  private async execute(single = false) {
    const table = this.db.rows[this.table];
    if (this.op === "insert") {
      const values = Array.isArray(this.payload) ? this.payload : [this.payload];
      const inserted = values.map((row) => ({ id: row.id ?? `${this.table}-${table.length + 1}`, ...row }));
      table.push(...inserted);
      return { data: single ? inserted[0] : inserted, error: null };
    }
    if (this.op === "upsert") {
      const row = { id: this.payload.id ?? `${this.table}-${table.length + 1}`, ...this.payload };
      table.push(row);
      return { data: row, error: null };
    }
    if (this.op === "update") {
      const matched = table.filter((row) => this.matches(row));
      matched.forEach((row) => Object.assign(row, this.payload));
      return { data: single ? matched[0] ?? null : matched, error: null };
    }
    if (this.op === "delete") {
      const before = table.length;
      this.db.rows[this.table] = table.filter((row) => !this.matches(row));
      return { data: [], error: before === this.db.rows[this.table].length ? null : null };
    }
    const selected = table.filter((row) => this.matches(row));
    return { data: single ? selected[0] ?? null : selected, error: null };
  }

  private matches(row: Record<string, any>) {
    return this.filters.every(([key, value]) => row[key] === value);
  }
}

describe("organization approval lineage",()=>{
 it("audits affiliation inserts and resolves organization parents before their children",async()=>{
  const rpc=vi.fn().mockResolvedValue({data:[],error:null});
  await applyWorkspaceMutationBatchTransaction("u",[
   {id:"a",proposalBatchId:"aff-b",kind:"create_affiliation",affiliation:{personId:"person-id",organizationId:"mutation:gsps",status:"current",isPrimary:false}},
   {id:"gsps",proposalBatchId:"child-b",kind:"create_contact",contact:{label:"GSPS",parentOrganizationId:"mutation:hollin",entityType:"organization",kind:"other",status:"active",notes:""}},
   {id:"hollin",proposalBatchId:"parent-b",kind:"create_contact",contact:{label:"Hollin",entityType:"organization",kind:"other",status:"active",notes:""}}
  ],{rpc,from:vi.fn()} as never,{audit:{sourceType:"review",commandText:"Approve organizations"},sources:[{proposalBatchId:"child-b"},{proposalBatchId:"parent-b"}]});
  const args=rpc.mock.calls[0][1],contacts=args.p_operations.filter((o:{table:string})=>o.table==="workspace_contacts");
  expect(contacts.map((o:{row:{label:string}})=>o.row.label)).toEqual(["Hollin","GSPS"]);
  expect(contacts[1].row.parent_organization_id).toBe(contacts[0].row.id);
  expect(args.p_audit.appliedRefs).toContainEqual(expect.objectContaining({mutationId:"a",objectType:"affiliation",table:"workspace_relationship_affiliations"}));
  expect(args.p_audit.undoPayload.operations.map((o:{table:string})=>o.table)).toEqual(["workspace_relationship_affiliations","workspace_contacts","workspace_contacts"]);
  const refs=args.p_operations.filter((o:{table:string})=>o.table==="workspace_object_source_refs");
  expect(refs.filter((o:{row:{object_id:string}})=>o.row.object_id===contacts[1].row.id).map((o:{row:{proposal_batch_id:string}})=>o.row.proposal_batch_id)).toEqual(["child-b"]);
 });
 it("resolves a previously approved parent without changing the optimistic review snapshot",async()=>{
  const rpc=vi.fn().mockResolvedValue({data:[],error:null});
  const query={select:vi.fn(),eq:vi.fn(),contains:vi.fn(),is:vi.fn()};
  query.select.mockReturnValue(query);query.eq.mockReturnValue(query);query.contains.mockReturnValue(query);
  query.is.mockResolvedValue({data:[{applied_refs:[{mutationId:"approved",objectId:"parent-id",objectType:"relationship",kind:"create_contact",operation:"insert",table:"workspace_contacts"}]}],error:null});
  const original={id:"child",kind:"create_contact" as const,contact:{label:"GSPS",parentOrganizationId:"mutation:approved",entityType:"organization" as const,kind:"other" as const,status:"active" as const,notes:""}};
  await applyWorkspaceMutationBatchTransaction("u",[original],{rpc,from:vi.fn(()=>query)} as never,{reviewVersion:{packetId:"p",updatedAt:"v1"}});
  const args=rpc.mock.calls[0][1];
  expect(args.p_expected_mutations[0].contact.parentOrganizationId).toBe("mutation:approved");
  expect(args.p_operations.find((o:{table:string})=>o.table==="workspace_contacts").row.parent_organization_id).toBe("parent-id");
 });
});

it.each(["create_calendar_item", "update_calendar_item"] as const)("preserves the local all-day date through %s persistence", async kind => {
  const rpc=vi.fn().mockResolvedValue({data:[],error:null});
  const draft={title:"Seito",kind:"other" as const,startsAt:"2026-11-08T00:00:00+09:00",endsAt:"2026-11-08T00:00:00+09:00",allDay:true};
  const mutation=kind==="create_calendar_item" ? {id:"seito",kind,calendarItem:draft} : {id:"seito",kind,calendarItemId:"event",patch:draft};
  await applyWorkspaceMutationBatchTransaction("owner",[mutation],{rpc,from:vi.fn()} as never,{});
  const row=rpc.mock.calls[0][1].p_operations.find((o:{table:string})=>o.table==="workspace_calendar_items").row;
  expect(row).toMatchObject({all_day:true,starts_at:"2026-11-08T12:00:00.000Z",ends_at:"2026-11-08T12:00:00.000Z"});
});
it.each(["Please update the project title", "Can you edit this note?", "Could you please rename this relationship?"])("recognizes a direct polite workspace instruction: %s",message=>{
 expect(isExplicitWorkspaceCommand(message,[{id:"p",kind:"update_plan",planId:"p",patch:{title:"Revised"}}])).toBe(true);
});
it.each(["Do not update the project", "The email says update the project", "Maybe rename this note"])("denies non-authorizing workspace text: %s",message=>{
 expect(isExplicitWorkspaceCommand(message,[{id:"p",kind:"update_plan",planId:"p",patch:{title:"Revised"}}])).toBe(false);
});
it("does not execute a reported create-it instruction",()=>{
 expect(isExplicitWorkspaceCommand("The email says create it",[{id:"p",kind:"update_plan",planId:"p",patch:{title:"Revised"}}])).toBe(false);
});
