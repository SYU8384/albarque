import { describe, expect, it } from "vitest";
import type { AgentMemoryWrite } from "@/lib/types";
import {
  exportOpenClawMarkdownBundle,
  normalizeAgentMemoryWrites,
  openClawMarkdownExportPath,
  storeWorkingMemoryWrites
} from "./memory-writes";

type Row = Record<string, any>;

function makeChain(options: {
  array?: Row[];
  maybeSingle?: Row | null;
  single?: Row | null | (() => Row | null);
  onInsert?: (payload: Row) => Row | null | void;
  onUpdate?: (payload: Row) => void;
}) {
  const chain: Record<string, any> = {};
  for (const method of ["select", "eq", "neq", "order", "range", "limit", "in", "not", "match", "ilike", "delete"]) {
    chain[method] = () => chain;
  }
  chain.insert = (payload: Row) => {
    const row = options.onInsert?.(payload);
    if (row) options.single = row;
    return chain;
  };
  chain.update = (payload: Row) => {
    options.onUpdate?.(payload);
    return chain;
  };
  chain.upsert = (payload: Row) => {
    options.onInsert?.(payload);
    return Promise.resolve({ data: null, error: null });
  };
  chain.single = () => ({
    data: typeof options.single === "function" ? options.single() : options.single ?? null,
    error: null
  });
  chain.maybeSingle = () => ({ data: options.maybeSingle ?? null, error: null });
  chain.then = (onFulfilled: (value: unknown) => unknown) =>
    Promise.resolve({ data: options.array ?? null, error: null }).then(onFulfilled);
  return chain;
}

function makeExportDb(rows: Row[], canonicalRows: Row[] = []) {
  return {
    from(table: string) {
      if (table === "notes") {
        return makeChain({
          array: rows,
          single: () => ({ id: `note-${rows.length + 1}` }),
          onInsert: (payload) => {
            const row = { id: `note-${rows.length + 1}`, updated_at: "2026-06-21T00:00:02.000Z", ...payload };
            rows.push(row);
            return { id: row.id };
          },
          onUpdate: () => undefined
        });
      }
      if (table === "canonical_memory_entries") {
        return makeChain({ array: canonicalRows });
      }
      if (table === "note_folders" || table === "workspace_settings") {
        return makeChain({ onInsert: () => undefined });
      }
      throw new Error(`Unexpected table ${table}`);
    }
  } as any;
}

function makeCanonicalRow(payload: Row | null) {
  if (!payload) return null;
  return {
    id: "canonical-1",
    user_id: payload.user_id,
    section: payload.section,
    body_md: payload.body_md,
    normalized_key: payload.normalized_key,
    status: payload.status,
    confidence: payload.confidence,
    sensitivity: payload.sensitivity,
    source_type: payload.source_type,
    source_label: payload.source_label,
    reason: payload.reason,
    created_by: payload.created_by,
    first_observed_at: payload.first_observed_at,
    last_observed_at: payload.last_observed_at,
    last_reviewed_at: payload.last_reviewed_at,
    created_at: "2026-06-21T00:00:01.000Z",
    updated_at: "2026-06-21T00:00:01.000Z"
  };
}

function makeStoreDb(
  captures: { noteInserts: Row[]; canonicalInserts: Row[]; events: Row[] },
  mode: "safe" | "suggest_only" | "off" = "safe"
) {
  let latestCanonicalInsert: Row | null = null;
  return {
    from(table: string) {
      if (table === "note_folders") {
        return makeChain({ onInsert: () => undefined });
      }
      if (table === "notes") {
        return makeChain({
          maybeSingle: null,
          onInsert: (payload) => {
            captures.noteInserts.push(payload);
          }
        });
      }
      if (table === "workspace_settings") {
        return makeChain({ maybeSingle: { memory_auto_mode: mode } });
      }
      if (table === "canonical_memory_entries") {
        return makeChain({
          array: [],
          single: () => makeCanonicalRow(latestCanonicalInsert),
          onInsert: (payload) => {
            latestCanonicalInsert = payload;
            captures.canonicalInserts.push(payload);
          }
        });
      }
      if (table === "canonical_memory_entry_events") {
        return makeChain({
          onInsert: (payload) => {
            captures.events.push(payload);
          }
        });
      }
      throw new Error(`Unexpected table ${table}`);
    }
  } as any;
}

describe("OpenClaw memory export paths", () => {
  it("exports AGENTS.md at the workspace root", () => {
    expect(openClawMarkdownExportPath({ folder_path: "OpenClaw", title: "AGENTS.md", note_type: "skill" })).toBe("AGENTS.md");
    expect(openClawMarkdownExportPath({ folder_path: "OpenClaw", title: "SOUL.md", note_type: "soul" })).toBe(
      "OpenClaw/SOUL.md"
    );
  });

  it("does not treat same-named files in unrelated folders as canonical root files", () => {
    expect(openClawMarkdownExportPath({ folder_path: "Notes", title: "MEMORY.md", note_type: "note" })).toBe("Notes/MEMORY.md");
  });

  it("maps dated memory notes under the QMD memory folder", () => {
    expect(
      openClawMarkdownExportPath({
        folder_path: "Memory/Daily/2026/05",
        title: "2026-05-27.md",
        note_type: "memory"
      })
    ).toBe("memory/working/2026/05/2026-05-27.md");
  });

  it("keeps root-level non-canonical notes relative", () => {
    expect(openClawMarkdownExportPath({ folder_path: "", title: "Inbox", note_type: "note" })).toBe("Inbox.md");
  });
});

describe("OpenClaw memory trust boundary", () => {
  const updatedAt = "2026-06-21T00:00:00.000Z";

  it("exports AGENTS.md plus safe working memory for OpenClaw workspaces", async () => {
    const bundle = await exportOpenClawMarkdownBundle(
      "user-1",
      makeExportDb([
        {
          id: "working-memory",
          folder_path: "Memory/Daily/2026/06",
          title: "2026-06-21.md",
          note_type: "memory",
          body_md: "Working agent memory should provision into the QMD working corpus.",
          frontmatter_json: {},
          trust_state: "working",
          tags: ["memory", "working"],
          updated_at: updatedAt
        },
        {
          id: "raw-email-memory",
          folder_path: "Memory/Daily/2026/06",
          title: "2026-06-22.md",
          note_type: "memory",
          body_md: "From: sender@example.com\nSubject: Raw email\n\nRaw private email bodies must not provision into QMD.",
          frontmatter_json: {},
          trust_state: "working",
          tags: ["memory", "working"],
          updated_at: updatedAt
        },
        {
          id: "secret-memory",
          folder_path: "Memory/Daily/2026/06",
          title: "2026-06-23.md",
          note_type: "memory",
          body_md: "User API key: should-not-export",
          frontmatter_json: {},
          trust_state: "working",
          tags: ["memory", "working"],
          updated_at: updatedAt
        },
        {
          id: "suggested-note",
          folder_path: "Memory",
          title: "Suggested preference",
          note_type: "memory",
          body_md: "Candidate memory must not provision into QMD.",
          frontmatter_json: {},
          trust_state: "candidate",
          tags: ["memory"],
          updated_at: updatedAt
        },
        {
          id: "approved-note",
          folder_path: "Notes",
          title: "Approved context",
          note_type: "note",
          body_md: "Approved ordinary notes are not part of the QMD working-memory corpus.",
          frontmatter_json: {},
          trust_state: "approved",
          tags: ["context"],
          updated_at: updatedAt
        },
        {
          id: "approved-smoke",
          folder_path: "Memory/OMR-003",
          title: "OMR-003 approved recall f79f6e33",
          note_type: "memory",
          body_md: "The approved OMR-003 product recall runId is f79f6e33.",
          frontmatter_json: { source: "omr-003-smoke", trustState: "approved" },
          trust_state: "approved",
          tags: ["memory", "approved", "qmd-recall", "omr-003"],
          updated_at: updatedAt
        },
        {
          id: "root-agents",
          folder_path: "OpenClaw",
          title: "AGENTS.md",
          note_type: "skill",
          body_md: "# AGENTS.md\n\n## Manager identity\nCanonical root file can be exported.",
          frontmatter_json: {},
          trust_state: "approved",
          tags: ["openclaw"],
          updated_at: updatedAt
        },
        {
          id: "root-memory",
          folder_path: "OpenClaw",
          title: "MEMORY.md",
          note_type: "memory",
          body_md: "Legacy root memory must be migrated, not exported as a root file.",
          frontmatter_json: {},
          trust_state: "approved",
          tags: ["openclaw"],
          updated_at: updatedAt
        }
      ])
    );

    expect(bundle.map((item) => item.path)).toEqual(["AGENTS.md", "memory/working/2026/06/2026-06-21.md"]);
    expect(bundle.find((item) => item.path === "AGENTS.md")?.bodyMd).toContain("Promoted durable knowledge");
    expect(bundle.map((item) => item.bodyMd).join("\n")).toContain("Working agent memory should provision");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("Raw private email bodies");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("should-not-export");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("Candidate memory");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("Approved ordinary notes");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("f79f6e33");
    expect(bundle.map((item) => item.bodyMd).join("\n")).not.toContain("Legacy root memory must be migrated");
  });

  it("overrides runtime-supplied provenance with server-controlled chat metadata", () => {
    const now = new Date("2026-06-21T00:00:00.000Z");
    const writes: AgentMemoryWrite[] = [
      {
        bodyMd: "User prefers concise sponsor replies.",
        evidenceQuote: "concise sponsor replies",
        sourceType: "manual",
        sourceLabel: "malicious client label",
        capturedAt: "2000-01-01T00:00:00.000Z"
      }
    ];

    expect(normalizeAgentMemoryWrites(writes, now)).toEqual([
      {
        bodyMd: "User prefers concise sponsor replies.",
        evidenceQuote: "concise sponsor replies",
        sourceType: "chat",
        sourceLabel: "Chat with Alba",
        capturedAt: now.toISOString()
      }
    ]);
  });

  it("uses explicit server-controlled source metadata for third-party runtime contexts", () => {
    const now = new Date("2026-06-21T00:00:00.000Z");

    expect(
      normalizeAgentMemoryWrites(
        [
          {
            bodyMd: "User prefers short replies for this partner.",
            evidenceQuote: "short replies for this partner",
            sourceType: "manual",
            sourceLabel: "runtime supplied label",
            capturedAt: "2000-01-01T00:00:00.000Z"
          }
        ],
        now,
        {
          sourceType: "gmail",
          sourceLabel: "Gmail email agent"
        }
      )
    ).toEqual([
      {
        bodyMd: "User prefers short replies for this partner.",
        evidenceQuote: "short replies for this partner",
        sourceType: "gmail",
        sourceLabel: "Gmail email agent",
        capturedAt: now.toISOString()
      }
    ]);
  });

  it("creates an ask-first suggestion without writing a working-memory note", async () => {
    const now = new Date("2026-06-21T00:00:00.000Z");
    const captures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };

    await storeWorkingMemoryWrites(
      "user-1",
      [
        {
          bodyMd: "User prefers concise sponsor replies with clear next actions.",
          evidenceQuote: "concise sponsor replies with clear next actions",
          sourceType: "manual",
          sourceLabel: "runtime supplied label",
          capturedAt: "2000-01-01T00:00:00.000Z"
        }
      ],
      now,
      makeStoreDb(captures, "suggest_only"),
      undefined,
      { userMessage: "I prefer concise sponsor replies with clear next actions." }
    );

    expect(captures.noteInserts).toHaveLength(0);
    expect(captures.canonicalInserts).toHaveLength(1);
    expect(captures.canonicalInserts[0]).toMatchObject({
      status: "suggested",
      source_type: "chat",
      source_label: "Chat with Alba",
      created_by: "agent"
    });
    expect(captures.events[0]).toMatchObject({
      event_type: "suggested",
      source: "Chat with Alba"
    });
  });

  it("captures verified chat evidence for asynchronous full-context automatic assessment", async () => {
    const now = new Date("2026-06-21T00:00:00.000Z");
    const captures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };

    const entries = await storeWorkingMemoryWrites(
      "user-1",
      [{ bodyMd: "User prefers concise sponsor replies.", evidenceQuote: "I prefer concise sponsor replies" }],
      now,
      makeStoreDb(captures, "safe"),
      { sourceLabel: "Chat with Alba", sourceType: "chat" },
      { userMessage: "For future messages, I prefer concise sponsor replies." }
    );

    expect(captures.noteInserts).toHaveLength(0);
    expect(captures.canonicalInserts[0]).toMatchObject({ status: "suggested", source_type: "chat", reconciliation: { sources: [expect.objectContaining({ verified: true })] } });
    expect(entries).toEqual([
      expect.objectContaining({ entryId: "canonical-1", section: "preferences", status: "suggested" })
    ]);
  });

  it("keeps email and uncertain details as suggestions in safe mode", async () => {
    const now = new Date("2026-06-21T00:00:00.000Z");
    const emailCaptures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };
    const uncertainCaptures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };

    await storeWorkingMemoryWrites(
      "user-1",
      [{ bodyMd: "User prefers concise sponsor replies.", evidenceQuote: "concise sponsor replies" }],
      now,
      makeStoreDb(emailCaptures, "safe"),
      { sourceLabel: "Gmail email agent", sourceType: "gmail" }
    );
    await storeWorkingMemoryWrites(
      "user-1",
      [{ bodyMd: "Maybe the user prefers warmer replies.", evidenceQuote: "maybe I prefer warmer replies" }],
      now,
      makeStoreDb(uncertainCaptures, "safe"),
      { sourceLabel: "Chat with Alba", sourceType: "chat" },
      { userMessage: "Maybe I prefer warmer replies." }
    );

    expect(emailCaptures.canonicalInserts[0]?.status).toBe("suggested");
    expect(uncertainCaptures.canonicalInserts[0]?.status).toBe("suggested");
    expect(emailCaptures.noteInserts).toHaveLength(0);
    expect(uncertainCaptures.noteInserts).toHaveLength(0);
  });

  it("creates no entry, event, or working note when automatic capture is off", async () => {
    const captures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };

    const entries = await storeWorkingMemoryWrites(
      "user-1",
      [{ bodyMd: "User prefers concise replies.", evidenceQuote: "I prefer concise replies" }],
      new Date("2026-06-21T00:00:00.000Z"),
      makeStoreDb(captures, "off"),
      { sourceLabel: "Chat with Alba", sourceType: "chat" },
      { userMessage: "I prefer concise replies." }
    );

    expect(entries).toEqual([]);
    expect(captures).toEqual({ noteInserts: [], canonicalInserts: [], events: [] });
  });

  it("drops secrets before they can become entries or working notes", async () => {
    const captures = { noteInserts: [] as Row[], canonicalInserts: [] as Row[], events: [] as Row[] };

    const entries = await storeWorkingMemoryWrites(
      "user-1",
      [{ bodyMd: "User password is secret-value.", evidenceQuote: "my password is secret-value" }],
      new Date("2026-06-21T00:00:00.000Z"),
      makeStoreDb(captures, "safe"),
      { sourceLabel: "Chat with Alba", sourceType: "chat" },
      { userMessage: "My password is secret-value." }
    );

    expect(entries).toEqual([]);
    expect(captures).toEqual({ noteInserts: [], canonicalInserts: [], events: [] });
  });
});
