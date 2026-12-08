import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase-browser", () => ({ createSupabaseBrowserClient: mocks.createClient }));

import { watchDatabaseChanges } from "./database-changes";

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data = "{}") {
    for (const listener of this.listeners.get(type) ?? []) listener(new MessageEvent(type, { data }));
  }
  close() { this.closed = true; }
}

beforeEach(() => {
  mocks.createClient.mockReset();
  FakeEventSource.last = undefined;
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("watchDatabaseChanges in the desktop app", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1"));

  it("streams the watched tables and routes each change by table and kind", () => {
    const messages = vi.fn(), attentionUpdates = vi.fn(), status = vi.fn();
    const stop = watchDatabaseChanges("inbox", "user-1", [
      { table: "email_messages", onChange: messages },
      { table: "today_project_attention_changes", event: "UPDATE", onChange: attentionUpdates }
    ], status);
    const source = FakeEventSource.last!;
    expect(source.url).toBe("/api/changes?tables=email_messages%2Ctoday_project_attention_changes");
    expect(mocks.createClient).not.toHaveBeenCalled();

    source.emit("ready");
    expect(status).toHaveBeenLastCalledWith(true);
    source.emit("change", JSON.stringify({ table: "email_messages", eventType: "DELETE", old: { id: "m1" } }));
    source.emit("change", JSON.stringify({ table: "today_project_attention_changes", eventType: "INSERT" }));
    source.emit("change", JSON.stringify({ table: "today_project_attention_changes", eventType: "UPDATE" }));
    source.emit("change", "not json");
    expect(messages).toHaveBeenCalledWith({ table: "email_messages", eventType: "DELETE", old: { id: "m1" } });
    expect(attentionUpdates).toHaveBeenCalledTimes(1);

    source.emit("error");
    expect(status).toHaveBeenLastCalledWith(false);
    stop();
    expect(source.closed).toBe(true);
    source.emit("change", JSON.stringify({ table: "email_messages", eventType: "INSERT" }));
    expect(messages).toHaveBeenCalledTimes(1);
  });
});

describe("watchDatabaseChanges in a hosted build", () => {
  it("subscribes a Supabase channel filtered to the user", () => {
    const channel = { on: vi.fn(), subscribe: vi.fn() };
    channel.on.mockReturnValue(channel);
    const removeChannel = vi.fn();
    mocks.createClient.mockReturnValue({ channel: vi.fn(() => channel), removeChannel });
    const onChange = vi.fn(), status = vi.fn();
    const stop = watchDatabaseChanges("queue", "user-1", [{ table: "email_action_jobs", onChange }], status);

    expect(channel.on).toHaveBeenCalledWith("postgres_changes", { event: "*", schema: "public", table: "email_action_jobs", filter: "user_id=eq.user-1" }, expect.any(Function));
    channel.on.mock.calls[0][2]({ table: "email_action_jobs", eventType: "INSERT" });
    expect(onChange).toHaveBeenCalled();
    channel.subscribe.mock.calls[0][0]("SUBSCRIBED");
    expect(status).toHaveBeenCalledWith(true);
    stop();
    expect(removeChannel).toHaveBeenCalledWith(channel);
    expect(FakeEventSource.last).toBeUndefined();
  });
});

describe("watchDatabaseChanges in the product guide", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1"));
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("doesn't contact the server from the guide's frame, which may not", () => {
    window.history.replaceState(null, "", "/ja/product-guide");
    const stop = watchDatabaseChanges("inbox", "user-1", [{ table: "email_messages", onChange: vi.fn() }]);
    expect(FakeEventSource.last).toBeUndefined();
    stop();
  });
});
