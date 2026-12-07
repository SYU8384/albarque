// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalChange } from "@/lib/server/local-db/changes";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<(change: LocalChange) => void>,
  unsubscribe: vi.fn(),
  user: { id: "00000000-0000-4000-8000-000000000001" } as { id: string } | null
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.user) throw new Error("Authentication required.");
    return mocks.user;
  }
}));
vi.mock("@/lib/server/local-db/changes", () => ({
  subscribeLocalChanges: async (listener: (change: LocalChange) => void) => {
    mocks.listeners.push(listener);
    return mocks.unsubscribe;
  }
}));

import { GET } from "./route";

const USER = "00000000-0000-4000-8000-000000000001";
const change = (table: string, userId = USER): LocalChange => ({ table, type: "INSERT", user_id: userId, new: { id: "row-1" }, old: null });

beforeEach(() => {
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  mocks.listeners.length = 0;
  mocks.unsubscribe.mockReset();
  mocks.user = { id: USER };
});
afterEach(() => vi.unstubAllEnvs());

async function readEvents(reader: ReadableStreamDefaultReader<Uint8Array>, count: number) {
  const decoder = new TextDecoder();
  let text = "";
  while (text.split("\n\n").length <= count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  return text;
}

describe("GET /api/changes", () => {
  it("streams the user's changes to the watched tables only", async () => {
    const controller = new AbortController();
    const response = await GET(new NextRequest("http://localhost/api/changes?tables=email_messages,secrets", { signal: controller.signal }));
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    expect(await readEvents(reader, 1)).toContain("event: ready");

    mocks.listeners[0](change("email_drafts"));
    mocks.listeners[0](change("email_messages", "00000000-0000-4000-8000-0000000000cc"));
    mocks.listeners[0](change("email_messages"));
    const text = await readEvents(reader, 1);
    expect(text).toBe(`event: change\ndata: ${JSON.stringify({ table: "email_messages", eventType: "INSERT", new: { id: "row-1" } })}\n\n`);

    controller.abort();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("needs a known table", async () => {
    const response = await GET(new NextRequest("http://localhost/api/changes?tables=auth_users"));
    expect(response.status).toBe(400);
    expect(mocks.listeners).toHaveLength(0);
  });

  it("is only served by the desktop app, to its signed-in user", async () => {
    vi.stubEnv("ALBARQUE_DATABASE", "");
    expect((await GET(new NextRequest("http://localhost/api/changes?tables=email_messages"))).status).toBe(404);
    vi.stubEnv("ALBARQUE_DATABASE", "local");
    mocks.user = null;
    expect((await GET(new NextRequest("http://localhost/api/changes?tables=email_messages"))).status).toBe(401);
  });
});
