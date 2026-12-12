// @vitest-environment node
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";

/**
 * Recurring-context learning offers the same name twice: as a memory
 * suggestion and as a Relationship suggestion. One decision settles both.
 */
vi.mock("next/headers", () => ({ cookies: () => { throw new Error("Local mode read the hosted session cookies."); } }));

let database: LocalDatabase;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  store.__albarqueLocalDatabase = Promise.resolve(database);
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  await import("./canonical-memory");
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
});

/** The pair om_finish_recurring_context writes for one learned name. */
async function pair(label: string) {
  const identity = `recurring:person:${label.toLowerCase()}-${randomUUID()}`;
  const memory = await database.pg.query<{ id: string }>(
    `insert into canonical_memory_entries(user_id,section,topic_title,topic_key,body_md,normalized_key,status,confidence,sensitivity,
       source_type,source_label,reason,created_by,reconciliation)
     values($1,'durable_memory',$2,$3,$2||' — mentioned on 2 distinct dates.',$3,'suggested','medium','normal','system',
       'Recurring calendar and chat context','Repeated dated observations','system',
       jsonb_build_object('recurringContext',jsonb_build_object('identity',$3::text,'sourceIds','[]'::jsonb,'generatedRevision',1,'withdrawn',false)))
     returning id`, [LOCAL_USER_ID, label, identity]);
  const reservation = await database.pg.query<{ r: { proposalId: string; mutationId: string } }>(
    `select om_reserve_suggestion($1,$2,'system',$3,'Add relationship: '||$4,
       jsonb_build_object('kind','create_contact','contact',jsonb_build_object('label',$4::text,'entityType','person'))) as r`,
    [LOCAL_USER_ID, identity, memory.rows[0].id, label]);
  return { memoryId: memory.rows[0].id, proposalId: reservation.rows[0].r.proposalId, mutationId: reservation.rows[0].r.mutationId };
}
async function proposalStatus(id: string) {
  return (await database.pg.query<{ status: string }>("select status from workspace_proposal_batches where id=$1", [id])).rows[0].status;
}
async function memory(id: string) {
  return (await database.pg.query<{ status: string; reconciliation: { recurringContext: { withdrawn: boolean; settledBy?: string } } }>(
    "select status,reconciliation from canonical_memory_entries where id=$1", [id])).rows[0];
}
async function decideProposal(id: string, status: "approved" | "rejected") {
  await database.pg.query("update workspace_proposal_batches set status=$2 where id=$1", [id, status]);
}

describe("paired recurring-context suggestions", () => {
  it("closes the Relationship suggestion when the memory is remembered", async () => {
    const { approveMemorySuggestion } = await import("./canonical-memory");
    const { memoryId, proposalId } = await pair("Tang");
    await approveMemorySuggestion(LOCAL_USER_ID, memoryId);
    expect((await memory(memoryId)).status).toBe("active");
    expect(await proposalStatus(proposalId)).toBe("superseded");
  });

  it("closes the Relationship suggestion when the memory is not saved", async () => {
    const { rejectMemorySuggestion } = await import("./canonical-memory");
    const { memoryId, proposalId } = await pair("Wen");
    await rejectMemorySuggestion(LOCAL_USER_ID, memoryId);
    expect(await proposalStatus(proposalId)).toBe("superseded");
  });

  it("retires the memory suggestion when the Relationship card is approved, and keeps it from returning", async () => {
    const { memoryId, proposalId } = await pair("Aya");
    await decideProposal(proposalId, "approved");
    const row = await memory(memoryId);
    expect(row.status).toBe("archived");
    expect(row.reconciliation.recurringContext.withdrawn).toBe(false);
    expect(row.reconciliation.recurringContext.settledBy).toBe("relationship");
  });

  it("drops the memory suggestion when the Relationship card is dismissed", async () => {
    const { memoryId, proposalId } = await pair("Lin");
    await decideProposal(proposalId, "rejected");
    expect((await memory(memoryId)).status).toBe("deleted");
  });

  it("leaves other suggestions and Relationship cards the owner edited alone", async () => {
    const { approveMemorySuggestion } = await import("./canonical-memory");
    const first = await pair("Mori");
    const other = await pair("Sato");
    await database.pg.query("update workspace_proposal_batches set user_edited_fields=array['contact.notes'] where id=$1", [first.proposalId]);
    await approveMemorySuggestion(LOCAL_USER_ID, first.memoryId);
    expect(await proposalStatus(first.proposalId)).toBe("pending");
    expect(await proposalStatus(other.proposalId)).toBe("pending");
    expect((await memory(other.memoryId)).status).toBe("suggested");
  });

  /** What om_apply_memory_reconciliation does to a merge: the keeper's reconciliation is replaced, the rest archived. */
  async function reconcile(keeperId: string, mergedIds: string[]) {
    await database.pg.query("update canonical_memory_entries set reconciliation=$2::jsonb where id=$1",
      [keeperId, JSON.stringify({ kind: "merge", reason: "Same person.", targets: [], sources: [], supersededIds: mergedIds })]);
    for (const id of mergedIds) await database.pg.query("update canonical_memory_entries set status='archived' where id=$1", [id]);
  }

  it("keeps the pairing when Memory reconciliation rewrites a suggestion", async () => {
    const { rejectMemorySuggestion } = await import("./canonical-memory");
    const { memoryId, proposalId } = await pair("Ito");
    await database.pg.query("update canonical_memory_entries set reconciliation=$2::jsonb where id=$1",
      [memoryId, JSON.stringify({ kind: "update", reason: "Newer wording.", targets: [], sources: [], supersededIds: [] })]);
    await rejectMemorySuggestion(LOCAL_USER_ID, memoryId);
    expect(await proposalStatus(proposalId)).toBe("superseded");
  });

  it("settles every Relationship suggestion a merged memory suggestion stands for, in both directions", async () => {
    const { approveMemorySuggestion } = await import("./canonical-memory");
    const keeper = await pair("Kato");
    const merged = await pair("Kato Ken");
    await reconcile(keeper.memoryId, [merged.memoryId]);
    expect(await proposalStatus(merged.proposalId)).toBe("pending");
    await approveMemorySuggestion(LOCAL_USER_ID, keeper.memoryId);
    expect(await proposalStatus(keeper.proposalId)).toBe("superseded");
    expect(await proposalStatus(merged.proposalId)).toBe("superseded");

    const second = await pair("Abe");
    const secondMerged = await pair("Abe Mai");
    await reconcile(second.memoryId, [secondMerged.memoryId]);
    await decideProposal(secondMerged.proposalId, "approved");
    const row = await memory(second.memoryId);
    expect(row.status).toBe("archived");
  });

  it("closes the Relationship suggestion when the memory is approved into an existing memory", async () => {
    const { approveMemorySuggestion } = await import("./canonical-memory");
    const { memoryId, proposalId } = await pair("Ueda");
    const target = await database.pg.query<{ id: string; revision: number }>(
      `insert into canonical_memory_entries(user_id,section,topic_title,topic_key,body_md,normalized_key,status,confidence,sensitivity,
         source_type,source_label,reason,created_by)
       values($1,'durable_memory','Ueda','ueda-'||gen_random_uuid(),'Ueda is a colleague.','ueda:'||gen_random_uuid(),'active','medium','normal',
         'manual','Note','Owner note','user') returning id,revision`, [LOCAL_USER_ID]);
    const updated = await database.pg.query<{ revision: number }>("update canonical_memory_entries set reconciliation=reconciliation||$2::jsonb where id=$1 returning revision",
      [memoryId, JSON.stringify({ kind: "update", targets: [{ id: target.rows[0].id, revision: target.rows[0].revision }] })]);
    await approveMemorySuggestion(LOCAL_USER_ID, memoryId, undefined, updated.rows[0].revision);
    expect((await memory(memoryId)).status).toBe("archived");
    expect(await proposalStatus(proposalId)).toBe("superseded");
  });

  it("refuses to approve a Relationship change from a suggestion that was already settled", async () => {
    const { approveMemorySuggestion } = await import("./canonical-memory");
    const { applyWorkspaceMutationAction } = await import("./workspace-mutation-store");
    const { memoryId, mutationId } = await pair("Noda");
    await approveMemorySuggestion(LOCAL_USER_ID, memoryId);
    await expect(applyWorkspaceMutationAction(LOCAL_USER_ID, { action: "approve", mutationId })).rejects.toThrow("already settled");
    const contacts = await database.pg.query("select 1 from workspace_contacts where user_id=$1 and label='Noda'", [LOCAL_USER_ID]);
    expect(contacts.rows).toHaveLength(0);
  });

  it("retires the memory suggestion when its Relationship change is approved on its own", async () => {
    const { applyWorkspaceMutationAction } = await import("./workspace-mutation-store");
    const { memoryId, proposalId, mutationId } = await pair("Hara");
    // The contact fields om_finish_recurring_context writes, then admission as the review flow runs it.
    await database.pg.query(`update pending_workspace_mutations set payload=jsonb_set(payload,'{contact}',payload->'contact'||'{"kind":"other","status":"active"}') where id=$1`, [mutationId]);
    await database.pg.query("select om_admit_suggestions($1)", [LOCAL_USER_ID]);
    const result = await applyWorkspaceMutationAction(LOCAL_USER_ID, { action: "approve", mutationId });
    expect(result.appliedRefs).toHaveLength(1);
    expect(await proposalStatus(proposalId)).toBe("approved");
    expect((await memory(memoryId)).status).toBe("archived");
    const left = await database.pg.query("select 1 from pending_workspace_mutations where id=$1", [mutationId]);
    expect(left.rows).toHaveLength(0);
  });
});
