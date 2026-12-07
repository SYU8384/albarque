import { describe, expect, it } from "vitest";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { buildManagerProposalCandidates, createManagerProposalPacket } from "./manager-proposal-store";

describe("buildManagerProposalCandidates", () => {
  it("splits one Manager response into one canonical candidate per durable change", () => {
    const mutations: ProposedWorkspaceMutation[] = [
      {
        id: "project",
        kind: "create_plan",
        plan: {
          title: "Notewell",
          kind: "other",
          summary: "Research platform",
          status: "active",
          goalIds: [],
        },
      },
      {
        id: "task",
        kind: "create_task",
        task: {
          title: "Deploy Notewell",
          status: "open",
          projectId: "mutation:project",
        },
        dependsOnMutationIds: ["project"],
      },
      {
        id: "relationship",
        kind: "create_contact",
        contact: {
          label: "Ada",
          kind: "collaborator",
          email: "ADA@example.com",
          status: "active",
          notes: "",
        },
      },
    ];

    const candidates = buildManagerProposalCandidates(mutations);

    expect(candidates).toHaveLength(3);
    expect(candidates.map((candidate) => candidate.mutation.id)).toEqual([
      "project",
      "task",
      "relationship",
    ]);
    expect(candidates[0]).toMatchObject({
      topicKey: "alias:notewell",
      canonicalIdentityKey: "create_plan:alias:notewell",
    });
    expect(candidates[1]).toMatchObject({
      topicKey:
        "parent:create_plan:alias:notewell:action:deploy notewell",
      dependencyMutationIds: ["project"],
    });
    expect(candidates[2]).toMatchObject({
      topicKey: "external:email:ada@example.com",
    });
    expect(new Set(candidates.map((candidate) => candidate.canonicalIdentityKey)).size)
      .toBe(3);
  });

  it("uses an existing object id as the strongest update identity", () => {
    const [candidate] = buildManagerProposalCandidates([
      {
        id: "task-update",
        kind: "update_task",
        taskId: "Task-123",
        patch: { title: "Edited title" },
      },
    ]);

    expect(candidate.topicKey).toBe("object:task-123");
  });
});

type Row = Record<string, unknown>;

function knowledgeFixture() {
  const userId = "owner";
  const original = {
    id: "memory-original", user_id: userId, status: "suggested", revision: 1,
    created_at: "2026-11-15T10:00:00Z", proposal_batch_id: null, section: "preferences", normalized_key: "meeting notes",
    body_md: "Send weekly meeting notes.", topic_title: "Meeting notes",
  };
  const memory: Row[] = [{ ...original }];
  const proposals: Row[] = [];
  const sources: Row[] = [];
  const evidence: Row[] = [];
  const tables = {
    canonical_memory_entries: memory,
    workspace_proposal_batches: proposals,
    workspace_proposal_sources: sources,
    workspace_proposal_field_evidence: evidence,
  };
  const db = {
    async rpc(name: string, args: Row) {
      switch (name) {
        case "om_reserve_suggestion": {
          const existing = proposals.find((proposal) => proposal.user_id === args.p_user_id
            && proposal.canonical_identity_key === args.p_key
            && ["pending", "partially_approved"].includes(String(proposal.status)));
          if (existing) return { data: { proposalId: existing.id }, error: null };
          const id = "reserved-proposal-" + (proposals.length + 1);
          proposals.push({
            id, user_id: args.p_user_id, source_type: args.p_source_type, source_id: args.p_source_id,
            canonical_identity_key: args.p_key, title: args.p_title, primary_item_kind: "knowledge",
            status: "pending", proposal_revision: 1, canonicalized_at: "2026-11-15T10:00:00Z",
            created_at: "2026-11-15T10:00:00Z",
          });
          return { data: { proposalId: id }, error: null };
        }
        case "om_suggestion_canonical":
          return { data: args.p_id, error: null };
        case "om_enrich_organization_proposals":
          return { data: null, error: null };
        default:
          throw new Error("Unexpected fixture RPC: " + name);
      }
    },
    from(table: keyof typeof tables) {
      const rows = tables[table];
      const filters: Array<(row: Row) => boolean> = [];
      let write: Row | undefined;
      let order: { column: string; ascending: boolean } | undefined;
      let limit = Infinity;
      const read = () => {
        const selected = rows.filter((row) => filters.every((filter) => filter(row)));
        if (write) selected.forEach((row) => Object.assign(row, write));
        if (order) {
          const { column, ascending } = order;
          selected.sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
        }
        return selected.slice(0, limit);
      };
      const success = { error: null };
      const builder = {
        select: () => builder,
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        in(column: string, values: unknown[]) {
          filters.push((row) => values.includes(row[column]));
          return builder;
        },
        is(column: string, value: null) {
          return builder.eq(column, value);
        },
        order(column: string, { ascending }: { ascending: boolean }) {
          order = { column, ascending };
          return builder;
        },
        limit(count: number) {
          limit = count;
          return builder;
        },
        update(values: Row) {
          write = values;
          return builder;
        },
        async insert(values: Row) {
          rows.push({ ...values });
          return success;
        },
        async upsert(values: Row, { onConflict }: { onConflict: string }) {
          const existing = rows.find((row) =>
            onConflict.split(",").every((column) => row[column] === values[column]));
          if (existing) Object.assign(existing, values);
          else rows.push({ ...values });
          return success;
        },
        async maybeSingle() {
          const data = read();
          return { data: data[0] ?? null, error: data.length > 1 ? { message: "Multiple rows" } : null };
        },
        then(resolve: (result: { data: Row[]; error: null }) => unknown) {
          return Promise.resolve({ data: read(), ...success }).then(resolve);
        },
      };
      return builder;
    },
  };
  const submit = (id = original.id, sourceId = "original-manager-turn") =>
    createManagerProposalPacket(userId, {
      sourceId, userMessage: "Remember how I prefer meeting notes.",
      reply: "I can save that preference.", mutations: [], memoryEntryIds: [id],
    }, db as unknown as Parameters<typeof createManagerProposalPacket>[2]);
  const recapture = () => {
    const retry = { ...original, id: "recaptured-memory", created_at: "2026-11-15T10:01:00Z" };
    memory.push(retry);
    return retry;
  };
  return { memory, proposals, evidence, submit, recapture };
}

describe("Manager Knowledge proposal resubmission", () => {
  it("keeps the same proposal when the linked Knowledge draft has been edited", async () => {
    const { memory, proposals, evidence, submit } = knowledgeFixture();
    const id = await submit();
    expect(id).toEqual(expect.any(String));
    const identity = proposals[0].canonical_identity_key;
    const revision = Number(proposals[0].proposal_revision);
    const originalEvidence = structuredClone(evidence);
    Object.assign(memory[0], {
      topic_title: "Meeting notes for the team", body_md: "Send monthly meeting notes.", revision: 2,
    });

    expect(await submit()).toBe(id);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      id, title: "Meeting notes for the team", summary: "Send monthly meeting notes.",
      canonical_identity_key: identity, proposal_revision: revision + 1,
    });
    expect(memory[0]).toMatchObject({ proposal_batch_id: id, body_md: "Send monthly meeting notes.", revision: 2 });
    expect(evidence).toEqual(originalEvidence);
  });

  it("keeps an edited draft as the sole suggestion when the same turn captures it again", async () => {
    const { memory, proposals, submit, recapture } = knowledgeFixture();
    const id = await submit();
    const revision = Number(proposals[0].proposal_revision);
    Object.assign(memory[0], {
      topic_title: "Meeting notes for the team", body_md: "Send monthly meeting notes.", revision: 2,
    });
    const retry = recapture();

    expect(await submit(retry.id)).toBe(id);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      id, title: "Meeting notes for the team", summary: "Send monthly meeting notes.", proposal_revision: revision + 1,
    });
    expect(memory.filter((entry) => entry.status === "suggested")).toEqual([
      expect.objectContaining({ id: "memory-original", proposal_batch_id: id, body_md: "Send monthly meeting notes." }),
    ]);
  });

  it.each([["approved", "active"], ["rejected", "deleted"]])(
    "does not create a pending proposal when the same turn is replayed after it was %s",
    async (status, memoryStatus) => {
      const { memory, proposals, submit, recapture } = knowledgeFixture();
      const id = await submit();
      Object.assign(proposals[0], { status, resolved_at: "2026-11-15T12:00:00Z" });
      Object.assign(memory[0], { status: memoryStatus });
      const resolved = { ...proposals[0] };
      const retry = recapture();

      expect(await submit()).toBeUndefined();
      expect(await submit(retry.id)).toBeUndefined();
      expect(proposals).toEqual([resolved]);
      expect(memory[0]).toMatchObject({ status: memoryStatus, proposal_batch_id: id });
      expect(memory.filter((entry) => entry.status === "suggested")).toEqual([]);
    },
  );
});


  it("allows a different Manager turn to submit a new suggestion", async () => {
    const { memory, proposals, submit, recapture } = knowledgeFixture();
    const id = await submit();
    Object.assign(proposals[0], { status: "approved" });
    Object.assign(memory[0], { status: "active" });
    const newEntry = recapture();

    const newId = await submit(newEntry.id, "new-manager-turn");
    expect(newId).toEqual(expect.any(String));
    expect(newId).not.toBe(id);
    expect(proposals.map(({ status }) => status)).toEqual(["approved", "pending"]);
    expect(newEntry).toMatchObject({ status: "suggested", proposal_batch_id: newId });
  });
