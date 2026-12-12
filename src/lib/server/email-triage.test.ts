vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtimeRunMock = vi.hoisted(() => vi.fn());
const organizationRuleApplyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: () => ({ run: runtimeRunMock })
}));

// A settled classification may queue Proposal extraction; its after-response kick needs a request scope.
vi.mock("./email-work-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("./email-work-store")>(),
  scheduleEmailWorkExtractionKick: vi.fn(),
}));

vi.mock("./workspace-store", () => ({
  getWorkspaceForUser: vi.fn().mockResolvedValue({
    localePreference: "en",
    onboardingComplete: true,
    settingsOpen: false,
    onboardingTodos: [],
    pendingMutations: [],
    connectors: [],
    emailDrafts: [],
    emailMessages: [],
    noteFolders: [],
    sessions: [],
    notes: [],
    memoryCandidates: [],
    memoryFacts: [],
    contacts: [],
    opportunities: [],
    tasks: [],
    calendarItems: [],
    plans: [],
    chatMessages: []
  })
}));

vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: vi.fn().mockResolvedValue({
    agentId: "albarque-user-1",
    workspaceSlug: "user-1"
  })
}));
vi.mock("./organization-triage-rule-store", () => ({
  matchOrganizationTriageRules: organizationRuleApplyMock
}));

import { triageInsertFields, writeEmailTriage } from "./email-triage-settlement";
import { buildEmailTriageFromRow, classifyEmailBroadcast, deterministicBroadcastTriageDecision, deriveLegacyTriageLabel, fallbackEmailTriageV2, isFocusEmailTriage, legacyToTriageV2, shouldAutoCreateEmailWorkPacketFromTriage } from "./email-triage-classification";
import * as smartMatching from "./smart-email-matching-orchestration";
import { shouldRunEmailTriageRuleJob, evaluatePersonalTriageRules, createEmailTriageRuleFromMessage, disableSpamRulesForMessage, enqueueEmailTriageRuleSetRecentJobs, getEmailTriageRuleSetRecentJobProgress, getEmailTriageRuleSetRecentPreview, processEmailTriageRulePreviewItems, previewEmailTriageRuleSetRecentMatches, recordEmailSenderSignal, startEmailTriageRuleSetRecentPreview } from "./email-triage-rules";
import { createEmailLabel, patchFromAgentTriage, resolveConfirmedEmailLabelMatches, triageWithConfirmedEmailLabelMatches } from "./email-triage-label-policy";
import { EmailLabelConflictError, EmailTriageConflictError, type EmailMessageTriageRow } from "./email-triage-types";
import { ensureDefaultEmailLabels, updateEmailLabel } from "./email-triage-label-store";
import { getEmailTriageOperatorMetrics, getEmailTriageWorkerHealth, processEmailTriageJobs, reclassifyEmailMessage } from "./email-triage";
import { getWorkspaceForUser } from "./workspace-store";
import { AUTOMATED_NOTICE_GUARD, keepAutomatedNoticesForReview, resolveAgentTriageWithServerPolicy } from "./email-triage-policy-resolution";
import type { InboundEmailEvent } from "@/lib/types";
import type { AgentEmailTriageResult, EmailLabelSummary, EmailTriagePriority } from "@/lib/types";

function makeMessageRow(overrides: Partial<EmailMessageTriageRow> = {}): EmailMessageTriageRow {
  return {
    id: "message-1",
    user_id: "user-1",
    sender: "A Person <person@example.com>",
    recipients: ["me@example.com"],
    subject: "Hello",
    text_body: "Body",
    html_body: null,
    message_id: "provider-message-1",
    references_header: [],
    in_reply_to: null,
    attachment_summaries: [],
    verification_matched: false,
    triage_priority: "low",
    triage_source: "fallback",
    triage_summary: "Summary",
    triage_suggested_action: "Read when convenient.",
    triage_updated_at: "2026-06-19T00:00:00.000Z",
    triage_queue: "fyi",
    triage_disposition: "inbox",
    triage_flags: [],
    triage_due_at: null,
    triage_confidence: null,
    triage_reason: "Reason",
    triage_version: 2,
    triage_system_reason: null,
    triage_user_locked_fields: [],
    received_at: "2026-06-19T00:00:00.000Z",
    ...overrides
  };
}

function makeReadChain(rows: unknown[]) {
  let currentRows = rows;
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      currentRows = currentRows.filter((row) => {
        if (!row || typeof row !== "object") return false;
        return (row as Record<string, unknown>)[column] === value;
      });
      return chain;
    },
    in: () => chain,
    gte: () => chain,
    order: () => chain,
    limit: (limit: number) => {
      currentRows = currentRows.slice(0, limit);
      return chain;
    },
    then: (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve({ data: currentRows, count: currentRows.length, error: null }).then(onFulfilled)
  };
  return chain;
}

function makeLabelDb(options: {
  existingBySlug?: Record<string, EmailLabelSummary & Record<string, unknown>>;
  rows?: (EmailLabelSummary & Record<string, unknown>)[];
}) {
  const { existingBySlug = {}, rows = [] } = options;
  return {
    from: (table: string) => {
      if (table !== "email_labels") return makeReadChain([]);
      const buildEq = (filters: Record<string, unknown>) => ({
        eq: (column: string, value: unknown) => {
          const nextFilters = { ...filters, [column]: value };
          if (column === "slug") {
            const existing = existingBySlug[String(value)];
            return {
              maybeSingle: () => Promise.resolve({ data: existing ?? null, error: null }),
              eq: buildEq(nextFilters).eq
            };
          }
          if (column === "id") {
            const existing = rows.find((row) => row.id === value) ?? null;
            return {
              maybeSingle: () => Promise.resolve({ data: existing, error: null }),
              single: () => Promise.resolve({ data: existing, error: null }),
              eq: buildEq(nextFilters).eq
            };
          }
          return {
            ...buildTerminator(nextFilters),
            eq: buildEq(nextFilters).eq
          };
        }
      });
      const buildTerminator = (_filters: Record<string, unknown>) => ({
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        single: () => Promise.resolve({ data: null, error: null }),
        limit: () => Promise.resolve({ data: [], error: null }),
        in: () => Promise.resolve({ data: [], error: null }),
        then: (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(onFulfilled)
      });
      return {
        select: (_columns?: string) => ({
          ...buildEq({}),
          in: () => Promise.resolve({ data: [], error: null })
        }),
        upsert: () => Promise.resolve({ error: null }),
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { ...rows[0], ...patch }, error: null })
              })
            })
          })
        })
      };
    }
  };
}

function makeLabel(slug: string): EmailLabelSummary {
  return {
    id: `label-${slug}`,
    slug,
    name: slug,
    kind: "system_topic",
    description: "",
    routingInstructions: "",
    counterexamples: "",
    applicationMode: "auto",
    status: "active",
    createdBy: "system",
    isPinned: false,
    isHidden: false, showInUnfilteredInbox: true
  };
}

function foreignAffairsBroadcastFixture() {
  return {
    from: "news@foreignaffairs.com",
    subject: "The Afghanistan Reckoning",
    text: "Forever Wars and the Costs of Collective Forgetting. This week's highlights include a podcast and the Foreign Affairs Interview.",
    html: [
      '<a href="https://link.foreignaffairs.com/click/46415780.231048/encoded-2fa-token">View in Browser</a>',
      '<a href="https://www.foreignaffairs.com/podcast">Podcast:</a>',
      '<img alt="The Foreign Affairs Interview" title="The Foreign Affairs Interview">',
      '<a href="https://example.com/summer-reads">Sign up now</a>',
      "To ensure we can contact you, please add us to your email address book or safe list.",
      '<a href="https://link.foreignaffairs.com/preferences">Manage your preferences</a>',
      '<a href="https://link.foreignaffairs.com/unsubscribe">Unsubscribe</a>'
    ].join(" "),
    bulkIndicators: ["precedence:bulk"]
  };
}

function daznPredictionBroadcastFixture() {
  return {
    from: "news@mail.dazn.com",
    subject: "⚽W杯ラウンド16予想がスタート",
    text: [
      "Prediction tournament トーナメント予想が開催中。",
      "勝敗やスコアを予想し、正解ポイントを積み上げて、上位入賞を目指そう。",
      "Game21 7/5(日)02:00締切 Game22 7/6(月)09:00締切。",
      "キャンペーンの詳細はこちら。"
    ].join(" "),
    html: [
      '<a href="https://link.mail.dazn.com/click/u001-token-2fa-3d-3d">トーナメント予想</a>',
      '<a href="https://www.dazn.com/myaccount/preferences">配信設定 preferences</a>',
      '<a href="https://link.mail.dazn.com/wf/unsubscribe">unsubscribe</a>',
      "ヘルプページをご確認ください。"
    ].join(" ")
  };
}

function messageRowToInboundEventForTest(message: EmailMessageTriageRow) {
  return {
    userId: message.user_id,
    resendEmailId: "resend-message-1",
    routeKey: message.route_key ?? "",
    from: message.sender,
    to: message.recipients,
    cc: message.cc ?? [],
    bcc: message.bcc ?? [],
    subject: message.subject,
    text: message.text_body ?? "",
    html: message.html_body ?? undefined,
    messageId: message.message_id,
    references: message.references_header,
    receivedAt: message.received_at,
    attachments: [],
    verificationMatched: Boolean(message.verification_matched),
    normalizedFromEmail: message.normalized_from_email ?? undefined,
    returnPath: message.return_path ?? undefined,
    dkimDomain: message.dkim_domain ?? undefined,
    spfResult: message.spf_result ?? undefined,
    dmarcResult: message.dmarc_result ?? undefined,
    listId: message.list_id ?? undefined,
    listUnsubscribe: message.list_unsubscribe ?? undefined,
    gmailLabels: message.gmail_labels ?? undefined,
    bulkIndicators: message.bulk_indicators ?? [],
    forwardingSource: "unknown" as const
  };
}

function makeTriageRuleDb(options: {
  projectSelect?: boolean;
  message?: EmailMessageTriageRow;
  rules?: Array<Record<string, unknown>>;
  messages?: EmailMessageTriageRow[];
  triageJobs?: Array<Record<string, unknown>>;
  ruleSets?: Array<Record<string, unknown>>;
  labels?: Array<Record<string, unknown>>;
  messageLabels?: Array<Record<string, unknown>>;
  senderProfiles?: Array<Record<string, unknown>>;
  globalPatterns?: Array<Record<string, unknown>>;
  previewRuns?: Array<Record<string, unknown>>;
  previewItems?: Array<Record<string, unknown>>;
  emailAccounts?: Array<Record<string, unknown>>;
} = {}) {
  const message = options.message ?? makeMessageRow({
    normalized_from_email: "sender@example.com",
    dkim_domain: "example.com",
    spf_result: "pass",
    list_id: "creator.weekly.example"
  });
  const rules = (options.rules ?? []).map((rule) => ({ ...rule }));
  const messages = options.messages ? [...options.messages] : [message];
  const ruleSets = (options.ruleSets ?? []).map((ruleSet) => ({
    ...ruleSet,
    email_triage_rule_conditions: Array.isArray(ruleSet.email_triage_rule_conditions) ? ruleSet.email_triage_rule_conditions.map((condition) => ({ ...condition })) : ruleSet.email_triage_rule_conditions
  }));
  const labels = [...(options.labels ?? [])];
  const messageLabels = [...(options.messageLabels ?? [])];
  const triageJobs = [...(options.triageJobs ?? [])];
  const senderProfiles = [...(options.senderProfiles ?? [])];
  const globalPatterns = [...(options.globalPatterns ?? [])];
  const previewRuns = [...(options.previewRuns ?? [])];
  const previewItems = [...(options.previewItems ?? [])];
  const emailAccounts = [...(options.emailAccounts ?? [])];
  const messageUpdates: Record<string, unknown>[] = [];
  const selectCalls: Array<{ table: string; columns?: string }> = [];
  const rpc = vi.fn().mockImplementation(async (name: string, args: { p_patch?: Record<string, unknown>; p_limit?: number }) => {
    if (name === "om_claim_email_triage_rule_preview_items") {
      const claimed = previewItems.filter((item) => item.status === "pending").slice(0, args.p_limit ?? 5);
      for (const item of claimed) Object.assign(item, { status: "running", attempts: Number(item.attempts ?? 0) + 1 });
      return { data: claimed.map((item) => ({ ...item })), error: null };
    }
    const copy = (args.p_patch?.copy ?? {}) as Record<string, unknown>;
    return { data: {
      ...message,
      triage_queue: args.p_patch?.queue ?? message.triage_queue,
      triage_priority: args.p_patch?.priority ?? message.triage_priority,
      triage_disposition: args.p_patch?.disposition ?? message.triage_disposition,
      triage_reason: args.p_patch?.reason ?? message.triage_reason,
      ...("summary" in copy ? { triage_summary: copy.summary } : {}),
      ...("suggestedAction" in copy ? { triage_suggested_action: copy.suggestedAction } : {}),
      ...("classifierSource" in copy ? { classifier_source: copy.classifierSource } : {}),
      ...("llmCalled" in copy ? { llm_called: copy.llmCalled } : {}),
      triage_decision_evidence: { ...((message.triage_decision_evidence ?? {}) as object), ...((copy.evidence ?? {}) as object) }
    }, error: null };
  });

  function rowsFor(table: string) {
    if (table === "email_messages") return messages as unknown as Record<string, unknown>[];
    if (table === "email_triage_rules") return rules;
    if (table === "email_triage_rule_sets") return ruleSets;
    if (table === "email_labels") return labels;
    if (table === "email_message_labels") return messageLabels;
    if (table === "email_sender_profiles") return senderProfiles;
    if (table === "email_global_triage_patterns") return globalPatterns;
    if (table === "email_triage_rule_jobs") return triageJobs;
    if (table === "email_triage_rule_preview_runs") return previewRuns;
    if (table === "email_triage_rule_preview_items") return previewItems;
    if (table === "email_accounts") return emailAccounts;
    return [];
  }

  function from(table: string) {
    const filters: Array<{ column: string; value: unknown; values?: unknown[]; operator: "eq" | "in" | "gte" | "neq" }> = [];
    let insertRows: Record<string, unknown>[] | undefined;
    let updatePatch: Record<string, unknown> | undefined;
    let upsertRow: Record<string, unknown> | Record<string, unknown>[] | undefined;
    let rangeStart = 0;
    let rangeEnd: number | undefined;
    let wantsSingle = false;
    let selectedColumns: string | undefined;

    const filteredRows = () => rowsFor(table).filter((row) =>
      filters.every((filter) => {
        if (filter.operator === "in") return filter.values?.includes(row[filter.column]);
        if (filter.operator === "gte") return String(row[filter.column] ?? "") >= String(filter.value);
        if (filter.operator === "neq") return row[filter.column] !== filter.value;
        return row[filter.column] === filter.value;
      })
    );

    const execute = async () => {
      if (insertRows) {
        if (table === "email_triage_rule_jobs") triageJobs.push(...insertRows.map((row) => ({ ...row })));
        if (table === "email_triage_rule_preview_runs") {
          insertRows.forEach((row, index) => previewRuns.push({ id: `preview-run-${previewRuns.length + index + 1}`, ...row }));
          insertRows = previewRuns.slice(-insertRows.length);
        }
        if (table === "email_triage_rule_preview_items") {
          previewItems.push(...insertRows.map((row, index) => ({ id: `preview-item-${previewItems.length + index + 1}`, attempts: 0, max_attempts: 3, ...row })));
          insertRows = previewItems.slice(-insertRows.length);
        }
        return { data: wantsSingle ? insertRows[0] : insertRows, error: null };
      }
      if (upsertRow) {
        const capturedUpsertRow = upsertRow;
        if (Array.isArray(capturedUpsertRow)) {
          if (table === "email_labels") {
            for (const candidate of capturedUpsertRow) {
              if (!labels.some((label) => label.user_id === candidate.user_id && label.slug === candidate.slug)) labels.push(candidate);
            }
          }
          return { data: capturedUpsertRow, error: null };
        }

        if (table === "email_sender_profiles") {
          const existing = senderProfiles.find((profile) =>
            profile.user_id === capturedUpsertRow.user_id &&
            profile.identity_type === capturedUpsertRow.identity_type &&
            profile.identity_value === capturedUpsertRow.identity_value
          );
          const row = { ...existing, ...capturedUpsertRow };
          if (existing) Object.assign(existing, row);
          else senderProfiles.push(row);
          return { data: wantsSingle ? row : [row], error: null };
        }
        const row = {
          id: capturedUpsertRow.id ?? `rule-${rules.length + 1}`,
          match_count: 0,
          enabled: true,
          ...capturedUpsertRow
        };
        rules.push(row);
        return { data: wantsSingle ? row : [row], error: null };
      }
      if (updatePatch) {
        const rows = filteredRows();
        for (const row of rows) Object.assign(row, updatePatch);
        if (table === "email_messages") messageUpdates.push(updatePatch);
        return { data: wantsSingle ? rows[0] ?? null : rows, error: null };
      }
      const allRows = filteredRows();
      const rows = rangeEnd === undefined ? allRows : allRows.slice(rangeStart, rangeEnd + 1);
      const projected = options.projectSelect && selectedColumns && selectedColumns !== "*"
        ? rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => selectedColumns!.split(",").includes(key)))) : rows;
      return { data: wantsSingle ? projected[0] ?? null : projected, error: null };
    };

    const chain = {
      returns: () => chain,
      select: (columns?: string) => {
        selectedColumns = columns;
        selectCalls.push({ table, columns });
        return chain;
      },
      eq: (column: string, value: unknown) => {
        filters.push({ column, value, operator: "eq" });
        return chain;
      },
      in: (column: string, values: unknown[]) => {
        filters.push({ column, value: undefined, values, operator: "in" });
        return chain;
      },
      gte: (column: string, value: unknown) => {
        filters.push({ column, value, operator: "gte" });
        return chain;
      },
      neq: (column: string, value: unknown) => {
        filters.push({ column, value, operator: "neq" });
        return chain;
      },
      order: () => chain,
      range: (from: number, to: number) => {
        rangeStart = from;
        rangeEnd = to;
        return chain;
      },
      limit: () => chain,
      update: (patch: Record<string, unknown>) => {
        updatePatch = patch;
        return chain;
      },
      insert: (row: Record<string, unknown> | Record<string, unknown>[]) => {
        insertRows = Array.isArray(row) ? row : [row];
        return chain;
      },
      upsert: (row: Record<string, unknown> | Record<string, unknown>[]) => {
        upsertRow = row;
        return chain;
      },
      single: async () => {
        wantsSingle = true;
        return execute();
      },
      maybeSingle: async () => {
        wantsSingle = true;
        return execute();
      },
      then: (onFulfilled: (value: unknown) => unknown) => execute().then(onFulfilled)
    };
    return chain;
  }

  return { db: { from, rpc }, rules, ruleSets, labels, messageLabels, senderProfiles, globalPatterns, triageJobs, previewRuns, previewItems, messageUpdates, selectCalls, rpc };
}

/** The rows the fake settlement RPC returned, in call order. */
async function settledRows(rpc: ReturnType<typeof makeTriageRuleDb>["rpc"]) {
  const results = await Promise.all(rpc.mock.calls.map((_call, index) => rpc.mock.results[index]?.value));
  return rpc.mock.calls.flatMap(([name], index) => name === "om_apply_email_triage_update" ? [(results[index] as { data: Record<string, unknown> }).data] : []);
}

/** The decisions sent to the settlement RPC, in call order. */
function settledDecisions(rpc: ReturnType<typeof makeTriageRuleDb>["rpc"]) {
  return rpc.mock.calls.filter(([name]) => name === "om_apply_email_triage_update").map(([, args]) => (args as { p_patch: Record<string, unknown> }).p_patch);
}

/** Personal rule evaluation for the stored fake message, as triage settlement calls it. */
async function personalRules(db: ReturnType<typeof makeTriageRuleDb>["db"], messageId: string) {
  const { data } = await db.from("email_messages").select("*").eq("id", messageId).single();
  return evaluatePersonalTriageRules("user-1", data as EmailMessageTriageRow, db as never);
}

describe("email triage v2 domain", () => {
  beforeEach(() => {
    runtimeRunMock.mockReset();
    organizationRuleApplyMock.mockReset().mockResolvedValue({ matched: false });
  });

  it.each(["no_compatible_model","capacity_wait"])("defers blocked runtime reviews (%s) instead of completing their jobs", async (reason) => {
    runtimeRunMock.mockResolvedValue({ error: `LLM_BLOCKED: ${reason}`, reply: "", citations: [], proposedMutations: [] });
    const message = makeMessageRow({ text_body: "Please submit the application.", triage_user_locked_fields: ["priority"], triage_priority: "low" });
    const { db, rpc, messageUpdates } = makeTriageRuleDb({ message });
    const originalRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => name === "om_claim_email_triage_jobs"
      ? { data: [{ id: "job-1", user_id: "user-1", message_id: "message-1", attempts: 1 }], error: null }
      : originalRpc(name, args));
    expect(await processEmailTriageJobs(1, db as never)).toEqual([{ jobId: "job-1", ok: false, error: `LLM_BLOCKED: ${reason}` }]);
    expect(rpc).toHaveBeenCalledWith("om_defer_llm_job", expect.objectContaining({ p_job_id: "job-1" }));
    expect(rpc.mock.calls.some(([name]) => name === "om_complete_email_triage_job")).toBe(false);
    expect(await settledRows(rpc)).toEqual(expect.arrayContaining([expect.objectContaining({ triage_decision_evidence: expect.objectContaining({ reviewState: "delayed", needsLlmConfirmation: true }) })]));
  });

  it("reports legacy successful fallback jobs as delayed from their saved evidence", () => {
    expect(buildEmailTriageFromRow(makeMessageRow({ llm_called: true, triage_decision_evidence: { needsLlmConfirmation: true, evidence: ["LLM_BLOCKED: no_compatible_model"] } })).reviewState).toBe("delayed");
    expect(buildEmailTriageFromRow(makeMessageRow({ classifier_source: "agent", triage_decision_evidence: { needsLlmConfirmation: true } })).reviewState).toBe("completed");
    expect(buildEmailTriageFromRow(makeMessageRow({ matched_rule_id: "rule-1" })).reviewState).toBe("rule");
    expect(buildEmailTriageFromRow(makeMessageRow({ matched_organization_rule_id: "rule-2" })).reviewState).toBe("organization_rule");
    expect(buildEmailTriageFromRow(makeMessageRow({ triage_decision_evidence: { needsLlmConfirmation: true } })).reviewState).toBe("pending");
  });

  it("maps legacy triage payloads into v2 queues and topics without dual-writing legacy fields", () => {
    const triage = legacyToTriageV2("admin", "medium", "user");
    const fields = triageInsertFields(triage, "2026-06-19T12:00:00.000Z");

    expect(triage.queue).toBe("to_do");
    expect(triage.labelSlugs).toEqual(["operations"]);
    expect(fields).toMatchObject({
      triage_queue: "to_do",
      triage_priority: "medium",
      triage_source: "user",
      triage_version: 2
    });
    expect(fields).not.toHaveProperty("triage_label");
  });

  it("derives legacy labels from v2 disposition, queue, flags, and hydrated labels", () => {
    expect(deriveLegacyTriageLabel({ queue: "fyi", disposition: "spam", flags: [] })).toBe("spam");
    expect(deriveLegacyTriageLabel({ queue: "waiting", disposition: "inbox", flags: [] })).toBe("waiting_on_them");
    expect(deriveLegacyTriageLabel({ queue: "review", disposition: "inbox", flags: ["risk"] })).toBe("risk");
    expect(deriveLegacyTriageLabel({
      queue: "review",
      disposition: "inbox",
      flags: [],
      labels: [{
        id: "label-1",
        slug: "opportunity",
        name: "Opportunity",
        kind: "system_topic",
        description: "",
        routingInstructions: "",
        counterexamples: "",
        applicationMode: "auto",
        status: "active",
        createdBy: "system",
        isPinned: false,
        isHidden: false, showInUnfilteredInbox: true
      }]
    })).toBe("opportunity");
  });

  it("computes focus from high priority, flags, and near due dates only for inbox mail", () => {
    const now = new Date("2026-06-19T00:00:00.000Z");

    expect(isFocusEmailTriage({ queue: "needs_reply", priority: "high", flags: [], disposition: "inbox" }, now)).toBe(true);
    expect(isFocusEmailTriage({ queue: "fyi", priority: "high", flags: [], disposition: "inbox" }, now)).toBe(false);
    expect(isFocusEmailTriage({ queue: "review", priority: "low", flags: ["security"], disposition: "inbox" }, now)).toBe(true);
    expect(isFocusEmailTriage({
      queue: "to_do",
      priority: "low",
      flags: [],
      dueAt: "2026-06-23T00:00:00.000Z",
      disposition: "inbox"
    }, now)).toBe(true);
    expect(isFocusEmailTriage({
      queue: "needs_reply",
      priority: "high",
      flags: ["risk"],
      disposition: "archived"
    }, now)).toBe(false);
  });

  it("normalizes stored flags and locked fields when hydrating rows", () => {
    const triage = buildEmailTriageFromRow(makeMessageRow({
      triage_queue: null,
      triage_flags: ["risk", "unknown"],
      triage_user_locked_fields: ["queue", "bogus", "labels"]
    }));

    expect(triage.queue).toBe("review");
    expect(triage.flags).toEqual(["risk"]);
    expect(triage.userLockedFields).toEqual(["queue", "labels"]);
  });

  it("throws EmailTriageConflictError when the RPC returns a conflict marker", async () => {
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            in: () => Promise.resolve({ data: [], error: null })
          })
        }),
        upsert: () => Promise.resolve({ error: null })
      }),
      rpc: vi.fn().mockResolvedValue({
        error: { message: "[conflict] This message changed. Refresh Inbox and try again." },
        data: null
      })
    };

    await expect(
      writeEmailTriage(
        "user-1",
        "message-1",
        { queue: "needs_reply", expectedUpdatedAt: "2026-01-01T00:00:00.000Z" },
        "user",
        db as never
      )
    ).rejects.toBeInstanceOf(EmailTriageConflictError);
  });

  it("forwards clearLabelIds through normalizeEmailTriagePatch to the RPC", async () => {
    const { db, rpc } = makeTriageRuleDb();
    await writeEmailTriage(
      "user-1",
      "message-1",
      { clearLabelIds: ["label-stale-agent"] },
      "agent",
      { from: db.from, rpc } as never
    );
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({ clearLabelIds: ["label-stale-agent"] })
    }));
  });

  it("keeps deterministic fallback triage fail-safe for security and spam-like mail", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "alert@example.com",
        subject: "Security alert: unusual sign-in today",
        text: "Please review this security alert by today.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage.disposition).toBe("inbox");
    expect(triage.queue).toBe("to_do");
    expect(triage.flags).toEqual(expect.arrayContaining(["security", "deadline"]));
    expect(triage.priority).toBe("high");
  });

  it("routes generic newsletters to visible FYI without labels or focus flags", () => {
    const guardian = fallbackEmailTriageV2(
      {
        from: "info@editorial.theguardian.com",
        subject: "This week's long reads",
        text: "The Long Read | The Guardian. This week's long reads and podcasts. Subscriber links, issue coverage, rates, security, deadline, and unsubscribe footer.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const mailmagazine = fallbackEmailTriageV2(
      {
        from: "noreply@mailmagazine.asoview.com",
        subject: "【日本ラスト上映】もう見られない、最後！",
        text: "mailmagazine promotion and unsubscribe information.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const retailPromo = fallbackEmailTriageV2(
      {
        from: "email@market.temuemail.com",
        subject: "イベント情報 驚きの割引3000円",
        text: "Limited offer coupon promotion with customer support and unsubscribe links.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const guardianSubscriptionPromo = fallbackEmailTriageV2(
      {
        from: "info@email.theguardian.com",
        subject: "Get full access to the Guardian for less",
        text: "Get full access to the Guardian for less. Get over 40% off Digital plus for six months. Today is the final day.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const guardianSaturdayEdition = fallbackEmailTriageV2(
      {
        from: "info@editorial.theguardian.com",
        subject: "Hot as hell | Saturday Edition from the Guardian",
        text: "Saturday Edition from the Guardian. News, culture, podcasts and links.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    for (const triage of [guardian, mailmagazine, retailPromo, guardianSubscriptionPromo, guardianSaturdayEdition]) {
      expect(triage).toMatchObject({
        disposition: "inbox",
        queue: "fyi",
        priority: "low",
        flags: [],
        labelSlugs: []
      });
      expect(isFocusEmailTriage({
        queue: triage.queue,
        priority: triage.priority,
        disposition: triage.disposition,
        flags: triage.flags,
        dueAt: triage.dueAt ?? undefined
      })).toBe(false);
    }
  });


  it("keeps the DigitalOcean code-security newsletter out of Important when editorial copy mentions review and risk", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "team@info.digitalocean.com",
        subject: "Grok Build increases concerns around code security",
        text: "Serverless inference vs. GPU performance tutorial. Review this article on code security risks and the latest AI trends delivered to your inbox.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      labelSlugs: []
    });
    expect(triage.suggestedAction).not.toContain("work");
  });
	  it("treats broad broadcast cues as final visible FYI without LLM triage", () => {
    const fixtures = [
      {
        from: "news@mail.dazn.com",
        subject: "⚽森保JAPAN史上最大の決戦の結末は...！？",
        text: "DAZN Half price offer. Japan highlight and subscription offer.",
        html: undefined
      },
      {
        from: "info@email.theguardian.com",
        subject: "Get full access to the Guardian for less",
        text: "Get over 40% off Digital plus for six months. Manage your preferences or unsubscribe.",
        html: undefined,
        listId: "guardian.digital.example"
      },
      {
        from: "email@market.temuemail.com",
        subject: "Limited offer coupon sale",
        text: "Coupon sale, discount, clearance, view this email in your browser.",
        html: undefined
      },
      {
        from: "updates@events.example.com",
        subject: "This week's event newsletter",
        text: "Weekly event digest, roundup, podcast links, and unsubscribe footer.",
        html: undefined
      },
      {
        from: "marketing@saas.example.com",
        subject: "Product update briefing",
        text: "Product update briefing for all customers. Visit the preference center to manage email preferences.",
        html: undefined
      },
      {
        from: "info@campaign.example.jp",
        subject: "夏のキャンペーンのお知らせ",
        text: "メルマガ限定のキャンペーン、セール、割引クーポンのお知らせです。",
        html: undefined
      },
      foreignAffairsBroadcastFixture(),
      daznPredictionBroadcastFixture()
    ];

    for (const event of fixtures) {
      const broadcast = classifyEmailBroadcast(event);
      const deterministic = deterministicBroadcastTriageDecision(event);
      const fallback = fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false });

      expect(broadcast.broadcast).toBe(true);
      expect(broadcast.personalActionException).toBe(false);
      expect(deterministic?.classification).toMatchObject({
        disposition: "inbox",
        queue: "fyi",
        priority: "low",
        flags: [],
        labelSlugs: []
      });
      expect(deterministic?.broadcast.signals.length).toBeGreaterThan(0);
      expect(fallback).toMatchObject({
        disposition: "inbox",
        queue: "fyi",
        priority: "low",
        flags: [],
        labelSlugs: []
      });
    }
  });

  it("keeps Japanese automated recommendation digests in FYI when they mention a generic account", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "noreply@boo.community",
        subject: "Wen さん、見逃した内容はこちらです ✨",
        text: "Boo アカウントで、興味のありそうな投稿と見逃した内容をご紹介します。",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      labelSlugs: []
    });
  });

  it("keeps concrete Japanese account restrictions in Important", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "noreply@example.com",
        subject: "アカウントがロックされました",
        text: "不審なログインのため、アカウントがロックされました。",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "medium",
      flags: [],
      labelSlugs: ["operations", "update_automated"]
    });
  });

  it("does not let newsletter HTML and tracking URLs create fake personal-action exceptions", () => {
    for (const event of [foreignAffairsBroadcastFixture(), daznPredictionBroadcastFixture()]) {
      const broadcast = classifyEmailBroadcast(event);
      const deterministic = deterministicBroadcastTriageDecision(event);
      const fallback = fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false });

      expect(broadcast.broadcast).toBe(true);
      expect(broadcast.personalActionException).toBe(false);
      expect(deterministic?.classification).toMatchObject({
        disposition: "inbox",
        queue: "fyi",
        priority: "low",
        flags: [],
        labelSlugs: []
      });
      expect(fallback).toMatchObject({
        disposition: "inbox",
        queue: "fyi",
        priority: "low",
        flags: [],
        labelSlugs: []
      });
    }
  });

	  it("treats casual direct human requests as reply-needed instead of low-confidence FYI", () => {
	    const fixtures = [
	      "Hi, this is a test email, pls send anything",
	      "plz reply when you see this",
	      "please send the file",
	      "send me anything",
	      "can you share the link?",
	      "could you clarify what you'd like me to send or review?"
	    ];

	    for (const text of fixtures) {
	      const triage = fallbackEmailTriageV2(
	        {
	          from: "Wen <linwen@gmail.com>",
	          subject: "hi",
	          text,
	          html: undefined
	        },
	        { verificationMatched: false, providerConfirmation: false }
	      );

	      expect(triage).toMatchObject({
	        disposition: "inbox",
	        queue: "needs_reply",
	        priority: "medium",
	        flags: [],
	        labelSlugs: []
	      });
	      expect(triage.reason).toBe("Deterministic fallback triage.");
	    }
	  });

	  it("keeps ambiguous direct human mail in review instead of FYI", () => {
	    const triage = fallbackEmailTriageV2(
	      {
	        from: "Wen <linwen@gmail.com>",
	        subject: "hi",
	        text: "hi",
	        html: undefined
	      },
	      { verificationMatched: false, providerConfirmation: false }
	    );

	    expect(triage).toMatchObject({
	      disposition: "inbox",
	      queue: "review",
	      priority: "medium",
	      flags: [],
	      labelSlugs: []
	    });
	    expect(triage.reason).toBe("Deterministic fallback triage.");
	  });

  it("keeps narrow personal-action exceptions out of deterministic broadcast finality", () => {
    const fixtures = [
      {
        from: "no-reply@hollin.jp",
        subject: "Timesheet reminder",
        text: "Timesheet reminder: working hours input is required by Friday. Unsubscribe from reminders.",
        html: undefined
      },
      {
        from: "forms@university.example.edu",
        subject: "School form deadline",
        text: "University form submission and approval required by July 3. Manage preferences.",
        html: undefined
      },
      {
        from: "security@example.com",
        subject: "Security alert: verification code",
        text: "Security alert for your account. Verification code 123456. Unsubscribe from security tips.",
        html: undefined
      },
      {
        from: "payments@example.com",
        subject: "Payout failed",
        text: "Your payout failed. Please review payment problem details. Email preferences.",
        html: undefined
      },
      {
        from: "no-reply@creator-marketplace.example",
        subject: "New sponsorship request",
        text: "Brand deal request: a paid collaboration proposal is ready for review. Mailing list notice.",
        html: undefined
      },
      {
        from: "support@example.com",
        subject: "Customer support request",
        text: "Customer request: refund request from a student. View this email in your browser.",
        html: undefined
      }
    ];

    for (const event of fixtures) {
      const broadcast = classifyEmailBroadcast(event);
      expect(broadcast.broadcast).toBe(true);
      expect(broadcast.personalActionException).toBe(true);
      expect(deterministicBroadcastTriageDecision(event)).toBeNull();
    }
  });

  it("keeps real sponsor, collaboration, and booking mail in the inbox with topic labels", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "brand@example.com",
        subject: "Paid collaboration proposal",
        text: "Hi, can you share your rate card for a sponsored video campaign? We have budget and would like to schedule a call.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage.disposition).toBe("inbox");
    expect(triage.queue).toBe("needs_reply");
    expect(triage.priority).toBe("high");
    expect(triage.labelSlugs).toEqual(expect.arrayContaining(["opportunity", "scheduling", "money_contracts"]));

    const automatedMarketplaceLead = fallbackEmailTriageV2(
      {
        from: "no-reply@creator-marketplace.example",
        subject: "New sponsorship request from Acme",
        text: "Brand deal request: a paid collaboration proposal is ready for review.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(automatedMarketplaceLead.disposition).toBe("inbox");
    expect(automatedMarketplaceLead.labelSlugs).toContain("opportunity");
  });

  it("keeps personal work obligations actionable even when they are not creator work", () => {
    const triage = fallbackEmailTriageV2(
      {
        from: "k.sugimoto11@kurenai.hollin.jp",
        subject: "【TA/SPSE】勤務入力のお願い/Request for working hours input",
        text: [
          "TA working-hours input reminder.",
          "Submit June hours via MyHollin Work Management System by July 3 (strict),",
          "then request manager approval the same day or wages won't be paid.",
          "Payout is July 31. Includes correction procedure and input rules."
        ].join(" "),
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(triage.disposition).toBe("inbox");
    expect(triage.queue).toBe("to_do");
    expect(triage.priority).toBe("high");
    expect(triage.flags).toContain("deadline");
    expect(triage.labelSlugs).toEqual(expect.arrayContaining(["operations", "money_contracts"]));
  });

  it("surfaces real account security action but routes generic security newsletters to FYI", () => {
    const accountIssue = fallbackEmailTriageV2(
      {
        from: "security@youtube.com",
        subject: "Security alert: unusual sign-in",
        text: "Action required. Please review this unusual sign-in to your creator account today.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const genericNewsletter = fallbackEmailTriageV2(
      {
        from: "newsletter@example.com",
        subject: "This week's security roundup",
        text: "Newsletter roundup of security tips and podcast links. Unsubscribe here.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(accountIssue.disposition).toBe("inbox");
    expect(accountIssue.queue).toBe("to_do");
    expect(accountIssue.flags).toEqual(expect.arrayContaining(["security", "deadline"]));
    expect(accountIssue.priority).toBe("high");
    expect(genericNewsletter).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      labelSlugs: []
    });
  });

  it("routes account-registration notices that issue a user ID to review, not FYI", async () => {
    const immigration = {
      from: "info@notice.permits.example.go.jp",
      subject: "【許可申請窓口】利用者情報に関するお知らせ",
      text: "（本メールは、在留申請オンラインシステム及び電子届出システムから自動送信しています。）\nLIN WEN様\n利用者情報が登録されました。\n利用者ID：ZZFX01234\n▼在留申請オンラインシステム及び電子届出システムへのログインはこちら\n※本メールは、送信専用メールのため、返信は受け付けておりません。",
      html: undefined
    };
    expect(fallbackEmailTriageV2(immigration, { verificationMatched: false, providerConfirmation: false })).toMatchObject({
      disposition: "inbox",
      queue: "review"
    });

    const message = makeMessageRow({
      sender: immigration.from,
      normalized_from_email: immigration.from,
      subject: immigration.subject,
      text_body: immigration.text
    });
    const { db } = makeTriageRuleDb({ message });
    const result = await resolveAgentTriageWithServerPolicy("user-1", {
      queue: "review", priority: "medium", disposition: "inbox", relevance: "useful_work_context", action: "none",
      topicSlugs: [], customLabelSlugs: [], flags: [],
      reason: "Account registration issued a portal user ID.", summary: "User ID registered.", suggestedAction: "Keep the user ID."
    }, immigration as never, message, db as never);
    expect(result.triage.queue).toBe("review");
    expect(result.triage.reason).not.toContain("kept this out of Suggestions");

    const english = fallbackEmailTriageV2({
      from: "no-reply@portal.example.gov",
      subject: "Your account has been created",
      text: "Your account has been created. Username: zq-portal-2026. Sign in at the portal.",
      html: undefined
    }, { verificationMatched: false, providerConfirmation: false });
    expect(english.queue).toBe("review");

    const marketing = fallbackEmailTriageV2({
      from: "newsletter@shop.example.com",
      subject: "会員登録が完了した方限定セール",
      text: "会員登録が完了した方に20%オフクーポン。配信停止はこちら。",
      html: undefined
    }, { verificationMatched: false, providerConfirmation: false });
    expect(marketing.queue).toBe("fyi");
  });

  it("caps unconfirmed model verdicts on unrecognised one-to-one mail at review and keeps broadcasts in FYI", async () => {
    const notice = {
      from: "info@library.example.jp",
      subject: "Library card renewal processed",
      text: "Your library card renewal has been processed. This is an automated message; do not reply.",
      html: undefined
    };
    const message = makeMessageRow({ sender: notice.from, normalized_from_email: notice.from, subject: notice.subject, text_body: notice.text });
    const { db } = makeTriageRuleDb({ message });
    const modelTriage = (queue: "review" | "to_do") => ({
      queue, priority: "high" as const, disposition: "inbox" as const, relevance: "useful_work_context" as const,
      action: queue === "to_do" ? "do" as const : "none" as const,
      topicSlugs: ["scheduling"], customLabelSlugs: [], flags: ["deadline" as const], dueAt: "2026-12-01T00:00:00.000Z",
      reason: "Model reason.", summary: "Card renewed.", suggestedAction: "Keep for records."
    });

    const review = await resolveAgentTriageWithServerPolicy("user-1", modelTriage("review"), notice as never, message, db as never);
    expect(review.triage).toMatchObject({ queue: "review", disposition: "inbox", priority: "medium", action: "none", flags: [], topicSlugs: [] });
    expect(review.triage.dueAt).toBeUndefined();
    expect(review.triage.reason).toBe("Model reason.");

    const plainReview = await resolveAgentTriageWithServerPolicy("user-1",
      { ...modelTriage("review"), priority: "medium", flags: [], dueAt: undefined, topicSlugs: [] }, notice as never, message, db as never);
    expect(plainReview.classifierSource).toBe("agent");
    expect(plainReview.triage.queue).toBe("review");

    const toDo = await resolveAgentTriageWithServerPolicy("user-1", modelTriage("to_do"), notice as never, message, db as never);
    expect(toDo.classifierSource).toBe("policy_guard");
    expect(toDo.triage).toMatchObject({ queue: "review", action: "none", flags: [], topicSlugs: [] });
    expect(toDo.triage.dueAt).toBeUndefined();

    const jaAlert = {
      from: "レンズモア サポート <support@lensmore.example.jp>",
      subject: "【重要・再案内】レンズモアのパスワード変更のお願い",
      text: "不審なログインが確認されたため、パスワードの変更をお願いいたします。期限までに変更がない場合はリセットされます。",
      html: undefined
    };
    const jaMessage = makeMessageRow({ sender: jaAlert.from, normalized_from_email: "support@lensmore.example.jp", subject: jaAlert.subject, text_body: jaAlert.text });
    const jaResult = await resolveAgentTriageWithServerPolicy("user-1", modelTriage("to_do"), jaAlert as never, jaMessage, makeTriageRuleDb({ message: jaMessage }).db as never);
    expect(jaResult.triage.queue).not.toBe("fyi");

    const newsletter = { ...notice, from: "news@library.example.jp", subject: "Library weekly digest",
      text: "This week's long reads from the library. Unsubscribe or manage preferences.", listUnsubscribe: "<mailto:unsub@library.example.jp>" };
    const listMessage = makeMessageRow({ sender: newsletter.from, normalized_from_email: newsletter.from, subject: newsletter.subject, text_body: newsletter.text });
    const broadcast = await resolveAgentTriageWithServerPolicy("user-1", modelTriage("review"), newsletter as never, listMessage, makeTriageRuleDb({ message: listMessage }).db as never);
    expect(broadcast.triage.queue).toBe("fyi");
  });

  it("routes passive account, order, and bank notices to Important without runtime-only action pressure", () => {
    const appleOrder = fallbackEmailTriageV2(
      {
        from: "noreply_apac@orders.apple.com",
        subject: "ご注文の確認 - W1589111481",
        text: "Apple Store ご注文内容をご確認ください。ご注文番号 W1589111481 ご注文日 2026/07/04",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const appleAccount = fallbackEmailTriageV2(
      {
        from: "appleid@id.apple.com",
        subject: "Your Apple Account has been unlocked",
        text: "Your Apple Account has been successfully unlocked. You can now sign in with your existing password.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const bankNotice = fallbackEmailTriageV2(
      {
        from: "information@yubin-bank.example.jp",
        subject: "【重要】振込（他の金融機関口座への送金）の休止等について",
        text: "ゆうびん銀行からのお知らせです。他の金融機関口座への送金を一時休止します。",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(appleOrder).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "medium",
      flags: []
    });
    expect(appleOrder.suggestedAction).toBe("Review when you have context.");
    expect(appleAccount).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "high"
    });
    expect(appleAccount.flags).toContain("security");
    expect(bankNotice).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "medium"
    });
    expect(bankNotice.labelSlugs).toEqual(expect.arrayContaining(["operations", "update_automated"]));
  });

  it("keeps automated platform workflow failures visible in Important without focus flags", () => {
    const githubRunFailure = fallbackEmailTriageV2(
      {
        from: "notifications@github.com",
        subject: "[SYU8384/Albarque] Run failed: Deploy to Vercel - main",
        text: "Workflow run failed. View logs for the failed CI job. This notification was sent by GitHub.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const vercelFailure = fallbackEmailTriageV2(
      {
        from: "notifications@vercel.com",
        subject: "Failed preview deployment on team projects",
        text: "The deployment failed. This automated notification includes project details and support links.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    for (const triage of [githubRunFailure, vercelFailure]) {
      expect(triage.disposition).toBe("inbox");
      expect(triage.queue).toBe("review");
      expect(triage.priority).toBe("medium");
      expect(triage.flags).toEqual([]);
      expect(triage.labelSlugs).toEqual(expect.arrayContaining(["operations", "update_automated"]));
      expect(triage.labelSlugs).not.toContain("issue_support");
      expect(triage.labelSlugs).not.toContain("opportunity");
      expect(triage.labelSlugs).not.toContain("money_contracts");
      expect(isFocusEmailTriage({
        queue: triage.queue,
        priority: triage.priority,
        disposition: triage.disposition,
        flags: triage.flags,
        dueAt: triage.dueAt ?? undefined
      })).toBe(false);
    }
  });

  it("separates GitHub PR context from low-value promotional mail", () => {
    const githubPrComment = fallbackEmailTriageV2(
      {
        from: "notifications@github.com",
        subject: "Re: [agent-of-empires/agent-of-empires] fix: preserve structured sessions across state rewrites (PR #2639)",
        text: "@coderabbitai[bot] commented on this pull request. True when this session needs review context.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const ebayPromo = fallbackEmailTriageV2(
      {
        from: "deals@ebay.com",
        subject: "We've got $5 with The's name on it",
        text: "Newsletter instant savings just for you. TAKE $5 OFF YOUR FAVE FIND. Unsubscribe.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(githubPrComment).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "medium"
    });
    expect(githubPrComment.labelSlugs).toEqual(expect.arrayContaining(["operations", "update_automated"]));
    expect(ebayPromo).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      labelSlugs: []
    });
  });


  it.each([
    ["【Ticket Issued】 Tokyo–Bangkok", true],
    ["Your flight booking is confirmed", true],
    ["Your flight booking is pending", false],
    ["Flight cancelled: ticket issued earlier", false],
    ["Flight deals and sample itineraries", false],
    ["Re: Your flight booking is confirmed", false],
  ])("screens confirmed flight itineraries from automated Inbox mail: %s", (subject, expected) => {
    const source = {
      subject,
      text_body: null,
      html_body: "<div>Depart <strong>11:10</strong> Tue, Dec 22 Narita Airport T2</div>"
        + "<div>Arrival <strong>16:50</strong> Tue, Dec 22 Don Mueang International Airport T1</div>"
        + "<div>Thai AirAsia X XJ603</div>"
        + "<div>Depart <strong>23:55</strong> Mon, Jan 04 Don Mueang International Airport T1</div>"
        + "<div>Arrival <strong>08:10</strong> Tue, Jan 05 Narita Airport T2</div>"
        + "<div>Thai AirAsia X XJ600</div>",
    };
    const triage = { queue: "fyi" as const, disposition: "inbox" as const, priority: "low" as const, labels: [] };
    const sender = { fromEmail: "system@tickets.example", verificationMatched: false };
    expect(shouldAutoCreateEmailWorkPacketFromTriage(triage, sender, source)).toBe(expected);
    const review = {
      ...triage, queue: "review" as const, priority: "medium" as const,
      labels: ["operations", "update_automated", "money_contracts"].map(makeLabel),
    };
    expect(shouldAutoCreateEmailWorkPacketFromTriage(review, sender, source)).toBe(expected);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...triage, disposition: "archived" }, sender, source)).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage(triage, sender, { ...source, html_body: "<p>Thank you.</p>" })).toBe(false);
  });

  it("only allows final actionable work triage to enqueue work extraction", () => {
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "review",
      disposition: "archived",
      labels: [makeLabel("opportunity")]
    })).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "needs_reply",
      disposition: "inbox",
      labels: [makeLabel("opportunity")]
    })).toBe(true);
    // Review-only mail stays in Inbox unless it concerns scheduling.
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "review",
      disposition: "inbox",
      labels: [makeLabel("opportunity"), makeLabel("money_contracts")]
    })).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "review",
      disposition: "inbox",
      labels: [makeLabel("scheduling")]
    })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "to_do",
      disposition: "inbox",
      labels: [makeLabel("operations")]
    })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({
      queue: "fyi",
      disposition: "inbox",
      labels: [makeLabel("opportunity")]
    })).toBe(false);
  });

  it("screens person-written reply-or-action mail for Relationship proposals, not notices or low-priority mail", () => {
    const person = { fromEmail: "prof.example@hollin.jp", verificationMatched: false };
    const notice = { fromEmail: "no-reply@service.example", verificationMatched: false };
    const base = { disposition: "inbox" as const, priority: "medium" as const, flags: [], labels: [] };
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "needs_reply" }, person)).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "to_do" }, person)).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "needs_reply" }, notice)).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "needs_reply" })).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "fyi" }, person)).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "review" }, person)).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, queue: "needs_reply", priority: "low" }, person)).toBe(false);
  });

  it("does not screen low-priority or routine billing mail for proposals unless it is pressing", () => {
    const base = { queue: "to_do" as const, disposition: "inbox" as const };
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "low", flags: [], labels: [makeLabel("operations")] })).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "low", flags: ["deadline"], labels: [makeLabel("operations")] })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "medium", flags: [], labels: [makeLabel("money_contracts")] })).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "medium", flags: [], dueAt: "2026-12-18T00:00:00.000Z", labels: [makeLabel("money_contracts")] })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "high", flags: [], labels: [makeLabel("money_contracts")] })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...base, priority: "medium", flags: [], labels: [makeLabel("money_contracts"), makeLabel("scheduling")] })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ queue: "review", disposition: "inbox", priority: "high", flags: ["security"], labels: [makeLabel("issue_support")] })).toBe(false);
  });

  it("server policy moves routine automated platform notifications to FYI", async () => {
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      subject: "[SYU8384/Albarque] Run failed: CI - main",
      text_body: "Workflow run failed. View logs for the failed CI job. This notification was sent by GitHub."
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "review",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "decide",
        topicSlugs: ["issue_support"],
        customLabelSlugs: [],
        flags: ["risk"],
        reason: "Model thought this CI failure needed review.",
        summary: "CI failed.",
        suggestedAction: "Review the failed workflow."
      },
      {
        from: message.sender,
        subject: message.subject,
        text: message.text_body ?? "",
        html: undefined
      } as never,
      message,
      db as never
    );

    expect(result.classifierSource).toBe("policy_guard");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: []
    });
    expect(result.triage.topicSlugs).toEqual(expect.arrayContaining(["operations", "update_automated"]));
    expect(result.triage.topicSlugs).not.toContain("issue_support");
  });

  it("server policy preserves custom label slugs when downgrading irrelevant mail", async () => {
    const message = makeMessageRow({
      sender: "newsletter@example.com",
      normalized_from_email: "newsletter@example.com",
      subject: "Weekly digest",
      text_body: "Here is your weekly digest."
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "to_do",
        priority: "medium",
        disposition: "inbox",
        relevance: "generic_bulk",
        action: "none",
        topicSlugs: [],
        customLabelSlugs: ["newsletters"],
        flags: [],
        reason: "Model thought this was actionable.",
        summary: "Digest.",
        suggestedAction: "Ignore."
      },
      {
        from: message.sender,
        subject: message.subject,
        text: message.text_body ?? "",
        html: undefined
      } as never,
      message,
      db as never
    );

    expect(result.classifierSource).toBe("policy_guard");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: []
    });
    expect(result.triage.customLabelSlugs).toEqual(["newsletters"]);
  });

  it("keeps a Japanese authentication code prominent without turning it into work", async () => {
    const message = makeMessageRow({
      sender: "support@asoview.com",
      normalized_from_email: "support@asoview.com",
      subject: "\u30a2\u30bd\u30d3\u30e5\u30fc\uff01\u3088\u308a\u8a8d\u8a3c\u30b3\u30fc\u30c9\u3092\u9001\u4ed8\u3057\u307e\u3059",
      text_body: "\u30a2\u30bd\u30d3\u30e5\u30fc\uff01\u306e\u8a8d\u8a3c\u30b3\u30fc\u30c9\u304c\u767a\u884c\u3055\u308c\u307e\u3057\u305f\u3002\u8a8d\u8a3c\u30b3\u30fc\u30c9\uff1a518692\u3002\u5f53\u30e1\u30fc\u30eb\u306f\u30ed\u30b0\u30a4\u30f3\u3001\u65b0\u898f\u767b\u9332\u3092\u3059\u308b\u969b\u306b\u5fc5\u8981\u306a\u8a8d\u8a3c\u3092\u5229\u7528\u3059\u308b\u65b9\u306b\u304a\u9001\u308a\u3057\u3066\u3044\u307e\u3059\u3002\u30e1\u30fc\u30eb\u8a18\u8f09\u306e\u8a8d\u8a3c\u756a\u53f7\u306e\u6709\u52b9\u671f\u9593\u306f\u767a\u884c\u304b\u308930\u5206\u3067\u3059\u3002"
    });
    const fallback = fallbackEmailTriageV2(messageRowToInboundEventForTest(message), {
      verificationMatched: false,
      providerConfirmation: false
    });
    expect(fallback).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "high",
      flags: ["security"]
    });
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...fallback, labels: [] })).toBe(false);

    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "to_do",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "do",
        topicSlugs: ["operations"],
        customLabelSlugs: [],
        flags: ["deadline"],
        dueAt: "2026-07-22T04:07:00.000Z",
        reason: "The code expires in 30 minutes.",
        summary: "Asoview authentication code.",
        suggestedAction: "Create work to use the code."
      },
      messageRowToInboundEventForTest(message),
      message,
      db as never
    );

    expect(result.classifierSource).toBe("policy_guard");
    expect(result.guardReason).toBe("Authentication codes are short-lived security context, not work items.");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "high",
      flags: ["security"],
      action: "none",
      topicSlugs: []
    });
    expect(result.triage.dueAt).toBeUndefined();
  });

  it.each([
    ["Sign in to Research Center requested at 2026 November 29 15:28 UTC",
      "We received a request to sign in to Research Center using this email address. Click this link to sign in."],
    ["Your one-time login link", "Tap the button below to log in. This link expires in 10 minutes."],
    ["Sign in to Example", "Click here to sign in. If you did not request this link, you can ignore this email."],
  ])("keeps a recipient-specific sign-in link in For Review (%s)", (subject, text) => {
    const event = { from: "no-reply@research.example", subject, text, html: undefined };
    const classification = fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false });
    expect(classification).toMatchObject({
      queue: "review", disposition: "inbox", priority: "medium", flags: ["security"],
    });
    expect(classification.dueAt).toBeUndefined();
    expect(classifyEmailBroadcast(event)).toMatchObject({ broadcast: true, personalActionException: true });
    expect(fallbackEmailTriageV2({ ...event, gmailLabels: ["SPAM"] }, {
      verificationMatched: false, providerConfirmation: false,
    }).disposition).toBe("spam");
  });

  it.each([
    { subject: "Weekly newsletter", text: "Click here to sign in and manage your newsletter preferences." },
    { subject: "Sign in to get a discount", text: "Click this link to sign in and claim 20% off." },
    { subject: "Sign in to read today's headlines", text: "Click here to sign in and read today's headlines." },
    { subject: "Sign-in request", text: "Read the security digest in your browser.\n\nOn Monday Example wrote:\n> Click this link to sign in." },
    { subject: "Sign-in request", text: "Click this link to sign in to view this week's content.", listId: "weekly.research.example" },
  ])("keeps bulk mail and quoted sign-in links in FYI ($subject)", (example) => {
    const classification = fallbackEmailTriageV2({
      from: "no-reply@research.example", html: undefined, ...example,
    }, { verificationMatched: false, providerConfirmation: false });
    expect(classification).toMatchObject({ queue: "fyi", disposition: "inbox", priority: "low", flags: [] });
  });

  it("keeps expected English codes prominent but leaves code newsletters in FYI", () => {
    const englishCode = fallbackEmailTriageV2(
      {
        from: "accounts@example.com",
        subject: "Your verification code",
        text: "Your verification code is 123456. Use it to sign in. It expires in 10 minutes.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    const newsletter = fallbackEmailTriageV2(
      {
        from: "newsletter@example.com",
        subject: "How verification codes work",
        text: "Newsletter: learn how verification code security works. Unsubscribe from these security tips.",
        html: undefined,
        listUnsubscribe: "<mailto:unsubscribe@example.com>"
      },
      { verificationMatched: false, providerConfirmation: false }
    );

    expect(englishCode).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "high",
      flags: ["security"]
    });
    expect(englishCode.dueAt).toBeUndefined();
    const incidentalUniversityCode = fallbackEmailTriageV2(
      {
        from: "accounts@example.com",
        subject: "Your verification code",
        text: "Verification code 123456. Use it to sign in. It expires in 10 minutes. University account information.",
        html: undefined
      },
      { verificationMatched: false, providerConfirmation: false }
    );
    expect(incidentalUniversityCode).toMatchObject({
      disposition: "inbox",
      queue: "review",
      priority: "high",
      flags: ["security"]
    });
    expect(newsletter).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: []
    });
  });

  it.each([
    ["【明日まで！】対象商品20%OFF！", "お見逃しなく！配信停止はこちら。"],
    ["【明日まで！】対象商品20%OFF！", "国内未承認医薬品等について。国内の承認医薬品等の有無。配信停止はこちら。"],
  ])("server policy corrects a model-promoted compact Japanese offer: %s", async (subject, text) => {
    const message = makeMessageRow({ sender: "v-mail@clinic.example", normalized_from_email: "v-mail@clinic.example", subject, text_body: text });
    const { db } = makeTriageRuleDb({ message });
    const result = await resolveAgentTriageWithServerPolicy("user-1", {
      queue: "review", priority: "high", disposition: "inbox", relevance: "actionable_work", action: "decide",
      topicSlugs: ["opportunity"], customLabelSlugs: [], flags: ["deadline"], dueAt: "2026-10-26T00:00:00Z",
      reason: "Offer expires tomorrow.", summary: "Discount offer", suggestedAction: "Review offer."
    }, messageRowToInboundEventForTest(message), message, db as never);
    expect(result.classifierSource).toBe("policy_guard");
    expect(result.triage).toMatchObject({ queue: "fyi", priority: "low", disposition: "inbox", flags: [], topicSlugs: [], relevance: "generic_bulk", action: "none" });
    expect(result.triage.dueAt).toBeUndefined();
  });

  it.each([
    ["Your appointment is confirmed", "Your appointment is confirmed for tomorrow. Save 20%OFF next time. Unsubscribe."],
    ["【予約確定】ご予約内容の確認", "ご予約の日時をご確認ください。次回20%OFF。配信停止はこちら。"],
    ["お支払いに失敗しました", "支払い方法をご確認ください。次回20%OFF。配信停止はこちら。"],
  ])("server policy protects a genuine notice the model demoted to FYI: %s", async (subject, text) => {
    const message = makeMessageRow({ sender: "v-mail@clinic.example", normalized_from_email: "v-mail@clinic.example", subject, text_body: text });
    const { db } = makeTriageRuleDb({ message });
    const result = await resolveAgentTriageWithServerPolicy("user-1", {
      queue: "fyi", priority: "low", disposition: "inbox", relevance: "generic_bulk", action: "none", topicSlugs: [], customLabelSlugs: [], flags: [],
      reason: "Same sender sends promotions.", summary: "Automated notice", suggestedAction: "Read later."
    }, messageRowToInboundEventForTest(message), message, db as never);
    expect(result.classifierSource).toBe("policy_guard");
    expect(result.triage.queue).not.toBe("fyi");
    expect(result.triage.disposition).toBe("inbox");
  });

  it("server policy keeps Guardian-style company broadcasts in FYI even when the model over-promotes them", async () => {
    const message = makeMessageRow({
      sender: "info@email.theguardian.com",
      normalized_from_email: "info@email.theguardian.com",
      list_id: "guardian.digital.example",
      list_unsubscribe: "<mailto:unsubscribe@example.com>",
      bulk_indicators: ["list_id", "list_unsubscribe"],
      subject: "Get full access to the Guardian for less",
      text_body: "Get full access to the Guardian for less. Get over 40% off Digital plus for six months. Today is the final day."
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "review",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "decide",
        topicSlugs: ["opportunity", "issue_support"],
        customLabelSlugs: [],
        flags: ["deadline", "risk"],
        dueAt: "2026-06-29T00:00:00.000Z",
        reason: "Model overread a subscription promo as urgent work.",
        summary: "Guardian subscription promo.",
        suggestedAction: "Review this offer."
      },
      messageRowToInboundEventForTest(message),
      message,
      db as never
    );

    expect(result.classifierSource).toBe("policy_guard");
    expect(result.guardReason).toBe("Broadcast email with no personal action request.");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      topicSlugs: []
    });
    expect(result.triage.dueAt).toBeUndefined();
  });

  it("keeps a newsletter the owner reads with AI out of forced FYI", async () => {
    const message = makeMessageRow({
      sender: "info@email.theguardian.com",
      normalized_from_email: "info@email.theguardian.com",
      list_id: "guardian.digital.example",
      list_unsubscribe: "<mailto:unsubscribe@example.com>",
      bulk_indicators: ["list_id", "list_unsubscribe"],
      subject: "Get full access to the Guardian for less",
      text_body: "Get full access to the Guardian for less. Get over 40% off Digital plus for six months. Today is the final day."
    });
    const { db } = makeTriageRuleDb({ message, senderProfiles: [
      { user_id: "user-1", identity_type: "sender", identity_value: "info@email.theguardian.com", read_with_ai: true },
    ] });
    const result = await resolveAgentTriageWithServerPolicy("user-1", {
      queue: "review", priority: "medium", disposition: "inbox", relevance: "useful_work_context", action: "decide",
      topicSlugs: [], customLabelSlugs: [], flags: ["deadline"], dueAt: "2026-06-29T00:00:00.000Z",
      reason: "The owner asked to hear about this offer.", summary: "Discount ends today.", suggestedAction: "Decide whether to take it."
    }, messageRowToInboundEventForTest(message), message, db as never);
    // Read like mail from a person: the verdict is capped at For review, not forced to FYI.
    expect(result.triage).toMatchObject({ queue: "review", priority: "medium", disposition: "inbox" });
    expect(result.guardReason).not.toBe("Broadcast email with no personal action request.");
  });

  it("server policy forces Foreign Affairs style broadcast rows out of Suggestions", async () => {
    const fixture = foreignAffairsBroadcastFixture();
    const message = makeMessageRow({
      sender: fixture.from,
      normalized_from_email: fixture.from,
      subject: fixture.subject,
      text_body: fixture.text,
      html_body: fixture.html,
      bulk_indicators: fixture.bulkIndicators,
      triage_queue: "to_do",
      triage_priority: "medium",
      triage_disposition: "inbox"
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "to_do",
        priority: "medium",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "do",
        topicSlugs: ["operations"],
        customLabelSlugs: [],
        flags: ["deadline"],
        dueAt: "2026-07-03T00:00:00.000Z",
        reason: "Model overread newsletter calls to sign up as a task.",
        summary: "Foreign Affairs newsletter.",
        suggestedAction: "Complete the requested action."
      },
      messageRowToInboundEventForTest(message),
      message,
      db as never
    );

    expect(result.classifierSource).toBe("policy_guard");
    expect(result.guardReason).toBe("Broadcast email with no personal action request.");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      topicSlugs: []
    });
    expect(result.triage.dueAt).toBeUndefined();
  });

  it("never sends a historically imported support verification forward to the triage model", async () => {
    runtimeRunMock.mockClear();
    const message = makeMessageRow({
      sender: "Albarque <manager@albarque.com>",
      subject: "[Albarque support] Verify your email address",
      text_body: [
        "Forwarded support contact message received by Albarque.",
        "From: noreply@example.com",
        "To: support@albarque.com",
        "Subject: Verify your email address",
        "",
        "Your verification code is 123456."
      ].join("\n")
    });
    const { db } = makeTriageRuleDb({ message });

    await expect(reclassifyEmailMessage("user-1", message.id, "job", db as never))
      .resolves.toMatchObject({ id: message.id });
    expect(runtimeRunMock).not.toHaveBeenCalled();
  });

  it.each([true, false])("uses a manual FYI correction only with account learning enabled (%s)", async (enabled) => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    try {
      runtimeRunMock.mockResolvedValue({ reply: "", citations: [], proposedMutations: [] });
      const message = makeMessageRow({
        account_id: "account-1", normalized_from_email: "person@example.com",
        subject: "New project materials", text_body: "Could you review the new materials?",
      });
      const { db } = makeTriageRuleDb({ message });
      const from = db.from;
      const corrections = {
        eq: vi.fn().mockReturnThis(), contains: vi.fn().mockReturnThis(),
        is: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
        gte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue({
          data: [{ subject: "Previous project materials", triage_queue: "fyi", triage_disposition: "inbox" }],
          error: null,
        }),
      };
      const account = { eq: vi.fn().mockReturnThis(), maybeSingle: async () => ({
        data: { id: "account-1", status: "connected", enabled: true, ai_enabled: true, learning_source_enabled: enabled },
        error: null,
      }) };
      db.from = ((table: string) => {
        const base = from(table);
        const select = base.select;
        base.select = ((columns?: string) => {
          if (table === "email_accounts") return account;
          if (table === "email_messages" && columns === "subject,triage_queue,triage_disposition") return corrections;
          return select(columns);
        }) as typeof base.select;
        return base;
      }) as typeof db.from;
      await expect(reclassifyEmailMessage("user-1", message.id, "job", db as never)).rejects.toThrow("Runtime returned no email triage.");
      const request = runtimeRunMock.mock.calls[0][0];
      if (enabled) {
        expect(request.userMessage).toContain('"subject":"Previous project materials","queue":"fyi"');
        expect(corrections.eq).toHaveBeenCalledWith("account_id", "account-1");
        expect(corrections.eq).toHaveBeenCalledWith("user_id", "user-1");
        expect(corrections.contains).toHaveBeenCalledWith("triage_user_locked_fields", ["queue"]);
      } else {
        expect(request.userMessage).not.toContain("Previous project materials");
        expect(corrections.limit).not.toHaveBeenCalled();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("falls back to FYI for an obvious promotional broadcast when the runtime fails", async () => {
    runtimeRunMock.mockResolvedValue({ reply: "Unable to classify.", citations: [], proposedMutations: [] });
    const message = makeMessageRow({
      sender: "news@mail.dazn.com",
      normalized_from_email: "news@mail.dazn.com",
      list_id: null,
      list_unsubscribe: null,
      bulk_indicators: [],
      subject: "⚽森保JAPAN史上最大の決戦の結末は...！？",
      text_body: "DAZN Half price offer. Japan highlight and subscription offer.",
      triage_queue: "review",
      triage_priority: "high",
      triage_disposition: "inbox",
      triage_flags: ["deadline", "security"],
      triage_due_at: "2026-06-30T00:00:00.000Z"
    });
    const { db, rpc, messageUpdates } = makeTriageRuleDb({ message });

    await expect(reclassifyEmailMessage("user-1", "message-1", "job", db as never)).rejects.toThrow("Runtime returned no email triage.");

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({ disposition: "inbox", queue: "fyi", priority: "low", flags: [] })
    }));
    expect(await settledRows(rpc)).toEqual(expect.arrayContaining([
      expect.objectContaining({ llm_called: true })
    ]));
  });

  it("falls back to FYI for an obvious broadcast without a stored List-Unsubscribe header", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "Unable to classify.",
      citations: [],
      proposedMutations: []
    });
    const fixture = daznPredictionBroadcastFixture();
    const message = makeMessageRow({
      sender: fixture.from,
      normalized_from_email: fixture.from,
      list_id: null,
      list_unsubscribe: null,
      bulk_indicators: [],
      subject: fixture.subject,
      text_body: fixture.text,
      html_body: fixture.html,
      triage_queue: "review",
      triage_priority: "high",
      triage_disposition: "inbox",
      triage_flags: ["deadline", "security"]
    });
    const { db, rpc } = makeTriageRuleDb({ message });

    await expect(reclassifyEmailMessage("user-1", "message-1", "broadcast_fyi_reguard_cleanup", db as never)).rejects.toThrow("Runtime returned no email triage.");

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({ disposition: "inbox", queue: "fyi", priority: "low", flags: [] })
    }));
  });

  it("falls back to FYI for automated platform workflow notifications", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "Should not be used.",
      citations: [],
      proposedMutations: []
    });
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      subject: "[SYU8384/Albarque] Run failed: CI - main",
      text_body: "Workflow run failed. View logs for the failed CI job. This notification was sent by GitHub.",
      triage_queue: "review",
      triage_priority: "high",
      triage_disposition: "inbox"
    });
    const { db, messageUpdates, rpc } = makeTriageRuleDb({ message });

    await expect(reclassifyEmailMessage("user-1", "message-1", "job", db as never)).rejects.toThrow("Runtime returned no email triage.");

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({
        disposition: "inbox",
        queue: "fyi",
        flags: []
      })
    }));
    expect(await settledRows(rpc)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        llm_called: true
      })
    ]));
  });

  it("uses the runtime for passive important order and bank notices with noisy action-like wording", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "Should not be used.",
      citations: [],
      proposedMutations: []
    });

    for (const fixture of [
      {
        sender: "orders@store-notices.test",
        subject: "ご注文の確認 - T0000000001",
        text: "Example Store ご注文内容をご確認ください。次のステップは？ ご入金の確認や審査／承認の確認後にご注文ありがとうございますというメールをお送りします。",
        html: "<style>.design-token { padding: 0; }</style><p>ご注文番号 T0000000001</p>"
      },
      {
        sender: "information@bank-notices.test",
        subject: "【重要】振込（他の金融機関口座への送金）の休止等について",
        text: "サンプル銀行からお客さまに大切なお知らせです。システムメンテナンスのため、振込（他の金融機関口座への送金）のサービスを休止いたします。",
        html: undefined
      }
    ]) {
      const message = makeMessageRow({
        sender: fixture.sender,
        normalized_from_email: fixture.sender,
        subject: fixture.subject,
        text_body: fixture.text,
        html_body: fixture.html,
        bulk_indicators: ["precedence:bulk"],
        triage_queue: "fyi",
        triage_priority: "low",
        triage_disposition: "inbox"
      });
      const { db, rpc } = makeTriageRuleDb({ message });

      await expect(reclassifyEmailMessage("user-1", "message-1", "job", db as never)).rejects.toThrow("Runtime returned no email triage.");

      expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
        p_actor: "fallback",
        p_patch: expect.objectContaining({
          disposition: "inbox",
          queue: "review",
          priority: "medium",
          flags: []
        })
      }));
    }

    expect(runtimeRunMock).toHaveBeenCalledTimes(2);
  });

  it("sends only a bounded plaintext excerpt to runtime for actionable triage", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "Classified.",
      citations: [],
      proposedMutations: [],
      emailTriage: {
        queue: "needs_reply",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "reply",
        topicSlugs: ["opportunity", "scheduling", "money_contracts"],
        customLabelSlugs: [],
        flags: [],
        reason: "The sender asks for paid work details.",
        summary: "Paid workshop request.",
        suggestedAction: "Reply with rates and availability.",
        evidence: ["rate card", "schedule a call"]
      }
    });
    const longBody = `Hi, can you share your rate card for a paid workshop booking and schedule a call? ${"details ".repeat(1200)}`;
    const message = makeMessageRow({
      sender: "brand@example.com",
      normalized_from_email: "brand@example.com",
      subject: "Paid workshop booking",
      text_body: longBody,
      html_body: `<p>${longBody}</p>`,
      triage_queue: "fyi",
      triage_priority: "low",
      triage_disposition: "inbox"
    });
    const { db } = makeTriageRuleDb({ message });

    await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
    const payload = runtimeRunMock.mock.calls[0][0];
    const context = runtimeRunMock.mock.calls[0][1];
    expect(payload.userMessage).toContain("Initial deterministic classification");
    expect(payload.userMessage).toContain('"queue":"needs_reply"');
    expect(payload.userMessage).toContain('"priority":"high"');
    expect(context.automaticInference.key).toContain("deterministicContext");
    expect(payload.inboundEmailEvent.html).toBeUndefined();
    expect(payload.inboundEmailEvent.text.length).toBeLessThanOrEqual(2050);
    expect(payload.inboundEmailEvent.text).toContain("[Albarque triage excerpt truncated]");
    expect(context).toMatchObject({ disableTools: true });
  });

  it("uses authored HTML and one evidence resolver even if the model suggests FYI", async () => {
    vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", "evidence");
    try {
      const quote = "Your assigned interview has moved. Confirm by 12:00 tomorrow.";
      runtimeRunMock.mockResolvedValue({
        reply: "Classified.", citations: [], proposedMutations: [],
        emailTriage: {
          queue: "fyi", priority: "low", disposition: "archived",
          topicSlugs: [], customLabelSlugs: [], flags: [],
          reason: "The recipient must confirm a changed interview time.",
          summary: "Interview changed", suggestedAction: "Confirm the new time.",
          assessment: {
            relationship: "commitment", consequence: "material", next: "reply",
            urgency: "high", resolution: "open", confidence: .97,
            evidence: [{ sourceId: "current", quote }],
          },
        },
      });
      const { db, rpc } = makeTriageRuleDb({ message: makeMessageRow({
        sender: "interviews@example.com", normalized_from_email: "interviews@example.com",
        subject: "Interview update", text_body: "View this notice in a browser.",
        html_body: "<p>" + quote + "</p>", triage_queue: "fyi",
        triage_priority: "low", triage_disposition: "inbox",
      }) });

      await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

      expect(runtimeRunMock.mock.calls[0][0].emailTriageEvidence.sources[0].text).toContain(quote);
      expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
        p_patch: expect.objectContaining({ queue: "needs_reply", priority: "high", disposition: "inbox" }),
      }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses local fallback triage when the runtime returns no structured email triage", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "Unable to classify.",
      citations: [],
      proposedMutations: []
    });
    const message = makeMessageRow({
      sender: "yuchenfixture6@gmail.com",
      normalized_from_email: "yuchenfixture6@gmail.com",
      list_id: null,
      list_unsubscribe: null,
      bulk_indicators: [],
      subject: "Re: hi",
      text_body: "Hi, thanks for reaching out. Could you clarify what you'd like me to send or review?",
      triage_queue: "fyi",
      triage_priority: "low",
      triage_disposition: "inbox"
    });
    const { db, rpc, messageUpdates } = makeTriageRuleDb({ message });

    await expect(reclassifyEmailMessage("user-1", "message-1", "job", db as never)).rejects.toThrow("Runtime returned no email triage.");

    expect(runtimeRunMock).toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_actor: "fallback",
      p_patch: expect.objectContaining({
        disposition: "inbox",
        queue: "needs_reply",
        priority: "medium",
        reason: "Deterministic fallback triage."
      })
    }));
    expect(await settledRows(rpc)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        classifier_source: "fallback",
        llm_called: true,
        triage_decision_evidence: expect.objectContaining({
          evidence: expect.arrayContaining(["Runtime returned no email triage.", "Deterministic fallback triage."])
        })
      })
    ]));
  });

  it("server policy does not downgrade a real work request from an info sender without bulk evidence", async () => {
    const message = makeMessageRow({
      sender: "info@venue.example",
      normalized_from_email: "info@venue.example",
      list_id: null,
      list_unsubscribe: null,
      bulk_indicators: [],
      subject: "Workshop booking request",
      text_body: "Hi, can you confirm your availability and rate card for a paid workshop booking next month?"
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "needs_reply",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "reply",
        topicSlugs: ["opportunity", "scheduling", "money_contracts"],
        customLabelSlugs: [],
        flags: [],
        reason: "The sender asks for availability and rates for paid work.",
        summary: "Workshop booking request.",
        suggestedAction: "Reply with availability and rates."
      },
      messageRowToInboundEventForTest(message),
      message,
      db as never
    );

    expect(result.classifierSource).toBe("agent");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "needs_reply",
      priority: "high"
    });
  });

  it("server policy keeps company and system notices in For review unless a deadline has a consequence", async () => {
    const resolve = async (row: Partial<EmailMessageTriageRow>, triage: Partial<Parameters<typeof resolveAgentTriageWithServerPolicy>[1]> = {}) => {
      const message = makeMessageRow({ list_id: null, list_unsubscribe: null, bulk_indicators: [], ...row });
      const { db } = makeTriageRuleDb({ message });
      return resolveAgentTriageWithServerPolicy("user-1", {
        queue: "to_do", priority: "high", disposition: "inbox", relevance: "actionable_work", action: "do",
        topicSlugs: [], customLabelSlugs: [], flags: ["security"], reason: "Sign-in notice.", summary: "A device was registered.",
        suggestedAction: "Check the registered device.", ...triage,
      }, messageRowToInboundEventForTest(message), message, db as never);
    };
    const passkey = await resolve({ sender: "Sakura <no-reply@sakura.example>", normalized_from_email: "no-reply@sakura.example",
      subject: "Passkey registered", text_body: "A passkey sign-in device was registered on November 21." });
    // An earlier broadcast guard may already take it; either way it never stays in To do.
    expect(passkey.classifierSource).toBe("policy_guard");
    expect(["review", "fyi"]).toContain(passkey.triage.queue);
    expect(passkey.triage.disposition).toBe("inbox");

    const exposure = await resolve({ sender: "MUJI <security@muji.example>", normalized_from_email: "security@muji.example",
      subject: "Important: please change your password", text_body: "We detected unusual activity on your account. Please change your password to protect your account." },
      { priority: "medium", flags: ["risk"] });
    expect(["review", "fyi"]).toContain(exposure.triage.queue);

    const dueSoon = await resolve({ sender: "no-reply@card.example", normalized_from_email: "no-reply@card.example",
      subject: "Payment could not be processed", text_body: "Update your payment method by November 30 or the card will be suspended." },
      { priority: "high", flags: ["deadline", "risk"], dueAt: "2026-11-30T00:00:00.000Z" });
    expect(dueSoon.triage.queue).toBe("to_do");
    expect(dueSoon.guardReason).not.toBe(AUTOMATED_NOTICE_GUARD);
    // The deadline the model found is carried, so Today can still show it.
    expect(dueSoon.triage).toMatchObject({ dueAt: "2026-11-30T00:00:00.000Z" });
    expect(dueSoon.triage.flags).toEqual(expect.arrayContaining(["deadline", "risk"]));

    const person = await resolve({ sender: "Morita <morita@uni.example>", normalized_from_email: "morita@uni.example",
      subject: "Check the shared folder", text_body: "Could you check the shared folder before our meeting?" },
      { priority: "medium", flags: [], suggestedAction: "Check the shared folder." });
    expect(person.guardReason).not.toBe(AUTOMATED_NOTICE_GUARD);
  });

  it("final notice boundary moves only undated system notices out of To do and Needs reply", () => {
    const resolved = (triage: Partial<Parameters<typeof keepAutomatedNoticesForReview>[0]["triage"]> = {}, guardReason?: string) => ({
      classifierSource: "agent" as const, guardReason,
      triage: { queue: "to_do" as const, priority: "medium" as const, disposition: "inbox" as const, relevance: "actionable_work" as const, action: "do" as const,
        topicSlugs: [], customLabelSlugs: [], flags: ["risk" as const], reason: "Account notice.", summary: "", suggestedAction: "Change the password.", ...triage },
    });
    const event = (fields: Partial<InboundEmailEvent> = {}) => ({ from: "security@muji.example", verificationMatched: false, references: [], ...fields }) as InboundEmailEvent;

    const moved = keepAutomatedNoticesForReview(resolved(), event());
    expect(moved).toMatchObject({ classifierSource: "policy_guard", guardReason: AUTOMATED_NOTICE_GUARD, triage: { queue: "review", action: "none", flags: ["risk"] } });
    expect(keepAutomatedNoticesForReview(resolved(), event({ from: "Morita <morita@uni.example>" })).triage.queue).toBe("to_do");
    expect(keepAutomatedNoticesForReview(resolved({ dueAt: "2026-11-30T00:00:00Z" }), event()).triage.queue).toBe("to_do");
    expect(keepAutomatedNoticesForReview(resolved({ queue: "fyi" }), event()).triage.queue).toBe("fyi");
    // A transaction exception stays visible; a support desk answering the owner's thread stays a conversation.
    expect(keepAutomatedNoticesForReview(resolved({}, "A transaction exception must remain visible."), event()).triage.queue).toBe("to_do");
    expect(keepAutomatedNoticesForReview(resolved({ queue: "needs_reply" }), event({ from: "no-reply@desk.example", inReplyTo: "<x@y>" })).triage.queue).toBe("needs_reply");
    expect(keepAutomatedNoticesForReview(resolved({ queue: "needs_reply" }), event({ from: "no-reply@desk.example" })).triage.queue).toBe("review");
    // A role address asking for a reply is treated as a person.
    expect(keepAutomatedNoticesForReview(resolved({ queue: "needs_reply" }), event({ from: "info@venue.example" })).triage.queue).toBe("needs_reply");
  });

  it("demotes routine scheduled billing and undated automated deadlines while preserving real consequences and cross-account echoes", async () => {
    const resolve = async (row: Partial<EmailMessageTriageRow>, triage: Partial<Parameters<typeof resolveAgentTriageWithServerPolicy>[1]> = {}) => {
      const message = makeMessageRow({ list_id: null, list_unsubscribe: null, bulk_indicators: [], ...row });
      const { db } = makeTriageRuleDb({ message });
      return resolveAgentTriageWithServerPolicy("user-1", {
        queue: "to_do", priority: "medium", disposition: "inbox", relevance: "actionable_work", action: "do",
        topicSlugs: [], customLabelSlugs: [], flags: ["deadline"], reason: "Billing or deadline notice.", summary: "Notice.",
        suggestedAction: "Check the notice.", dueAt: "2026-12-01T00:00:00.000Z", ...triage,
      }, messageRowToInboundEventForTest(message), message, db as never);
    };

    const pocket = await resolve({
      sender: "くもカード株式会社 <announce@ctr.kumo-card.co.jp>",
      normalized_from_email: "announce@ctr.kumo-card.co.jp",
      subject: "【重要】〔2026年12月分〕ご利用明細確定のお知らせ",
      text_body: "ご請求金額が確定いたしましたのでご利用代金明細書をご確認ください。◆引落し日 2026年12月01日",
    }, { flags: ["risk", "deadline"] });
    expect(pocket.classifierSource).toBe("policy_guard");
    expect(pocket.triage).toMatchObject({ queue: "review", action: "none", dueAt: undefined, flags: [] });

    const hoshiDebit = await resolve({
      sender: "ホシカード <hoshicard-info@mail.hoshi-card.co.jp>",
      normalized_from_email: "hoshicard-info@mail.hoshi-card.co.jp",
      gmail_labels: ["CATEGORY_UPDATES"],
      subject: "\uFEFF【ご確認ください】お引き落としは11月27日（金）です",
      text_body: "お引き落としのご案内です。11月26日までに請求金額とお支払い口座をご確認ください。",
    });
    expect(hoshiDebit.classifierSource).toBe("policy_guard");
    expect(hoshiDebit.triage).toMatchObject({ queue: "review", action: "none", dueAt: undefined });

    const hoshiKyc = await resolve({
      sender: "ホシカード <hoshicard-info@mail.hoshi-card.co.jp>",
      normalized_from_email: "hoshicard-info@mail.hoshi-card.co.jp",
      gmail_labels: ["CATEGORY_UPDATES"],
      subject: "【重要・再通知：12月8日(火)まで】お客様情報の確認・更新のお願い",
      text_body: "2026年12月8日（火）までにご回答が確認できない場合はカードのご利用を停止させていただく場合がございます。",
    }, { flags: ["security", "deadline"], dueAt: "2026-12-08T14:59:59.000Z" });
    expect(hoshiKyc.triage.queue).toBe("to_do");

    const raList = await resolve({
      sender: "lab-grants02 <lab-grants02@list.hollin.jp>",
      normalized_from_email: "lab-grants02@list.hollin.jp",
      subject: "Important (Deadline: November 27): Approval of November Work Hours",
      text_body: "Please complete work entry by Friday, November 27.",
    }, { dueAt: "2026-11-27T00:00:00.000Z" });
    expect(raList.triage.queue).toBe("to_do");

    const undatedSystem = await resolve({
      sender: "system@list.hollin.jp",
      normalized_from_email: "system@list.hollin.jp",
      gmail_labels: ["CATEGORY_UPDATES"],
      subject: "【MyHollin】【重要・要対応】2026年11月以降勤務分の勤務入力について",
      text_body: "案内文書をご確認のうえ、雇用箇所が案内する期限までにご対応をお願いいたします。",
    }, { priority: "high", flags: ["deadline"], dueAt: undefined });
    expect(undatedSystem.classifierSource).toBe("policy_guard");
    expect(undatedSystem.triage.queue).toBe("review");

    runtimeRunMock.mockClear();
    const echoMessage = makeMessageRow({
      direction: "incoming",
      sender: "Wen Lin <linwen@gmail.com>",
      normalized_from_email: "linwen@gmail.com",
      recipients: ["ISHIDA Nao <nao.ishida@hollin.jp>", "Wen Lin <linwen@ruri.hollin.jp>"],
      subject: "Re: RA application form",
      text_body: "ご確認のほどよろしくお願いいたします。",
    });
    const echoDb = makeTriageRuleDb({
      message: echoMessage,
      emailAccounts: [
        { user_id: "user-1", email: "linwen@gmail.com" },
        { user_id: "user-1", email: "linwen@ruri.hollin.jp" },
      ],
    });
    const echoResult = await reclassifyEmailMessage("user-1", "message-1", "job", echoDb.db as never);
    expect(runtimeRunMock).not.toHaveBeenCalled();
    expect(echoResult).toMatchObject({
      triage_queue: "fyi",
      triage_priority: "low",
      classifier_source: "policy_guard",
      llm_called: false,
    });

    organizationRuleApplyMock.mockResolvedValueOnce({
      matched: true,
      priorityOnly: true,
      ruleIds: ["org-1"],
      message: { ...echoMessage, triage_priority: "high" },
    });
    const orgEchoResult = await reclassifyEmailMessage("user-1", "message-1", "job", echoDb.db as never);
    expect(orgEchoResult).toMatchObject({ triage_queue: "fyi", triage_priority: "low", classifier_source: "policy_guard" });

    runtimeRunMock.mockClear();
    runtimeRunMock.mockResolvedValue({
      reply: "", citations: [], proposedMutations: [],
      emailTriage: {
        relevance: "actionable_work", action: "do", queue: "to_do", priority: "medium",
        disposition: "inbox", topicSlugs: [], customLabelSlugs: [], flags: [],
        reason: "Self-reminder.", summary: "Self-reminder", suggestedAction: "Review note.", evidence: [],
      },
    });
    const selfNote = makeMessageRow({
      direction: "incoming",
      sender: "Wen Lin <linwen@gmail.com>",
      normalized_from_email: "linwen@gmail.com",
      recipients: ["linwen@ruri.hollin.jp"],
      subject: "Note to self",
      text_body: "Please check this tomorrow.",
    });
    const selfDb = makeTriageRuleDb({
      message: selfNote,
      emailAccounts: [
        { user_id: "user-1", email: "linwen@gmail.com" },
        { user_id: "user-1", email: "linwen@ruri.hollin.jp" },
      ],
    });
    await reclassifyEmailMessage("user-1", "message-1", "job", selfDb.db as never);
    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
  });

  it("does not screen company and system notices for proposals unless pressing or a dated booking", () => {
    const triage = { queue: "to_do" as const, disposition: "inbox" as const, priority: "medium" as const, flags: [], labels: [makeLabel("operations")] };
    const system = { fromEmail: "no-reply@shop.example", verificationMatched: false };
    expect(shouldAutoCreateEmailWorkPacketFromTriage(triage, system)).toBe(false);
    expect(shouldAutoCreateEmailWorkPacketFromTriage(triage, { fromEmail: "morita@uni.example", verificationMatched: false })).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...triage, dueAt: "2026-12-01T00:00:00Z" }, system)).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage({ ...triage, labels: [makeLabel("scheduling")] }, system)).toBe(true);
    expect(shouldAutoCreateEmailWorkPacketFromTriage(triage, { ...system, gmailLabels: ["CATEGORY_UPDATES"], fromEmail: "sakura@card.example" })).toBe(false);
  });

  it("server policy does not downgrade real personal-work action requests", async () => {
    const message = makeMessageRow({
      sender: "k.sugimoto11@kurenai.hollin.jp",
      normalized_from_email: "k.sugimoto11@kurenai.hollin.jp",
      subject: "【TA/SPSE】勤務入力のお願い/Request for working hours input",
      text_body: "Submit June hours via MyHollin Work Management System by July 3 (strict), then request manager approval or wages won't be paid."
    });
    const { db } = makeTriageRuleDb({ message });

    const result = await resolveAgentTriageWithServerPolicy(
      "user-1",
      {
        queue: "to_do",
        priority: "high",
        disposition: "inbox",
        relevance: "actionable_work",
        action: "do",
        topicSlugs: ["operations", "money_contracts"],
        customLabelSlugs: [],
        flags: ["deadline"],
        reason: "The user must submit work hours for payroll.",
        summary: "TA working-hours input is due.",
        suggestedAction: "Submit the June working hours and request approval."
      },
      {
        from: message.sender,
        subject: message.subject,
        text: message.text_body ?? "",
        html: undefined
      } as never,
      message,
      db as never
    );

    expect(result.classifierSource).toBe("agent");
    expect(result.triage).toMatchObject({
      disposition: "inbox",
      queue: "to_do",
      priority: "high",
      flags: ["deadline"]
    });
  });

  it("creates explicit mailing-list spam rules from message identity headers", async () => {
    const { db } = makeTriageRuleDb();

    const rule = await createEmailTriageRuleFromMessage("user-1", "message-1", {
      matchType: "list_id",
      action: "always_spam"
    }, db as never);

    expect(rule).toMatchObject({
      matchType: "list_id",
      matchValue: "creator.weekly.example",
      action: "always_spam",
      source: "user_explicit",
      enabled: true
    });
  });

  it("rejects exact duplicate normalized rules instead of silently repointing them", async () => {
    const chain: Record<string, unknown> = {};
    Object.assign(chain, {
      insert: () => chain,
      select: () => chain,
      single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value" } })
    });

    await expect(createEmailTriageRuleFromMessage("user-1", null, {
      matchType: "authenticated_domain",
      matchValue: "partner.example",
      target: { kind: "workflow", view: "important" }
    }, { from: () => chain } as never)).rejects.toBeInstanceOf(EmailTriageConflictError);
  });

  it("applies explicit triage rules before model triage and records a bypass explanation", async () => {
    const { db, selectCalls, rpc } = makeTriageRuleDb({
      rules: [
        {
          id: "rule-exact",
          user_id: "user-1",
          match_type: "exact_sender",
          match_value: "sender@example.com",
          action: "auto_archive",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        },
        {
          id: "rule-list",
          user_id: "user-1",
          match_type: "list_id",
          match_value: "creator.weekly.example",
          action: "always_spam",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        }
      ]
    });

    const result = await personalRules(db, "message-1");

    expect(selectCalls).toContainEqual({
      table: "email_triage_rules",
      columns: "*, email_labels!email_triage_rules_target_label_fk(id,name)"
    });
    expect(result.matched).toBe(true);
    if (result.matched) {
      expect(result.rule.id).toBe("rule-list");
      expect(result.routesMail).toBe(true);
      expect(result.placement).toMatchObject({
        disposition: "spam",
        classifierSource: "user_rule",
        matchedRuleId: "rule-list",
        evidence: expect.objectContaining({
          matchedRuleIds: ["rule-list", "rule-exact"],
          appliedRuleIds: ["rule-list"],
          claimedFields: ["disposition"]
        }),
        ruleIds: ["rule-list", "rule-exact"],
        ruleSetIds: []
      });
    }
    // Evaluation reads only; settlement writes the placement and counters together.
    expect(rpc).not.toHaveBeenCalled();
  });

  it("composes all compatible custom-category rules without claiming workflow fields", async () => {
    const { db, rpc } = makeTriageRuleDb({
      rules: [
        {
          id: "category-one",
          user_id: "user-1",
          match_type: "exact_sender",
          match_value: "sender@example.com",
          action: "assign_category",
          target_label_id: "label-one",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        },
        {
          id: "category-two",
          user_id: "user-1",
          match_type: "exact_sender",
          match_value: "sender@example.com",
          action: "assign_category",
          target_label_id: "label-two",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        }
      ]
    });

    const result = await personalRules(db, "message-1");

    expect(result.matched).toBe(true);
    if (result.matched) {
      expect(result.rules.map((rule) => rule.id)).toEqual(["category-one", "category-two"]);
      expect(result.claimedFields).toEqual([]);
      expect(result.placement.addLabelIds).toEqual(["label-one", "label-two"]);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  const additiveSenderSet = {
    id: "category-sender-set", user_id: "user-1", target_kind: "category",
    target_label_id: "label-hollin", scope_label_id: null, source: "user_explicit",
    enabled: true, match_count: 0,
    email_triage_rule_conditions: [{ group_index: 0, condition_index: 0, match_type: "exact_sender", match_value: "wenlinalt@gmail.com" }],
  };

  it.each(["to_do", "review"])("adds Hollin to outside-category sender mail without changing queue %s", async (queue) => {
    const message = makeMessageRow({ normalized_from_email: "wenlinalt@gmail.com", triage_queue: queue as "to_do" | "review" });
    const { db, rpc } = makeTriageRuleDb({ message, ruleSets: [additiveSenderSet] });
    const result = await personalRules(db, "message-1");
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.claimedFields).toEqual([]);
    expect(result.placement.addLabelIds).toEqual(["label-hollin"]);
    expect(result.placement).not.toHaveProperty("queue");
    expect(result.placement).not.toHaveProperty("disposition");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("applies the optional workflow and category effects with one provenance ID", async () => {
    const message = makeMessageRow({ normalized_from_email: "wenlinalt@gmail.com" });
    const { db } = makeTriageRuleDb({ message, ruleSets: [{ ...additiveSenderSet, category_workflow_view: "important" }] });
    const result = await personalRules(db, "message-1");
    expect(result.matched && result.placement).toMatchObject({
      addLabelIds: ["label-hollin"], queue: "review",
      evidence: expect.objectContaining({ appliedRuleIds: ["category-sender-set"] }),
      ruleSetIds: ["category-sender-set"],
    });
  });

  it("keeps the category effect when an optional workflow loses to a more specific rule", async () => {
    const message = makeMessageRow({ normalized_from_email: "wenlinalt@gmail.com", list_id: "course.hollin" });
    const { db } = makeTriageRuleDb({ message, ruleSets: [{ ...additiveSenderSet, category_workflow_view: "important" }], rules: [{ id: "list-winner", user_id: "user-1", match_type: "list_id", match_value: "course.hollin", action: "mark_suggestions", source: "user_explicit", enabled: true }] });
    const result = await personalRules(db, "message-1");
    expect(result.matched && result.placement).toMatchObject({ addLabelIds: ["label-hollin"], queue: "to_do" });
  });

  it("does not match an address appearing only in the body or a different sender", async () => {
    const message = makeMessageRow({ normalized_from_email: "other@gmail.com", text_body: "wenlinalt@gmail.com" });
    const { db, rpc } = makeTriageRuleDb({ message, ruleSets: [additiveSenderSet] });
    expect(await personalRules(db, "message-1")).toEqual({ matched: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { html: '<p data-topic="project update">The newsletter is ready.</p>', matched: false },
    { html: "<p>Client <strong>project update</strong></p>", matched: true },
  ])("applies a Custom category text rule only when the phrase is visible ($matched)", async ({ html, matched }) => {
    const message = makeMessageRow({ subject: "Newsletter", text_body: null, html_body: html });
    const { db, rpc } = makeTriageRuleDb({ message, rules: [{
      id: "refined-category", user_id: "user-1", target_kind: "category",
      target_label_id: "label-hollin", action: "assign_category", source: "user_explicit",
      enabled: true, match_count: 0, match_type: "text_contains", match_value: "project update",
    }] });

    const result = await personalRules(db, message.id);

    expect(result.matched).toBe(matched);
    if (result.matched) expect(result.placement.addLabelIds).toEqual(["label-hollin"]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("preserves a user's dismissed Hollin assignment", async () => {
    const message = makeMessageRow({ normalized_from_email: "wenlinalt@gmail.com" });
    const { db } = makeTriageRuleDb({ message, ruleSets: [additiveSenderSet], labels: [hollinRuleScopeLabel], messageLabels: [{ ...appliedLabel(message.id, hollinRuleScopeLabel), assignment_state: "dismissed" }] });
    const result = await personalRules(db, message.id);
    expect(result.matched && result.placement.addLabelIds).toBeFalsy();
  });

  it("previews and explicitly queues outside-category sender matches without applying during preview", async () => {
    const received_at = new Date().toISOString();
    const messages = [makeMessageRow({ id: "sender-important", normalized_from_email: "wenlinalt@gmail.com", triage_queue: "review", received_at }), makeMessageRow({ id: "sender-suggestion", normalized_from_email: "wenlinalt@gmail.com", triage_queue: "to_do", received_at }), makeMessageRow({ id: "other-sender", normalized_from_email: "other@gmail.com", received_at })];
    const { db, triageJobs, messageUpdates } = makeTriageRuleDb({ messages, ruleSets: [additiveSenderSet] });
    const preview = await previewEmailTriageRuleSetRecentMatches("user-1", { ruleSetId: additiveSenderSet.id }, db as never);
    expect(preview.messageIds).toEqual(["sender-important", "sender-suggestion"]);
    expect(messageUpdates).toEqual([]);
    expect(triageJobs).toEqual([]);
    const result = await enqueueEmailTriageRuleSetRecentJobs("user-1", additiveSenderSet.id, db as never);
    expect(result.enqueued).toBe(2);
    expect(triageJobs.map((job) => job.message_id)).toEqual(preview.messageIds);
  });

  const hollinRuleScopeLabel = {
    id: "label-hollin",
    user_id: "user-1",
    slug: "hollin",
    name: "Hollin",
    kind: "custom",
    description: "Hollin mail",
    routing_instructions: "Hollin mail",
    counterexamples: "",
    application_mode: "auto",
    default_priority: null,
    status: "active",
    created_by: "user",
    is_pinned: true,
    is_hidden: false
  };

  const otherCustomLabel = {
    ...hollinRuleScopeLabel,
    id: "label-research",
    slug: "research",
    name: "Research"
  };

  function appliedLabel(messageId: string, label: Record<string, unknown>) {
    return {
      user_id: "user-1",
      message_id: messageId,
      source: "user",
      confidence: 1,
      reason: "User applied.",
      assignment_state: "applied",
      decided_at: "2026-07-20T00:00:00.000Z",
      email_labels: label
    };
  }

  const urbanAnalysisRuleSet = {
    id: "set-hollin-important",
    user_id: "user-1",
    target_kind: "workflow",
    target_workflow_view: "important",
    target_label_id: null,
    target_priority: null,
    target_protection: null,
    scope_label_id: "label-hollin",
    source: "user_explicit",
    enabled: true,
    original_intent: "都市分析入門 mail is Important",
    match_count: 0,
    legacy_rule_id: null,
    updated_at: "2026-07-20T12:00:00.000Z",
    email_triage_rule_conditions: [
      { group_index: 0, condition_index: 0, match_type: "text_contains", match_value: "都市分析入門" }
    ]
  };

  it("lets a scoped grouped rule override system FYI while preserving additive custom labels", async () => {
    const message = makeMessageRow({
      subject: "都市分析入門 syllabus",
      text_body: "Class materials are ready.",
      triage_queue: "fyi",
      triage_disposition: "inbox"
    });
    const { db, rpc } = makeTriageRuleDb({
      message,
      labels: [hollinRuleScopeLabel, otherCustomLabel],
      messageLabels: [appliedLabel(message.id, hollinRuleScopeLabel), appliedLabel(message.id, otherCustomLabel)],
      rules: [{
        id: "system-fyi",
        user_id: "user-1",
        match_type: "subject_contains",
        match_value: "都市分析入門",
        action: "always_fyi",
        source: "system",
        enabled: true,
        match_count: 0
      }],
      ruleSets: [urbanAnalysisRuleSet]
    });

    const result = await personalRules(db, message.id);

    expect(result.matched && result.rule.id).toBe("set-hollin-important");
    expect(result.matched && result.placement).toMatchObject({ queue: "review", disposition: "inbox" });
    expect(result.matched && result.placement).not.toHaveProperty("removeLabelIds");
    expect(result.matched && result.placement).not.toHaveProperty("clearLabelIds");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not apply the same scoped grouped rule to non-Hollin mail", async () => {
    const message = makeMessageRow({
      subject: "都市分析入門 public lecture",
      text_body: "The same phrase appears outside Hollin.",
      triage_queue: "review",
      triage_disposition: "inbox"
    });
    const { db, rpc } = makeTriageRuleDb({
      message,
      labels: [hollinRuleScopeLabel, otherCustomLabel],
      messageLabels: [appliedLabel(message.id, otherCustomLabel)],
      rules: [{
        id: "system-fyi",
        user_id: "user-1",
        match_type: "subject_contains",
        match_value: "都市分析入門",
        action: "always_fyi",
        source: "system",
        enabled: true,
        match_count: 0
      }],
      ruleSets: [urbanAnalysisRuleSet]
    });

    const result = await personalRules(db, message.id);

    expect(result.matched && result.rule.id).toBe("system-fyi");
    expect(result.matched && result.placement).toMatchObject({ queue: "fyi", disposition: "inbox", classifierSource: "system_rule" });
  });

  it("finds every 30-day Hollin match, including one beyond the mailbox-wide newest 100", async () => {
    const receivedAt = new Date().toISOString();
    const unrelated = Array.from({ length: 100 }, (_, index) => makeMessageRow({
      id: `unrelated-${index}`,
      subject: "General bulletin",
      text_body: "No course code here.",
      received_at: receivedAt
    }));
    const hollinMatch = makeMessageRow({
      id: "hollin-course",
      subject: "course-code syllabus",
      text_body: "Hollin class material.",
      received_at: receivedAt
    });
    const nonHollinMatch = makeMessageRow({
      id: "non-hollin-course",
      subject: "course-code public lecture",
      text_body: "Not a Hollin message.",
      received_at: receivedAt
    });
    const { db } = makeTriageRuleDb({
      messages: [...unrelated, hollinMatch, nonHollinMatch],
      labels: [hollinRuleScopeLabel],
      messageLabels: [appliedLabel(hollinMatch.id, hollinRuleScopeLabel)]
    });

    const preview = await previewEmailTriageRuleSetRecentMatches("user-1", {
      scopeLabelId: hollinRuleScopeLabel.id,
      groups: [{ conditions: [{ matchType: "text_contains", matchValue: "course-code" }] }]
    }, db as never);

    expect(preview).toMatchObject({
      scanned: 102,
      matched: 1,
      messageIds: ["hollin-course"],
      boundedTo: { days: 30 }
    });
  });

  it("completes an unscoped preview immediately without background items", async () => {
    const matching = makeMessageRow({ id: "matching", subject: "Course update", received_at: new Date().toISOString() });
    const other = makeMessageRow({ id: "other", subject: "General bulletin", received_at: new Date().toISOString() });
    const { db, previewRuns, previewItems } = makeTriageRuleDb({ messages: [matching, other] });
    const started = await startEmailTriageRuleSetRecentPreview("user-1", {
      groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "course" }] }]
    }, db as never);
    expect(started).toMatchObject({ status: "succeeded", total: 1, completed: 1, matched: 1, failed: 0 });
    expect(started.examples).toEqual([{ id: matching.id, sender: matching.sender, subject: matching.subject, receivedAt: matching.received_at }]);
    expect(previewRuns).toHaveLength(1);
    expect(previewItems).toHaveLength(0);
    await expect(getEmailTriageRuleSetRecentPreview("user-1", started.id, db as never)).resolves.toMatchObject({ status: "succeeded", matched: 1 });
  });
  it("keeps scoped previews durable and read-only", async () => {
    const message = makeMessageRow({ id: "scope-match", subject: "course", received_at: new Date().toISOString() });
    const { db, previewItems, messageUpdates } = makeTriageRuleDb({ messages: [message], labels: [hollinRuleScopeLabel], messageLabels: [appliedLabel(message.id, hollinRuleScopeLabel)] });
    const started = await startEmailTriageRuleSetRecentPreview("user-1", { scopeLabelId: hollinRuleScopeLabel.id, groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "course" }] }] }, db as never);
    expect(started).toMatchObject({ status: "pending", total: 1, completed: 0 });
    expect(previewItems).toHaveLength(1);
    await processEmailTriageRulePreviewItems(5, db as never);
    expect(await getEmailTriageRuleSetRecentPreview("user-1", started.id, db as never)).toMatchObject({
      status: "succeeded", matched: 1, examples: [{ id: message.id, subject: "course" }]
    });
    expect(messageUpdates).toEqual([]);
  });

  it("checks every page and respects owner, date and disposition exclusions without a worker", async () => {
    const received_at = new Date().toISOString();
    const messages = Array.from({ length: 1002 }, (_, index) => makeMessageRow({ id: `sender-${index}`, normalized_from_email: "teacher@hollin.jp", received_at }));
    messages.push(makeMessageRow({ user_id: "another-user", normalized_from_email: "teacher@hollin.jp", received_at }), makeMessageRow({ normalized_from_email: "teacher@hollin.jp", received_at, triage_disposition: "trash" }), makeMessageRow({ normalized_from_email: "teacher@hollin.jp", received_at, triage_disposition: "system_hidden" }), makeMessageRow({ normalized_from_email: "teacher@hollin.jp", received_at: "2020-01-01" }));
    const { db, previewItems, messageUpdates, selectCalls } = makeTriageRuleDb({ messages, projectSelect: true });
    const started = await startEmailTriageRuleSetRecentPreview("user-1", { groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "TEACHER@HOLLIN.JP" }] }] }, db as never);
    expect(started).toMatchObject({ status: "succeeded", total: 1002, completed: 1002, matched: 1002 });
    expect(previewItems).toEqual([]); expect(messageUpdates).toEqual([]);
    expect(selectCalls.filter(call => call.table === "email_messages").map(call => call.columns)).toEqual(["id,sender,normalized_from_email", "id,sender,normalized_from_email", "id,sender,subject,received_at"]);
    expect(started.examples).toHaveLength(30);
  });

  it("completes zero-match checks immediately", async () => {
    const { db, previewItems } = makeTriageRuleDb();
    const run = await startEmailTriageRuleSetRecentPreview("user-1", { groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "missing@hollin.jp" }] }] }, db as never);
    expect(run).toMatchObject({ status: "succeeded", total: 0, completed: 0, matched: 0 });
    expect(previewItems).toEqual([]);
  });

  it.each([
    { matchType: "exact_sender", matchValue: "teacher@hollin.jp" },
    { matchType: "authenticated_sender", matchValue: "teacher@hollin.jp" },
    { matchType: "authenticated_domain", matchValue: "hollin.jp" },
    { matchType: "list_id", matchValue: "course.hollin.jp" },
    { matchType: "subject_contains", matchValue: "EXAM" },
    { matchType: "text_contains", matchValue: "course code" }
  ] as const)("keeps $matchType counts identical to the existing matcher", async condition => {
    const message = makeMessageRow({ normalized_from_email: "teacher@hollin.jp", dkim_domain: "hollin.jp", spf_result: "pass", list_id: "course.hollin.jp", subject: "Exam notice", text_body: "Course code", received_at: new Date().toISOString() });
    const { db, previewItems } = makeTriageRuleDb({ projectSelect: true, messages: [message, makeMessageRow({ id: "other", received_at: new Date().toISOString() }), { ...message, id: "unverified", dkim_domain: null, spf_result: null, dmarc_result: null }] });
    const groups = [{ conditions: [condition] }];
    const expected = await previewEmailTriageRuleSetRecentMatches("user-1", { groups }, db as never);
    const run = await startEmailTriageRuleSetRecentPreview("user-1", { groups }, db as never);
    expect(run).toMatchObject({ status: "succeeded", matched: expected.matched });
    expect(run.matched).toBeGreaterThan(0); expect(previewItems).toEqual([]);
  });

  it("leaves semantic recent-mail nonmatches untouched and preserves manual locks", async () => {
    const row = { ...urbanAnalysisRuleSet, scope_label_id: null, email_triage_rule_conditions: [{ group_index: 0, condition_index: 0, match_type: "semantic_matches", match_value: "Research invitations" }] };
    const evaluate = vi.spyOn(smartMatching, "evaluateSmartEmailMatching").mockResolvedValue({ status: "evaluated", matches: [], rejectedDecisions: [], openClawCalled: true, runtimeRequestId: undefined, cached: false });
    try {
      const { db, messageUpdates } = makeTriageRuleDb({ message: makeMessageRow({ triage_user_locked_fields: [] }), ruleSets: [row] });
      expect(await shouldRunEmailTriageRuleJob("user-1", "message-1", row.id, db as never)).toBe(false);
      expect(evaluate).toHaveBeenCalledOnce();
      expect(messageUpdates).toEqual([]);
      const locked = makeTriageRuleDb({ message: makeMessageRow({ triage_user_locked_fields: ["queue"] }), ruleSets: [row] });
      expect(await shouldRunEmailTriageRuleJob("user-1", "message-1", row.id, locked.db as never)).toBe(false);
      expect(evaluate).toHaveBeenCalledOnce();
    } finally { evaluate.mockRestore(); }
  });

  it("queues semantic recent-mail candidates without synchronous inference", async () => {
    const row = { ...urbanAnalysisRuleSet, scope_label_id: null, target_kind: "workflow", target_workflow_view: "fyi", email_triage_rule_conditions: [{ group_index: 0, condition_index: 0, match_type: "semantic_matches", match_value: "Research invitations, excluding invoices" }] };
    const { db, triageJobs, messageUpdates } = makeTriageRuleDb({ messages: [makeMessageRow({ id: "candidate", received_at: new Date().toISOString() })], ruleSets: [row] });
    const result = await enqueueEmailTriageRuleSetRecentJobs("user-1", row.id, db as never);
    expect(result.enqueued).toBe(1);
    expect(triageJobs).toHaveLength(1);
    expect(messageUpdates).toEqual([]);
  });

  it("ranks all matched branches when a literal match competes with a more specific meaning match", async () => {
    const address = "teacher@example.com";
    const message = makeMessageRow({ normalized_from_email: address, dkim_domain: "example.com", subject: "Seminar" });
    const important = { ...urbanAnalysisRuleSet, scope_label_id: null, email_triage_rule_conditions: [
      { group_index: 0, condition_index: 0, match_type: "authenticated_sender", match_value: address },
      { group_index: 0, condition_index: 1, match_type: "semantic_matches", match_value: "Research invitations" },
      { group_index: 1, condition_index: 0, match_type: "subject_contains", match_value: "Seminar" }
    ] };
    const { db } = makeTriageRuleDb({ message, ruleSets: [important], rules: [{
      id: "sender-fyi", user_id: "user-1", match_type: "exact_sender", match_value: address,
      action: "always_fyi", source: "user_explicit", enabled: true, match_count: 0
    }] });
    const evaluate = vi.spyOn(smartMatching, "evaluateSmartEmailMatching").mockImplementation(async ({ policies }) => ({
      status: "evaluated", rejectedDecisions: [], openClawCalled: true, runtimeRequestId: undefined, cached: false,
      matches: policies.map(({ id, policy }) => ({ policyId: id, target: policy.target, clauseIndex: 0, source: "smart" as const, confidence: 1, reason: "Invitation" }))
    }));
    try {
      const result = await personalRules(db, message.id);
      expect(result.matched && result.rule.id).toBe(important.id);
      evaluate.mockResolvedValue({ status: "evaluated", matches: [], rejectedDecisions: [], openClawCalled: true, runtimeRequestId: undefined, cached: false });
      const other = await personalRules(db, message.id);
      expect(other.matched && other.rule.id).toBe("sender-fyi");
    } finally { evaluate.mockRestore(); }
  });

  it("uses the category target in meaning previews, recent jobs and live triage without changing status", async () => {
    const message = makeMessageRow({ normalized_from_email: "professor@example.com", received_at: new Date().toISOString(), triage_user_locked_fields: [] });
    const meaning = "Mail related to Hollin University, including professors using personal addresses";
    const row = { ...additiveSenderSet, email_triage_rule_conditions: [{ group_index: 0, condition_index: 0, match_type: "semantic_matches", match_value: meaning }] };
    const { db, messageUpdates } = makeTriageRuleDb({ message, ruleSets: [row], labels: [hollinRuleScopeLabel] });
    const evaluate = vi.spyOn(smartMatching, "evaluateSmartEmailMatching").mockImplementation(async ({ policies }) => ({
      status: "evaluated" as const, rejectedDecisions: [], openClawCalled: true, runtimeRequestId: undefined, cached: false,
      matches: policies.map(({ id, policy }) => ({ policyId: id, target: policy.target, clauseIndex: 0, source: "ai_first" as const, confidence: 1, reason: "Affiliation" }))
    }));
    try {
      const started = await startEmailTriageRuleSetRecentPreview("user-1", {
        groups: [{ conditions: [{ matchType: "semantic_matches", matchValue: meaning }] }],
        target: { kind: "category", labelId: row.target_label_id }
      }, db as never);
      await processEmailTriageRulePreviewItems(5, db as never);
      expect(await getEmailTriageRuleSetRecentPreview("user-1", started.id, db as never)).toMatchObject({ status: "succeeded", matched: 1 });
      expect(messageUpdates).toEqual([]);
      expect(await shouldRunEmailTriageRuleJob("user-1", message.id, row.id, db as never)).toBe(true);
      const result = await personalRules(db, message.id);
      expect(result).toMatchObject({ matched: true, claimedFields: [], placement: { addLabelIds: [row.target_label_id] } });
      const locked = (fields: string[]) => makeTriageRuleDb({
        message: makeMessageRow({ triage_user_locked_fields: fields }), ruleSets: [row], labels: [hollinRuleScopeLabel]
      }).db;
      expect(await shouldRunEmailTriageRuleJob("user-1", message.id, row.id, locked(["priority", "queue"]) as never)).toBe(true);
      expect(await shouldRunEmailTriageRuleJob("user-1", message.id, row.id, locked(["labels"]) as never)).toBe(false);
      expect(evaluate).toHaveBeenCalledTimes(4);
      for (const [input] of evaluate.mock.calls) {
        expect(input.policies[0].policy.target).toEqual({ kind: "category", id: row.target_label_id });
      }
    } finally { evaluate.mockRestore(); }
  });

  it("queues meaning-only previews instead of reporting all messages as matched", async () => {
    const messages = [makeMessageRow({ id: "offer", received_at: new Date().toISOString() }), makeMessageRow({ id: "confirmation", received_at: new Date().toISOString() })];
    const { db, previewItems } = makeTriageRuleDb({ messages, projectSelect: true });
    const run = await startEmailTriageRuleSetRecentPreview("user-1", { groups: [{ conditions: [{ matchType: "semantic_matches", matchValue: "Promotional offers only" }] }] }, db as never);
    expect(run).toMatchObject({ status: "pending", total: 2, completed: 0, matched: 0 });
    expect(previewItems).toHaveLength(2);
  });

  it("preserves AND within groups and OR between groups", async () => {
    const received_at = new Date().toISOString();
    const { db } = makeTriageRuleDb({ projectSelect: true, messages: [
      makeMessageRow({ id: "sender-only", normalized_from_email: "teacher@hollin.jp", subject: "hello", received_at }),
      makeMessageRow({ id: "both", normalized_from_email: "teacher@hollin.jp", subject: "exam", received_at }),
      makeMessageRow({ id: "alternative", list_id: "course.hollin.jp", received_at })
    ] });
    const run = await startEmailTriageRuleSetRecentPreview("user-1", { groups: [
      { conditions: [{ matchType: "exact_sender", matchValue: "teacher@hollin.jp" }, { matchType: "subject_contains", matchValue: "exam" }] },
      { conditions: [{ matchType: "list_id", matchValue: "course.hollin.jp" }] }
    ] }, db as never);
    expect(run).toMatchObject({ status: "succeeded", matched: 2, completed: 2 });
  });

  it("queues all scoped 30-day matches and reports exact progress beyond 100 jobs", async () => {
    const receivedAt = new Date().toISOString();
    const messages = Array.from({ length: 101 }, (_, index) => makeMessageRow({
      id: `hollin-match-${index}`,
      subject: "course-code update",
      received_at: receivedAt
    }));
    const courseRuleSet = {
      ...urbanAnalysisRuleSet,
      email_triage_rule_conditions: [{ group_index: 0, condition_index: 0, match_type: "text_contains", match_value: "course-code" }]
    };
    const { db, triageJobs } = makeTriageRuleDb({
      messages,
      ruleSets: [courseRuleSet],
      labels: [hollinRuleScopeLabel],
      messageLabels: messages.map((message) => appliedLabel(message.id, hollinRuleScopeLabel))
    });

    const result = await enqueueEmailTriageRuleSetRecentJobs("user-1", urbanAnalysisRuleSet.id, db as never);
    const progress = await getEmailTriageRuleSetRecentJobProgress("user-1", urbanAnalysisRuleSet.id, db as never);
    const duplicate = await enqueueEmailTriageRuleSetRecentJobs("user-1", urbanAnalysisRuleSet.id, db as never);

    expect(result).toMatchObject({ matched: 101, enqueued: 101, boundedTo: { days: 30 } });
    expect(triageJobs).toHaveLength(101);
    expect(progress).toMatchObject({ total: 101, pending: 101, running: 0, succeeded: 0 });
    expect(duplicate).toMatchObject({ matched: 101, enqueued: 0 });
  });


  it("suppresses a migrated legacy copy when its linked rule set already matched", async () => {
    const message = makeMessageRow({ subject: "Course: 都市分析入門", text_body: "Read this." });
    const legacyRule = {
      id: "legacy-course-rule",
      user_id: "user-1",
      match_type: "subject_contains",
      match_value: "都市分析入門",
      action: "mark_important",
      source: "user_explicit",
      enabled: true,
      match_count: 0
    };
    const linkedSet = {
      ...urbanAnalysisRuleSet,
      id: "set-course-rule",
      scope_label_id: null,
      legacy_rule_id: "legacy-course-rule"
    };
    const { db } = makeTriageRuleDb({ message, rules: [legacyRule], ruleSets: [linkedSet] });

    const result = await personalRules(db, message.id);

    expect(result.matched && result.rule.id).toBe("set-course-rule");
    expect(result.matched && result.rules.map((rule) => rule.id)).toEqual(["set-course-rule"]);
    // Only the rule set's counter advances; the persisted provenance names the linked legacy rule.
    expect(result.matched && result.placement).toMatchObject({
      ruleIds: [], ruleSetIds: ["set-course-rule"], matchedRuleId: "legacy-course-rule",
    });
  });


  it("uses condition specificity for competing queue rules", async () => {
    const { db, rpc } = makeTriageRuleDb({
      rules: [
        {
          id: "subject-fyi",
          user_id: "user-1",
          match_type: "subject_contains",
          match_value: "hello",
          action: "always_fyi",
          source: "user_explicit",
          enabled: true,
          match_count: 0,
          updated_at: "2026-07-10T12:00:00.000Z"
        },
        {
          id: "domain-waiting",
          user_id: "user-1",
          match_type: "authenticated_domain",
          match_value: "example.com",
          action: "mark_waiting",
          source: "user_explicit",
          enabled: true,
          match_count: 0,
          updated_at: "2026-07-09T12:00:00.000Z"
        }
      ]
    });

    const result = await personalRules(db, "message-1");

    expect(result.matched && result.placement).toMatchObject({ queue: "waiting" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lets never-spam protection defeat a matching spam rule", async () => {
    const { db, rpc } = makeTriageRuleDb({
      message: makeMessageRow({
        normalized_from_email: "sender@example.com",
        dkim_domain: "example.com",
        spf_result: "pass",
        list_id: "creator.weekly.example",
        triage_disposition: "spam"
      }),
      rules: [
        {
          id: "spam-rule",
          user_id: "user-1",
          match_type: "list_id",
          match_value: "creator.weekly.example",
          action: "always_spam",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        },
        {
          id: "protect-rule",
          user_id: "user-1",
          match_type: "exact_sender",
          match_value: "sender@example.com",
          action: "never_spam",
          source: "user_explicit",
          enabled: true,
          match_count: 0
        }
      ]
    });

    const result = await personalRules(db, "message-1");

    expect(result.matched && result.neverSpam).toBe(true);
    expect(result.matched && result.placement).toMatchObject({ disposition: "inbox", neverSpam: true });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["mark_suggestions", { disposition: "inbox", queue: "to_do" }],
    ["mark_important", { disposition: "inbox", queue: "review" }],
    ["mark_waiting", { disposition: "inbox", queue: "waiting" }],
    ["always_fyi", { disposition: "inbox", queue: "fyi" }],
    ["auto_archive", { disposition: "archived" }],
    ["always_spam", { disposition: "spam" }],
    ["always_trash", { disposition: "trash" }]
  ] as const)("maps %s to its Inbox destination", async (action, expectedPatch) => {
    const { db, rpc } = makeTriageRuleDb({
      rules: [{
        id: `rule-${action}`,
        user_id: "user-1",
        match_type: "list_id",
        match_value: "creator.weekly.example",
        action,
        source: "user_explicit",
        enabled: true,
        match_count: 0
      }]
    });

    const result = await personalRules(db, "message-1");

    expect(result.matched && result.placement).toMatchObject(expectedPatch);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes bounded owner work context for an invitation and saves For Review", async () => {
    const workspace = await getWorkspaceForUser("user-1");
    vi.mocked(getWorkspaceForUser).mockResolvedValueOnce({
      ...workspace,
      plans: [
        { title: "Urban studies field research", status: "active" },
        { title: "Unrelated archived project", status: "archived" },
      ] as typeof workspace.plans,
    });
    const reason = "This November 17 seminar relates to your urban studies research.";
    runtimeRunMock.mockResolvedValueOnce({
      reply: "", citations: [], proposedMutations: [],
      emailTriage: {
        queue: "review", disposition: "inbox", priority: "medium", action: "none",
        relevance: "useful_work_context", flags: [], topicSlugs: [], customLabelSlugs: [],
        reason, summary: "Joint research seminar", suggestedAction: "Decide whether to attend.",
        workInvitation: { contextIndex: 0, contextQuote: "Urban studies", date: "2026-11-17", quote: "11/17 12:30" },
      },
    });
    const message = makeMessageRow({
      sender: "office@list.example.edu",
      normalized_from_email: "office@list.example.edu",
      list_id: "seminars.example.edu",
      subject: "11/17 12:30 Joint research seminar / 合同セミナーのご案内",
      text_body: "Faculty and graduate students are welcome. No registration required.",
      received_at: "2026-11-12T09:00:00.000Z",
      triage_queue: "fyi",
    });
    const { db, rpc, messageUpdates } = makeTriageRuleDb({ message });
    await reclassifyEmailMessage("user-1", message.id, "job", db as never);

    expect(runtimeRunMock).toHaveBeenCalledWith(
      expect.objectContaining({ emailTriageWorkContext: ["Urban studies field research"] }),
      expect.objectContaining({ userId: "user-1", disableTools: true }),
    );
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({ queue: "review", reason }),
    }));
    expect(JSON.stringify(settledDecisions(rpc))).not.toContain("Urban studies field research");
  });

  it("applies an active organization rule before built-in or runtime triage", async () => {
    organizationRuleApplyMock.mockResolvedValueOnce({
      matched: true, ruleIds: ["org-rule-1"], scope: "default", queue: "review", priority: null,
      intent: "Platform failures are important.", source: "manual", version: 1, priorityOnly: false
    });
    const { db, rpc } = makeTriageRuleDb();

    await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

    expect(organizationRuleApplyMock).toHaveBeenCalledWith(expect.objectContaining({ id: "message-1" }), db);
    expect(runtimeRunMock).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({ p_actor: "organization_rule" }));
    expect(settledDecisions(rpc)).toEqual([{
      organizationRule: expect.objectContaining({ ruleIds: ["org-rule-1"], queue: "review", scope: "default" })
    }]);
  });

  it("continues worker classification after a priority-only organization match", async () => {
    const message = makeMessageRow({
      sender: "client@example.com", subject: "Can you review this proposal?",
      text_body: "Could you review this proposal and reply today?",
      triage_queue: "review", triage_priority: "low", triage_disposition: "inbox"
    });
    organizationRuleApplyMock.mockResolvedValueOnce({
      matched: true, priorityOnly: true, ruleIds: ["org-rule-1"], scope: "default", queue: null, priority: "high",
      intent: "Proposals matter.", source: "manual", version: 1
    });
    runtimeRunMock.mockResolvedValueOnce({ emailTriage: {
      queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [],
      reason: "The sender requested a reply.", summary: "Review the proposal.",
      relevance: "actionable_work", action: "reply", customLabelSlugs: [], topicSlugs: []
    } });
    const { db, rpc } = makeTriageRuleDb({ message });

    await reclassifyEmailMessage("user-1", message.id, "job", db as never);

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
    // One write: the classification and the Organization priority settle together; the
    // database lets the Organization priority win over the classifier's.
    const decisions = settledDecisions(rpc);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      queue: "needs_reply", priority: "medium", respectPersonalClaims: true,
      organizationRule: { ruleIds: ["org-rule-1"], queue: null, priority: "high" },
      copy: { classifierSource: "agent", llmCalled: true }
    });
  });

  it("keeps per-user explicit rules ahead of organization policy", async () => {
    const { db, rpc } = makeTriageRuleDb({
      message: makeMessageRow({
        sender: "Vercel <notifications@vercel.com>",
        normalized_from_email: "notifications@vercel.com",
        subject: "Failed production deployment",
        text_body: "The production deployment failed for your project.",
        triage_queue: "fyi",
        triage_priority: "low",
        triage_disposition: "inbox"
      }),
      rules: [{
        id: "rule-user-fyi",
        user_id: "user-1",
        match_type: "exact_sender",
        match_value: "notifications@vercel.com",
        action: "always_fyi",
        source: "user_explicit",
        enabled: true,
        match_count: 0
      }],
      globalPatterns: [{
        id: "pattern-1",
        status: "approved",
        match_type: "subject_contains",
        pattern: "failed production deployment",
        target_queue: "review",
        target_priority: "medium",
        target_disposition: "inbox",
        target_flags: [],
        label_slugs: [],
        reason: "Admin-approved platform failure pattern.",
        source: "operator_seed",
        evidence_count: 3,
        false_positive_count: 0,
        redacted_examples: [],
        match_count: 0
      }]
    });

    await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

    expect(runtimeRunMock).not.toHaveBeenCalled();
    expect(organizationRuleApplyMock).not.toHaveBeenCalled();
    expect(settledDecisions(rpc)).toEqual([{
      personalRule: expect.objectContaining({ queue: "fyi", classifierSource: "user_rule", matchedRuleId: "rule-user-fyi" })
    }]);
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({ p_actor: "personal_rule" }));
  });

  it("disables only matching always-spam rules for a Not spam correction", async () => {
    const { db, rules } = makeTriageRuleDb({
      rules: [
        {
          id: "rule-exact-spam",
          user_id: "user-1",
          match_type: "exact_sender",
          match_value: "sender@example.com",
          action: "always_spam",
          enabled: true
        },
        {
          id: "rule-list-spam",
          user_id: "user-1",
          match_type: "list_id",
          match_value: "creator.weekly.example",
          action: "always_spam",
          enabled: true
        },
        {
          id: "rule-list-fyi",
          user_id: "user-1",
          match_type: "list_id",
          match_value: "creator.weekly.example",
          action: "always_fyi",
          enabled: true
        }
      ]
    });

    await disableSpamRulesForMessage("user-1", "message-1", db as never);

    expect(rules.find((rule) => rule.id === "rule-exact-spam")?.enabled).toBe(false);
    expect(rules.find((rule) => rule.id === "rule-list-spam")?.enabled).toBe(false);
    expect(rules.find((rule) => rule.id === "rule-list-fyi")?.enabled).toBe(true);
  });

  it("protects only authenticated senders from model-only spam after Not spam", async () => {
    const authenticated = makeTriageRuleDb();

    await recordEmailSenderSignal("user-1", "message-1", "not_spam", authenticated.db as never);

    const authenticatedProfile = authenticated.senderProfiles.find((profile) => profile.identity_value === "sender@example.com");
    expect(authenticatedProfile?.not_spam_marks).toBe(1);
    expect(new Date(authenticatedProfile?.protected_from_model_spam_until as string).getTime()).toBeGreaterThan(Date.now());

    const unauthenticated = makeTriageRuleDb({
      message: makeMessageRow({
        normalized_from_email: "spoofed@example.com",
        dkim_domain: "none",
        spf_result: "fail",
        dmarc_result: "fail"
      })
    });

    await recordEmailSenderSignal("user-1", "message-1", "not_spam", unauthenticated.db as never);

    const unauthenticatedProfile = unauthenticated.senderProfiles.find((profile) => profile.identity_value === "spoofed@example.com");
    expect(unauthenticatedProfile?.not_spam_marks).toBe(1);
    expect(unauthenticatedProfile?.protected_from_model_spam_until).toBeNull();
  });

  it("claims triage jobs through the RPC with an optional message target", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });

    const results = await processEmailTriageJobs(99, { rpc } as never, { messageId: "message-1" });

    expect(results).toEqual([]);
    expect(rpc).toHaveBeenCalledWith("om_claim_email_triage_jobs", {
      p_limit: 20,
      p_message_id: "message-1",
      p_lease_seconds: 900
    });
  });

  it("deduplicates label patch arrays before applying triage through the RPC", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: makeMessageRow(), error: null });
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            in: () => Promise.resolve({ data: [], error: null })
          })
        }),
        upsert: () => Promise.resolve({ error: null })
      }),
      rpc
    };

    await writeEmailTriage("user-1", "message-1", {
      addLabelIds: ["label-1", "label-1", "label-2"],
      removeLabelIds: ["label-3", "label-3"],
      suggestLabelIds: ["label-4", "label-4"]
    }, "agent", db as never);

    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({
        addLabelIds: ["label-1", "label-2"],
        removeLabelIds: ["label-3"],
        suggestLabelIds: ["label-4"]
      })
    }));
  });

  it("reads the oldest pending timestamp and exact warning counts from only the jobs table", async () => {
    const oldestPendingAt = "2026-11-13T14:00:00.000Z";
    const limit = vi.fn().mockResolvedValue({ data: [{ updated_at: oldestPendingAt }], count: 7, error: null });
    const order = vi.fn().mockReturnValue({ limit });
    // The health read now also counts dead letters from the last seven days: the all-time
    // total never shrinks, so only the recent count can signal a current failure.
    const gte = vi.fn().mockResolvedValue({ count: 1, error: null });
    const eq = vi.fn((_column: string, status: string) => status === "pending"
      ? { order }
      : status === "failed"
        ? Promise.resolve({ count: 2, error: null })
        : Object.assign(Promise.resolve({ count: 3, error: null }), { gte }));
    const select = vi.fn().mockReturnValue({ eq });
    const from = vi.fn().mockReturnValue({ select });

    await expect(getEmailTriageWorkerHealth({ from } as never, () => Date.parse("2026-11-20T00:00:00.000Z"))).resolves.toEqual({
      pending: 7, failed: 2, deadLettered: 3, recentDeadLettered: 1, oldestPendingAt
    });
    expect(from.mock.calls).toEqual(Array(4).fill(["email_triage_jobs"]));
    expect(select.mock.calls).toEqual([
      ["updated_at", { count: "exact" }],
      ["id", { count: "exact", head: true }],
      ["id", { count: "exact", head: true }],
      ["id", { count: "exact", head: true }],
    ]);
    expect(eq.mock.calls).toEqual([["status", "pending"], ["status", "failed"], ["status", "dead_lettered"], ["status", "dead_lettered"]]);
    expect(gte).toHaveBeenCalledExactlyOnceWith("dead_lettered_at", "2026-11-13T00:00:00.000Z");
    expect(order).toHaveBeenCalledWith("updated_at", { ascending: true });
    expect(limit).toHaveBeenCalledWith(1);
  });

  it("fails the warning check on a database error instead of reporting an empty queue", async () => {
    const query = { select: () => query, eq: () => query, gte: () => query, order: () => query, limit: () => query,
      then: (resolve: (result: unknown) => void) => resolve({ data: null, count: null, error: { message: "Unavailable" } }) };
    await expect(getEmailTriageWorkerHealth({ from: () => query } as never)).rejects.toThrow("Unavailable");
  });

  it("aggregates lightweight operator metrics for triage rollout visibility", async () => {
    const db = {
      from: (table: string) => makeReadChain({
        email_triage_jobs: [
          { id: "job-1", message_id: "message-1", status: "pending", attempts: 0, reason: "inbound", last_error: null },
          { id: "job-2", message_id: "message-2", status: "failed", attempts: 2, reason: "job", last_error: "Runtime unavailable" },
          { id: "job-3", message_id: "message-3", status: "dead_lettered", attempts: 3, reason: "job", last_error: "Runtime unavailable" }
        ],
        email_triage_events: [
          { actor: "user", event_type: "corrected" },
          { actor: "agent", event_type: "reclassified" }
        ],
        email_labels: [
          { status: "active", is_hidden: false, is_pinned: true },
          { status: "proposed", is_hidden: true, is_pinned: false }
        ],
        email_message_labels: [{ label_id: "label-1" }, { label_id: "label-2" }],
        email_messages: [
          { triage_queue: "needs_reply", triage_disposition: "inbox" },
          { triage_queue: "to_do", triage_disposition: "archived" }
        ]
      }[table] ?? [])
    };

    const metrics = await getEmailTriageOperatorMetrics({ since: "2026-06-19T00:00:00.000Z" }, db as never);

    expect(metrics.jobs).toMatchObject({ total: 3, pending: 1, failed: 1, deadLettered: 1 });
    expect(metrics.jobs.oldestPendingAt).toBeUndefined();
    expect(metrics.jobs.recentFailures[0]).toMatchObject({ id: "job-2", error: "Runtime unavailable" });
    expect(metrics.corrections).toMatchObject({ totalEvents: 2, userCorrections: 1, agentReclassifications: 1 });
    expect(metrics.labels).toMatchObject({ total: 2, active: 1, proposed: 1, hidden: 1, pinned: 1, assignments: 2 });
    expect(metrics.queues).toMatchObject({ needs_reply: 1, to_do: 1 });
    expect(metrics.dispositions).toMatchObject({ inbox: 1, archived: 1 });
  });

  it("preserves user-hidden and pinned state for system topic labels", async () => {
    const existing = {
      id: "label-opportunity",
      user_id: "user-1",
      slug: "opportunity",
      name: "Opportunity",
      kind: "system_topic",
      description: "old",
      routing_instructions: "old",
      counterexamples: "",
      application_mode: "auto",
      default_priority: null,
      status: "active",
      created_by: "system",
      is_pinned: true,
      is_hidden: true,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    let upserted: unknown;
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            in: () => Promise.resolve({ data: [existing], error: null })
          })
        }),
        upsert: (rows: unknown) => {
          upserted = rows;
          return Promise.resolve({ error: null });
        }
      })
    };
    await ensureDefaultEmailLabels("user-1", db as never);
    const opportunity = (upserted as Record<string, unknown>[]).find((r) => r.slug === "opportunity");
    expect(opportunity).toMatchObject({ is_hidden: true, is_pinned: true });
  });

  it("rejects label creation with blank name", async () => {
    const db = makeTriageRuleDb({ message: makeMessageRow() }).db;
    await expect(createEmailLabel("user-1", { name: "   " }, db as never)).rejects.toThrow("Label name is required.");
  });

  it("rejects label creation when slug already exists", async () => {
    const existing = {
      id: "label-existing",
      user_id: "user-1",
      slug: "existing-label",
      name: "Existing Label",
      kind: "custom" as const,
      description: "",
      routingInstructions: "",
      routing_instructions: "",
      counterexamples: "",
      applicationMode: "suggest" as const,
      application_mode: "suggest" as const,
      default_priority: null,
      status: "active" as const,
      createdBy: "user" as const,
      created_by: "user",
      isPinned: false,
      is_pinned: false,
      isHidden: false, showInUnfilteredInbox: true,
      is_hidden: false,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    const db = makeLabelDb({ existingBySlug: { "existing-label": existing } });
    await expect(createEmailLabel("user-1", { name: "Existing Label" }, db as never)).rejects.toBeInstanceOf(EmailLabelConflictError);
  });

  it("rejects label creation with oversized fields", async () => {
    const db = makeTriageRuleDb({ message: makeMessageRow() }).db;
    await expect(createEmailLabel("user-1", { name: "x".repeat(81) }, db as never)).rejects.toThrow("80 characters or fewer");
    await expect(createEmailLabel("user-1", { name: "Ok", description: "x".repeat(2001) }, db as never)).rejects.toThrow("2000 characters or fewer");
  });

  it("rejects renaming a label to a conflicting slug", async () => {
    const target = {
      id: "label-target",
      user_id: "user-1",
      slug: "target-label",
      name: "Target Label",
      kind: "custom" as const,
      description: "",
      routing_instructions: "",
      counterexamples: "",
      application_mode: "suggest" as const,
      default_priority: null,
      status: "active" as const,
      created_by: "user" as const,
      is_pinned: false,
      is_hidden: false,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    const conflict = {
      id: "label-conflict",
      user_id: "user-1",
      slug: "conflict-label",
      name: "Conflict Label",
      kind: "custom" as const,
      description: "",
      routingInstructions: "",
      routing_instructions: "",
      counterexamples: "",
      applicationMode: "suggest" as const,
      application_mode: "suggest" as const,
      default_priority: null,
      status: "active" as const,
      createdBy: "user" as const,
      created_by: "user",
      isPinned: false,
      is_pinned: false,
      isHidden: false, showInUnfilteredInbox: true,
      is_hidden: false,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    const db = makeLabelDb({
      rows: [target as unknown as EmailLabelSummary, conflict as unknown as EmailLabelSummary],
      existingBySlug: { "conflict-label": conflict }
    });
    await expect(updateEmailLabel("user-1", "label-target", { name: "Conflict Label" }, db as never)).rejects.toBeInstanceOf(EmailLabelConflictError);
  });

  it.each(["suggest", "manual"] as const)("retains custom category invariants and preserves manual mode for %s", async (mode) => {
    const custom = {
      id: "label-custom",
      user_id: "user-1",
      slug: "custom",
      name: "Custom",
      kind: "custom" as const,
      description: "Old definition",
      routing_instructions: "Old definition",
      counterexamples: "",
      application_mode: mode,
      default_priority: "high" as const,
      status: "active" as const,
      created_by: "user" as const,
      is_pinned: false,
      is_hidden: true,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null,
      active_policy_version_id: "policy-active",
      pending_policy_version_id: "policy-pending"
    };
    const db = makeLabelDb({ rows: [custom as unknown as EmailLabelSummary & Record<string, unknown>] });

    const updated = await updateEmailLabel("user-1", "label-custom", {
      description: "New definition",
      routingInstructions: "New definition",
      applicationMode: "manual",
      defaultPriority: "medium",
      isHidden: true,
      showInUnfilteredInbox: true,
      isPinned: true
    }, db as never);

    expect(updated).toMatchObject({
      description: "New definition",
      routingInstructions: "New definition",
      applicationMode: mode === "manual" ? "manual" : "auto",
      isHidden: false, showInUnfilteredInbox: true,
      isPinned: true
    });
    expect(updated.defaultPriority).toBeUndefined();
    expect(updated.activePolicyVersionId).toBe("policy-active");
    expect(updated.pendingPolicyVersionId).toBe("policy-pending");
  });

  it("rejects changes to canonical system-topic fields except pin/hide", async () => {
    const system = {
      id: "label-system",
      user_id: "user-1",
      slug: "press",
      name: "Press",
      kind: "system_topic" as const,
      description: "",
      routingInstructions: "",
      routing_instructions: "",
      counterexamples: "",
      applicationMode: "auto" as const,
      application_mode: "auto" as const,
      default_priority: null,
      status: "active" as const,
      createdBy: "system" as const,
      created_by: "system",
      isPinned: false,
      is_pinned: false,
      isHidden: false, showInUnfilteredInbox: true,
      is_hidden: false,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    const db = makeLabelDb({ rows: [system as unknown as EmailLabelSummary] });
    await expect(updateEmailLabel("user-1", "label-system", { name: "Changed" }, db as never)).rejects.toThrow("System topic labels can only be pinned or hidden");
    await expect(updateEmailLabel("user-1", "label-system", { description: "Changed" }, db as never)).rejects.toThrow("System topic labels can only be pinned or hidden");
    await expect(updateEmailLabel("user-1", "label-system", { status: "archived" }, db as never)).rejects.toThrow("System topic labels can only be pinned or hidden");
    await expect(updateEmailLabel("user-1", "label-system", { applicationMode: "manual" }, db as never)).rejects.toThrow("System topic labels can only be pinned or hidden");
    const pinned = await updateEmailLabel("user-1", "label-system", { isPinned: true }, db as never);
    expect(pinned.isPinned).toBe(true);
  });

  it("toggles unfiltered-inbox visibility for customized categories only", async () => {
    const custom = {
      id: "label-custom",
      user_id: "user-1",
      slug: "custom",
      name: "Custom",
      kind: "custom" as const,
      description: "",
      routing_instructions: "",
      counterexamples: "",
      application_mode: "auto" as const,
      default_priority: null,
      status: "active" as const,
      created_by: "user" as const,
      is_pinned: false,
      is_hidden: false,
      show_in_unfiltered_inbox: true,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
      archived_at: null
    };
    const db = makeLabelDb({ rows: [custom as unknown as EmailLabelSummary & Record<string, unknown>] });

    const hidden = await updateEmailLabel("user-1", "label-custom", { showInUnfilteredInbox: false }, db as never);
    expect(hidden.showInUnfilteredInbox).toBe(false);

    const restored = await updateEmailLabel("user-1", "label-custom", { showInUnfilteredInbox: true }, db as never);
    expect(restored.showInUnfilteredInbox).toBe(true);

    const system = { ...custom, id: "label-system", kind: "system_topic" as const, created_by: "system" };
    const systemDb = makeLabelDb({ rows: [system as unknown as EmailLabelSummary & Record<string, unknown>] });
    await expect(updateEmailLabel("user-1", "label-system", { showInUnfilteredInbox: false }, systemDb as never))
      .rejects.toThrow("System topic labels can only be pinned or hidden");
  });
});

describe("label assignment state machine", () => {
  function makeCustomLabel(
    slug: string,
    mode: "auto" | "suggest" | "manual" = "auto",
    priority?: EmailTriagePriority
  ): EmailLabelSummary {
    return {
      id: `label-${slug}`,
      slug,
      name: slug,
      kind: "custom",
      description: "",
      routingInstructions: "",
      counterexamples: "",
      applicationMode: mode,
      defaultPriority: priority,
      status: "active",
      createdBy: "user",
      isPinned: false,
      isHidden: false, showInUnfilteredInbox: true
    };
  }

  function makeAgentResult(customLabelSlugs: string[] = []): AgentEmailTriageResult {
    return {
      queue: "needs_reply",
      priority: "medium",
      disposition: "inbox",
      relevance: "actionable_work",
      action: "reply",
      topicSlugs: [],
      customLabelSlugs,
      flags: [],
      reason: "agent reason",
      summary: "summary",
      suggestedAction: "Reply",
      confidence: 0.9
    };
  }

  it("applies auto labels and suggests suggest labels", () => {
    const labels = [makeCustomLabel("auto-label", "auto"), makeCustomLabel("suggest-label", "suggest")];
    const result = patchFromAgentTriage(
      makeAgentResult(["auto-label", "suggest-label"]),
      labels,
      [],
      makeMessageRow(),
      "reason"
    );
    expect(result.addLabelIds).toEqual(["label-auto-label"]);
    expect(result.suggestLabelIds).toEqual(["label-suggest-label"]);
  });

  it("ignores manual labels", () => {
    const labels = [makeCustomLabel("manual-label", "manual")];
    const result = patchFromAgentTriage(makeAgentResult(["manual-label"]), labels, [], makeMessageRow(), "reason");
    expect(result.addLabelIds).toBeUndefined();
    expect(result.suggestLabelIds).toBeUndefined();
  });

  it("does not re-suggest a dismissed label", () => {
    const labels = [makeCustomLabel("suggest-label", "suggest")];
    const current = [{ ...labels[0], assignmentState: "dismissed" as const, source: "user" as const }];
    const result = patchFromAgentTriage(makeAgentResult(["suggest-label"]), labels, current, makeMessageRow(), "reason");
    expect(result.suggestLabelIds).toBeUndefined();
  });

  it("does not re-apply an already applied auto label", () => {
    const labels = [makeCustomLabel("auto-label", "auto")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "agent" as const }];
    const result = patchFromAgentTriage(makeAgentResult(["auto-label"]), labels, current, makeMessageRow(), "reason");
    expect(result.addLabelIds).toBeUndefined();
  });

  it("clears stale agent-applied labels instead of dismissing them", () => {
    const labels = [makeCustomLabel("auto-label", "auto")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "agent" as const }];
    const result = patchFromAgentTriage(makeAgentResult([]), labels, current, makeMessageRow(), "reason");
    expect(result.clearLabelIds).toEqual(["label-auto-label"]);
    expect(result.removeLabelIds).toBeUndefined();
  });

  it("uses a confirmed hard-only policy to add a qualifying label and reject model invention", async () => {
    runtimeRunMock.mockReset();
    const label = {
      ...makeCustomLabel("university", "auto"),
      activePolicyVersionId: "policy-1",
      activePolicy: {
        version: 1 as const,
        definitionHash: "hash",
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family" as const, value: "hollin.jp" }] }],
        vetoes: [],
        semanticRemainder: null,
        explanation: []
      }
    };
    const github = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      dkim_domain: "github.com",
      text_body: "Reply to this email directly."
    });
    const university = makeMessageRow({
      sender: "Office <office@dept.hollin.jp>",
      normalized_from_email: "office@dept.hollin.jp",
      dkim_domain: "dept.hollin.jp"
    });
    const db = { from: () => ({ insert: async () => ({ error: null }) }) };

    const rejected = await resolveConfirmedEmailLabelMatches("user-1", [label], [], github, db as never);
    const matched = await resolveConfirmedEmailLabelMatches("user-1", [label], [], university, db as never);
    expect(rejected).toEqual([]);
    expect(matched).toEqual(["university"]);
    expect(runtimeRunMock).not.toHaveBeenCalled();

    const modelInvented = triageWithConfirmedEmailLabelMatches(makeAgentResult(["university"]), [label], rejected);
    const serverAdded = triageWithConfirmedEmailLabelMatches(makeAgentResult([]), [label], matched);
    expect(modelInvented.customLabelSlugs).toEqual([]);
    expect(serverAdded.customLabelSlugs).toEqual(["university"]);
  });

  it("matches saved recipient categories from stored To, Cc and Bcc during automatic triage", async () => {
    runtimeRunMock.mockReset();
    const label: EmailLabelSummary = {
      ...makeCustomLabel("albarque-aliases", "auto"),
      activePolicyVersionId: "recipient-policy",
      activePolicy: {
        version: 2,
        definitionHash: "recipient-hash",
        target: { kind: "category", id: "label-albarque-aliases" },
        clauses: ["privacy@albarque.com", "support@albarque.com"].map(value => ({
          conditions: [{ type: "exact_recipient", value }], semanticCondition: null
        })),
        vetoes: [], executionClass: "fast", explanation: []
      }
    };
    const db = { from: () => ({ insert: async () => ({ error: null }) }) };
    for (const fields of [
      { recipients: ["privacy@albarque.com"] },
      { recipients: ["other@example.org"], cc: ["support@albarque.com"] },
      { recipients: [], bcc: ["support@albarque.com"] }
    ]) {
      expect(await resolveConfirmedEmailLabelMatches("user-1", [label], [], makeMessageRow(fields), db as never)).toEqual(["albarque-aliases"]);
    }
    expect(await resolveConfirmedEmailLabelMatches("user-1", [label], [], makeMessageRow({
      sender: "support@albarque.com", recipients: ["other@example.org"], text_body: "privacy@albarque.com"
    }), db as never)).toEqual([]);
    expect(runtimeRunMock).not.toHaveBeenCalled();
  });

  it("uses the shared OpenClaw semantic evaluator only after hard constraints pass", async () => {
    runtimeRunMock.mockReset().mockResolvedValue({
      reply: "Matched.", citations: [], proposedMutations: [],
      emailLabelIntentMatch: { matched: true, confidence: 0.91, reason: "Research administration." }
    });
    const label = {
      ...makeCustomLabel("research", "suggest"),
      activePolicyVersionId: "policy-2",
      activePolicy: {
        version: 1 as const,
        definitionHash: "hash",
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family" as const, value: "example.edu" }] }],
        vetoes: [],
        semanticRemainder: "Research administration",
        explanation: []
      }
    };
    const message = makeMessageRow({
      sender: "Office <office@dept.example.edu>",
      normalized_from_email: "office@dept.example.edu",
      dkim_domain: "dept.example.edu"
    });
    const db = { from: () => ({ insert: async () => ({ error: null }) }) };

    await expect(resolveConfirmedEmailLabelMatches("user-1", [label], [], message, db as never)).resolves.toEqual(["research"]);
    expect(runtimeRunMock).toHaveBeenCalledOnce();
    expect(runtimeRunMock.mock.calls[0][0]).toMatchObject({
      mode: "evaluate_email_label_intent",
      emailLabelIntentPolicy: { semanticRemainder: "Research administration" }
    });
  });

  it("fails closed when the shared semantic evaluator errors", async () => {
    runtimeRunMock.mockReset().mockRejectedValue(new Error("runtime unavailable"));
    const label = {
      ...makeCustomLabel("research", "auto"),
      activePolicyVersionId: "policy-2b",
      activePolicy: {
        version: 1 as const,
        definitionHash: "hash",
        hardGroups: [],
        vetoes: [],
        semanticRemainder: "Research administration",
        explanation: []
      }
    };
    const db = { from: () => ({ insert: async () => ({ error: null }) }) };

    await expect(
      resolveConfirmedEmailLabelMatches("user-1", [label], [], makeMessageRow(), db as never)
    ).rejects.toThrow("runtime unavailable");
  });

  it("keeps confirmed Manual and dismissed categories out of future automatic matching", async () => {
    runtimeRunMock.mockReset();
    const base = {
      ...makeCustomLabel("manual-policy", "manual"),
      activePolicyVersionId: "policy-3",
      activePolicy: {
        version: 1 as const,
        definitionHash: "hash",
        hardGroups: [],
        vetoes: [],
        semanticRemainder: "Anything semantic",
        explanation: []
      }
    };
    const dismissed = [{ ...base, applicationMode: "suggest" as const, assignmentState: "dismissed" as const, source: "user" as const }];
    const db = { from: () => ({ insert: async () => ({ error: null }) }) };
    await expect(resolveConfirmedEmailLabelMatches("user-1", [base], dismissed, makeMessageRow(), db as never)).resolves.toEqual([]);
    expect(runtimeRunMock).not.toHaveBeenCalled();
  });

  it("applies visible sender domain-family auto labels without authentication metadata", () => {
    const labels = [{
      ...makeCustomLabel("hollin", "auto"),
      routingInstructions: "Email from hollin.jp"
    }];
    const message = makeMessageRow({
      sender: "Office <office@dept.hollin.jp>",
      normalized_from_email: "office@dept.hollin.jp",
      dkim_domain: null
    });

    const result = patchFromAgentTriage(makeAgentResult([]), labels, [], message, "reason");

    expect(result.addLabelIds).toEqual(["label-hollin"]);
  });

  it("suggests visible sender domain-family labels even when authentication is an absent sentinel", () => {
    const labels = [{
      ...makeCustomLabel("hollin", "suggest"),
      routingInstructions: "Email from hollin.jp"
    }];
    const message = makeMessageRow({
      sender: "Office <office@hollin.jp>",
      normalized_from_email: "office@hollin.jp",
      dkim_domain: "none"
    });

    const result = patchFromAgentTriage(makeAgentResult([]), labels, [], message, "reason");

    expect(result.suggestLabelIds).toEqual(["label-hollin"]);
  });

  it("rejects an agent-proposed domain label when only body text mentions the domain", () => {
    const labels = [{
      ...makeCustomLabel("hollin", "auto"),
      routingInstructions: "Email from hollin.jp"
    }];
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      dkim_domain: "github.com",
      text_body: "This email mentions Hollin."
    });

    const result = patchFromAgentTriage(makeAgentResult(["hollin"]), labels, [], message, "reason");

    expect(result.addLabelIds).toBeUndefined();
  });

  it("keeps matching domain labels manual and respects dismissed suggestions", () => {
    const manual = {
      ...makeCustomLabel("manual-hollin", "manual"),
      routingInstructions: "Email from hollin.jp"
    };
    const suggested = {
      ...makeCustomLabel("suggest-hollin", "suggest"),
      routingInstructions: "Email from hollin.jp"
    };
    const current = [{ ...suggested, assignmentState: "dismissed" as const, source: "user" as const }];
    const message = makeMessageRow({
      sender: "office@hollin.jp",
      normalized_from_email: "office@hollin.jp",
      dkim_domain: "hollin.jp"
    });

    const result = patchFromAgentTriage(
      makeAgentResult(["manual-hollin", "suggest-hollin"]),
      [manual, suggested],
      current,
      message,
      "reason"
    );

    expect(result.addLabelIds).toBeUndefined();
    expect(result.suggestLabelIds).toBeUndefined();
  });

  it("clears a stale agent-applied domain label even if the agent still proposes it", () => {
    const label = {
      ...makeCustomLabel("hollin", "auto"),
      routingInstructions: "Email from hollin.jp"
    };
    const current = [{ ...label, assignmentState: "applied" as const, source: "agent" as const }];
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      dkim_domain: "github.com"
    });

    const result = patchFromAgentTriage(makeAgentResult(["hollin"]), [label], current, message, "reason");

    expect(result.clearLabelIds).toEqual(["label-hollin"]);
  });

  it("preserves user-applied labels", () => {
    const labels = [makeCustomLabel("auto-label", "auto")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "user" as const }];
    const result = patchFromAgentTriage(makeAgentResult([]), labels, current, makeMessageRow(), "reason");
    expect(result.clearLabelIds).toBeUndefined();
    expect(result.removeLabelIds).toBeUndefined();
  });

  it("accepting a suggested category preserves triage priority", () => {
    const labels = [makeCustomLabel("urgent", "auto", "high")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "agent" as const }];
    const result = patchFromAgentTriage(makeAgentResult(["urgent"]), labels, current, makeMessageRow({ triage_priority: "low" }), "reason");
    expect(result.priority).toBe(makeAgentResult([]).priority);
  });

  it("matches an automatic category without changing mail status or priority", () => {
    const labels = [makeCustomLabel("urgent", "auto", "high")];
    const result = patchFromAgentTriage(makeAgentResult(["urgent"]), labels, [], makeMessageRow({ triage_priority: "low" }), "reason");
    expect(result).toMatchObject({ queue: makeAgentResult([]).queue, priority: makeAgentResult([]).priority, addLabelIds: [labels[0].id] });
  });

  it("applying a category preserves high triage priority", () => {
    const labels = [makeCustomLabel("low", "auto", "low")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "agent" as const }];
    const agentResult = { ...makeAgentResult([]), priority: "high" as const };
    const result = patchFromAgentTriage(agentResult, labels, current, makeMessageRow({ triage_priority: "high" }), "reason");
    expect(result.priority).toBe("high");
  });

  it.each(["legacy", "evidence"])("reuses PR review context with an approved mailbox rule without the runtime in %s mode", async (mode) => {
    vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", mode);
    try {
      const message = makeMessageRow({
        account_id: "mailbox-1",
        sender: "review-worker[bot] <notifications@github.com>",
        normalized_from_email: "notifications@github.com",
        subject: "Re: [owner/project] Fix API (PR #42)",
        text_body: "No security issues found.\n\n--\nReply to this email directly or view it on GitHub:\nhttps://github.com/owner/project/pull/42#issuecomment-123",
        triage_queue: "fyi",
        triage_disposition: "inbox",
      });
      const summary = "Earlier review finding still needs attention.";
      const { db, rpc } = makeTriageRuleDb({ message, ruleSets: [{
        id: "approved-github", user_id: "user-1", target_kind: "workflow", target_workflow_view: "fyi",
        enabled: true, source: "user_explicit",
        email_triage_rule_conditions: [
          { group_index: 0, condition_index: 0, match_type: "account", match_value: "mailbox-1" },
          { group_index: 0, condition_index: 1, match_type: "exact_sender", match_value: "notifications@github.com" },
          { group_index: 0, condition_index: 2, match_type: "notification_pattern", match_value: "github-pr" },
        ],
      }] });
      const firstFrom = db.from;
      const eq = vi.fn();
      const query = {
        eq, or: vi.fn(), order: vi.fn(), limit: vi.fn().mockResolvedValueOnce({
          data: [{ id: "earlier-review", triage_summary: summary, triage_queue: "review", triage_priority: "medium", triage_disposition: "inbox" }],
          error: null,
        }),
      };
      eq.mockReturnValue(query);
      query.or.mockReturnValue(query);
      query.limit.mockResolvedValueOnce({ data: [], error: null });
      query.order.mockReturnValue(query);
      // The production lookup uses a PostgREST JSON path.
      const scopedDb = {
        ...db,
        from(table: string) {
          const base = firstFrom(table);
          if (table !== "email_messages") return base;
          const select = base.select.bind(base);
          return { ...base, select(columns?: string) {
            return columns?.startsWith("id,triage_summary,triage_decision_evidence,") || columns === "triage_queue,triage_priority,triage_disposition" ? query : select(columns);
          } };
        },
      };

      const settled = await reclassifyEmailMessage("user-1", message.id, "job", scopedDb as never);

      expect(runtimeRunMock).not.toHaveBeenCalled();
      expect(eq).toHaveBeenCalledWith("user_id", "user-1");
      expect(eq).toHaveBeenCalledWith("account_id", "mailbox-1");
      expect(eq).toHaveBeenCalledWith("triage_decision_evidence->>githubPrSummaryKey", "owner/project#42");
      expect(eq).toHaveBeenCalledWith("triage_decision_evidence->>githubPrSummarySourceId", "earlier-review");
      expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
        p_patch: expect.objectContaining({ personalRule: expect.objectContaining({ queue: "review" }) }),
      }));
      expect(settled).toMatchObject({
        triage_summary: summary,
        llm_called: false,
        triage_decision_evidence: { skippedLlm: true, githubPrSummarySourceId: "earlier-review", githubPrSummaryKey: null },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["legacy", "evidence"])("reclassifies an FYI sign-in link without the runtime in %s mode", async (mode) => {
    vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", mode);
    try {
      const message = makeMessageRow({
        sender: "no-reply@research.example",
        normalized_from_email: "no-reply@research.example",
        subject: "Sign in to Research Center requested at 2026 November 29 15:28 UTC",
        text_body: "We received a request to sign in to Research Center. Click this link to sign in.",
        triage_queue: "fyi",
        triage_disposition: "inbox",
      });
      const { db, rpc } = makeTriageRuleDb({ message });
      const settled = await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

      expect(runtimeRunMock).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
        p_patch: expect.objectContaining({ disposition: "inbox", queue: "review", priority: "medium" }),
      }));
      expect(settled).toMatchObject({
        llm_called: false,
        triage_decision_evidence: { skippedLlm: true, evidence: expect.arrayContaining(["recipient_scoped_sign_in_link"]) },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("skips the runtime for promotional broadcasts with stored bulk headers when not an event broadcast or active thread", async () => {
    const message = makeMessageRow({
      sender: "Headspace <members@info.headspace.com>",
      normalized_from_email: "members@info.headspace.com",
      list_unsubscribe: "<mailto:unsub@info.headspace.com>",
      subject: "50% off for Black Friday is slipping away...",
      text_body: "Get 50% off an annual subscription today. Unsubscribe anytime.",
      triage_queue: "fyi",
      triage_disposition: "inbox",
    });
    const { db, messageUpdates, rpc } = makeTriageRuleDb({ message });

    const settled = await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

    expect(runtimeRunMock).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_patch: expect.objectContaining({ disposition: "inbox", queue: "fyi", priority: "low" }),
    }));
    expect(await settledRows(rpc)).toEqual(expect.arrayContaining([
      expect.objectContaining({ llm_called: false }),
    ]));
    expect(settled.triage_queue).toBe("fyi");
  });

  it("still calls the runtime for optional event broadcasts with stored bulk headers", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "",
      citations: [],
      proposedMutations: [],
      emailTriage: {
        relevance: "useful_work_context",
        action: "none",
        queue: "review",
        priority: "medium",
        disposition: "inbox",
        topicSlugs: [],
        customLabelSlugs: [],
        flags: [],
        reason: "Relevant seminar.",
        summary: "Seminar invite",
        suggestedAction: "Review invite.",
        evidence: [],
      },
    });
    const message = makeMessageRow({
      sender: "seminar-office <seminar-office@list.hollin.jp>",
      normalized_from_email: "seminar-office@list.hollin.jp",
      list_id: "<seminar.list.hollin.jp>",
      subject: "Graduate Student Lunchtime Workshop, Wednesday, November 25",
      text_body: "You are invited to attend our seminar workshop on Wednesday, November 25 at 12:30. Register here.",
      triage_queue: "fyi",
      triage_disposition: "inbox",
    });
    const { db } = makeTriageRuleDb({ message });

    await reclassifyEmailMessage("user-1", "message-1", "job", db as never);

    expect(runtimeRunMock).toHaveBeenCalledTimes(1);
  });

  it("omits redundant emailConversationContext for single-message incoming emails and includes it for multi-message threads", async () => {
    const validTriage = {
      reply: "",
      citations: [],
      proposedMutations: [],
      emailTriage: {
        relevance: "actionable_work",
        action: "reply",
        queue: "needs_reply",
        priority: "high",
        disposition: "inbox",
        topicSlugs: [],
        customLabelSlugs: [],
        flags: [],
        reason: "Needs reply.",
        summary: "Direct request",
        suggestedAction: "Reply today.",
        evidence: [],
      },
    };
    runtimeRunMock.mockResolvedValue(validTriage);

    const singleMessage = makeMessageRow({
      direction: "incoming",
      subject: "Quick question",
      text_body: "Can you send me the draft?",
    });
    const singleDb = makeTriageRuleDb({ message: singleMessage });
    const origSingleRpc = singleDb.rpc.getMockImplementation()!;
    singleDb.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
      name === "om_email_conversation_snapshot"
        ? { data: { complete: true, versions: [["message-1", "m1"]], messages: [{ id: "message-1", direction: "incoming", sender: singleMessage.sender, recipients: singleMessage.recipients, text_body: singleMessage.text_body, html_body: null, received_at: singleMessage.received_at, triage_queue: "fyi", triage_disposition: "inbox" }] }, error: null }
        : origSingleRpc(name, args),
    );
    await reclassifyEmailMessage("user-1", "message-1", "job", singleDb.db as never);
    expect(runtimeRunMock.mock.calls[0][0].emailConversationContext).toBeUndefined();

    runtimeRunMock.mockClear();
    const threadDb = makeTriageRuleDb({ message: singleMessage });
    const origThreadRpc = threadDb.rpc.getMockImplementation()!;
    threadDb.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
      name === "om_email_conversation_snapshot"
        ? {
            data: {
              complete: true,
              versions: [["prior", "p0"], ["message-1", "m1"]],
              messages: [
                { id: "prior", direction: "outgoing", sender: "me@example.com", recipients: [singleMessage.sender], text_body: "Sent earlier.", html_body: null, received_at: "2026-06-18T00:00:00.000Z", triage_queue: "waiting", triage_disposition: "inbox" },
                { id: "message-1", direction: "incoming", sender: singleMessage.sender, recipients: singleMessage.recipients, text_body: singleMessage.text_body, html_body: null, received_at: singleMessage.received_at, triage_queue: "fyi", triage_disposition: "inbox" },
              ],
            },
            error: null,
          }
        : origThreadRpc(name, args),
    );
    await reclassifyEmailMessage("user-1", "message-1", "job", threadDb.db as never);
    expect(runtimeRunMock.mock.calls[0][0].emailConversationContext).toBeDefined();
    expect(runtimeRunMock.mock.calls[0][0].emailConversationContext.messages).toHaveLength(2);
  });

  it("caps in-flight triage jobs per user at 5 even when worker concurrency is 10", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    runtimeRunMock.mockImplementation(async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return {
        reply: "",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          relevance: "useful_work_context",
          action: "none",
          queue: "review",
          priority: "low",
          disposition: "inbox",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: [],
          reason: "Note",
          summary: "Note",
          suggestedAction: "Review.",
          evidence: [],
        },
      };
    });
    const message = makeMessageRow({ text_body: "Please check this update." });
    const { db, rpc } = makeTriageRuleDb({ message });
    const origRpc = rpc.getMockImplementation()!;
    const jobs = Array.from({ length: 8 }, (_, idx) => ({
      id: `job-${idx}`,
      user_id: "user-1",
      message_id: "message-1",
      attempts: 1,
    }));
    rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
      name === "om_claim_email_triage_jobs" ? { data: jobs, error: null } : origRpc(name, args),
    );

    const results = await processEmailTriageJobs(10, db as never, { concurrency: 10 });

    expect(results).toHaveLength(8);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(peakInFlight).toBeLessThanOrEqual(5);
    expect(peakInFlight).toBeGreaterThan(1);
  });

  it("category assignment respects user-locked priority", () => {
    const labels = [makeCustomLabel("urgent", "auto", "high")];
    const current = [{ ...labels[0], assignmentState: "applied" as const, source: "agent" as const }];
    const message = makeMessageRow({
      triage_priority: "low",
      triage_user_locked_fields: ["priority"]
    });
    const result = patchFromAgentTriage(makeAgentResult([]), labels, current, message, "reason");
    expect(result.priority).toBeUndefined();
  });
});
