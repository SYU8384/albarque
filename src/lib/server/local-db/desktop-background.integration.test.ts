// @vitest-environment node
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import { openLocalDatabase, type LocalDatabase } from "./database";

// Migration 0003: scheduled sends on a desktop that was closed at the send time.

let database: LocalDatabase;

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
}, 120_000);

afterAll(async () => {
  await database?.close();
});

beforeEach(async () => {
  await database.pg.exec("delete from public.email_send_queue; delete from public.email_drafts;");
});

type Row = { id: string; state: string; send_at: string; completed_at: string | null };

async function draft() {
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_drafts(user_id, provider, to_email, from_email, subject, summary, suggested_reply, to_emails, draft_kind)
     values ($1, 'gmail', 'a@example.com', 'me@example.com', 'Hello', '', 'Hi', array['a@example.com'], 'new') returning id`,
    [LOCAL_USER_ID]
  );
  return rows[0].id;
}

/** Queues a draft, then moves its send time into the past as if the app had been closed. */
async function overdue(draftId: string, late: string) {
  const { rows } = await database.pg.query<Row>(
    "select * from public.om_enqueue_email_send($1, $2, null, now() + interval '1 hour')",
    [LOCAL_USER_ID, draftId]
  );
  await database.pg.query(
    `update public.email_send_queue set send_at = due.at, undo_until = due.at from (select clock_timestamp() - $2::interval as at) due where id = $1`,
    [rows[0].id, late]
  );
  return rows[0].id;
}

async function claim(id: string) {
  return (await database.pg.query<Row>("select * from public.om_claim_queued_email_send($1)", [id])).rows;
}

async function state(id: string) {
  return (await database.pg.query<Row>("select * from public.email_send_queue where id = $1", [id])).rows[0];
}

describe("overdue scheduled sends", () => {
  it("still sends a message less than two hours late", async () => {
    const id = await overdue(await draft(), "90 minutes");
    expect(await claim(id)).toHaveLength(1);
    expect((await state(id)).state).toBe("claimed");
  });

  it("holds a message more than two hours late instead of sending or cancelling it", async () => {
    const id = await overdue(await draft(), "3 hours");
    expect(await claim(id)).toHaveLength(0);
    const row = await state(id);
    expect(row.state).toBe("held");
    expect(row.completed_at).toBeNull();
  });

  it("sends a held message once the user releases it", async () => {
    const id = await overdue(await draft(), "3 hours");
    await claim(id);
    const released = await database.pg.query<Row>("select * from public.om_release_held_email_send($1, $2)", [LOCAL_USER_ID, id]);
    expect(released.rows[0].state).toBe("pending");
    expect(await claim(id)).toHaveLength(1);
  });

  it("releases only held messages", async () => {
    const id = await overdue(await draft(), "10 minutes");
    await expect(database.pg.query("select * from public.om_release_held_email_send($1, $2)", [LOCAL_USER_ID, id])).rejects.toThrow(/not held/);
  });

  it("keeps a held message as a draft when the user cancels it", async () => {
    const draftId = await draft();
    const id = await overdue(draftId, "3 hours");
    await claim(id);
    await database.pg.query("select * from public.om_cancel_email_send($1, $2)", [LOCAL_USER_ID, id]);
    expect((await state(id)).state).toBe("cancelled");
    const { rows } = await database.pg.query<{ state: string }>("select state::text from public.email_drafts where id = $1", [draftId]);
    expect(rows[0].state).toBe("draft");
  });

  it("retires a held send when the draft is scheduled again, so it cannot go twice", async () => {
    const draftId = await draft();
    const held = await overdue(draftId, "3 hours");
    await claim(held);
    await database.pg.query("select * from public.om_enqueue_email_send($1, $2, null, now() + interval '1 day')", [LOCAL_USER_ID, draftId]);
    expect((await state(held)).state).toBe("cancelled");
    await expect(database.pg.query("select * from public.om_release_held_email_send($1, $2)", [LOCAL_USER_ID, held])).rejects.toThrow(/not held/);
  });
});

describe("desktop notifications", () => {
  it("accepts the desktop app as an update device", async () => {
    const { rows } = await database.pg.query<{ def: string }>(
      "select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'manager_update_devices_transport_check'"
    );
    expect(rows[0].def).toContain("desktop");
  });
});
