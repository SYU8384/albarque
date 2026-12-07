// @vitest-environment node
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import { subscribeLocalChanges, type LocalChange } from "./changes";
import { openLocalDatabase, type LocalDatabase } from "./database";

/** Phase 4g: committed row changes reach subscribers through the database's own notifications. */
let database: LocalDatabase;
const store = globalThis as typeof globalThis & { __albarqueChangeHub?: unknown };

beforeAll(async () => {
  store.__albarqueChangeHub = undefined;
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
}, 120_000);

afterAll(async () => {
  store.__albarqueChangeHub = undefined;
  await database?.close();
});

async function collect(work: () => Promise<unknown>) {
  const seen: LocalChange[] = [];
  const stop = await subscribeLocalChanges((change) => seen.push(change), async () => database);
  try {
    await work();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    stop();
  }
  return seen;
}

const insertMessage = (id: string, references: string[] = []) => database.pg.query(
  `insert into public.email_messages (id, user_id, route_key, resend_email_id, sender, subject, message_id, received_at, text_body, references_header)
   values ($1, $2, 'k', $3, 'a@example.test', 'Hello', $4, now(), 'private body', $5)`,
  [id, LOCAL_USER_ID, randomUUID(), `<${id}@example.test>`, references]
);

describe("local change notifications", () => {
  it("announce a new message with the columns the inbox filters on, never its body", async () => {
    const id = randomUUID();
    const seen = await collect(() => insertMessage(id));
    const change = seen.find((item) => item.table === "email_messages");
    expect(change).toMatchObject({ type: "INSERT", user_id: LOCAL_USER_ID, old: null, new: { id, message_id: `<${id}@example.test>` } });
    expect(Object.keys(change!.new!).sort()).toEqual(["account_id", "gmail_thread_id", "id", "in_reply_to", "message_id", "provider", "references_header"].filter((key) => key in change!.new!).sort());
    expect(JSON.stringify(change)).not.toContain("private body");
  });

  it("announce updates and deletes", async () => {
    const id = randomUUID();
    await insertMessage(id);
    const seen = await collect(async () => {
      await database.pg.query("update public.email_messages set subject = 'Changed' where id = $1", [id]);
      await database.pg.query("delete from public.email_messages where id = $1", [id]);
    });
    expect(seen.filter((item) => item.table === "email_messages").map((item) => item.type)).toEqual(["UPDATE", "DELETE"]);
    expect(seen.at(-1)).toMatchObject({ old: { id }, new: null });
  });

  it("say nothing for a change that rolls back", async () => {
    const seen = await collect(() => database.pg.transaction(async (tx) => {
      await tx.query(`insert into public.email_messages (user_id, route_key, resend_email_id, sender, subject, message_id, received_at)
        values ($1, 'k', $2, 'a@example.test', 'Gone', '<gone@example.test>', now())`, [LOCAL_USER_ID, randomUUID()]);
      await tx.rollback();
    }));
    expect(seen).toEqual([]);
  });

  it("drop the extra columns when a long References header would overflow the notification", async () => {
    const id = randomUUID();
    const references = Array.from({ length: 200 }, (_, index) => `<reference-${index}-${"x".repeat(40)}@example.test>`);
    const seen = await collect(() => insertMessage(id, references));
    expect(seen.find((item) => item.table === "email_messages")?.new).toEqual({ id });
  });
});
