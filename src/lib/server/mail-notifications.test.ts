// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ notify: vi.fn(), rows: [] as Array<Record<string, unknown>>, filters: [] as unknown[][] }));
vi.mock("./updates-notifications", () => ({ desktopNotifier: () => m.notify }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));

import { notifyNewMail, senderLabel } from "./mail-notifications";

const now = Date.parse("2026-12-08T12:00:00Z");
function db(locale = "en") {
  return {
    from: (table: string) => {
      const query = {
        select: () => query, in: (...args: unknown[]) => { m.filters.push(["in", ...args]); return query; },
        eq: (...args: unknown[]) => { m.filters.push(["eq", ...args]); return query; },
        is: (...args: unknown[]) => { m.filters.push(["is", ...args]); return query; },
        order: () => query,
        maybeSingle: async () => ({ data: { locale }, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === "email_messages" ? m.rows : [], error: null }).then(resolve),
      };
      return query;
    },
  } as never;
}

beforeEach(() => { vi.clearAllMocks(); m.rows = []; m.filters = []; });
afterEach(() => vi.restoreAllMocks());

it("names the sender and subject of one new message and opens it", async () => {
  m.rows = [{ id: "m1", sender: "Dana Lee <dana@example.com>", subject: "Lunch?" }];
  await notifyNewMail("owner", { id: "a", email: "me@example.com" }, [{ messageId: "m1", receivedAt: "2026-12-08T11:55:00Z" }], db(), now);
  expect(m.notify).toHaveBeenCalledExactlyOnceWith({ title: "Dana Lee", body: "Lunch?", url: "/inbox?message=m1" });
  expect(m.filters).toContainEqual(["eq", "triage_disposition", "inbox"]);
  expect(m.filters).toContainEqual(["is", "user_muted_at", null]);
});

it("sums up several messages in the user's language", async () => {
  m.rows = [{ id: "m1", sender: "a@example.com", subject: "One" }, { id: "m2", sender: "b@example.com", subject: "Two" }];
  await notifyNewMail("owner", { id: "a", email: "me@example.com" },
    [{ messageId: "m1", receivedAt: "2026-12-08T11:59:00Z" }, { messageId: "m2", receivedAt: "2026-12-08T11:58:00Z" }], db("ja"), now);
  expect(m.notify).toHaveBeenCalledExactlyOnceWith({ title: "Albarque", body: "me@example.com に 2 件の新着メール", url: "/inbox" });
});

it("stays quiet for catch-up mail, for accounts with notifications off, and when nothing is left in the Inbox", async () => {
  await notifyNewMail("owner", { id: "a", email: "me@example.com" }, [{ messageId: "m1", receivedAt: "2026-12-01T00:00:00Z" }], db(), now);
  await notifyNewMail("owner", { id: "a", email: "me@example.com", notify_new_mail: false }, [{ messageId: "m1", receivedAt: "2026-12-08T11:59:00Z" }], db(), now);
  await notifyNewMail("owner", { id: "a", email: "me@example.com" }, [{ messageId: "m1", receivedAt: "2026-12-08T11:59:00Z" }], db(), now);
  expect(m.notify).not.toHaveBeenCalled();
});

it("shows the address when the sender has no name", () => {
  expect(senderLabel("dana@example.com")).toBe("dana@example.com");
  expect(senderLabel("\"Lee, Dana\" <dana@example.com>")).toBe("Lee, Dana");
});
