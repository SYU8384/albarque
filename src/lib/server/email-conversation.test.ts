import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { loadEmailConversation } from "./email-conversation";
import type { EmailMessageRow } from "./email-service-types";
const source = {
  id: "selected",
  user_id: "owner",
  provider: "gmail",
  gmail_thread_id: "thread",
  message_id: "selected@mail",
  sender: "Hale <hale@example.org>",
  recipients: ["Wu <wu@example.org>"],
  subject: "Research",
  text_body: "Confirm the meeting",
  references_header: [],
  attachment_summaries: [],
  received_at: "2026-10-13T01:00:00Z",
} as EmailMessageRow;
function database(records: EmailMessageRow[], attachments: unknown[] = [], accounts: unknown[] = []) {
  const calls: unknown[][] = [];
  return {
    calls,
    from: (table: string) => {
      let filtered =
        table === "email_messages" ? [...records] : table === "email_accounts" ? [...accounts] : [...attachments];
      const q: any = {
        select: () => q,
        eq: (key: string, value: unknown) => {
          calls.push([table, key, value]);
          filtered = filtered.filter((r: any) => r[key] === value);
          return q;
        },
        in: (key: string, values: unknown[]) => {
          calls.push([table, key, values]);
          filtered = filtered.filter((r: any) => values.includes(r[key]));
          return q;
        },
        overlaps: (key: string, filter: unknown[] | string) => {
          const values: unknown[] = typeof filter === "string" ? JSON.parse("["+filter.slice(1,-1)+"]") : filter;
          calls.push([table, key, values]);
          filtered = filtered.filter((r: any) =>
            (r[key] ?? []).some((v: unknown) => values.includes(v)),
          );
          return q;
        },
        order: () => q,
        range: (start: number, end: number) => {
          filtered = filtered.slice(start, end + 1);
          return q;
        },
        limit: (n: number) => {
          filtered = filtered.slice(0, n);
          return q;
        },
        then: (resolve: Function) =>
          Promise.resolve(resolve({ data: filtered, error: null })),
      };
      return q;
    },
  };
}
it("pages 50 saved sources, includes selected email, and isolates the owner", async () => {
  const records = Array.from({ length: 60 }, (_, i) => ({
    ...source,
    id: `email-${i}`,
    message_id: `${i}@mail`,
  }));
  const db = database([...records, { ...source, user_id: "another-user" }]);
  const first = await loadEmailConversation("owner", source, [], db as any);
  expect(first.nextOffset).toBe(50);
  expect(first.messages).toHaveLength(51);
  expect(first.messages.some((m) => m.id === "selected")).toBe(true);
  const second = await loadEmailConversation(
    "owner",
    source,
    [],
    db as any,
    50,
  );
  expect(second.messages).toHaveLength(11);
  expect(second.nextOffset).toBeUndefined();
  expect(db.calls).toContainEqual(["email_messages", "user_id", "owner"]);
  expect(db.calls).toContainEqual(["email_attachments", "user_id", "owner"]);
});
it("waits for a saved draft to be decrypted before displaying it in the conversation", async () => {
  const draft = { id: "draft-1", message_id: source.id, user_id: "owner", state: "draft" };
  const db = database([source], [draft]);
  const page = await loadEmailConversation("owner", source, [], db as any, 0, true, async row => ({
    id: row.id, kind: "draft", fromLabel: "Owner", fromEmail: "owner@example.invalid", toEmails: [], subject: source.subject,
    bodyText: "Could we move the room?", occurredAt: source.received_at,
  }));
  expect(page.messages).toContainEqual(expect.objectContaining({ id: draft.id, bodyText: "Could we move the room?" }));
});

it("rejects a cross-user source before querying", async () => {
  const db = database([]);
  await expect(
    loadEmailConversation("wrong", source, [], db as any),
  ).rejects.toThrow("ownership");
  expect(db.calls).toEqual([]);
});
it("sanitizes originals and uses only owner-scoped attachment URLs", async () => {
  const db = database(
    [
      {
        ...source,
        html_body:
          '<script>alert(1)</script><img src="cid:photo"><img src="https://tracker.test/a">',
      },
    ],
    [
      {
        id: "image",
        message_id: "selected",
        user_id: "owner",
        filename: "photo.png",
        content_type: "image/png",
        content_id: "photo",
        storage_path: "owned",
      },
      {
        id: "other",
        message_id: "selected",
        user_id: "other",
        filename: "secret.png",
        content_type: "image/png",
        content_id: "secret",
        storage_path: "private",
      },
    ],
  );
  const result = await loadEmailConversation(
    "owner",
    source,
    [],
    db as any,
    0,
    false,
  );
  expect(result.messages[0].bodyHtml).not.toContain("<script");
  expect(result.messages[0].bodyHtml).toContain(
    "/api/email/messages/selected/attachments/image",
  );
  expect(result.messages[0].attachments?.map((a) => a.id)).toEqual(["image"]);
  expect(result.messages[0].hasBlockedRemoteImages).toBe(true);
});
it("does not count failed, sending or unknown drafts as verified replies", async () => {
  const db = database([source]);
  const legacy = [
    "draft",
    "failed",
    "sending",
    "delivery_unknown",
    "sent",
    "delivered",
  ].map((state) => ({
    id: state,
    kind: "sent" as const,
    state: state as any,
    fromLabel: "You",
    fromEmail: "you@example.org",
    toEmails: ["hale@example.org"],
    subject: "Re",
    bodyText: "Reply",
    occurredAt: "2026-10-13T02:00:00Z",
  }));
  const result = await loadEmailConversation(
    "owner",
    source,
    legacy,
    db as any,
  );
  expect(
    result.messages
      .filter((m) => m.id !== source.id && m.source === "stored")
      .map((m) => m.id),
  ).toEqual(["sent", "delivered"]);
});
it("finds header-linked parents, siblings and descendants without subject matching", async () => {
  const root = {
    ...source,
    id: "root",
    gmail_thread_id: null,
    message_id: "root@mail",
  };
  const reply = {
    ...root,
    id: "reply",
    message_id: "reply@mail",
    in_reply_to: "<root@mail>",
  };
  const last = {
    ...root,
    id: "last",
    message_id: "last@mail",
    in_reply_to: "reply@mail",
  };
  const unrelated = { ...root, id: "unrelated", message_id: "unrelated@mail" };
  const db = database([root, reply, last, unrelated]);
  const result = await loadEmailConversation("owner", reply, [], db as any);
  expect(result.messages.map((m) => m.id).sort()).toEqual([
    "last",
    "reply",
    "root",
  ]);
  expect(db.calls.some((c) => c[1] === "subject")).toBe(false);
});

it("opens legacy thread references containing JSON, quotes and commas through the real PostgREST client", async()=>{
 const legacy={...source,gmail_thread_id:null,references_header:['["<parent@mail>","<older@mail>"]']};
 const overlaps:string[][]=[];
 const db=createClient("https://conversation.fixture","fixture-key",{auth:{persistSession:false},global:{fetch:async(input)=>{
  const url=new URL(String(input));const filter=url.searchParams.get("references_header");
  if(filter){
   try {overlaps.push(JSON.parse("["+filter.slice(4,-1)+"]"));}
   catch {return new Response(JSON.stringify({message:"malformed array literal"}),{status:400});}
  }
  return new Response("[]",{headers:{"Content-Type":"application/json"}});
 }}});
 const result=await loadEmailConversation("owner",legacy,[],db as any);
 expect(result.messages.map(m=>m.id)).toEqual(["selected"]);
 expect(overlaps.flat()).toContain(legacy.references_header[0]);
});

it("splits legacy header lookups before the encoded URL reaches the gateway limit", async () => {
  const references = Array.from({ length: 50 }, (_, index) => `[\"<${index}-${"x".repeat(145)}@mail>\"]`);
  const legacy = { ...source, gmail_thread_id: null, references_header: references };
  const overlapRequests: string[] = [];
  const db = createClient("https://conversation.fixture", "fixture-key", {
    auth: { persistSession: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      if (url.href.length > 8192) return new Response("URI too long", { status: 414 });
      const filter = url.searchParams.get("references_header");
      if (filter) overlapRequests.push(filter);
      return new Response("[]", { headers: { "Content-Type": "application/json" } });
    } },
  });
  const result = await loadEmailConversation("owner", legacy, [], db);
  expect(result.messages[0]?.id).toBe(source.id);
  expect(overlapRequests.length).toBeGreaterThan(2);
  const lookedUp = overlapRequests.flatMap(filter => JSON.parse("[" + filter.slice(4, -1) + "]"));
  expect(lookedUp).toEqual(expect.arrayContaining(references));
});

it("loads an exact saved parent across accounts without widening the Gmail thread", async () => {
  const reply = { ...source, account_id: "gmail", in_reply_to: "<forward@mail>" };
  const forward = {
    ...source, id: "forward", account_id: "hollin", provider: "imap",
    gmail_thread_id: null, message_id: "forward@mail", direction: "outgoing",
  } as EmailMessageRow;
  const db = database([
    reply, forward, { ...forward, id: "wrong-owner", user_id: "someone-else" },
    { ...source, id: "foreign-thread", account_id: "hollin", message_id: "unrelated@mail" },
  ], [], [{ id: "hollin", user_id: "owner", email: "you@hollin.example.org" }]);
  const result = await loadEmailConversation("owner", reply, [], db as any);
  expect(result.messages.map(m => m.id)).toEqual(["selected", "forward"]);
  expect(result.messages[1].accountEmail).toBe("you@hollin.example.org");

  const ambiguous = database([reply, forward, { ...forward, id: "duplicate", account_id: "other" }], [], [
    { id: "hollin", user_id: "owner", email: "you@hollin.example.org" },
  ]);
  const unresolved = await loadEmailConversation("owner", reply, [], ambiguous as any);
  expect(unresolved.messages.map(m => m.id)).toEqual(["selected"]);
});

it("deduplicates repeated attachment rows and suppresses empty placeholders when stored content exists", async () => {
  const db = database(
    [source],
    [
      {
        id: "ghost-1",
        message_id: "selected",
        user_id: "owner",
        filename: "paper.docx",
        content_type: "application/vnd.openxmlformats",
        storage_path: null,
      },
      {
        id: "stored-1",
        message_id: "selected",
        user_id: "owner",
        filename: "paper.docx",
        content_type: "application/vnd.openxmlformats",
        storage_path: "user/selected/paper.docx",
      },
      {
        id: "ghost-2",
        message_id: "selected",
        user_id: "owner",
        filename: "paper.docx",
        content_type: "application/vnd.openxmlformats",
        storage_path: null,
      },
    ],
  );
  const result = await loadEmailConversation("owner", source, [], db as any);
  expect(result.messages[0].attachments).toHaveLength(1);
  expect(result.messages[0].attachments?.[0].id).toBe("stored-1");
  expect(result.messages[0].attachments?.[0].downloadUrl).toBe(
    "/api/email/messages/selected/attachments/stored-1",
  );
});

it.each([
  {
    name: "Instagram story recap without bulk metadata",
    sender: "Instagram <stories-recap@mail.instagram.com>",
    subject: "最近のストーリーズを見ましょう",
    text_body: "ストーリーズの1つが24時間以内に期限切れになります。",
    omitted: true,
  },
  {
    name: "retail promotion with a sale countdown",
    subject: "Sale ends Friday: 25% off",
    text_body: "Use coupon code FRIDAY before midnight.",
    gmail_labels: ["CATEGORY_PROMOTIONS"],
    omitted: true,
  },
  {
    name: "weekly digest quoting a past deadline change",
    subject: "Weekly digest",
    text_body: "This week's reading roundup.\n\nOn Tue, Editor <editor@example.org> wrote:\n> The submission deadline has been extended.",
    omitted: true,
  },
  {
    name: "newsletter carrying a deadline change even with a promotions label",
    subject: "Department newsletter",
    text_body: "The submission deadline has been extended to Friday.",
    list_id: "department.example.org",
    gmail_labels: ["CATEGORY_PROMOTIONS"],
    omitted: false,
  },
  {
    name: "Japanese digest announcing a venue change",
    subject: "研究会メルマガ",
    text_body: "来週の研究会の会場が変更になりました。",
    omitted: false,
  },
  {
    name: "Chinese digest announcing an extended deadline",
    subject: "学院每周摘要",
    text_body: "报名截止日期延长到周五。",
    omitted: false,
  },
  {
    name: "account notice sent via a list",
    subject: "Account newsletter",
    text_body: "We detected an unusual sign-in to your account.",
    list_id: "notifications.example.org",
    omitted: false,
  },
  {
    name: "a list header and promotions label without routine content",
    subject: "Fieldwork update",
    text_body: "The fieldwork team has access to the new archive.",
    list_id: "fieldwork.example.org",
    gmail_labels: ["CATEGORY_PROMOTIONS"],
    omitted: false,
  },
])("sets only the Graph callout flag for $name", async ({ name, omitted, ...mail }) => {
  const row = { ...source, ...mail, triage_summary: "Existing saved summary." };
  const db = database([row]);
  const page = await loadEmailConversation("owner", row, [], db as any);
  expect(page.messages).toHaveLength(1);
  expect(page.messages[0]).toMatchObject({ id: source.id, summary: "Existing saved summary." });
  expect(page.messages[0].omitGraphSummary).toBe(omitted ? true : undefined);
});

it("automatically unifies related topic threads with the same correspondent without duplicate summary generation", async () => {
  const raThread: EmailMessageRow = {
    ...source,
    id: "ra-july23",
    gmail_thread_id: "thread-ra",
    message_id: "ra-july23@mail",
    sender: "Daichi Morita <morita.daichi@gmail.com>",
    recipients: ["Wen Lin <linwen@gmail.com>"],
    cc: ["Yifan Xu <wenlin2@gmail.com>"],
    subject: "Re: RA in projects on China",
    text_body: "林さん\n人民日報の比較分析は面白いと思います。\n森田",
    triage_summary: "Morita proposes comparing People's Daily coverage using Factiva and Newdata.io.",
    received_at: "2026-07-23T06:14:00Z",
  };
  const contractThread: EmailMessageRow = {
    ...source,
    id: "contract-nov16",
    gmail_thread_id: "thread-contract",
    message_id: "contract-nov16@mail",
    direction: "outgoing",
    sender: "Wen Lin <linwen@gmail.com>",
    recipients: ["Daichi Morita <morita.daichi@gmail.com>"],
    subject: "契約条件の変更について",
    text_body: "森田先生、キラトです。RAの契約条件と勤務時間の変更についてご相談です。",
    triage_summary: "Requests an adjustment to RA contract terms and working hours.",
    received_at: "2026-11-16T02:00:00Z",
  };
  const unrelatedPromo: EmailMessageRow = {
    ...source,
    id: "promo",
    gmail_thread_id: "thread-promo",
    message_id: "promo@mail",
    sender: "Store <deals@store.example.org>",
    recipients: ["Wen Lin <linwen@gmail.com>"],
    subject: "Sale ends Friday: 25% off",
    text_body: "Use coupon code FRIDAY before midnight.",
    gmail_labels: ["CATEGORY_PROMOTIONS"],
    received_at: "2026-11-15T00:00:00Z",
  };
  const sameSenderDifferentTopic: EmailMessageRow = {
    ...raThread,
    id: "dinner",
    gmail_thread_id: "thread-dinner",
    message_id: "dinner@mail",
    subject: "Family dinner schedule",
    text_body: "Could we move dinner to Saturday?",
    triage_summary: null,
  };
  const db = database([raThread, contractThread, unrelatedPromo, sameSenderDifferentTopic]);
  const page = await loadEmailConversation("owner", raThread, [], db as any);
  expect(page.messages.map((m) => m.id)).toEqual(["ra-july23", "contract-nov16"]);
  expect(page.messages.find((m) => m.id === "ra-july23")?.relatedTopic).toBeUndefined();
  expect(page.messages.find((m) => m.id === "contract-nov16")).toMatchObject({
    id: "contract-nov16",
    relatedTopic: true,
    threadKey: "gmail:thread-contract",
    summary: "Requests an adjustment to RA contract terms and working hours.",
  });
});

it("resolves degraded attachment filenames using another same-owner row with the same content_sha256", async () => {
  const cleanFilename = "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx";
  const sha = "5a161c2eb0c7ea8e6c9f28d6c204accf87791b3a5bd5587d6721c097fdb001c9";
  const attachments = [
    {
      id: "att-garbled",
      user_id: "owner",
      message_id: source.id,
      filename: "?????02_??????? ?RA???????.xlsx",
      content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content_id: null,
      storage_path: "owner/att-garbled.xlsx",
      size_bytes: 73300,
      provider_attachment_id: "prov-garbled",
      content_sha256: sha,
    },
    {
      id: "att-clean-other",
      user_id: "owner",
      message_id: "other-message-id",
      filename: cleanFilename,
      content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content_id: null,
      storage_path: "owner/att-clean-other.xlsx",
      size_bytes: 73300,
      provider_attachment_id: "prov-clean",
      content_sha256: sha,
    },
  ];
  const db = database([source], attachments);
  const page = await loadEmailConversation("owner", source, [], db as any);
  expect(page.messages).toHaveLength(1);
  expect(page.messages[0].attachments).toEqual([
    expect.objectContaining({
      id: "att-garbled",
      filename: cleanFilename,
      downloadUrl: `/api/email/messages/${source.id}/attachments/att-garbled`,
    }),
  ]);
});
