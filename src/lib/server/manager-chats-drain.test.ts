// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ chat: vi.fn(), tasks: vi.fn() }));
vi.mock("./manager-chat-runs", () => ({ processManagerChatRun: m.chat }));
vi.mock("./agent-background-tasks", () => ({ processAgentTaskBatch: m.tasks }));
import { drainManagerChats, runManagerChatRecovery } from "./manager-chats-drain";

beforeEach(() => { m.chat.mockReset().mockResolvedValue({ processed: 0 }); m.tasks.mockReset().mockResolvedValue({ processed: 2 }); });

it("advances background tasks only when no chat was waiting", async () => {
  expect(await runManagerChatRecovery()).toEqual({ processed: 0, background: { processed: 2 } });
  expect(m.tasks).toHaveBeenCalledExactlyOnceWith();
});

it("gives the tick to a waiting chat", async () => {
  m.chat.mockResolvedValue({ processed: 1 });
  expect(await runManagerChatRecovery()).toEqual({ processed: 1, background: { processed: 0 } });
  expect(m.tasks).not.toHaveBeenCalled();
});

it("counts chats and tasks for the heartbeat", async () => {
  expect(await drainManagerChats()).toEqual({ processed: 2 });
  m.chat.mockResolvedValue({ processed: 1 });
  expect(await drainManagerChats()).toEqual({ processed: 1 });
});

it("lets a claim failure surface so the heartbeat records it", async () => {
  m.chat.mockRejectedValue(new Error("CHAT_CLAIM_UNAVAILABLE"));
  await expect(drainManagerChats()).rejects.toThrow("CHAT_CLAIM_UNAVAILABLE");
});
