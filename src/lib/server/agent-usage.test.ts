import { describe, expect, it, vi } from "vitest";
import { recordAgentUsageEvent } from "./agent-usage";
import { runtimeUsage } from "./model-usage";

describe("agent usage telemetry", () => {
  it("records missing usage as an unknown usage call", async () => {
    const insert = vi.fn(async (_row: unknown) => ({ error: null }));
    const db = {
      from: vi.fn(() => ({ insert }))
    };

    await recordAgentUsageEvent({
      userId: "user-1",
      mode: "chat",
      source: "chat",
      success: true,
      contextIds: { clientTurnId: "turn-1" }
    }, db as never);

    expect(db.from).toHaveBeenCalledWith("agent_usage_events");
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: "user-1",
      mode: "chat",
      source: "chat",
      context_ids: { clientTurnId: "turn-1" },
      usage_available: false,
      input_tokens: null,
      output_tokens: null,
      total_tokens: null,
      estimated_input_tokens: null,
      estimated_output_tokens: null,
      estimated_total_tokens: null,
      raw_usage: {}
    }));
  });

  it("records estimated usage and safe runtime identifiers separately from exact usage", async () => {
    const insertedRows: unknown[] = [];
    const insert = vi.fn(async (row: unknown) => {
      insertedRows.push(row);
      return { error: null };
    });
    const db = {
      from: vi.fn(() => ({ insert }))
    };

    await recordAgentUsageEvent({
      userId: "user-1",
      mode: "triage_email_event",
      source: "email_triage",
      response: {
        reply: "done",
        citations: [],
        proposedMutations: [],
        runtimeMetadata: {
          usageEstimate: {
            inputTokens: 50,
            outputTokens: 10,
            totalTokens: 60,
            method: "char_ratio_v1",
            confidence: "low"
          },
          requestId: "req_123",
          responseId: "chatcmpl-123"
        }
      }
    }, db as never);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insertedRows[0]).toMatchObject({
      usage_available: false,
      input_tokens: null,
      output_tokens: null,
      total_tokens: null,
      estimated_input_tokens: 50,
      estimated_output_tokens: 10,
      estimated_total_tokens: 60,
      usage_estimate_method: "char_ratio_v1",
      usage_estimate_confidence: "low",
      runtime_request_id: "req_123",
      runtime_response_id: "chatcmpl-123"
    });
  });

  it("does not persist prompt-like raw fields into telemetry rows", async () => {
    const insertedRows: unknown[] = [];
    const insert = vi.fn(async (row: unknown) => {
      insertedRows.push(row);
      return { error: null };
    });
    const db = {
      from: vi.fn(() => ({ insert }))
    };

    await recordAgentUsageEvent({
      userId: "user-1",
      mode: "chat",
      source: "chat",
      response: {
        reply: "done",
        citations: [],
        proposedMutations: [],
        runtimeMetadata: {
          usage: runtimeUsage({ freshInputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 4, reasoningTokens: 0 }),
          usageEstimate: {
            inputTokens: 999,
            outputTokens: 999,
            totalTokens: 1998,
            method: "char_ratio_v1",
            confidence: "low"
          },
          requestId: "authorization: bearer secret",
          responseId: "chatcmpl-safe"
        }
      }
    }, db as never);

    expect(insert).toHaveBeenCalledTimes(1);
    const row = insertedRows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ input_tokens: 12, output_tokens: 4, total_tokens: 16 });
    expect(row.estimated_total_tokens).toBeNull();
    expect(row.runtime_request_id).toBeNull();
    expect(row.runtime_response_id).toBe("chatcmpl-safe");
    expect(JSON.stringify(row)).not.toContain("private prompt");
    expect(JSON.stringify(row)).not.toContain("private email body");
    expect(JSON.stringify(row)).not.toContain("private reply");
  });
});

it("does not count cached-result reuse as another inference",async()=>{
 const from=vi.fn();
 await recordAgentUsageEvent({userId:"u",mode:"chat",source:"email_summary",response:{reply:"saved",citations:[],proposedMutations:[],runtimeMetadata:{reused:true,usage:{inputTokens:100,raw:{}}}}},{from} as never);
 expect(from).not.toHaveBeenCalled();
});
