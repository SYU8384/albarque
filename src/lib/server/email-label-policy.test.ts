import { describe, expect, it, vi } from "vitest";
import { applyEmailLabelRecentPreview, enqueueEmailLabelPolicyJobs, evaluateLabelPolicyMatch, previewEmailLabelRecentMatches, processEmailLabelPolicyJobs } from "./email-triage-label-policy";
import { applyEmailTriageUpdate } from "./email-triage-mutations";
import type { EmailMessageTriageRow } from "./email-triage-types";
import type { EmailLabelSummary } from "@/lib/types";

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

function makeLabel(overrides: Partial<EmailLabelSummary> & { slug: string }): EmailLabelSummary & Record<string, unknown> {
  const { slug, ...rest } = overrides;
  const applicationMode = overrides.applicationMode ?? "auto";
  return {
    id: `label-${slug}`,
    slug,
    name: overrides.name ?? slug,
    kind: "custom",
    description: "",
    routingInstructions: "",
    counterexamples: "",
    applicationMode,
    status: "active",
    createdBy: "user",
    isPinned: false,
    isHidden: false,
    showInUnfilteredInbox: true,
    ...rest,
    // Provide snake_case fields so server-side mapping from a mock DB row works.
    application_mode: applicationMode,
    default_priority: overrides.defaultPriority ?? null,
    is_pinned: overrides.isPinned ?? false,
    is_hidden: overrides.isHidden ?? false,
    show_in_unfiltered_inbox: overrides.showInUnfilteredInbox ?? true,
    created_by: overrides.createdBy ?? "user",
    routing_instructions: overrides.routingInstructions ?? ""
  };
}

describe("evaluateLabelPolicyMatch", () => {
  const hollinDefinition = `All emails that is from hollin (e.g. email address with "hollin.jp"`;

  it("matches when all significant words of a phrase are present", () => {
    const label = makeLabel({
      slug: "brand-deals",
      routingInstructions: "sponsorship proposals, paid collaborations, agency outreach"
    });
    const message = makeMessageRow({
      subject: "Sponsorship proposal for your channel",
      text_body: "We have a paid collaboration opportunity."
    });
    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(true);
  });

  it("does not match a GitHub notification just because its body mentions email", () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: hollinDefinition });
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      dkim_domain: "github.com",
      subject: "Re: [agent-of-empires/agent-of-empires] fix",
      text_body: "Reply to this email directly or view it on GitHub."
    });

    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });

  it.each([
    ["root domain", "hollin.jp"],
    ["subdomain", "dept.hollin.jp"]
  ])("matches a visible Hollin %s", (_label, domain) => {
    const category = makeLabel({ slug: "hollin", routingInstructions: hollinDefinition });
    const message = makeMessageRow({
      sender: `Office <office@${domain}>`,
      normalized_from_email: `office@${domain}`,
      dkim_domain: domain
    });

    expect(evaluateLabelPolicyMatch(category, message).matched).toBe(true);
  });

  it("matches a visible Hollin sender without authentication evidence", () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: hollinDefinition });
    const message = makeMessageRow({
      sender: "Office <office@hollin.jp>",
      normalized_from_email: "office@hollin.jp",
      dkim_domain: null,
      spf_result: null,
      dmarc_result: null
    });

    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(true);
  });

  it("rejects a visible sender from a lookalike domain", () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: hollinDefinition });
    const message = makeMessageRow({
      sender: "Office <office@evilhollin.jp>",
      normalized_from_email: "office@evilhollin.jp",
      dkim_domain: "none",
      spf_result: "pass",
      dmarc_result: "fail"
    });

    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });

  it("does not match a Hollin content mention from another visible sender domain", () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: hollinDefinition });
    const message = makeMessageRow({
      sender: "notifications@github.com",
      normalized_from_email: "notifications@github.com",
      dkim_domain: "github.com",
      subject: "Hollin project update",
      text_body: "This message discusses hollin.jp."
    });

    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });

  it("matches any named visible sender domain family and lets counterexamples veto it", () => {
    const label = makeLabel({
      slug: "universities",
      routingInstructions: "Email from hollin.jp or marlow.ac.jp",
      counterexamples: "Do not include alumni.hollin.jp"
    });
    const marlow = makeMessageRow({
      sender: "office@dept.marlow.ac.jp",
      normalized_from_email: "office@dept.marlow.ac.jp",
      dkim_domain: "dept.marlow.ac.jp"
    });
    const alumni = makeMessageRow({
      sender: "office@alumni.hollin.jp",
      normalized_from_email: "office@alumni.hollin.jp",
      dkim_domain: "alumni.hollin.jp"
    });

    expect(evaluateLabelPolicyMatch(label, marlow).matched).toBe(true);
    expect(evaluateLabelPolicyMatch(label, alumni).matched).toBe(false);
  });

  it("does not treat generic email scaffolding as a semantic match", () => {
    const label = makeLabel({
      slug: "generic",
      routingInstructions: "All email messages from a sender address"
    });
    const message = makeMessageRow({ text_body: "Reply to this email directly." });

    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });

  it("excludes when counterexample phrase matches", () => {
    const label = makeLabel({
      slug: "brand-deals",
      routingInstructions: "sponsorship proposals, paid collaborations",
      counterexamples: "affiliate newsletters, creator tips"
    });
    const message = makeMessageRow({
      subject: "Creator tips newsletter",
      text_body: "This week's creator tips and affiliate links."
    });
    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });

  it("does not match when no instruction phrase matches", () => {
    const label = makeLabel({ slug: "university", routingInstructions: "faculty, department, semester" });
    const message = makeMessageRow({ subject: "Weekend plans", text_body: "Want to grab coffee?" });
    expect(evaluateLabelPolicyMatch(label, message).matched).toBe(false);
  });
});

describe("recent category preview application", () => {
  it("returns the sender domain-family matching basis", async () => {
    const label = makeLabel({
      slug: "hollin",
      routingInstructions: "Email from hollin.jp"
    });
    const messages = [
      makeMessageRow({
        id: "github",
        sender: "notifications@github.com",
        normalized_from_email: "notifications@github.com",
        dkim_domain: "github.com",
        text_body: "Reply to this email directly."
      }),
      makeMessageRow({
        id: "hollin",
        sender: "office@dept.hollin.jp",
        normalized_from_email: "office@dept.hollin.jp",
        dkim_domain: "dept.hollin.jp"
      })
    ];
    const db = {
      from: (table: string) => {
        if (table === "email_labels") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({ single: async () => ({ data: label, error: null }) })
              })
            })
          };
        }
        const chain = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          neq: () => chain,
          order: () => chain,
          in: async () => ({ data: [], error: null }),
          limit: async () => ({ data: messages, error: null }),
          range: async () => ({ data: messages, error: null })
        };
        return chain;
      }
    };

    const preview = await previewEmailLabelRecentMatches("user-1", label.id, db as never);

    expect(preview.matchingBasis).toEqual({ kind: "sender_domain_family", domains: ["hollin.jp"] });
    expect(preview.messages.map((message) => message.id)).toEqual(["hollin"]);
  });

  it("scans the complete 30-day window beyond the first 1,000 messages", async () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: "Email from hollin.jp" });
    const firstPage = Array.from({ length: 1000 }, (_, index) => makeMessageRow({
      id: `other-${index}`,
      sender: `sender-${index}@example.com`,
      normalized_from_email: `sender-${index}@example.com`
    }));
    const secondPage = [makeMessageRow({
      id: "hollin-after-1000",
      sender: "office@dept.hollin.jp",
      normalized_from_email: "office@dept.hollin.jp"
    })];
    const ranges: Array<[number, number]> = [];
    const excludedDispositions: string[] = [];
    const db = {
      from: (table: string) => {
        if (table === "email_labels") {
          return {
            select: () => ({
              eq: () => ({ eq: () => ({ single: async () => ({ data: label, error: null }) }) })
            })
          };
        }
        const chain = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          neq: (column: string, value: string) => {
            if (column === "triage_disposition") excludedDispositions.push(value);
            return chain;
          },
          order: () => chain,
          in: async () => ({ data: [], error: null }),
          limit: async () => ({ data: firstPage.slice(0, 100), error: null }),
          range: async (from: number, to: number) => {
            ranges.push([from, to]);
            return { data: from === 0 ? firstPage : secondPage, error: null };
          }
        };
        return chain;
      }
    };

    const preview = await previewEmailLabelRecentMatches("user-1", label.id, db as never);

    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
    expect(excludedDispositions).toEqual(["system_hidden", "trash", "system_hidden", "trash"]);
    expect(preview.scanned).toBe(1001);
    expect(preview.boundedTo).toEqual({ days: 30 });
    expect(preview.messages.map((message) => message.id)).toEqual(["hollin-after-1000"]);
  });

  it("omits messages already applied to the category from later reviews", async () => {
    const label = makeLabel({ slug: "hollin", routingInstructions: "Email from hollin.jp" });
    const messages = [
      makeMessageRow({ id: "already-applied", sender: "office@hollin.jp", normalized_from_email: "office@hollin.jp" }),
      makeMessageRow({ id: "still-needs-review", sender: "office@dept.hollin.jp", normalized_from_email: "office@dept.hollin.jp" })
    ];
    const db = {
      from: (table: string) => {
        if (table === "email_labels") {
          return { select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: label, error: null }) }) }) }) };
        }
        if (table === "email_message_labels") {
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: async () => ({ data: [{ message_id: "already-applied" }], error: null })
          };
          return chain;
        }
        const chain = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          neq: () => chain,
          order: () => chain,
          range: async () => ({ data: messages, error: null })
        };
        return chain;
      }
    };

    const preview = await previewEmailLabelRecentMatches("user-1", label.id, db as never);

    expect(preview.scanned).toBe(2);
    expect(preview.matched).toBe(1);
    expect(preview.messages.map((message) => message.id)).toEqual(["still-needs-review"]);
  });

  it("rejects a preview when any saved matching criteria changed", async () => {
    const label = makeLabel({
      slug: "clients",
      routingInstructions: "client mail",
      counterexamples: "automated receipts"
    });
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: async () => ({ data: label, error: null })
            })
          })
        })
      })
    };

    await expect(applyEmailLabelRecentPreview(
      "user-1",
      label.id,
      ["message-1"],
      JSON.stringify({
        routingInstructions: "client mail",
        counterexamples: "",
        applicationMode: "auto",
        status: "active"
      }),
      db as never
    )).rejects.toThrow("changed after the preview");
  });
});

describe("email label policy jobs", () => {
  function makePolicyDb(options: {
    label?: EmailLabelSummary;
    messages?: EmailMessageTriageRow[];
    existingJobs?: Array<{ id?: string; message_id: string; label_id: string; status: string }>;
  } = {}) {
    const label = options.label ?? makeLabel({ slug: "auto", applicationMode: "auto" });
    const messages = options.messages ?? [makeMessageRow({ id: "message-1" })];
    const jobs = [...(options.existingJobs ?? [])];
    const updates: { table: string; patch: Record<string, unknown> }[] = [];
    const rpc = vi.fn().mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "om_claim_email_label_policy_jobs") {
        const claimed = jobs.filter((job) => job.status === "pending").slice(0, Number(args.p_limit ?? 5));
        for (const job of claimed) job.status = "running";
        return { data: claimed, error: null };
      }
      if (name === "om_apply_email_triage_update") {
        updates.push({ table: "email_messages", patch: args.p_patch as Record<string, unknown> });
        return {
          data: {
            ...messages.find((m) => m.id === args.p_message_id),
            triage_queue: (args.p_patch as Record<string, unknown>).queue ?? "fyi"
          },
          error: null
        };
      }
      return { data: null, error: null };
    });

    function from(table: string) {
      if (table === "email_labels") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: () => Promise.resolve({ data: label, error: null })
              }),
              in: () => ({
                then: (onFulfilled: (value: unknown) => unknown) =>
                  Promise.resolve({ data: [], error: null }).then(onFulfilled)
              })
            })
          })
        };
      }
      if (table === "email_messages") {
        let filters: Record<string, unknown> = {};
        let notIn: { column: string; values: string[] } | undefined;
        let updatePatch: Record<string, unknown> | undefined;
        const chain = {
          select: () => chain,
          eq: (column: string, value: unknown) => {
            filters[column] = value;
            return chain;
          },
          not: (column: string, operator: string, value: string) => {
            if (operator === "in") {
              const values = value.replace(/^\(|\)$/g, "").split(",");
              notIn = { column, values };
            }
            return chain;
          },
          gte: () => chain,
          order: () => chain,
          limit: () => chain,
          update: (patch: Record<string, unknown>) => {
            updatePatch = patch;
            return chain;
          },
          single: async () => {
            if (updatePatch) {
              const row = messages.find((m) => m.id === filters.id) ?? messages[0];
              Object.assign(row, updatePatch);
              return { data: row, error: null };
            }
            return { data: messages.find((m) => m.id === filters.id) ?? null, error: null };
          },
          then: (onFulfilled: (value: unknown) => unknown) => {
            const filtered = messages.filter((m) => {
              if (filters.user_id && m.user_id !== filters.user_id) return false;
              if (notIn && notIn.values.includes(String(m[notIn.column as keyof EmailMessageTriageRow]))) return false;
              return true;
            });
            return Promise.resolve({ data: filtered, error: null }).then(onFulfilled);
          }
        };
        return chain;
      }
      if (table === "email_message_labels") {
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                then: (onFulfilled: (value: unknown) => unknown) =>
                  Promise.resolve({ data: [], error: null }).then(onFulfilled)
              })
            })
          })
        };
      }
      if (table === "email_label_policy_jobs") {
        let updatePatch: Record<string, unknown> | undefined;
        let updateColumn: string | undefined;
        let updateValue: unknown;
        return {
          insert: (rows: unknown[]) => {
            for (const row of rows as Array<{ id?: string; message_id: string; label_id: string; status: string }>) {
              const existing = jobs.find(
                (job) =>
                  job.message_id === row.message_id &&
                  job.label_id === row.label_id &&
                  ["pending", "running"].includes(job.status)
              );
              if (!existing) jobs.push({ ...row, id: `job-${jobs.length + 1}` });
            }
            return { error: null };
          },
          update: (patch: Record<string, unknown>) => {
            updatePatch = patch;
            return {
              eq: (column: string, value: unknown) => {
                updateColumn = column;
                updateValue = value;
                return {
                then: (onFulfilled: (value: unknown) => unknown) => {
                  if (updatePatch) {
                    for (const job of jobs) {
                      if (!updateColumn || (job as Record<string, unknown>)[updateColumn] === updateValue) Object.assign(job, updatePatch);
                    }
                  }
                  return Promise.resolve({ data: null, error: null }).then(onFulfilled);
                }
                };
              }
            };
          },
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  then: (onFulfilled: (value: unknown) => unknown) =>
                    Promise.resolve({ data: jobs, error: null, count: jobs.length }).then(onFulfilled)
                })
              })
            })
          })
        };
      }
      return {
        select: () => ({
          eq: () => ({
            then: (onFulfilled: (value: unknown) => unknown) =>
              Promise.resolve({ data: [], error: null }).then(onFulfilled)
          })
        })
      };
    }

    return { db: { from, rpc }, jobs, messages, updates };
  }

  it("enqueues jobs for recent messages excluding hidden and trashed", async () => {
    const messages = [
      makeMessageRow({ id: "m1", triage_disposition: "inbox", received_at: new Date().toISOString() }),
      makeMessageRow({ id: "m2", triage_disposition: "system_hidden", received_at: new Date().toISOString() }),
      makeMessageRow({ id: "m3", triage_disposition: "trash", received_at: new Date().toISOString() })
    ];
    const { db, jobs } = makePolicyDb({ messages });
    const result = await enqueueEmailLabelPolicyJobs("user-1", "label-auto", {}, db as never);
    expect(result.enqueued).toBe(1);
    expect(jobs.length).toBe(1);
    expect(jobs[0].message_id).toBe("m1");
  });

  it("skips manual labels when enqueuing", async () => {
    const label = makeLabel({ slug: "manual", applicationMode: "manual" });
    const { db, jobs } = makePolicyDb({ label });
    const result = await enqueueEmailLabelPolicyJobs("user-1", "label-manual", {}, db as never);
    expect(result.enqueued).toBe(0);
    expect(jobs.length).toBe(0);
  });

  it("processes pending jobs and applies matched auto labels", async () => {
    const label = makeLabel({ slug: "brand-deals", applicationMode: "auto", routingInstructions: "sponsorship proposal" });
    const messages = [
      makeMessageRow({ id: "m1", subject: "Sponsorship proposal", triage_disposition: "inbox" })
    ];
    const { db, jobs, updates } = makePolicyDb({ label, messages });
    await enqueueEmailLabelPolicyJobs("user-1", "label-brand-deals", {}, db as never);
    await processEmailLabelPolicyJobs(5, db as never);
    expect(jobs[0].status).toBe("succeeded");
    const triageUpdate = updates.find((u) => u.table === "email_messages");
    expect(triageUpdate?.patch).toMatchObject({ addLabelIds: ["label-brand-deals"] });
  });
  it("drains a preview-sized queue across successive worker batches", async () => {
    const label = makeLabel({ slug: "bulk", applicationMode: "auto", routingInstructions: "project mail" });
    const messages = Array.from({ length: 21 }, (_, index) => makeMessageRow({ id: `message-${index}`, subject: "Project mail" }));
    const { db, jobs } = makePolicyDb({ label, messages });
    await enqueueEmailLabelPolicyJobs("user-1", "label-auto", {}, db as never);

    await processEmailLabelPolicyJobs(20, db as never);
    expect(jobs.filter((job) => job.status === "succeeded")).toHaveLength(20);
    expect(jobs.filter((job) => job.status === "pending")).toHaveLength(1);
    await processEmailLabelPolicyJobs(20, db as never);
    expect(jobs.every((job) => job.status === "succeeded")).toBe(true);
  });
});
