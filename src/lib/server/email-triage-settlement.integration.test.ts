// @vitest-environment node
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";
import { createLocalSupabaseClient } from "./local-db/client";
import type { SupabaseLike } from "./email-triage-types";

// Triage settlement against the real om_apply_email_triage_update (migration 0010).

const ROUTE_KEY = "rte_settlement";
vi.mock("./email-connectors", async (original) => ({
  ...(await original<object>()),
  findRouteByKey: async () => ({ user_id: LOCAL_USER_ID, route_key: ROUTE_KEY, verification_token: null, forwarding_verified: true }),
  getFirstConfiguredConnector: async () => null,
}));

let database: LocalDatabase;
let db: SupabaseLike;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  store.__albarqueLocalDatabase = Promise.resolve(database);
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  db = createLocalSupabaseClient("service_role", async () => database) as unknown as SupabaseLike;
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
});

beforeEach(async () => {
  vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", "legacy");
  await database.pg.exec(`
    delete from public.email_triage_events;
    delete from public.email_message_labels;
    delete from public.email_messages;
    delete from public.email_triage_rules;
    delete from public.email_organization_triage_rule_conditions;
    delete from public.email_organization_triage_rules;
  `);
});

type Row = Record<string, unknown> & { id: string };

async function message(overrides: Record<string, unknown> = {}): Promise<Row> {
  const columns = {
    user_id: LOCAL_USER_ID, route_key: ROUTE_KEY, resend_email_id: randomUUID(),
    sender: "Dana <dana@partner.example>", normalized_from_email: "dana@partner.example",
    subject: "Your proposal", text_body: "Please review the attached proposal.", message_id: `<${randomUUID()}@partner.example>`,
    received_at: "2026-12-01T09:00:00Z", direction: "incoming", recipients: ["owner@example.org"],
    triage_queue: "review", triage_priority: "medium", triage_disposition: "inbox", triage_source: "fallback",
    classifier_source: "fallback", triage_updated_at: "2026-12-01T09:00:01Z",
    ...overrides,
  };
  const names = Object.keys(columns);
  const { rows } = await database.pg.query<Row>(
    `insert into public.email_messages (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")}) returning *`,
    Object.values(columns),
  );
  return rows[0];
}

async function personalRule(view: string, sender = "dana@partner.example") {
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_triage_rules (user_id, match_type, match_value, action, target_kind, target_workflow_view)
     values ($1, 'exact_sender', $2, 'always_fyi', 'workflow', $3) returning id`,
    [LOCAL_USER_ID, sender, view],
  );
  return rows[0].id;
}

async function organizationRule(effect: { workflow?: string; queue?: string; priority?: string }, subject = "proposal") {
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_organization_triage_rules
       (status, legacy_match_type, legacy_pattern, reason, intent, definition_fingerprint, target_workflow_view, target_queue, target_priority, source)
     values ('active', 'subject_contains', $1, 'Proposals', 'Proposals are important.', $2, $3, $4, $5, 'manual') returning id`,
    [subject, createHash("sha256").update(randomUUID()).digest("hex"), effect.workflow ?? null, effect.queue ?? null, effect.priority ?? null],
  );
  await database.pg.query(
    `insert into public.email_organization_triage_rule_conditions (rule_id, group_index, condition_index, match_type, match_value)
     values ($1, 0, 0, 'subject_contains', $2)`,
    [rows[0].id, subject],
  );
  return rows[0].id;
}

async function stored(id: string) {
  return (await database.pg.query<Row>("select * from public.email_messages where id = $1", [id])).rows[0];
}
async function events(id: string) {
  return (await database.pg.query<Row>("select * from public.email_triage_events where message_id = $1 order by created_at", [id])).rows;
}
async function matchCount(table: string, id: string) {
  return (await database.pg.query<{ match_count: number }>(`select match_count from public.${table} where id = $1`, [id])).rows[0].match_count;
}

async function settlement() {
  return import("./email-triage-settlement");
}

const agentTrash = {
  actor: "agent" as const,
  patch: { queue: "to_do" as const, priority: "high" as const, disposition: "trash" as const, reason: "Looks like junk." },
  copy: { summary: "Agent summary", suggestedAction: "Delete it.", classifierSource: "agent", llmCalled: true, evidence: { reviewState: "completed" } },
};

describe("triage settlement precedence", () => {
  it("requires GitHub mailbox approval and carries forward the settled PR summary", async () => {
    const { createEmailTriageRuleSet } = await import("./email-triage-rules");
    const { settleEmailTriage } = await settlement();
    const mailbox = randomUUID();
    await database.pg.query(
      "insert into public.email_accounts(id, user_id, provider, transport, email) values ($1, $2, 'gmail', 'gmail_api', 'github@example.com')",
      [mailbox, LOCAL_USER_ID],
    );
    const footer = "\n\n--\nReply to this email directly or view it on GitHub:\nhttps://github.com/example/project/pull/42";
    const source = {
      account_id: mailbox, sender: "review-worker[bot] <notifications@github.com>",
      normalized_from_email: "notifications@github.com", dmarc_result: "pass", subject: "Re: [example/project] Fix API (PR #42)",
    };
    const summary = "The earlier review still requires a timeout fix.";
    const prior = await message({
      ...source, text_body: "Changes requested.\n[P1] Fix the timeout." + footer,
      id: "00000000-0000-4000-8000-000000000010",
      received_at: "2026-12-01T09:00:00Z", triage_summary: summary, llm_called: true,
      triage_decision_evidence: { githubPrSummaryKey: "example/project#42" },
    });
    const clean = await message({
      ...source, text_body: "No security issues found." + footer, received_at: "2026-12-01T09:01:00Z",
    });
    const classify = vi.fn(async () => undefined);
    await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: clean.id, db, classify });
    expect(classify).toHaveBeenCalledOnce();
    const approval = await createEmailTriageRuleSet(LOCAL_USER_ID, {
      target: { kind: "workflow", view: "fyi" },
      groups: [{ conditions: [
        { matchType: "account", matchValue: mailbox },
        { matchType: "exact_sender", matchValue: source.normalized_from_email },
        { matchType: "notification_pattern", matchValue: "github-pr" },
        { matchType: "authenticated_sender", matchValue: source.normalized_from_email },
      ] }],
    }, db);
    try {
      const next = await message({
        ...source, id: "00000000-0000-4000-8000-000000000020",
        text_body: "No security issues found." + footer, received_at: "2026-12-01T09:00:00Z",
      });
      const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: next.id, db, classify });
      expect(result.settledBy).toBe("rules");
      expect(result.message).toMatchObject({
        triage_queue: "review", triage_summary: summary, llm_called: false,
        triage_decision_evidence: { githubPrSummarySourceId: prior.id },
      });
      expect(classify).toHaveBeenCalledOnce();
      await database.pg.query("update public.email_messages set triage_queue = 'fyi', triage_user_locked_fields = array['queue'] where id = $1", [next.id]);
      const later = await message({
        ...source, text_body: "No security issues found." + footer, received_at: "2026-12-01T09:03:00Z",
      });
      const laterResult = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: later.id, db, classify });
      expect(laterResult.message).toMatchObject({
        triage_queue: "fyi", triage_summary: summary, llm_called: false,
        triage_decision_evidence: { githubPrSummarySourceId: prior.id },
      });
      const finding = await message({ ...source, text_body: "Changes requested.\n[P1] Fix new error." + footer });
      await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: finding.id, db, classify });
      expect(classify).toHaveBeenCalledTimes(2);
    } finally {
      await database.pg.query("delete from public.email_triage_rule_sets where id = $1", [approval.id]);
    }
  });

  it("uses the proposed notification pattern only after mailbox approval", async () => {
    const { readNotificationRuleProposal } = await import("./email-notification-rule-proposal");
    const { createEmailTriageRuleSet } = await import("./email-triage-rules");
    const { settleEmailTriage } = await settlement();
    const mailbox = randomUUID();
    const otherMailbox = randomUUID();
    await database.pg.query(
      "insert into public.email_accounts(id, user_id, provider, transport, email) values ($1, $3, 'gmail', 'gmail_api', 'work@example.com'), ($2, $3, 'gmail', 'gmail_api', 'other@example.com')",
      [mailbox, otherMailbox, LOCAL_USER_ID],
    );
    const now = new Date().toISOString();
    const source = {
      account_id: mailbox, sender: "reports@monitor.example", normalized_from_email: "reports@monitor.example",
      received_at: now, triage_queue: "fyi", subject: "Backup completed · Atlas", text_body: "The scheduled backup completed successfully.",
    };
    const samples = await Promise.all(Array.from({ length: 5 }, (_, index) => message({
      ...source, subject: "Backup completed · " + ["Atlas", "Beacon", "Cedar", "Delta", "Echo"][index],
    })));
    const warning = await message({ ...source, subject: "Backup failed · Atlas", text_body: "The scheduled backup failed.", triage_queue: "review" });
    const other = await message({ ...source, account_id: otherMailbox });
    const oversized = await message({ ...source, text_body: "Completed. ".repeat(800) });
    expect(await readNotificationRuleProposal(oversized as never, db)).toBeUndefined();

    const proposal = await readNotificationRuleProposal(samples[0] as never, db);
    expect(proposal).toMatchObject({ mailbox: "work@example.com", pattern: "Backup completed", excluded: { id: warning.id } });
    expect(proposal?.matches.map(row => row.id).sort()).toEqual(samples.map(row => row.id).sort());

    const classify = vi.fn(async () => undefined);
    await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: samples[0].id, db, classify });
    expect(classify).toHaveBeenCalledOnce();

    const approval = await createEmailTriageRuleSet(LOCAL_USER_ID, {
      target: { kind: "workflow", view: "fyi" },
      groups: proposal!.groups,
    }, db);
    try {
      const next = await message(source);
      const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: next.id, db, classify });
      expect(result.settledBy).toBe("rules");
      expect(result.message).toMatchObject({ triage_queue: "fyi", llm_called: false });
      expect(classify).toHaveBeenCalledOnce();
      expect(await readNotificationRuleProposal(samples[1] as never, db)).toBeUndefined();
      await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: warning.id, db, classify });
      await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: other.id, db, classify });
      expect(classify).toHaveBeenCalledTimes(3);
      for (const text_body of ["Can you send the signed contract today?", "You need to upload the signed contract today."]) {
        const request = await message({ ...source, text_body });
        await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: request.id, db, classify });
      }
      await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: oversized.id, db, classify });
      expect(classify).toHaveBeenCalledTimes(6);
    } finally {
      await database.pg.query("delete from public.email_triage_rule_sets where id = $1", [approval.id]);
    }
  });


  it("keeps a user-locked queue, skips the Organization rule and archives the Agent's Trash", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "waiting", triage_user_locked_fields: ["queue"] });
    const orgId = await organizationRule({ workflow: "important", queue: "to_do" });
    const classify = vi.fn(async () => agentTrash);

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify });

    expect(classify).toHaveBeenCalledOnce();
    expect(result.settledBy).toBe("classification");
    const after = await stored(row.id);
    expect(after).toMatchObject({
      triage_queue: "waiting", triage_priority: "high", triage_disposition: "archived",
      triage_source: "agent", classifier_source: "agent", matched_organization_rule_id: null,
      triage_summary: "Agent summary", llm_called: true,
    });
    // The reason stays the classifier's own; the app shows the guard from the evidence.
    expect(after.triage_reason).toBe("Looks like junk.");
    expect(after.triage_decision_evidence).toMatchObject({ reviewState: "completed", trashGuard: true });
    expect(await matchCount("email_organization_triage_rules", orgId)).toBe(0);
  });

  it("lets a Personal rule beat an Organization rule without running the classifier", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message();
    const ruleId = await personalRule("fyi");
    const orgId = await organizationRule({ workflow: "important", queue: "to_do" });
    const classify = vi.fn(async () => agentTrash);

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify });

    expect(classify).not.toHaveBeenCalled();
    expect(result).toMatchObject({ settledBy: "rules", personalRule: { ruleId } });
    expect(await stored(row.id)).toMatchObject({
      triage_queue: "fyi", triage_disposition: "inbox", classifier_source: "user_rule",
      matched_rule_id: ruleId, matched_organization_rule_id: null, llm_called: false, triage_source: "system",
      triage_decision_evidence: expect.objectContaining({ userRules: expect.objectContaining({ claimedFields: ["disposition", "queue"] }) }),
    });
    expect(await matchCount("email_triage_rules", ruleId)).toBe(1);
    expect(await matchCount("email_organization_triage_rules", orgId)).toBe(0);
    expect(await events(row.id)).toHaveLength(1);
  });

  it("routes with an Organization rule atomically with its audit event and counter", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "fyi" });
    const orgId = await organizationRule({ workflow: "important", queue: "review" });

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify: async () => agentTrash });

    expect(result).toMatchObject({ settledBy: "rules", organizationRule: { ruleIds: [orgId], priorityOnly: false } });
    expect(await stored(row.id)).toMatchObject({
      triage_queue: "review", triage_disposition: "inbox", classifier_source: "organization_rule",
      matched_organization_rule_id: orgId, triage_reason: "Proposals are important.", llm_called: false,
    });
    const [event] = await events(row.id);
    expect(event).toMatchObject({ actor: "system", event_type: "reclassified" });
    expect(event.after_json).toMatchObject({ matched_organization_rule_id: orgId, organization_rule_ids: [orgId] });
    expect(await matchCount("email_organization_triage_rules", orgId)).toBe(1);
  });

  it("keeps the stored route under a priority-only Organization rule and counts the match once", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "waiting" });
    const orgId = await organizationRule({ priority: "high" });

    // Arrival: classification is deferred, so the stored route stands.
    const first = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db });
    expect(first.settledBy).toBe("classification");
    expect(await stored(row.id)).toMatchObject({
      triage_queue: "waiting", triage_priority: "high", classifier_source: "fallback",
      triage_decision_evidence: { organizationRule: { ids: [orgId], priorityOnly: true } },
    });

    // The background drain classifies; its route lands and the Organization priority stays.
    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "fyi", priority: "low", disposition: "inbox", reason: "Newsletter." } }),
    });
    expect(await stored(row.id)).toMatchObject({ triage_queue: "fyi", triage_priority: "high", triage_source: "agent" });
    expect(await matchCount("email_organization_triage_rules", orgId)).toBe(1);
  });

  it("leaves a message whose stored Personal-rule claims cover the queue alone", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({
      triage_queue: "fyi",
      triage_decision_evidence: { userRules: { claimedFields: ["queue"], neverSpam: true } },
    });

    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "to_do", disposition: "spam", reason: "Spammy." } }),
    });

    expect(await stored(row.id)).toMatchObject({ triage_queue: "fyi", triage_disposition: "inbox" });
  });
});

describe("Trash by actor", () => {
  it.each([
    ["agent", "archived"],
    ["fallback", "archived"],
    ["system", "archived"],
    ["provider", "trash"],
    ["user", "trash"],
  ] as const)("stores %s Trash as %s", async (actor, disposition) => {
    const { mayPlaceTrash, triageInsertFields, writeEmailTriage } = await settlement();
    const row = await message();
    const after = await writeEmailTriage(LOCAL_USER_ID, row.id, { disposition: "trash", reason: "Gone." }, actor, db);
    expect(after.triage_disposition).toBe(disposition);
    expect(after.triage_reason).toBe("Gone.");
    expect(Boolean((after.triage_decision_evidence as Record<string, unknown> | null)?.trashGuard)).toBe(disposition === "archived");
    // The first placement, applied in TypeScript, agrees with the database.
    expect(mayPlaceTrash(actor)).toBe(disposition === "trash");
    const source = actor === "provider" ? "gmail_label" : actor;
    expect(triageInsertFields({
      queue: "fyi", priority: "low", disposition: "trash", flags: [], labelSlugs: [], reason: "Gone.", source, summary: "", suggestedAction: "",
    }).triage_disposition).toBe(disposition);
  });

  it("leaves a message whose disposition the User locked alone, with no Trash note", async () => {
    const { writeEmailTriage } = await settlement();
    const row = await message();
    await writeEmailTriage(LOCAL_USER_ID, row.id, { disposition: "inbox" }, "user", db);
    const after = await writeEmailTriage(LOCAL_USER_ID, row.id, { disposition: "trash", reason: "Gone." }, "agent", db);
    expect(after.triage_disposition).toBe("inbox");
    expect(after.triage_decision_evidence ?? {}).not.toHaveProperty("trashGuard");
  });

  it("lets a Personal rule move mail to Trash", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message();
    await personalRule("trash");
    await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db });
    expect((await stored(row.id)).triage_disposition).toBe("trash");
  });
});

describe("User writes", () => {
  it("locks what the User set, so a later Agent decision cannot move it", async () => {
    const { settleEmailTriage, writeEmailTriage } = await settlement();
    const row = await message();

    await writeEmailTriage(LOCAL_USER_ID, row.id, { queue: "fyi" }, "user", db);
    expect(await stored(row.id)).toMatchObject({ triage_queue: "fyi", triage_source: "user", triage_user_locked_fields: ["queue"] });

    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "to_do", priority: "high", reason: "Needs action." } }),
    });
    expect(await stored(row.id)).toMatchObject({ triage_queue: "fyi", triage_priority: "high" });
  });

  it("refuses a User write made against a stale copy of the message", async () => {
    const { writeEmailTriage } = await settlement();
    const { EmailTriageConflictError } = await import("./email-triage-types");
    const row = await message();

    await expect(writeEmailTriage(LOCAL_USER_ID, row.id, { queue: "fyi", expectedUpdatedAt: "2026-01-01T00:00:00Z" }, "user", db))
      .rejects.toBeInstanceOf(EmailTriageConflictError);
    expect(await stored(row.id)).toMatchObject({ triage_queue: "review", triage_user_locked_fields: [] });
    expect(await events(row.id)).toHaveLength(0);
  });

  it("keeps a user-locked queue when a Personal rule targets another one", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "waiting", triage_user_locked_fields: ["queue"] });
    const ruleId = await personalRule("fyi");

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db });

    expect(result.settledBy).toBe("rules");
    expect(result.personalRule?.ruleId).toBe(ruleId);
    expect((await stored(row.id)).triage_queue).toBe("waiting");
  });
});

describe("one transaction", () => {
  it("writes summary, evidence and provenance with the status and one audit event", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message();
    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({
        actor: "fallback", patch: { queue: "fyi", priority: "low", disposition: "inbox", reason: "Receipt." },
        copy: { summary: "A receipt.", suggestedAction: "File it.", classifierSource: "fallback", llmCalled: false, evidence: { skippedLlm: true } },
      }),
    });
    expect(await stored(row.id)).toMatchObject({
      triage_queue: "fyi", triage_summary: "A receipt.", triage_suggested_action: "File it.",
      classifier_source: "fallback", llm_called: false, triage_decision_evidence: { skippedLlm: true },
    });
    expect(await events(row.id)).toHaveLength(1);
  });

  it("writes nothing when any part of the decision is refused", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message();
    await expect(settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({
        actor: "agent", patch: { queue: "fyi", addLabelIds: [randomUUID()] },
        copy: { summary: "Should not land." },
      }),
    })).rejects.toThrow("labels are not active");
    expect(await stored(row.id)).toMatchObject({ triage_queue: "review", triage_summary: "" });
    expect(await events(row.id)).toHaveLength(0);
  });

  it("refuses a recent Organization rule application to a protected message", async () => {
    const row = await message({ triage_user_locked_fields: ["queue"] });
    const orgId = await organizationRule({ workflow: "important", queue: "to_do" });
    await expect(database.pg.query(
      "select public.om_apply_email_organization_triage_rules('default', $1, $2, array[$3]::uuid[], 'to_do', null, 'x', 'manual', 1)",
      [LOCAL_USER_ID, row.id, orgId],
    )).rejects.toThrow("protects this message");
  });
});

describe("arrival and reclassification", () => {
  const proposal = { subject: "Your proposal", text: "Please review the attached proposal." };
  const signIn = {
    subject: "Sign in to Research Center requested at 2026 November 29 15:28 UTC",
    text: "We received a request to sign in to Research Center using this email address. Click this link to sign in. If you did not request it, you can ignore this email.",
  };
  const decisionColumns = (row: Row) => ({
    triage_queue: row.triage_queue, triage_priority: row.triage_priority, triage_disposition: row.triage_disposition,
    classifier_source: row.classifier_source, matched_rule_id: row.matched_rule_id,
    matched_organization_rule_id: row.matched_organization_rule_id, llm_called: row.llm_called,
  });

  it.each([
    ["a Personal rule over an Organization route", proposal, async () => {
      await personalRule("fyi"); await organizationRule({ workflow: "important", queue: "review" });
    }, { triage_queue: "fyi", classifier_source: "user_rule" }],
    ["an Organization route", proposal, async () => { await organizationRule({ workflow: "important", queue: "review" }); },
      { triage_queue: "review", classifier_source: "organization_rule" }],
    ["a priority-only Organization rule over a deterministic classification", signIn, async () => {
      await organizationRule({ priority: "high" }, "sign in");
    }, { triage_queue: "review", triage_priority: "high", classifier_source: "fallback" }],
  ])("settle the same decision under %s", async (_name, content, seed, expected) => {
    await seed();
    const { routeInboundEmail } = await import("./email-inbound-routing");
    const { reclassifyEmailMessage } = await import("./email-triage");

    const routed = await routeInboundEmail({
      routeKey: ROUTE_KEY, resendEmailId: "arrival-1", from: "Dana <dana@partner.example>", to: ["owner@example.org"],
      cc: [], bcc: [], ...content, messageId: "<arrival-1@partner.example>", references: [], attachments: [],
      receivedAt: "2026-12-01T09:00:00Z", direction: "incoming",
    });
    expect(routed.routed).toBe(true);
    const arrived = (await database.pg.query<Row>("select * from public.email_messages where resend_email_id = 'arrival-1'")).rows[0];

    const copy = await message({ resend_email_id: "reclassify-1", subject: content.subject, text_body: content.text });
    await reclassifyEmailMessage(LOCAL_USER_ID, copy.id, "user", db);

    expect(arrived).toMatchObject(expected);
    expect(decisionColumns(await stored(copy.id))).toEqual(decisionColumns(arrived));
  });
});

async function ruleSet(
  target: { kind: string; view?: string; labelId?: string },
  condition: { matchType: string; matchValue: string } = { matchType: "exact_sender", matchValue: "dana@partner.example" },
) {
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_triage_rule_sets (user_id, target_kind, target_workflow_view, target_label_id)
     values ($1, $2, $3, $4) returning id`,
    [LOCAL_USER_ID, target.kind, target.view ?? null, target.labelId ?? null],
  );
  await database.pg.query(
    `insert into public.email_triage_rule_conditions (user_id, rule_set_id, group_index, condition_index, match_type, match_value)
     values ($1, $2, 0, 0, $3, $4)`,
    [LOCAL_USER_ID, rows[0].id, condition.matchType, condition.matchValue],
  );
  return rows[0].id;
}

async function category(name = "Receipts") {
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_labels (user_id, slug, name, kind, application_mode, show_in_default_work)
     values ($1, $2, $3, 'custom', 'auto', true) returning id`,
    [LOCAL_USER_ID, `custom-${randomUUID()}`, name],
  );
  return rows[0].id;
}

async function labelRows(messageId: string) {
  return (await database.pg.query<{ label_id: string; source: string; assignment_state: string }>(
    "select label_id, source, assignment_state from public.email_message_labels where message_id = $1", [messageId],
  )).rows;
}

const agentNeedsAction = {
  actor: "agent" as const,
  patch: { queue: "to_do" as const, priority: "high" as const, disposition: "inbox" as const, reason: "Asks you to sign." },
  copy: { summary: "Sign the form", classifierSource: "agent", llmCalled: true, evidence: { reviewState: "completed" } },
};

describe("never put in rules", () => {
  beforeEach(async () => {
    await database.pg.exec(`
      delete from public.email_triage_rule_conditions;
      delete from public.email_triage_rule_sets;
      delete from public.email_labels where kind = 'custom';
    `);
  });

  it("moves mail the AI puts in Needs action to For review, after classification ran", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "fyi" });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" });
    const classify = vi.fn(async () => agentNeedsAction);

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify });

    expect(classify).toHaveBeenCalledOnce();
    expect(result.settledBy).toBe("classification");
    const after = await stored(row.id);
    expect(after).toMatchObject({
      triage_queue: "review", triage_disposition: "inbox", triage_priority: "high",
      triage_summary: "Sign the form", triage_user_locked_fields: [],
      triage_decision_evidence: expect.objectContaining({ ruleExclusion: { from: "suggestions", to: "important" } }),
    });
    // The move claims nothing, so the next triage chooses again.
    expect((after.triage_decision_evidence as { userRules: { claimedFields: string[] } }).userRules.claimedFields).toEqual([]);
  });

  it("moves mail the no-AI fallback left in Needs action", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "needs_reply" });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" });

    // Without AI the classifier keeps the stored placement and offers no route.
    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "system", patch: {}, copy: { llmCalled: false, evidence: { skippedLlm: true } } }),
    });

    expect(await stored(row.id)).toMatchObject({ triage_queue: "review", triage_disposition: "inbox" });
  });

  it("leaves an allowed status alone and clears an old note", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "review", triage_decision_evidence: { ruleExclusion: { from: "suggestions", to: "important" } } });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" });

    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "fyi", disposition: "inbox", reason: "Newsletter." } }),
    });

    const after = await stored(row.id);
    expect(after).toMatchObject({ triage_queue: "fyi", triage_disposition: "inbox" });
    expect((after.triage_decision_evidence as Record<string, unknown>).ruleExclusion).toBeNull();
  });

  it("picks the next allowed status when several are ruled out, and never archives", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "fyi" });
    await ruleSet({ kind: "exclude_workflow", view: "done" });
    await ruleSet({ kind: "exclude_workflow", view: "fyi" }, { matchType: "subject_contains", matchValue: "proposal" });

    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "fyi", disposition: "archived", reason: "Done already." } }),
    });

    expect(await stored(row.id)).toMatchObject({ triage_queue: "review", triage_disposition: "inbox" });
  });

  it("keeps a status the User set by hand", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "to_do", triage_user_locked_fields: ["queue"] });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" });

    await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify: async () => agentNeedsAction });

    expect(await stored(row.id)).toMatchObject({ triage_queue: "to_do", triage_disposition: "inbox" });
  });

  it("wins over a less specific rule that puts the same mail in Needs action", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "fyi" });
    await ruleSet({ kind: "workflow", view: "suggestions" }, { matchType: "subject_contains", matchValue: "proposal" });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" });
    const classify = vi.fn(async () => agentNeedsAction);

    await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify });

    expect(classify).toHaveBeenCalledOnce();
    expect(await stored(row.id)).toMatchObject({ triage_queue: "review" });
  });

  it("loses to a more specific rule that puts the mail in Needs action", async () => {
    const { settleEmailTriage } = await settlement();
    const row = await message({ triage_queue: "fyi" });
    await ruleSet({ kind: "exclude_workflow", view: "suggestions" }, { matchType: "subject_contains", matchValue: "proposal" });
    const winner = await ruleSet({ kind: "workflow", view: "suggestions" });
    const classify = vi.fn(async () => agentTrash);

    const result = await settleEmailTriage({ userId: LOCAL_USER_ID, messageId: row.id, db, classify });

    expect(classify).not.toHaveBeenCalled();
    expect(result.settledBy).toBe("rules");
    expect(await stored(row.id)).toMatchObject({ triage_queue: "to_do", triage_disposition: "inbox" });
    expect(await matchCount("email_triage_rule_sets", winner)).toBe(1);
  });

  it("keeps a category off: drops the AI's label and removes an automatic one, but not the User's", async () => {
    const { settleEmailTriage } = await settlement();
    const receipts = await category("Receipts");
    const travel = await category("Travel");
    const mine = await category("Mine");
    const row = await message();
    await database.pg.query(
      `insert into public.email_message_labels (user_id, message_id, label_id, source, assignment_state)
       values ($1, $2, $3, 'system', 'applied'), ($1, $2, $4, 'user', 'applied')`,
      [LOCAL_USER_ID, row.id, receipts, mine],
    );
    await ruleSet({ kind: "exclude_category", labelId: receipts });
    await ruleSet({ kind: "exclude_category", labelId: mine });

    await settleEmailTriage({
      userId: LOCAL_USER_ID, messageId: row.id, db,
      classify: async () => ({ actor: "agent", patch: { queue: "fyi", disposition: "inbox", addLabelIds: [receipts, travel], reason: "Receipt." } }),
    });

    const labels = await labelRows(row.id);
    expect(labels.map((label) => label.label_id).sort()).toEqual([travel, mine].sort());
  });
});
