import { describe, expect, it } from "vitest";
import { buildMemoryAuditSuggestionLines, drainMemoryAudit, type MemoryAuditNoteRow } from "./memory-audit";

const userId = "00000000-0000-0000-0000-000000000001";
const now = new Date("2026-05-30T00:00:00.000Z");

function dailyNote(bodyMd: string): MemoryAuditNoteRow {
  return {
    id: "daily-1",
    user_id: userId,
    folder_path: "Memory/Daily/2026/05",
    title: "2026-05-30.md",
    note_type: "memory",
    body_md: bodyMd,
    trust_state: "working",
    tags: ["memory", "working"],
    updated_at: "2026-05-30T00:00:00.000Z"
  };
}

describe("memory audit suggestions", () => {
  it("creates review-oriented canonical memory suggestion lines from working logs", () => {
    const suggestions = buildMemoryAuditSuggestionLines(
      userId,
      [
        dailyNote(
          [
            "- User prefers concise sponsor replies with clear next actions.",
            "- Gmail connector should be used for inbox summaries once connected.",
            "- Maybe the manager should be firm about unpaid discovery calls."
          ].join("\n")
        )
      ],
      now
    );

    expect(suggestions).toHaveLength(3);
    expect(suggestions[0]).toMatchObject({
      userId,
      sourceLabel: "Memory audit from 2026-05-30.md",
      sourceType: "system"
    });
    expect(suggestions[0].bodyMd).toContain("Review whether this should become durable memory");
    expect(suggestions[2].bodyMd).toContain("Maybe the manager should be firm");
  });

  it("skips secret-like observations and non-working canonical notes", () => {
    const suggestions = buildMemoryAuditSuggestionLines(
      userId,
      [
        dailyNote(
          [
            "- User prefers short replies for brand negotiations.",
            "- API key is sk-live-secret and should never be stored."
          ].join("\n")
        ),
        {
          ...dailyNote("# MEMORY.md\n\nExisting trusted memory."),
          id: "canonical-memory",
          folder_path: "OpenClaw",
          title: "MEMORY.md",
          trust_state: "approved"
        }
      ],
      now
    );

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].bodyMd).toContain("prefers short replies");
    expect(suggestions[0].bodyMd).not.toContain("sk-live-secret");
  });

  it("routes old heartbeat-style observations through review instead of HEARTBEAT.md proposals", () => {
    const suggestions = buildMemoryAuditSuggestionLines(
      userId,
      [
        dailyNote(
          [
            "- Review workshop follow-up cadence every Monday morning.",
            "- Aki Studio prefers morning calls before June bookings."
          ].join("\n")
        )
      ],
      now
    );

    expect(suggestions.map((suggestion) => suggestion.bodyMd)).toEqual([
      "Review workshop follow-up cadence every Monday morning.",
      "Review whether this should become durable memory: Aki Studio prefers morning calls before June bookings."
    ]);
  });
});

describe("drainMemoryAudit", () => {
  it("reads only notes changed since its last run and remembers this run", async () => {
    const calls: Array<[string, unknown[]]> = [];
    const chain = (table: string, result: unknown) => {
      const query: Record<string, unknown> = {};
      for (const method of ["select", "neq", "eq", "gt", "order", "limit", "upsert"]) {
        query[method] = (...args: unknown[]) => { calls.push([`${table}.${method}`, args]); return query; };
      }
      query.then = (resolve: (value: unknown) => void) => resolve(result);
      return query;
    };
    const db = {
      from: (table: string) => table === "runtime_job_state"
        ? chain(table, { data: [{ last_ran_at: "2026-05-29T00:00:00.000Z" }], error: null })
        : chain(table, { data: [], error: null }),
    };
    await expect(drainMemoryAudit(db as never, now)).resolves.toEqual({ processed: 0 });
    expect(calls).toContainEqual(["notes.gt", ["updated_at", "2026-05-29T00:00:00.000Z"]]);
    expect(calls).toContainEqual(["runtime_job_state.upsert", [
      { job_key: "memory_audit:last_ran_at", last_ran_at: now.toISOString(), updated_at: now.toISOString() },
      { onConflict: "job_key" },
    ]]);
  });
});
