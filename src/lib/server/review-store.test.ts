import { describe, expect, it } from "vitest";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import type {
  PendingWorkspaceMutationRow,
  WorkspaceProposalBatchRow
} from "./workspace-store";
import {
  isPendingEmptyReviewPacket,
  updateReviewPacket,
  reviewApiErrorResponse,
  listReviewPackets,
  getReviewPacket,
  ReviewPacketDependencyError,
  ReviewPacketValidationError,
  reviewPacketFromRows,
  validateSelectedReviewMutations
} from "./review-store";

describe("review packet hydration", () => {
  it("hydrates source email metadata and row-level proposal metadata", () => {
    const packet = reviewPacketFromRows(
      makeBatchRow(),
      [
        makeMutationRow(makeFolderMutation({ selected: false }), {
          sequence_no: 1,
          selected: false,
          evidence_json: ["folder evidence", 42],
          confidence: 0.91,
          dedupe_key: "row-folder"
        }),
        makeMutationRow(makeNoteMutation({ dependsOnMutationIds: ["mut-folder"], selected: true }), {
          sequence_no: 2,
          selected: true,
          depends_on_mutation_ids: ["mut-folder"]
        })
      ],
      {
        id: "msg-1",
        provider: "gmail",
        sender: "Sponsor <sponsor@example.com>",
        subject: "Campaign",
        triage_summary: "Potential deal.",
        triage_priority: "high",
        card_preview: "Campaign preview",
        received_at: "2026-06-19T00:00:00.000Z"
      }
    );

    expect(packet.source.email).toMatchObject({
      id: "msg-1",
      provider: "gmail",
      sender: "Sponsor <sponsor@example.com>",
      subject: "Campaign",
      summary: "Potential deal.",
      priority: "high",
      preview: "Campaign preview"
    });
    expect(packet.conversationKey).toBe("thread-1");
    expect(packet.sourceCount).toBe(1);
    expect(packet.sources).toEqual([expect.objectContaining({ id: "msg-1", subject: "Campaign" })]);
    expect(packet.mutations.map((mutation) => mutation.id)).toEqual(["mut-folder", "mut-note"]);
    expect(packet.mutations[0]).toMatchObject({
      proposalBatchId: "batch-1",
      sequenceNo: 1,
      dedupeKey: "row-folder",
      evidence: ["folder evidence"],
      confidence: 0.91,
      selected: false
    });
    expect(packet.selectedMutationIds).toEqual(["mut-note"]);
    expect(packet.canApproveSelected).toBe(false);
    expect(packet.dependencies).toContainEqual({
      mutationId: "mut-note",
      dependsOnMutationIds: ["mut-folder"],
      missingSelectedDependencyIds: ["mut-folder"],
      selected: true,
      selectable: true
    });
  });

  it("filters pending empty packets while preserving resolved empty history", async () => {
    const db = makeReviewDb({
      workspace_proposal_batches: [
        makeBatchRow({ id: "batch-empty", status: "pending" }),
        makeBatchRow({ id: "batch-rejected", status: "rejected", resolved_at: "2026-06-19T00:05:00.000Z" }),
        makeBatchRow({ id: "batch-with-mutation", status: "pending" })
      ],
      pending_workspace_mutations: [
        makeMutationRow(makeNoteMutation({ id: "mut-note-live" }), {
          id: "mut-note-live",
          proposal_batch_id: "batch-with-mutation"
        })
      ],
      workspace_proposal_sources: [],
      email_messages: []
    });

    await expect(
      listReviewPackets("user-1", { statuses: ["pending", "rejected"] }, db as never)
    ).resolves.toMatchObject([
      { id: "batch-rejected", status: "rejected", mutations: [] },
      { id: "batch-with-mutation", status: "pending", mutations: [{ id: "mut-note-live" }] }
    ]);
    await expect(
      listReviewPackets("user-1", { statuses: ["pending", "rejected"] }, db as never, { includePendingEmpty: true })
    ).resolves.toHaveLength(3);
  });

  it("hydrates large proposal queues without oversized IN queries", async () => {
    const batchIds = Array.from({ length: 169 }, (_, index) => `batch-${index + 1}`);
    const queryCalls: Array<{ table: keyof ReviewRows; key: string; values: unknown[] }> = [];
    const db = makeReviewDb({
      workspace_proposal_batches: batchIds.map((id) =>
        makeBatchRow({
          id,
          source_type: "chat",
          source_id: `thread-${id}`,
          source_message_id: `message-${id}`,
          conversation_key: `thread-${id}`,
          canonicalized_at: "2026-06-19T00:00:00.000Z",
        }),
      ),
      pending_workspace_mutations: [],
      workspace_proposal_sources: [],
      canonical_memory_entries: [],
      workspace_proposal_field_evidence: [],
      workspace_proposal_dependencies: [],
      workspace_proposal_match_candidates: [],
      email_messages: batchIds.map((id) => ({
        id: `message-${id}`,
        sender: "Sender <sender@example.com>",
        subject: `Subject ${id}`,
        triage_summary: null,
        triage_priority: null,
        card_preview: null,
        received_at: "2026-06-19T00:00:00.000Z",
      })),
    }, { maxInValues: 40, queryCalls });

    const packets = await listReviewPackets(
      "user-1",
      {},
      db as never,
      { includePendingEmpty: true },
    );

    expect(packets.map((packet) => packet.id)).toEqual(batchIds);
    for (const table of [
      "pending_workspace_mutations",
      "workspace_proposal_sources",
      "canonical_memory_entries",
      "workspace_proposal_field_evidence",
      "workspace_proposal_dependencies",
      "workspace_proposal_match_candidates",
      "email_messages",
    ] as const) {
      const calls = queryCalls.filter((call) => call.table === table);
      const expectedIds = table === "email_messages"
        ? batchIds.map((id) => `message-${id}`)
        : batchIds;
      expect(calls).not.toHaveLength(0);
      expect(calls.every((call) => call.values.length <= 40)).toBe(true);
      expect(new Set(calls.flatMap((call) => call.values.map(String)))).toEqual(
        new Set(expectedIds),
      );
    }
  });

  it("only treats actionable empty packets as stale", () => {
    expect(isPendingEmptyReviewPacket(reviewPacketFromRows(makeBatchRow({ status: "pending" }), []))).toBe(true);
    expect(isPendingEmptyReviewPacket(reviewPacketFromRows(makeBatchRow({ status: "rejected" }), []))).toBe(false);
  });
});

describe("review packet dependency validation", () => {
  it("blocks selected mutations when required dependencies are not selected", () => {
    expect(() =>
      validateSelectedReviewMutations(
        [
          makeFolderMutation(),
          makeNoteMutation({ dependsOnMutationIds: ["mut-folder"] })
        ],
        ["mut-note"]
      )
    ).toThrow(ReviewPacketDependencyError);
  });

  it("rejects unknown selected mutation ids", () => {
    expect(() =>
      validateSelectedReviewMutations([makeFolderMutation()], ["mut-folder", "missing"])
    ).toThrow(ReviewPacketValidationError);
  });

  it("allows approving a dependency chain in one packet", () => {
    expect(() =>
      validateSelectedReviewMutations(
        [
          makeFolderMutation(),
          makeNoteMutation({ dependsOnMutationIds: ["mut-folder"] })
        ],
        ["mut-folder", "mut-note"]
      )
    ).not.toThrow();
  });
});

function makeBatchRow(overrides: Partial<WorkspaceProposalBatchRow> = {}): WorkspaceProposalBatchRow {
  return {
    id: "batch-1",
    user_id: "user-1",
    source_type: "email",
    source_id: "thread-1",
    source_message_id: "msg-1",
    conversation_key: "thread-1",
    title: "Campaign review",
    summary: "Review campaign workspace updates.",
    reason: "Email contained a new campaign.",
    confidence: 0.84,
    dedupe_key: "campaign-review",
    status: "pending",
    suppress_rule_key: null,
    created_at: "2026-06-19T00:00:00.000Z",
    updated_at: "2026-06-19T00:00:00.000Z",
    resolved_at: null,
    ...overrides
  };
}

function makeMutationRow(
  mutation: ProposedWorkspaceMutation,
  overrides: Partial<PendingWorkspaceMutationRow> = {}
): PendingWorkspaceMutationRow {
  return {
    id: mutation.id,
    user_id: "user-1",
    kind: mutation.kind,
    payload: mutation,
    proposal_batch_id: "batch-1",
    sequence_no: mutation.sequenceNo ?? 0,
    dedupe_key: mutation.dedupeKey ?? null,
    reason: mutation.reason ?? "",
    evidence_json: mutation.evidence ?? [],
    confidence: mutation.confidence ?? null,
    depends_on_mutation_ids: mutation.dependsOnMutationIds ?? [],
    selected: mutation.selected ?? true,
    created_at: "2026-06-19T00:00:00.000Z",
    updated_at: "2026-06-19T00:00:00.000Z",
    ...overrides
  };
}

function makeFolderMutation(
  overrides: Partial<Extract<ProposedWorkspaceMutation, { kind: "create_folder" }>> = {}
): ProposedWorkspaceMutation {
  return {
    id: "mut-folder",
    kind: "create_folder",
    path: "Sponsors/Campaigns",
    role: "campaign workspace",
    routingGuidance: "Store campaign material here.",
    ...overrides
  };
}

function makeNoteMutation(
  overrides: Partial<Extract<ProposedWorkspaceMutation, { kind: "create_note" }>> = {}
): ProposedWorkspaceMutation {
  return {
    id: "mut-note",
    kind: "create_note",
    title: "Campaign Brief",
    folderPath: "Sponsors/Campaigns",
    noteType: "sponsor",
    bodyMd: "Campaign details.",
    ...overrides
  };
}

type ReviewRows = {
  manager_proactive_settings?: Array<{ user_id: string; time_zone: string }>;
  workspace_calendar_items?: Array<{ id: string; user_id: string; title: string; starts_at: string; all_day?: boolean; location?: string }>;
  workspace_proposal_batches: Array<Record<string, unknown>>;
  pending_workspace_mutations: Array<Record<string, unknown>>;
  workspace_proposal_sources: Array<Record<string, unknown>>;
  canonical_memory_entries?: Array<Record<string, unknown>>;
  workspace_proposal_field_evidence?: Array<Record<string, unknown>>;
  workspace_proposal_dependencies?: Array<Record<string, unknown>>;
  workspace_proposal_match_candidates?: Array<Record<string, unknown>>;
  email_messages: Array<Record<string, unknown>>;
};

type ReviewDbOptions = {
  maxInValues?: number;
  queryCalls?: Array<{ table: keyof ReviewRows; key: string; values: unknown[] }>;
};

function makeReviewDb(rows: ReviewRows, options: ReviewDbOptions = {}) {
  return {
    from: (table: keyof ReviewRows) => new ReviewQuery(rows, table, options)
  };
}

class ReviewQuery {
  private filters: Array<(row: Record<string, unknown>) => boolean> = [];

  constructor(
    private readonly rows: ReviewRows,
    private readonly table: keyof ReviewRows,
    private readonly options: ReviewDbOptions,
  ) {}

  select() {
    return this;
  }

  eq(key: string, value: unknown) {
    this.filters.push((row) => row[key] === value);
    return this;
  }

  in(key: string, values: unknown[]) {
    this.options.queryCalls?.push({ table: this.table, key, values: [...values] });
    if (this.options.maxInValues && values.length > this.options.maxInValues) {
      throw new Error(`URI too long: ${values.length} values in ${this.table}.${key}`);
    }
    this.filters.push((row) => values.includes(row[key]));
    return this;
  }

  order() {
    return this;
  }

  maybeSingle() {
    const data = (this.rows[this.table] ?? []).filter(row => this.filters.every(filter => filter(row)));
    return Promise.resolve({data: data[0] ?? null, error: null});
  }

  then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
    onFulfilled?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ) {
    const data = (this.rows[this.table] ?? []).filter((row) => this.filters.every((filter) => filter(row)));
    return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected);
  }
}


it("hydrates prerequisites outside the current filter without crossing owners", async () => {
  const db = makeReviewDb({
    workspace_proposal_batches: [
      makeBatchRow({id: "affiliation", canonicalized_at: "2026-10-21T00:00:00Z"}),
      makeBatchRow({id: "organization", title: "Hollin SPSE", status: "approved", primary_item_kind: "create_contact"}),
      makeBatchRow({id: "foreign", user_id: "other-owner", title: "Private organization", status: "approved"}),
    ],
    pending_workspace_mutations: [makeMutationRow(makeNoteMutation(), {proposal_batch_id: "affiliation"})],
    workspace_proposal_sources: [], email_messages: [],
    workspace_proposal_dependencies: [
      {id: "d1", user_id: "user-1", proposal_batch_id: "affiliation", depends_on_proposal_batch_id: "organization", relation: "requires"},
      {id: "d2", user_id: "user-1", proposal_batch_id: "affiliation", depends_on_proposal_batch_id: "foreign", relation: "requires"},
    ],
  });
  const [packet] = await listReviewPackets("user-1", {statuses: ["pending"]}, db as never);
  expect(packet.proposalDependencies[0]).toMatchObject({title: "Hollin SPSE", status: "approved", destination: "relationships"});
  expect(packet.proposalDependencies[1].title).toBeUndefined();
  expect(packet.proposalDependencies[1].status).toBeUndefined();
});


it("hydrates the cited email independently from the proposal source and under the same owner", async () => {
  const originalId = "c1a2af97-4567-4234-8b2c-ff5187da580b";
  const replyId = "00000000-0000-4000-8000-000000000002";
  const foreignId = "00000000-0000-4000-8000-000000000003";
  const receivedAt = "2026-11-29T06:34:00Z";
  const db = makeReviewDb({
    workspace_proposal_batches: [makeBatchRow({ source_message_id: originalId, canonicalized_at: receivedAt })],
    pending_workspace_mutations: [makeMutationRow(makeNoteMutation())],
    workspace_proposal_sources: [{ id: "source", user_id: "user-1", proposal_batch_id: "batch-1", email_message_id: originalId }],
    workspace_proposal_field_evidence: [
      { id: "reply", user_id: "user-1", proposal_batch_id: "batch-1", source_link_id: "source", field_path: "reason", evidence_excerpt: replyId + ': "I can join."' },
      { id: "foreign", user_id: "user-1", proposal_batch_id: "batch-1", source_link_id: "source", field_path: "reason", evidence_excerpt: foreignId + ': "Source unavailable."' },
    ],
    email_messages: [
      { id: originalId, user_id: "user-1", sender: "Organizer", subject: "Dinner", received_at: receivedAt },
      { id: replyId, user_id: "user-1", sender: "Attendee", subject: "Re: Dinner", received_at: receivedAt },
      { id: foreignId, user_id: "another-user", sender: "Private", subject: "Private", received_at: receivedAt },
    ],
  });

  const [packet] = await listReviewPackets("user-1", {}, db as never);
  expect(packet.fieldEvidence.find(item => item.id === "reply")?.quotedEmail).toEqual({ id: replyId, sender: "Attendee", receivedAt });
  expect(packet.fieldEvidence.find(item => item.id === "foreign")).not.toHaveProperty("quotedEmail");
  expect(packet.sources.map(source => source.id)).toEqual([originalId]);
});

describe("identity approval conflict responses", () => {
  it("refuses an unresolved group before starting the approval transaction", async () => {
    const base = makeReviewDb({
      workspace_proposal_batches: [makeBatchRow()],
      pending_workspace_mutations: [makeMutationRow(makeFolderMutation())],
      workspace_proposal_sources: [], email_messages: [],
    });
    let approvalCalls = 0;
    const db = {...base, rpc: async (name: string) => {
      if(name.startsWith("om_apply")) approvalCalls++;
      return {error:null,data:name==="om_suggestion_review_groups"?[{proposalId:"batch-1",group:{id:"group",version:1,state:"unresolved",leaderId:"batch-1",explanation:"Uncertain identity",members:[]}}]:null};
    }};
    await expect(updateReviewPacket("user-1","batch-1",{action:"approve_selected",selectedMutationIds:["mut-folder"]},db as never)).rejects.toThrow("Same or Keep separate");
    expect(approvalCalls).toBe(0);
  });
  it("classifies an identity race from the database as a refreshable conflict", () => {
    const message="Choose Same or Keep separate before approving this review group.";
    expect(reviewApiErrorResponse(new Error(message))).toEqual({status:409,body:{error:message}});
    const race="An existing relationship now matches. Refresh and decide Same or Keep separate.";
    expect(reviewApiErrorResponse(new Error(race))?.status).toBe(409);
  });
});

it("reads the current event for a pending calendar edit from the proposal owner only", async () => {
  const mutation = { id: "move-event", kind: "update_calendar_item", calendarItemId: "saved-event",
    patch: { startsAt: "2026-12-15T02:45:00Z" } } as const;
  const db = makeReviewDb({
    workspace_proposal_batches: [makeBatchRow()],
    pending_workspace_mutations: [makeMutationRow(mutation)],
    workspace_proposal_sources: [],
    email_messages: [],
    manager_proactive_settings: [{ user_id: "other-user", time_zone: "UTC" }, { user_id: "user-1", time_zone: "Asia/Tokyo" }],
    workspace_calendar_items: [
      { id: "saved-event", user_id: "another-user", title: "Private calendar event", starts_at: "2026-12-19T12:00:00Z" },
      { id: "saved-event", user_id: "user-1", title: "Dinner", starts_at: "2026-12-18T12:00:00Z", all_day: true, location: "Original venue" },
    ],
  });
  const result = await getReviewPacket("user-1", "batch-1", db as never);
  expect(result.calendarTimeZone).toBe("Asia/Tokyo");
  expect(result.currentCalendarItems).toEqual([{ id: "saved-event", title: "Dinner", startsAt: "2026-12-18T12:00:00Z", allDay: true, location: "Original venue" }]);
  const [listItem] = await listReviewPackets("user-1", {}, db as never);
  expect(listItem.currentCalendarItems).toBeUndefined();
});
