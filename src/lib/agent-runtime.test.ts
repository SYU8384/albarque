vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
vi.mock("./server/llm-routing",()=>({
 LlmCallFailure:class extends Error {constructor(public code:string){super(code);}},
 runWithLlmRouting:async(options:{preferredModel?:string;invoke:(selection:unknown)=>Promise<{value:unknown;valid:boolean}>})=>{
  const selection={modelRef:options.preferredModel??"registry/primary",connection:{id:"connection",runtime_ref:"runtime-connection",applied_version:7},model:{id:"registered-model"},routeVersion:3};
  const result=await options.invoke(selection);return {value:result.value,selection};
 }
}));
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOpenClawInput, resolveOpenClawSessionKeyForTest, selectAgentRuntime } from "./agent-runtime";
import { initialWorkspace } from "./sample-workspace";
import type { AgentRequestPayload } from "./types";

afterEach(() => {
  vi.restoreAllMocks();
});

function findFetchCall(urlSuffix: string) {
  return vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith(urlSuffix));
}

describe("agent runtime selection", () => {
  it("uses product-owned execution by default", () => {
    const runtime = selectAgentRuntime({});

    expect(runtime.id).toBe("native");
  });

  it("does not fall back to direct MiniMax when OpenClaw is missing", async () => {
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      ALBARQUE_MODEL: "minimax-portal/MiniMax-M3"
    });
    const result = await runtime.run({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace
    });

    expect(runtime.id).toBe("openclaw");
    expect(result.setupRequired).toBe(true);
    expect(result.reply).not.toContain("OpenClaw");
    expect(result.error).toBe("OPENCLAW_GATEWAY_URL missing");
  });

  it("returns neutral user-facing copy while preserving gateway diagnostics", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      text: async () => "OpenClaw rejected the model"
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace
    });

    expect(result.reply).toBe("The agent could not respond. Check runtime configuration and try again.");
    expect(result.reply).not.toContain("OpenClaw");
    expect(result.error).toBe("unreachable");
  });

  it("uses OpenClaw when gateway config exists", () => {
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "ws://127.0.0.1:18789"
    });

    expect(runtime.id).toBe("openclaw");
  });

  it("fails closed for user-scoped calls without an OpenClaw binding", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_AGENT_ID: "main"
    });

    const result = await runtime.run(
      {
        mode: "chat",
        userMessage: "What should I do today?",
        workspaceSnapshot: initialWorkspace
      },
      { userId: "user-1" }
    );

    expect(result.reply).toBe("The agent could not respond. Check runtime configuration and try again.");
    expect(result.error).toBe("OpenClaw user binding missing");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes Albarque prompt and payload through OpenClaw input", () => {
    const input = buildOpenClawInput({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace
    });

    expect(input).toContain("Run this Albarque personal manager request.");
    expect(input).toContain("System context:");
    expect(input).toContain("Request payload:");
    expect(input).toContain("What should I do today?");
  });

  it("forbids leaking private workspace or email content into web tool requests", () => {
    const input = buildOpenClawInput({
      mode: "chat",
      userMessage: "Search the web for this.",
      workspaceSnapshot: initialWorkspace
    });

    expect(input).toContain("When using web_search or web_fetch");
    expect(input).toContain("raw email bodies");
    expect(input).toContain("private workspace notes");
    expect(input).toContain("API keys");
    expect(input).toContain("search queries, URLs");
  });

  it("calls the OpenClaw Gateway HTTP chat endpoint with MiniMax M3 by default", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: [],
                memoryWrites: [{ bodyMd: "Remember the user prefers concise sponsor replies.", evidenceQuote: "prefers concise sponsor replies" }]
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });
    const result = await runtime.run(
      {
        mode: "chat",
        userMessage: "Remember this.",
        workspaceSnapshot: initialWorkspace
      },
      {
        userId: "user-1",
        openClawAgentId: "albarque-u-1"
      }
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.example.test/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer token",
          "x-openclaw-model": "registry/primary",
          "x-openclaw-session-key": "agent:albarque-u-1:user:user-1:chat"
        })
      })
    );
    const chatCall = findFetchCall("/v1/chat/completions");
    expect(chatCall).toBeDefined();
    expect(JSON.parse(String((chatCall?.[1] as RequestInit).body)).model).toBe("openclaw/albarque-u-1");
    expect(result.reply).toBe("Done");
    expect(result.memoryWrites?.[0]?.bodyMd).toContain("concise sponsor replies");
  });

  it("returns normalized token usage metadata from the OpenClaw response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers({ "x-request-id": "req-header-1" }),
      json: async () => ({
        id: "chatcmpl-usage-1",
        usage: {
          prompt_tokens: 101,
          completion_tokens: 23,
          total_tokens: 124,
          prompt: "must not be copied"
        },
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: []
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "Track usage.",
      workspaceSnapshot: initialWorkspace
    });

    expect(result.runtimeMetadata?.usage).toEqual({
      inputTokens: 101,
      outputTokens: 23,
      totalTokens: 124,
      raw: {
        prompt_tokens: 101,
        completion_tokens: 23,
        total_tokens: 124
      }
    });
    expect(result.runtimeMetadata?.usageEstimate).toBeUndefined();
    expect(result.runtimeMetadata?.requestId).toBe("req-header-1");
    expect(result.runtimeMetadata?.responseId).toBe("chatcmpl-usage-1");
    expect(JSON.stringify(result.runtimeMetadata?.usage?.raw)).not.toContain("must not be copied");
  });

  it("returns a low-confidence usage estimate when OpenClaw omits usage metadata", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers({
        "x-openclaw-request-id": "req_estimate_1"
      }),
      json: async () => ({
        response_id: "resp_estimate_1",
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: []
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "Track missing usage.",
      workspaceSnapshot: initialWorkspace
    });

    expect(result.runtimeMetadata?.usage).toBeUndefined();
    expect(result.runtimeMetadata?.usageEstimate).toMatchObject({
      method: "char_ratio_v1",
      confidence: "low"
    });
    expect(result.runtimeMetadata?.usageEstimate?.inputTokens).toBeGreaterThan(0);
    expect(result.runtimeMetadata?.usageEstimate?.outputTokens).toBeGreaterThan(0);
    expect(result.runtimeMetadata?.usageEstimate?.totalTokens).toBe(
      (result.runtimeMetadata?.usageEstimate?.inputTokens ?? 0) +
      (result.runtimeMetadata?.usageEstimate?.outputTokens ?? 0)
    );
    expect(result.runtimeMetadata?.requestId).toBe("req_estimate_1");
    expect(result.runtimeMetadata?.responseId).toBe("resp_estimate_1");
  });

  it("does not prefetch QMD before chat and leaves retrieval to OpenClaw tools", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ reply: "Done", citations: [], proposedMutations: [] }) } }]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "Recall this from working memory or chat history.",
      workspaceSnapshot: initialWorkspace
    });

    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/tools/invoke"))).toBe(false);
    const chatCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/v1/chat/completions"));
    const prompt = JSON.parse(String((chatCall?.[1] as RequestInit).body)).messages[0].content;
    expect(prompt).toContain("QMD memory_search/memory_get are for working memory");
    expect(prompt).toContain("LCM lcm_grep/lcm_describe/lcm_expand_query");
    expect(prompt).not.toContain("Approved QMD memory context:");
    expect(result.reply).toBe("Done");
    expect(result.runtimeMetadata?.qmd).toBeUndefined();
  });

  it("preserves sanitized runtime-provided QMD and LCM metadata when available", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: [],
                runtimeMetadata: {
                  qmd: {
                    attempted: true,
                    status: "ok",
                    resultCount: 2,
                    sources: [
                      { path: "memory/working/2026/07/2026-07-04.md", score: 0.93 },
                      { path: "/home/user/.cache/qmd/index.sqlite", score: 0.1 }
                    ],
                    toolCalls: ["memory_search", "bad tool name"]
                  },
                  lcm: {
                    attempted: true,
                    status: "ok",
                    toolCalls: ["lcm_grep", "lcm_expand_query"],
                    durationMs: 42
                  }
                }
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "Recall this.",
      workspaceSnapshot: initialWorkspace
    });

    expect(result.runtimeMetadata?.qmd).toEqual({
      attempted: true,
      status: "ok",
      resultCount: 2,
      sources: [
        { path: "memory/working/2026/07/2026-07-04.md", score: 0.93 },
        { score: 0.1 }
      ],
      toolCalls: ["memory_search"]
    });
    expect(result.runtimeMetadata?.lcm).toEqual({
      attempted: true,
      status: "ok",
      toolCalls: ["lcm_grep", "lcm_expand_query"],
      durationMs: 42
    });
  });

  it("does not pre-retrieve QMD memory for non-chat modes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: [],
                emailTriage: {
                  relevance: "useful_work_context",
                  action: "none",
                  evidence: [],
                  reason: "test",
                  summary: "test",
                  suggestedAction: "test",
                  topicSlugs: [],
                  customLabelSlugs: [],
                  flags: []
                }
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });

    await runtime.run({
      mode: "triage_email_event",
      userMessage: "Triage this email",
      workspaceSnapshot: initialWorkspace
    });

    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/tools/invoke"))).toBe(false);
  });

  it("keeps email triage OpenClaw input free of workspace note bodies", () => {
    const input = buildOpenClawInput({
      mode: "triage_email_event",
      userMessage: "Triage this email",
      workspaceSnapshot: {
        ...initialWorkspace,
        notes: [
          {
            id: "private-note",
            title: "MEMORY.md",
            noteType: "memory",
            folderPath: "OpenClaw",
            bodyMd: "PRIVATE_TRIAGE_NOTE_BODY_SHOULD_NOT_LEAK",
            frontmatter: {},
            trustState: "approved",
            tags: [],
            sourceRefs: [],
            updatedAt: "2026-07-04T00:00:00.000Z"
          }
        ],
        contacts: [{ id: "contact-1", label: "PRIVATE_TRIAGE_CONTACT_SHOULD_NOT_LEAK" } as never]
      },
      inboundEmailEvent: {
        userId: "user-1",
        resendEmailId: "resend-message-1",
        routeKey: "route-1",
        messageId: "rfc-message-1",
        from: "sender@example.com",
        to: ["manager@example.com"],
        cc: [],
        bcc: [],
        subject: "Question",
        text: "Can you reply?",
        html: undefined,
        references: [],
        receivedAt: "2026-07-04T00:00:00.000Z",
        attachments: [],
        verificationMatched: false
      }
    });

    expect(input).toContain("email triage classifier");
    expect(input).toContain("Can you reply?");
    expect(input).not.toContain("PRIVATE_TRIAGE_NOTE_BODY_SHOULD_NOT_LEAK");
    expect(input).not.toContain("PRIVATE_TRIAGE_CONTACT_SHOULD_NOT_LEAK");
    expect(input).not.toContain("Approved MEMORY.md");
  });

  it("uses registry routing even when a legacy environment default exists", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Done",
                citations: [],
                proposedMutations: []
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      ALBARQUE_MODEL: "minimax/custom"
    });

    await runtime.run({
      mode: "chat",
      userMessage: "Use the override.",
      workspaceSnapshot: initialWorkspace
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.example.test/v1/chat/completions",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-openclaw-model": "registry/primary"
        })
      })
    );
  });

  it("forwards the user's locale as Accept-Language when locale is zh-CN", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ reply: "好的", citations: [], proposedMutations: [] }) } }]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });
    await runtime.run({
      mode: "chat",
      userMessage: "你好",
      workspaceSnapshot: initialWorkspace,
      locale: "zh-CN"
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.example.test/v1/chat/completions",
      expect.objectContaining({
        headers: expect.objectContaining({
          "Accept-Language": "zh-CN"
        })
      })
    );
  });

  it("does not add Accept-Language when locale is en", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ reply: "ok", citations: [], proposedMutations: [] }) } }]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test"
    });
    await runtime.run({
      mode: "chat",
      userMessage: "hi",
      workspaceSnapshot: initialWorkspace,
      locale: "en"
    });
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers["Accept-Language"]).toBeUndefined();
  });

  it("normalizes nested fenced JSON replies from the OpenClaw Gateway", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: [
                  "```json",
                  JSON.stringify({
                    reply: "Readable manager reply.",
                    citations: ["notes.TOOLS.md"],
                    proposedMutations: []
                  }),
                  "```"
                ].join("\n"),
                citations: [],
                proposedMutations: []
              })
            }
          }
        ]
      })
    } as Response);
    const runtime = selectAgentRuntime({
      ALBARQUE_AGENT_RUNTIME: "openclaw",
      OPENCLAW_GATEWAY_URL: "https://gateway.example.test",
      OPENCLAW_GATEWAY_TOKEN: "token"
    });

    const result = await runtime.run({
      mode: "chat",
      userMessage: "hi",
      workspaceSnapshot: initialWorkspace
    });

    expect(result.reply).toBe("Readable manager reply.");
    expect(result.citations).toEqual(["notes.TOOLS.md"]);
  });
});

describe("chat session key", () => {
  it("uses a fixed 'user:{id}:chat' key for chat mode", () => {
    const key = resolveOpenClawSessionKeyForTest(
      { mode: "chat" } as unknown as AgentRequestPayload,
      { userId: "u1" }
    );
    expect(key).toBe("user:u1:chat");
  });

  it("keeps the dynamic session key for non-chat modes", () => {
    const key = resolveOpenClawSessionKeyForTest(
      { mode: "inbox", activeSessionId: "s1" } as unknown as AgentRequestPayload,
      { userId: "u1" }
    );
    expect(key).toBe("user:u1:session:s1");
  });

  it("uses 'user:unknown:chat' for chat mode when userId is missing", () => {
    const key = resolveOpenClawSessionKeyForTest({ mode: "chat" } as unknown as AgentRequestPayload);
    expect(key).toBe("user:unknown:chat");
  });
});

describe("email background session isolation", () => {
  it.each(["triage_email_event", "process_email_event"] as const)("gives %s a fresh session for each attempt", (mode) => {
    const payload = { mode, userMessage: "email", workspaceSnapshot: initialWorkspace, inboundEmailEvent: { messageId: "same-email" } } as AgentRequestPayload;
    const first = resolveOpenClawSessionKeyForTest(payload, { userId: "u1" });
    const second = resolveOpenClawSessionKeyForTest(payload, { userId: "u1" });
    expect(first).toMatch(/^user:u1:background:/);
    expect(second).not.toBe(first);
  });
  it("bounds drafting context and excludes unrelated workspace records and duplicate HTML", () => {
    const input = buildOpenClawInput({
      mode: "process_email_event", userMessage: "Draft a reply in Japanese; preserve revision feedback.",
      workspaceSnapshot: { ...initialWorkspace, tasks: [{ title: "UNRELATED_TASK" } as never], emailDrafts: [{ body: "UNRELATED_DRAFT" } as never], sessions: [{ title: "UNRELATED_SESSION" } as never] },
      inboundEmailEvent: { userId: "u1", resendEmailId: "", routeKey: "", messageId: "same-email", references: [], receivedAt: "2026-10-13T00:00:00Z", verificationMatched: false, cc: [], bcc: [], from: "sender@example.com", to: ["owner@example.com"], subject: "Reply", text: "SOURCE_START" + "あ".repeat(100000) + "REVISION_FEEDBACK_END", html: "DUPLICATE_HTML", attachments: [] } as AgentRequestPayload["inboundEmailEvent"],
    });
    expect(new TextEncoder().encode(input).byteLength).toBeLessThanOrEqual(32768);
    expect(input).toContain("SOURCE_START");
    expect(input).toContain("REVISION_FEEDBACK_END");
    expect(input).toContain("Japanese");
    for (const excluded of ["UNRELATED_TASK", "UNRELATED_DRAFT", "UNRELATED_SESSION", "DUPLICATE_HTML"]) expect(input).not.toContain(excluded);
  });
});

it("keeps JSON-escaped drafting evidence bounded without losing the source tail", () => {
  const input = buildOpenClawInput({ mode: "process_email_event", userMessage: "Revise the reply", workspaceSnapshot: initialWorkspace,
    inboundEmailEvent: { userId: "u1", resendEmailId: "", routeKey: "", messageId: "email-1", references: [], receivedAt: "2026-10-13T00:00:00Z", verificationMatched: false, cc: [], bcc: [], from: "sender@example.com", to: [], subject: "Reply", text: "BEGIN" + "\n\t\u0001".repeat(20000) + "USER_REVISION_TAIL", attachments: [] } });
  expect(new TextEncoder().encode(input).byteLength).toBeLessThanOrEqual(32768);
  expect(input).toContain("USER_REVISION_TAIL");
});

it.each([true, false])("forwards the authoritative conversation naming request (%s) to OpenClaw", requested => {
  const input = buildOpenClawInput({ mode: "chat", userMessage: "Draft a meeting email", conversationTitleRequested: requested, workspaceSnapshot: initialWorkspace });
  expect(JSON.parse(input.split("Request payload:\n")[1]).conversationTitleRequested).toBe(requested);
});
