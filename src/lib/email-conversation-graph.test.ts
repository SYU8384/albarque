import { describe, it, expect } from "vitest";
import {
  compactConversationGraph,
  temporalConversationGraph,
  conversationCaption,
  conversationFoldSummary,
  conversationStory,
  conversationFoldCaption,
  skipOpeningCourtesy,
} from "./email-conversation-graph";
import type { EmailConversationMessage } from "./types";
const mail = (id: string, parent?: string): EmailConversationMessage => ({
  id,
  source: "stored",
  kind: "inbound",
  fromLabel: id,
  fromEmail: `${id}@test.org`,
  toEmails: [],
  subject: "Thread",
  bodyText:
    "Hello,\nThe meeting is confirmed at 9 PM.\n\nOn Tue, Someone <x@test.org> wrote:\n> Old request",
  occurredAt: "2026-10-13T01:00:00Z",
  messageHeaderId: id,
  inReplyTo: parent,
});
describe("compact conversation graph", () => {
  it("uses saved summaries and excludes quotes from fallback previews", () => {
    expect(
      conversationCaption({
        ...mail("a"),
        summary: "Confirmed meeting at 9 PM.",
      }),
    ).toEqual({ text: "Confirmed meeting at 9 PM.", summary: true });
    expect(conversationCaption(mail("a")).text).toContain(
      "The meeting is confirmed",
    );
    expect(conversationCaption(mail("a")).text).not.toContain("Old request");
  });
  it("has one node per message rather than per recipient", () => {
    const a = {
      ...mail("a"),
      toEmails: Array.from({ length: 30 }, (_, i) => `person${i}@test.org`),
    };
    const graph = compactConversationGraph(
      [a, mail("b", "a"), mail("c", "a")],
      "b",
      [],
      new Set(),
    );
    expect(graph.map((e) => [e.id, e.parent])).toEqual([
      ["a", undefined],
      ["b", "a"],
      ["c", "a"],
    ]);
  });
  it("folds long verified linear paths and restores every email", () => {
    const mails = Array.from({ length: 9 }, (_, i) =>
      mail(String(i), i ? String(i - 1) : undefined),
    );
    const graph = compactConversationGraph(mails, "8", [], new Set());
    expect(graph).toHaveLength(3);
    expect(graph[1].hidden).toHaveLength(7);
    const expanded = compactConversationGraph(
      mails,
      "8",
      [],
      new Set(graph[1].hidden),
    );
    expect(expanded.map((e) => e.id)).toEqual(mails.map((m) => m.id));
  });
  it("never folds a selected message or branching junction", () => {
    const mails = Array.from({ length: 9 }, (_, i) =>
      mail(String(i), i ? String(i - 1) : undefined),
    );
    mails.push(mail("branch", "4"));
    const graph = compactConversationGraph(mails, "2", [], new Set());
    expect(graph.some((e) => e.id === "2")).toBe(true);
    expect(graph.some((e) => e.id === "4")).toBe(true);
    expect(graph.some((e) => e.id === "branch")).toBe(true);
  });
  it("keeps missing roots visible, excludes drafts and does not lose cyclic data", () => {
    const a = mail("a", "absent"),
      b = mail("b", "c"),
      c = mail("c", "b");
    const graph = compactConversationGraph(
      [a, b, c, { ...mail("draft"), source: "draft" }],
      "a",
      [],
      new Set(),
    );
    expect(graph.map((e) => e.id).sort()).toEqual(["a", "b", "c"]);
    expect(graph.find((e) => e.id === "a")?.parent).toBeUndefined();
  });
});

it("rejects unsupported AM/PM claims in stale summaries", () => {
  const source = {
    ...mail("hale"),
    bodyText: "皆さん\n明日の9時よりzoom会議を開きます。\n何若",
    summary: "Hale sets 9am Zoom tomorrow.",
  };
  expect(conversationCaption(source).summary).toBe(false);
  expect(conversationCaption(source).text).toContain("明日の9時");
  expect(
    conversationCaption({
      ...source,
      bodyText: "午後１時から参加できます。",
      summary: "Confirms 1 PM availability.",
    }).summary,
  ).toBe(true);
  expect(
    conversationCaption({
      ...source,
      bodyText: "Meeting at 21:00.",
      summary: "Meeting at 9 PM.",
    }).summary,
  ).toBe(true);
});

it("accepts an explicit Japanese evening qualifier", () => {
  expect(
    conversationCaption({
      ...mail("a"),
      bodyText: "夜の9時でしたら大丈夫です。",
      summary: "9 PM evening works.",
    }).summary,
  ).toBe(true);
});

const dated = (id: string, time: string, parent?: string) => ({ ...mail(id, parent), occurredAt: time });
describe("temporal conversation graph", () => {
  it("orders shuffled cross-branch messages by instant rather than reply depth", () => {
    const mails = [dated("later-root", "2026-10-16T00:00:00Z"),
      dated("child", "2026-10-14T00:00:00Z", "root"),
      dated("root", "2026-10-13T00:00:00Z"),
      dated("branch", "2026-10-15T00:00:00+09:00", "root")];
    const graph = temporalConversationGraph(mails, "child", "root", [], new Set());
    expect(graph.entries.map(e => e.id)).toEqual(["root", "child", "branch", "later-root"]);
    expect(graph.entries.map(e => e.y)).toEqual([48, 228, 408, 588]);
    expect(graph.entries.find(e => e.id === "branch")?.parent).toBe("root");
    expect(graph.entries.find(e => e.id === "later-root")?.parent).toBeUndefined();
    expect(temporalConversationGraph([...mails].reverse(), "child", "root", [], new Set())).toEqual(graph);
  });
  it("places equal instants on the same row in distinct stable lanes", () => {
    const graph = temporalConversationGraph([mail("b", "a"), mail("a")], "b", "a", [], new Set());
    expect(graph.entries[0].y).toBe(graph.entries[1].y);
    expect(Math.abs(graph.entries[0].x - graph.entries[1].x)).toBeGreaterThanOrEqual(360);
  });
  it("keeps unusable clocks outside timed guides and excludes quotes/drafts", () => {
    const graph = temporalConversationGraph([dated("dated", "2026-10-13T00:00:00Z"),
      dated("unknown", ""), { ...mail("quote"), source: "quoted" },
      { ...mail("draft"), source: "draft" }], "dated", "dated", [], new Set());
    expect(graph.entries.map(e => e.id)).toEqual(["dated", "unknown"]);
    expect(graph.entries[1].time).toBeUndefined();
    expect(graph.entries[1].x).toBeGreaterThan(graph.timedWidth);
    expect(graph.untimedCount).toBe(1);
    expect(graph.guides).toHaveLength(1);
  });
  it("marks reversed reply clocks without changing timestamps or inventing links", () => {
    const parent = dated("parent", "2026-10-14T00:00:00Z");
    const child = dated("child", "2026-10-13T00:00:00Z", "parent");
    const missing = dated("missing", "2026-10-15T00:00:00Z", "unavailable");
    const graph = temporalConversationGraph([parent, child, missing], "child", "parent", [], new Set());
    expect(graph.entries[0]).toMatchObject({ id: "child", parent: "parent", timestampConflict: true });
    expect(graph.entries.find(e => e.id === "missing")?.parent).toBeUndefined();
    expect(child.occurredAt).toBe("2026-10-13T00:00:00Z");
  });
  it("protects both opened and inspected messages and gives folds their full date span", () => {
    const mails = Array.from({ length: 12 }, (_, i) => dated(String(i), `2026-10-${String(i + 1).padStart(2, "0")}T00:00:00Z`, i ? String(i - 1) : undefined));
    const graph = temporalConversationGraph(mails, "11", "4", [], new Set());
    expect(graph.entries.some(e => e.id === "4")).toBe(true);
    expect(graph.entries.some(e => e.id === "11")).toBe(true);
    const fold = graph.entries.find(e => e.hidden?.includes("5"))!;
    expect(fold.hidden).toEqual(["5", "6", "7", "8", "9", "10"]);
    expect(fold.time).toBe(Date.parse(mails[5].occurredAt));
    expect(fold.endTime).toBe(Date.parse(mails[10].occurredAt));
    expect(fold.rangeHeight).toBeGreaterThan(150);
    const expanded = temporalConversationGraph(mails, "11", "4", [], new Set(graph.entries.flatMap(e => e.hidden ?? [])));
    expect(expanded.entries.map(e => e.id)).toEqual(mails.map(m => m.id));
  });
  it("does not fold unknown or contradictory time stretches", () => {
    const mails = Array.from({ length: 6 }, (_, i) => dated(String(i), `2026-10-0${i + 1}T00:00:00Z`, i ? String(i - 1) : undefined));
    mails[2].occurredAt = "";
    expect(temporalConversationGraph(mails, "5", "0", [], new Set()).entries.every(e => !e.hidden)).toBe(true);
  });
  it("retains cyclic messages without fabricating a closing edge", () => {
    const graph = temporalConversationGraph([mail("a", "b"), mail("b", "a")], "a", "b", [], new Set());
    expect(graph.entries.map(e => e.id)).toEqual(["a", "b"]);
    expect(graph.entries.filter(e => e.parent)).toHaveLength(1);
  });
});

it("places an undated quoted forward in the graph without treating it as a reply", () => {
  const reply = mail("reply", "missing");
  const quote = { ...mail("forward"), source: "quoted" as const,
    quotedForward: true, quotedInId: reply.id, occurredAt: "" };
  const graph = temporalConversationGraph([reply, quote], reply.id, reply.id, [], new Set());
  expect(graph.entries.find(entry => entry.id === quote.id)).toMatchObject({
    message: quote, x: graph.untimedX,
  });
  expect(graph.entries.find(entry => entry.id === reply.id)?.parent).toBeUndefined();
});

it("shows every saved reply by default with its real parent, including side branches", () => {
  const mails = Array.from({ length: 9 }, (_, i) =>
    dated(String(i), `2026-10-${String(i + 1).padStart(2, "0")}T00:00:00Z`, i ? String(i - 1) : undefined),
  );
  mails.push(dated("side", "2026-10-05T02:00:00Z", "2"));
  const graph = temporalConversationGraph(mails, "8", "8", []);
  expect(graph.entries.map(entry => [entry.id, entry.parent])).toEqual([
    ["0", undefined], ["1", "0"], ["2", "1"], ["3", "2"], ["4", "3"],
    ["side", "2"], ["5", "4"], ["6", "5"], ["7", "6"], ["8", "7"],
  ]);
  expect(graph.entries.find(entry => entry.id === "side")?.x)
    .not.toBe(graph.entries.find(entry => entry.id === "3")?.x);
});

it("groups only adjacent linked actions and keeps unknown times separate", () => {
  const mails = [
    dated("announcement", "2026-10-01T00:00:00Z"),
    dated("forward", "2026-10-02T00:00:00Z"),
    dated("unrelated", "2026-10-03T00:00:00Z"),
    dated("response", "2026-10-04T00:00:00Z", "forward"),
    dated("unknown", "", "response"),
  ];
  const graph = temporalConversationGraph(mails, "response", "response", []);
  const groups = conversationStory(graph.entries, [
    { source: "announcement", target: "forward" },
    { source: "forward", target: "response" },
    { source: "response", target: "unknown" },
  ]);
  expect(groups.map(group => group.map(({ message }) => message.id)))
    .toEqual([["announcement", "forward"], ["unrelated"], ["response"], ["unknown"]]);
});

it("keeps saved story text intact and quotes a bounded first sentence when unsummarized", () => {
  const summary = "A saved summary can contain useful detail. ".repeat(7).trim();
  expect(conversationCaption({ ...mail("source"), summary })).toEqual({ text: summary, summary: true });
  expect(conversationCaption({ ...mail("source"), bodyText: "The proposal is ready. Please read it." }))
    .toEqual({ text: "The proposal is ready.", summary: false });
});

it("computes foldable header summaries only for important messages and skips salutations and courtesy replies", () => {
  expect(
    conversationFoldSummary({
      ...mail("important"),
      bodyText: "森田さん\n（cc: 周先生）\nお世話になっております。\n人民日報データベースとの照合作業について追加で確認しました。",
    }),
  ).toBe("人民日報データベースとの照合作業について追加で確認しました。");
  expect(
    conversationFoldSummary({
      ...mail("routine"),
      summary: "Newsletter digest",
      omitGraphSummary: true,
    }),
  ).toBeUndefined();
  expect(
    conversationFoldSummary({
      ...mail("courtesy"),
      bodyText: "森田さん\n承知しました。",
    }),
  ).toBeUndefined();
});

it("respects selected app language by default while allowing source language summaries when configured", () => {
  const japaneseWithEnglishSummary = {
    ...mail("jp-en"),
    summary: "Confirmed People's Daily database matching results.",
    bodyText: "林さん\n人民日報データベースの照合結果を確認しました。",
  };
  const japaneseRawOnly = {
    ...mail("jp-raw"),
    bodyText: "林さん\n人民日報データベースの照合結果を確認しました。",
  };

  expect(
    conversationFoldSummary(japaneseWithEnglishSummary, { locale: "en", languageMode: "product" }),
  ).toBe("Confirmed People's Daily database matching results.");
  expect(
    conversationFoldSummary(japaneseRawOnly, { locale: "en", languageMode: "product" }),
  ).toBeUndefined();
  expect(
    conversationFoldSummary(japaneseRawOnly, { locale: "en", languageMode: "source" }),
  ).toBe("人民日報データベースの照合結果を確認しました。");
  expect(
    conversationFoldSummary(japaneseWithEnglishSummary, { locale: "en", languageMode: "source" }),
  ).toBe("人民日報データベースの照合結果を確認しました。");
});

it("ignores saved summaries that merely echo the email subject line", () => {
  const subjectEcho = {
    ...mail("echo"),
    subject: "Re: Fwd: RA in projects on China",
    summary: "Re: Fwd: RA in projects on China",
    bodyText: "Confirming receipt of the contract adjustment details.",
  };
  expect(conversationFoldSummary(subjectEcho, { locale: "en", languageMode: "product" }))
    .toBe("Confirming receipt of the contract adjustment details.");
  const jpEcho = {
    ...mail("jp-echo"),
    subject: "契約条件の変更について",
    summary: "契約条件の変更について",
    bodyText: "契約条件をご変更いただきありがとうございます。",
  };
  expect(conversationFoldSummary(jpEcho, { locale: "en", languageMode: "product" }))
    .toBeUndefined();
});

describe("folded previews skip opening courtesy", () => {
  it("drops greetings and self-introductions when content follows", () => {
    expect(skipOpeningCourtesy("I hope you're all doing well. The dinner is on Friday at 7.")).toBe("The dinner is on Friday at 7.");
    expect(skipOpeningCourtesy("This is Wen, thanks for organizing. I can attend.")).toBe("I can attend.");
    expect(skipOpeningCourtesy("お世話になっております。林です。日程を確認しました。")).toBe("日程を確認しました。");
  });
  it("keeps the text when the greeting is all there is or the sentence carries content", () => {
    expect(skipOpeningCourtesy("I hope you're all doing well.")).toBe("I hope you're all doing well.");
    expect(skipOpeningCourtesy("This is a reminder that the deadline is Friday. Thanks.")).toBe("This is a reminder that the deadline is Friday. Thanks.");
  });
  it("labels saved summaries apart from text taken from the email", () => {
    const base = { id: "m", kind: "inbound" as const, source: "stored" as const, fromLabel: "Ma", fromEmail: "ma@example.org", toEmails: [], subject: "Dinner", occurredAt: "2026-10-13T01:00:00Z" };
    expect(conversationFoldCaption({ ...base, bodyText: "I hope you're all doing well. The dinner moved to Friday." })).toEqual({ text: "The dinner moved to Friday.", summary: false });
    expect(conversationFoldCaption({ ...base, bodyText: "Anything.", summary: "Dinner moved to Friday." })).toEqual({ text: "Dinner moved to Friday.", summary: true });
  });
});
