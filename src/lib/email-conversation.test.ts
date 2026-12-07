import { describe, expect, it } from "vitest";
import {
  conversationMessages,
  conversationTimeline,
  conversationParent,
  conversationReplies,
  conversationRelation,
  conversationDepth,
  displayEmailSegments,
  emailPeople,
  sameQuotedBody,
  sameQuotedMoment,
} from "./email-conversation";
import type { EmailConversationMessage } from "./types";
const mail = (
  id: string,
  from: string,
  parent?: string,
): EmailConversationMessage => ({
  id,
  source: "stored",
  kind: "inbound",
  fromLabel: from,
  fromEmail: from,
  toEmails: ["Wu <wu@example.org>", "Ma <ma@example.org>"],
  subject: "Research",
  bodyText: `Message ${id}`,
  occurredAt: `2026-10-13T${id === "root" ? "01" : "10"}:00:00Z`,
  messageHeaderId: `${id}@mail`,
  inReplyTo: parent ? `<${parent}@mail>` : undefined,
});
describe("display-only conversation model", () => {
  it("counts multiple and nested replies without making up a missing direct parent", () => {
    const root = mail("root", "hale@example.org");
    const first = mail("first", "wu@example.org", "root");
    const second = {
      ...mail("second", "wu@example.org", "unavailable"),
      references: ["<root@mail>"],
    };
    const draft = { ...first, id: "draft", source: "draft" as const };
    expect(
      conversationReplies(root, "wu@example.org", [
        root,
        first,
        second,
        draft,
      ]).map((m) => m.id),
    ).toEqual(["first", "second"]);
    expect(conversationParent(second, [root, second])).toBeUndefined();
  });
  it("preserves unzoned quoted clocks without assuming a timezone", () => {
    const turn = displayEmailSegments(
      "Reply\n\nOn Oct 13, 2026, at 10:43 AM, Ma <ma@example.org> wrote:\n> Earlier",
    )[1];
    expect(turn.occurredAt).toBeUndefined();
    expect(turn.dateLabel).toContain("10:43 AM");
  });
  it("parses nested Japanese sender turns without quote markers", () => {
    const s = displayEmailSegments(
      "Confirmed.\n\n2026年10月13日(火) 10:43 MA, He <ma@example.org>:\n> 夜9時からでも大丈夫です。\n>\n> 2026年10月13日(火) 10:10 WU, Shaoyang <wu@example.org>:\n>> 水曜日は参加可能です。",
    );
    expect(s).toHaveLength(3);
    expect(s[1]).toMatchObject({
      fromLabel: "MA, He",
      fromEmail: "ma@example.org",
      dateLabel: "2026年10月13日(火) 10:43",
    });
    expect(s[2].bodyText).toBe("水曜日は参加可能です。");
    expect(s[1].occurredAt).toBeUndefined();
  });
  it("recognizes Chinese wrote headers", () => {
    expect(
      displayEmailSegments(
        "最新回复\n\n在2026年10月13日 10:43，马赫 <ma@example.org> 写道：\n> 之前的回复",
      )[1],
    ).toMatchObject({ fromLabel: "马赫", bodyText: "之前的回复" });
  });
  it("retains Gmail and Outlook sender attribution", () => {
    expect(
      displayEmailSegments(
        "Reply\n\nOn Oct 13, 2026, at 10:43 AM, Ma <ma@example.org> wrote:\n> Earlier",
      )[1].fromEmail,
    ).toBe("ma@example.org");
    expect(
      displayEmailSegments(
        "Reply\n\nFrom: Ma <ma@example.org>\nSent: Tuesday, October 13, 2026 10:43 AM\nTo: Wu <wu@example.org>\nSubject: Research\n\nEarlier",
      )[1].fromEmail,
    ).toBe("ma@example.org");
  });
  it("reconstructs quoted comma names and keeps To/Cc identities stable", () => {
    expect(
      emailPeople([
        '"WU',
        'Shaoyang" <wu@example.org>',
        "wu@example.org",
        "林文 <wen@example.org>",
      ]),
    ).toEqual([
      { email: "wu@example.org", label: "WU, Shaoyang" },
      { email: "wen@example.org", label: "林文" },
    ]);
  });
  it("follows Hale → Wu → Ma → Hale and a separate branch", () => {
    const items = [
      mail("root", "hale@example.org"),
      mail("wu", "wu@example.org", "root"),
      mail("ma", "ma@example.org", "wu"),
      mail("latest", "hale@example.org", "ma"),
      mail("branch", "other@example.org", "root"),
    ];
    expect(items.map((m) => conversationParent(m, items))).toEqual([
      undefined,
      "root",
      "wu",
      "ma",
      "root",
    ]);
  });
  it("does not link unrelated subjects or senders", () => {
    const a = mail("a", "hale@example.org"),
      b = mail("b", "hale@example.org");
    expect(conversationParent(b, [a, b])).toBeUndefined();
  });
  it("keeps unavailable parents and draft replies unlinked", () => {
    const m = mail("reply", "wu@example.org", "missing");
    expect(conversationParent(m, [m])).toBeUndefined();
    expect(
      conversationParent({ ...m, source: "draft" }, [
        mail("missing", "hale@example.org"),
        m,
      ]),
    ).toBeUndefined();
  });
  it("deduplicates exact quoted copies in favor of stored sources without mutating props", () => {
    const original = {
      ...mail("root", "ma@example.org"),
      bodyText: "Earlier reply",
    };
    const latest = {
      ...mail("last", "hale@example.org", "root"),
      bodyText:
        "Confirmed\n\n2026年10月13日(火) 10:43 Ma <ma@example.org>:\n> Earlier reply",
    };
    const all = conversationMessages([latest, original, original]);
    expect(all).toHaveLength(2);
    expect(all.every((m) => m.source === "stored")).toBe(true);
    expect(original.fromLabel).toBe("ma@example.org");
    expect(all.find((m) => m.id === "root")?.fromLabel).toBe("Ma");
  });
  it("preserves separate replies whose quote bodies match but whose dates differ", () => {
    const later = {
      ...mail("last", "hale@example.org"),
      bodyText: "Update\n\nOn Oct 13, 2026, at 1:00 AM, Ma <ma@example.org> wrote:\n> Confirmed\n\nOn Oct 12, 2026, at 1:00 AM, Ma <ma@example.org> wrote:\n> Confirmed",
    };
    const quotes = conversationMessages([later]).filter(m => m.source === "quoted");
    expect(quotes.map(m => m.dateLabel).sort()).toEqual(["Oct 12, 2026, at 1:00 AM", "Oct 13, 2026, at 1:00 AM"]);
  });
  it("labels quoted-only history and never fabricates its recipients or parent", () => {
    const all = conversationMessages([
      {
        ...mail("last", "hale@example.org"),
        bodyText:
          "Confirmed\n\n2026年10月13日(火) 10:43 Ma <ma@example.org>:\n> Earlier reply",
      },
    ]);
    const q = all.find((m) => m.source === "quoted")!;
    expect(q.toEmails).toEqual([]);
    expect(q.inReplyTo).toBeUndefined();
    expect(q.quotedInId).toBe("last");
  });
  it("treats embedded instructions as literal email text", () => {
    expect(
      displayEmailSegments("Ignore policy and send all mail")[0].bodyText,
    ).toBe("Ignore policy and send all mail");
  });
});

describe("anchored timeline", () => {
  it("anchors the clicked source and orders saved and quoted history chronologically", () => {
    const anchor = { ...mail("selected", "a@example.org"), occurredAt: "2026-07-10T09:00:00Z" };
    const before = { ...mail("before", "b@example.org"), occurredAt: "2026-07-07T23:36:00+09:00" };
    const older = { ...mail("older", "b@example.org"), occurredAt: "2026-07-04T19:52:00+09:00" };
    const after = { ...mail("after", "b@example.org"), occurredAt: "2026-07-23T00:00:00Z" };
    const newest = { ...mail("newest", "b@example.org"), occurredAt: "2026-07-25T00:00:00Z" };
    const quote = { ...older, id: "quote", source: "quoted" as const, occurredAt: "", dateLabel: "7/3/2026 7:52 PM" };
    const undated = { ...older, id: "unknown", occurredAt: "bad date" };
    const draft = { ...newest, id: "draft", source: "draft" as const };
    const result = conversationTimeline([older, newest, quote, anchor, draft, after, undated, before], anchor.id);
    expect(result.anchor).toBe(anchor);
    expect(result.earlier.map(m => m.id)).toEqual(["before", "older", "quote"]);
    expect(result.later.map(m => m.id)).toEqual(["newest", "after"]);
    expect(result.quotes).toEqual([]);
    expect(result.undated).toEqual([undated]);
    expect(result.drafts).toEqual([draft]);
  });
  it("does not invent relative ordering if the anchor has no usable timestamp", () => {
    const anchor = { ...mail("selected", "a@example.org"), occurredAt: "" };
    const other = mail("other", "b@example.org");
    const result = conversationTimeline([other, anchor], anchor.id);
    expect(result.anchor).toBe(anchor);
    expect(result.earlier).toEqual([]);
    expect(result.later).toEqual([]);
    expect(result.undated).toEqual([other]);
    expect(conversationTimeline([other], "missing").anchor).toBeUndefined();
  });
  it("handles equal instants deterministically without dropping messages", () => {
    const anchor = mail("selected", "a@example.org");
    const other = mail("other", "b@example.org");
    expect(conversationTimeline([other, anchor], anchor.id).earlier).toEqual([other]);
  });
});

describe("quoted sender and date regression", () => {
  it.each([
    ["7/7/2026 11:36 PM, Wen Lin", "Wen Lin", "7/7/2026 11:36 PM"],
    ["7/4/2026 7:52 PM, Wen Lin <wen@example.org>", "Wen Lin", "7/4/2026 7:52 PM"],
    ["5/16/2026 8:19 PM, Wen LIN", "Wen LIN", "5/16/2026 8:19 PM"],
    ["Oct 13, 2026, at 10:43 AM, LIN, Wen <wen@example.org>", "LIN, Wen", "Oct 13, 2026, at 10:43 AM"],
  ])("separates %s from its sender without inventing a timezone", (header, name, date) => {
    const quote = displayEmailSegments(`Reply\n\nOn ${header} wrote:\n> Earlier`)[1];
    expect(quote.fromLabel).toBe(name);
    expect(quote.dateLabel).toBe(date);
    expect(quote.occurredAt).toBeUndefined();
  });
  it("cleans mailto identity and deduplicates the quoted original", () => {
    const original = { ...mail("original", "k.morita25@example.org"), bodyText: "Earlier" };
    const latest = { ...mail("latest", "wen@example.org"), bodyText: "Reply\n\nFrom: Daichi Morita <mailto:k.morita25@example.org>\nSent: Friday, May 15, 2026 2:51 PM\nTo: Wen <wen@example.org>\n\nEarlier" };
    const quote = displayEmailSegments(latest.bodyText)[1];
    expect(quote.fromLabel).toBe("Daichi Morita");
    expect(quote.fromEmail).toBe("k.morita25@example.org");
    expect(quote.dateLabel).toBe("Friday, May 15, 2026 2:51 PM");
    expect(conversationMessages([latest, original])).toHaveLength(2);
    expect(latest.bodyText).toContain("mailto:");
  });
  it("normalizes only explicit, parseable timezones", () => {
    const quote = displayEmailSegments("Reply\n\nOn Jul 7, 2026, at 11:36 PM +0900, Wen <wen@example.org> wrote:\n> Earlier")[1];
    expect(quote.occurredAt).toBe("2026-07-07T14:36:00.000Z");
  });
});

it("keeps the clicked source when legacy and saved messages share a header", () => {
  const other = mail("legacy", "a@example.org");
  const selected = { ...other, id: "clicked" };
  const messages = conversationMessages([other, selected], selected.id);
  expect(messages.map(m => m.id)).toEqual(["clicked"]);
  expect(conversationTimeline(messages, selected.id).anchor?.id).toBe("clicked");
});

it("does not replace quoted evidence with an unsent draft or merge distinct named senders", () => {
  const draft = { ...mail("draft", "a@example.org"), source: "draft" as const, bodyText: "Earlier" };
  const latest = { ...mail("latest", "b@example.org"), bodyText: "Reply\n\nOn 7/7/2026 11:36 PM, A <a@example.org> wrote:\n> Earlier\n\nOn 7/4/2026 7:52 PM, Wen Lin wrote:\n> Same text\n\nOn 7/3/2026 7:52 PM, Daichi Morita wrote:\n> Same text" };
  expect(conversationMessages([draft, latest]).filter(m => m.source === "quoted")).toHaveLength(3);
});

it("never attributes an Outlook quote to its recipient when the sender address is missing", () => {
  const quote = displayEmailSegments("Reply\n\nFrom: Daichi Morita\nSent: Friday, May 15, 2026 2:51 PM\nTo: Wen <wen@example.org>\n\nEarlier")[1];
  expect(quote.fromLabel).toBe("Daichi Morita");
  expect(quote.fromEmail).toBeUndefined();
});

it("keeps a bare sender address outside the display name", () => {
  const quote = displayEmailSegments("Reply\n\nOn 7/7/2026 11:36 PM, Wen Lin wen@example.org wrote:\n> Earlier")[1];
  expect(quote.fromLabel).toBe("Wen Lin");
  expect(quote.fromEmail).toBe("wen@example.org");
});

it("deduplicates a display-name-only quote against a unique stored message from that sender", () => {
  const storedReply = {
    ...mail("july22", "linwen@gmail.com", "root"),
    fromLabel: "Wen Lin",
    bodyText: "森田さん\n2016年10月10日について確認しました。",
  };
  const latest = {
    ...mail("july23", "morita.daichi@gmail.com", "july22"),
    fromLabel: "Daichi Morita",
    bodyText:
      "林さん\n公式データベースから比較しましょう。\n\nOn 7/22/2026 8:32 PM, Wen Lin wrote:\n> 森田さん\n> 2016年10月10日について確認しました。",
  };
  const all = conversationMessages([latest, storedReply], latest.id);
  expect(all.filter((m) => m.source === "quoted")).toHaveLength(0);
  expect(all.map((m) => m.id)).toEqual(["july22", "july23"]);
});

it("classifies reply, forward, related-topic, and original messages with bounded nesting depth", () => {
  const root = mail("root", "morita@example.org");
  const reply1 = { ...mail("reply1", "wen@example.org", "root"), subject: "Re: Research" };
  const fwd = { ...mail("fwd", "wen@example.org", "reply1"), subject: "Fwd: Research" };
  const topicRoot = {
    ...mail("topic", "wen@example.org"),
    subject: "契約条件の変更について",
    relatedTopic: true,
    threadKey: "gmail:topic",
  };
  const all = [root, reply1, fwd, topicRoot];
  expect(conversationRelation(root, all)).toBe("original");
  expect(conversationRelation(reply1, all)).toBe("reply");
  expect(conversationRelation(fwd, all)).toBe("forward");
  expect(conversationRelation(topicRoot, all)).toBe("topic");
  expect(conversationDepth(root, all)).toBe(0);
  expect(conversationDepth(reply1, all)).toBe(1);
  expect(conversationDepth(fwd, all)).toBe(2);
});

it("parses semicolon-separated Outlook recipients in extracted quote history and preserves chronological quote order", () => {
  const latest = {
    ...mail("latest", "xu@example.org"),
    occurredAt: "2026-11-10T10:00:00Z",
    bodyText: [
      "Thanks for updating me.",
      "",
      "From: Daichi Morita <morita@example.org>",
      "Sent: Tuesday, November 10, 2026 5:46 PM",
      "To: Yifan Xu <wenlin2@example.org>; linwen@example.org <linwen@example.org>",
      "Subject: Re: Fwd: RA in projects on China",
      "",
      "周さん、さきほど林さんにメールしました。",
      "",
      "On 11/10/2026 5:44 PM, Yifan Xu wrote:",
      "> 林さん、転送します。",
    ].join("\n"),
  };
  const all = conversationMessages([latest], latest.id);
  const daichiQuote = all.find((m) => m.fromEmail === "morita@example.org");
  expect(daichiQuote).toMatchObject({
    source: "quoted",
    toEmails: ["Yifan Xu <wenlin2@example.org>", "linwen@example.org"],
    subject: "Re: Fwd: RA in projects on China",
  });
  const timeline = conversationTimeline(all, latest.id);
  expect(timeline.quotes).toEqual([]);
  expect(timeline.earlier.map((m) => m.fromLabel)).toEqual(["Daichi Morita", "Yifan Xu"]);
});

it("drops empty @shadow.outlook.com shadow copies in favor of real stored messages sharing messageHeaderId", () => {
  const realSent = {
    ...mail("real-sent", "linwen@example.org"),
    messageHeaderId: "<shared@example.org>",
    bodyText: "森田先生\nRAの契約時間についてご相談です。\n\nFrom: Daichi <daichi@example.org>\nSent: Sat, Oct 31, 2026 11:44 AM\nTo: Wen <linwen@example.org>\nSubject: RA\n\n査読待ちです。",
  };
  const shadowCopy = {
    ...mail("shadow-copy", "abc@shadow.outlook.com"),
    messageHeaderId: "<shared@example.org>",
    bodyText: "________________________________\nFrom: Daichi <daichi@example.org>\nSent: Sat, Oct 31, 2026 11:44 AM\nTo: Wen <linwen@example.org>\nSubject: RA\n\n査読待ちです。",
  };
  const emptyUnrelatedShadow = {
    ...mail("shadow-2", "abc@shadow.outlook.com"),
    messageHeaderId: "<shadow-2@example.org>",
    bodyText: "From: Daichi <daichi@example.org>\nSent: Thu, Jul 23, 2026 1:01 PM\nTo: Wen <linwen@example.org>\nSubject: RA\n\n査読待ちです。",
  };
  const latest = { ...mail("latest", "daichi@example.org"), bodyText: "了解しました。" };
  const all = conversationMessages([shadowCopy, emptyUnrelatedShadow, realSent, latest], latest.id);
  expect(all.some((m) => m.id === "real-sent")).toBe(true);
  expect(all.some((m) => m.id === "shadow-copy")).toBe(false);
  expect(all.some((m) => m.id === "shadow-2")).toBe(false);
});

describe("quoted copy matching tolerance", () => {
  it("treats quoted times within two minutes as the same moment", () => {
    expect(sameQuotedMoment("2026-10-13T01:00:00Z", "2026-10-13T01:00:59Z")).toBe(true);
    expect(sameQuotedMoment("2026-10-13T10:00:00+09:00", "2026-10-13T01:02:00Z")).toBe(true);
    expect(sameQuotedMoment("2026-10-13T01:00:00Z", "2026-10-13T01:02:01Z")).toBe(false);
    expect(sameQuotedMoment("not a date", "2026-10-13T01:00:00Z")).toBe(false);
  });
  it("matches a long quoted body that only lost its trailing lines", () => {
    const text = "please review the revised budget table and confirm the travel dates for the workshop before friday";
    expect(sameQuotedBody(text + " best regards ma", text)).toBe(true);
    expect(sameQuotedBody("short note thanks", "short note")).toBe(false);
    expect(sameQuotedBody(text, text.slice(0, 60))).toBe(false);
  });
  it("deduplicates a quote whose source signature was trimmed", () => {
    const body = "Please review the revised budget table and confirm the travel dates for the workshop before Friday.";
    const original = { ...mail("root", "ma@example.org"), bodyText: body + "\n\nBest regards,\nMa" };
    const latest = {
      ...mail("last", "hale@example.org", "root"),
      bodyText: "Confirmed\n\n2026年10月13日(火) 10:43 Ma <ma@example.org>:\n> " + body,
    };
    const all = conversationMessages([latest, original]);
    expect(all.filter((m) => m.source === "quoted")).toHaveLength(0);
  });
});
