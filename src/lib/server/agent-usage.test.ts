import { describe, expect, it, vi } from "vitest";
import { normalizeRuntimeUsage, recordAgentUsageEvent } from "./agent-usage";

describe("agent usage telemetry", () => {
  it("normalizes OpenAI-compatible usage fields", () => {
    expect(normalizeRuntimeUsage({
      prompt_tokens: 12,
      completion_tokens: 7,
      total_tokens: 19,
      prompt_tokens_details: {
        cached_tokens: 4
      }
    })).toEqual({
      inputTokens: 12,
      outputTokens: 7,
      totalTokens: 19,
      raw: {
        prompt_tokens: 12,
        completion_tokens: 7,
        total_tokens: 19,
        prompt_tokens_details: {
          cached_tokens: 4
        }
      }
    });
  });

  it("drops prompt-like and body-like raw usage fields", () => {
    const usage = normalizeRuntimeUsage({
      input_tokens: 4,
      output_tokens: 5,
      total_tokens: 9,
      prompt: "secret prompt",
      messages: [{ content: "private message" }],
      email_body: "private email"
    });

    expect(usage?.raw).toEqual({
      input_tokens: 4,
      output_tokens: 5,
      total_tokens: 9
    });
    expect(JSON.stringify(usage?.raw)).not.toContain("secret prompt");
    expect(JSON.stringify(usage?.raw)).not.toContain("private email");
  });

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
          usage: normalizeRuntimeUsage({
            prompt_tokens: 12,
            completion_tokens: 4,
            total_tokens: 16,
            prompt: "private prompt",
            email_body: "private email body",
            reply: "private reply"
          }),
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
    expect(row.raw_usage).toEqual({
      prompt_tokens: 12,
      completion_tokens: 4,
      total_tokens: 16
    });
    expect(row.estimated_total_tokens).toBeNull();
    expect(row.runtime_request_id).toBeNull();
    expect(row.runtime_response_id).toBe("chatcmpl-safe");
    expect(JSON.stringify(row)).not.toContain("private prompt");
    expect(JSON.stringify(row)).not.toContain("private email body");
    expect(JSON.stringify(row)).not.toContain("private reply");
  });
});

it("never normalizes unknown/null token counts as zero",()=>{
 expect(normalizeRuntimeUsage({prompt_tokens:null,completion_tokens:"",total_tokens:undefined})).toBeUndefined();
 expect(normalizeRuntimeUsage({prompt_tokens:false})).toBeUndefined();
});
it("does not count cached-result reuse as another inference",async()=>{
 const from=vi.fn();
 await recordAgentUsageEvent({userId:"u",mode:"chat",source:"email_summary",response:{reply:"saved",citations:[],proposedMutations:[],runtimeMetadata:{reused:true,usage:{inputTokens:100,raw:{}}}}},{from} as never);
 expect(from).not.toHaveBeenCalled();
});

it("retains numeric cache-write lifetime details while redacting nested provider text", () => {
  const usage = normalizeRuntimeUsage({ input_tokens: 12000, output_tokens: 10, input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000, cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000, prompt: "private text" } } });
  expect(usage?.raw).toEqual({ input_tokens: 12000, output_tokens: 10, input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000, cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 } } });
  expect(JSON.stringify(usage)).not.toContain("private text");
});