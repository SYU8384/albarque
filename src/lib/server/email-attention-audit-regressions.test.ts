import { describe, expect, it, vi } from "vitest";
import { fallbackEmailTriageV2 } from "./email-triage-classification";
import { resolveAgentTriageWithServerPolicy } from "./email-triage-policy-resolution";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";
import type { AgentEmailTriageResult, InboundEmailEvent } from "@/lib/types";

// These tests pass a stand-in database without tables; no sender here asked for AI reading.
vi.mock("./email-sender-ai", async (original) => ({ ...await original<typeof import("./email-sender-ai")>(), senderReadsWithAi: async () => false }));

const defaults = { userId: "owner", resendEmailId: "fixture", routeKey: "fixture", to: [], cc: [], bcc: [], messageId: "<fixture@example.invalid>", references: [], receivedAt: "2026-11-02T00:00:00Z", attachments: [], verificationMatched: false };
const noisyModel: AgentEmailTriageResult = { relevance: "actionable_work", action: "do", confidence: 0.99, evidence: ["Please reply", "Deadline tomorrow"], reason: "Please reply before the deadline", summary: "Action required", suggestedAction: "Reply", queue: "to_do", priority: "high", disposition: "inbox", flags: ["deadline"], dueAt: "2026-11-03T00:00:00Z", topicSlugs: [], customLabelSlugs: [] };
const bulk = { from: "system@list.university.example" };
const bot = { from: "review-worker[bot] <notifications@github.com>" };
const updates = [
  { ...bulk, subject: "大学教員準備講座 発展編について", text: "掲載者：教育センター。大学院生の皆さま。希望者を対象として実施します。募集期間：11月20日まで。選考結果：12月上旬までにメールにて通知。参加には準備課題の提出が必須です。皆様からのご応募をお待ちしています。" },
  { ...bulk, subject: "スタッフ募集 期間延長のお知らせ", text: "掲載者：学習支援センター。11月20日まで応募を受け付けることといたしました。関心のある方は、ぜひご応募ください。応募をご検討中の方は、下記資料をご確認ください。応募書類：大学ポータル。勤務条件は募集要項でご確認ください。締切は11月20日です。" },
  { ...bulk, subject: "Art Project 出演者募集", text: "掲載者：芸術学部。出演者、スタッフ、発表者を募集します。申請方法：以下のフォームから申請してください。申請が採用された場合は、発表資料（原稿等）を期日までに送ってください。応募締切：11月20日。" },
  { ...bulk, subject: "大学サービスに関するアンケートご協力のお願い", text: "掲載者：学生部。学生の皆さん。アンケートにご協力をお願いします。抽選で20名にギフト券。当選者には12月末までにお知らせいたします。回答期限：11月20日。" },
  { ...bulk, subject: "【11月20日】就活・就労について", text: "掲載者：学生センター。本イベントは先輩の体験談を聞く場です。気になる方はぜひお気軽にご参加ください。申込締切：11月15日。" },
  { ...bulk, subject: "【注意喚起】悪質なインターンシップに注意", text: "掲載者：キャリアセンター。こちらは在籍学生全員にお送りしております。以下のトラブルには気を付けてください。\n■（有給インターンシップの場合）契約書がなく給与が未払い\nトラブルがある場合はご相談ください。" },
  { ...bulk, subject: "Workshop call for applications", text: "Dear students, participation is optional. If selected, you must submit your slides by Friday. Selection results will be sent next month. Apply if interested." },

  { ...bulk, subject: "【大学ポータル】研究所 助手募集について", text: "博士後期課程学生各位。研究所では助手を募集します。応募期間：10月7日～11月4日。対象外の場合はご放念ください。" },
  { ...bulk, subject: "【追加募集】秋学期 試験監督員について", text: "大学院生各位。試験監督員を追加募集します。ご希望の方は申請フォームよりご応募ください。募集期限：11月4日23時59分。" },
  { ...bulk, subject: "博士部屋 固定席・本棚の新規希望受付", text: "博士課程の皆様。空席の新規募集を開始します。利用を希望する学生は以下の手続きをしてください。申請可能期間は11月4日までです。" },
  { ...bulk, subject: "Recruiting bilingual tutors for next semester", text: "Dear students, we are recruiting bilingual tutors. Eligible applicants may apply by Friday. Participation is optional." },
  { ...bulk, subject: "【志愿者招募】秋季语言交流活动", text: "各位同学：面向全校招募志愿者。感兴趣的同学欢迎报名，报名截止日期为11月4日。" },
  { ...bot, subject: "Re: [example/project] fix: handle request deadlines (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\nClawSweeper status: review started.\nThis temporary status tracks the active review worker. The completed review will appear in the durable review comment.\n--\nReply to this email directly or view it on GitHub." },
  { ...bot, subject: "Re: [example/project] fix: API (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\nClawSweeper status: applying reviewed decision.\nThis transient lease prevents overlapping label, comment or close mutations.\n--\nReply to this email directly or view it on GitHub." },
  { ...bot, subject: "Re: [example/project] fix: API (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\n<!-- clawsweeper-pr-ack:opened item=42 -->\nPull request received. I will update this pull request when review starts.\n--\nReply to this email directly or view it on GitHub." },
  { ...bulk, subject: "Faculty Workshop on November 11", text: "This message is sent via BCC to faculty members and graduate students. If you would like to participate, please come directly. Registration ends Friday." },
  { ...bulk, subject: "【参加受付中】科学講演会", text: "学生・教職員各位。科学講演会を開催いたします。気になる方はぜひお気軽にご参加ください。申込締切は11月4日です。" },
  { ...bulk, subject: "ONLINE 10-minute Job Hunting session", text: "Dear students, we offer a free ten-minute career consultation. Join if you have questions. Time: tomorrow at noon." },
  { ...bulk, subject: "【スタッフ募集】大学の授業支援", text: "大学院生各位。スタッフを募集します。勤務条件：週5時間、時給1,900円。ご希望の方は応募してください。" },
  { ...bot, subject: "Re: [example/project] fix: avoid blocking on failed work (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\nClawSweeper status: review started.\nI am starting a fresh review of this pull request: fix: avoid blocking on failed work\nThis placeholder means the worker is alive.\n--\nReply to this email directly or view it on GitHub." },
  { ...bot, subject: "Review status", text: "review-worker[bot] left a comment\nReview is in progress. No action is required. The final review will follow." },
  { ...bulk, subject: "【参加受付中】公開フォーラム", text: "掲載者：研究推進室。学生各位。公開フォーラムを開催します。" },
  { ...bulk, subject: "【明日締切】ランゲージ・エクスチェンジ", text: "掲載者：交流センター。学内のパートナー募集です。詳細と申込：大学ポータル。締切は明日です。" },
  { ...bulk, subject: "【募集】授業支援アルバイト応募フォーム", text: "作成者：大学事務所。アルバイト応募フォームが作成されました。11月4日までに申請してください。" },
  { ...bulk, subject: "Research Lightning Talks", text: "Faculty members and graduate students: you are cordially invited to our research lightning talks. Registration is required; please sign up in advance if interested." },
];
const obligations = [
  { ...bulk, subject: "【注意喚起】学生向け安全情報", text: "掲載者：学生部。在籍学生全員に配信しています。以下のトラブルは例です。Separately, please submit your tax form by Friday." },

  { ...bulk, subject: "講座 選考結果のお知らせ", text: "掲載者：教育センター。あなたの受講が決定しました。準備課題を11月20日までに提出してください。参考：希望者を対象として募集していた講座です。" },
  { ...bulk, subject: "スタッフ募集に関するご連絡", text: "掲載者：支援センター。ご応募ありがとうございます。あなたを採用しました。11月20日までに契約書を送ってください。" },
  { ...bulk, subject: "アンケート 当選のお知らせ", text: "掲載者：学生部。ご当選おめでとうございます。11月20日までに受取情報をご返信ください。" },
  { ...bulk, subject: "Workshop invitation", text: "Dear students, participation is optional. You have been selected. Please send your slides by Friday." },
  { ...bulk, subject: "Workshop call for applications", text: "Dear students, apply if interested. Separately, could you send your signed contract by Friday?" },
  { ...bulk, subject: "【注意喚起】賃金未払いについて", text: "掲載者：学生部。あなたの給与が未払いです。11月20日までに勤務時間を報告してください。" },
  { ...bulk, subject: "講座のご案内", text: "掲載者：教育センター。希望者を対象として募集していました。受講者全員、事後課題の提出が必須です。11月20日までに提出してください。" },

  { ...bulk, subject: "【TA】勤務入力のお願い", text: "TA各位。10月分の勤務時間を入力してください。勤務入力期限：11月3日（期日厳守）。給与支払いに必要です。" },
  { ...bulk, subject: "奨学金フォーム入力受付メール", text: "申請者様。申請フォームへの入力を受け付けました。必要書類を申請期限の11月4日までに郵送で提出してください。" },
  { ...bulk, subject: "【RSVP】English Chat Club - Result", text: "Dear Applicant, you have been selected. Complete the RSVP form by Friday or your place will be canceled." },
  { ...bulk, subject: "Seminar application result", text: "受講が決定しました。参加を確定するため、11月4日までに出欠確認フォームへ必ず回答してください。" },
  { ...bot, subject: "Re: [example/project] fix: API (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\nReview completed. Changes requested.\n[P1] Update the authorization check and add a test before merging.\n--\nReply to this email directly or view it on GitHub." },
  { ...bot, subject: "Re: [example/project] fix: API (PR #42)", text: "review-worker[bot] left a comment (example/project#42)\nClawSweeper status: review started.\n## Findings\n[P1] The lease can expire before the write. Please add a fencing check." },
  { from: "professor@university.example", subject: "Seminar announcement", text: "Please send me your presentation slides by Friday. We are also recruiting volunteer tutors." },
  { ...bulk, subject: "【助手募集】採用結果について", text: "採用が決定しました。11月4日までに出欠確認フォームへ必ず回答してください。" },
  { ...bulk, subject: "Seminar and volunteer opportunities", text: "You have been selected as a presenter. Please send your slides by Friday. We are also recruiting volunteers." },
  { ...bulk, subject: "Seminar announcement", text: "Could you send your presentation slides by Friday?" },
  { ...bot, subject: "Review status", text: "review-worker[bot] left a comment\nReview is in progress. No action is required for the review worker.\n## Findings\n[P2] Please update the timeout handling." },
  { ...bot, subject: "Review status", text: "review-worker[bot] left a comment\nClawSweeper status: review started.\nThis temporary status tracks the worker.\n" + "Context. ".repeat(200) + "\nRequired action: upload evidence before we can approve." },
  { ...bulk, subject: "Seminar House: about your application (ID: 10)", text: "参加者各位。ご希望のお食事への対応を確認いたしました。当日のご到着時にお声がけください。" },
  { ...bulk, subject: "【リマインド】日本茶パーティー", text: "Dear Participants (BCC), thank you for registering. Please arrive at 12:30 tomorrow." },
  { from: "bank@list.example", subject: "【締切のご案内】今月のお支払い方法変更は21日まで", text: "お客様の今月のお支払いに関するご案内です。期限までにご確認ください。" },
  { ...bulk, subject: "Japanese Tea Party reminder", text: "Dear Applicants (BCC), please arrive at 12:30 and bring your registration email." },
  { ...bulk, subject: "Seminar announcement", text: "Please review the invoice and send your approval by Friday." },
  { from: "noreply@box.example", subject: "あなたをフォルダでの共同作業に招待しています", text: "先生があなたをフォルダでの共同作業に招待しています。招待を承諾して採点表を更新してください。" },
  { from: "noreply@box.example", subject: "Folder shared with you", text: "A professor has invited you to collaborate on a folder named Semester Grades. Accept to edit." },
];

async function policy(input: Pick<InboundEmailEvent, "from" | "subject" | "text"> & Partial<Pick<InboundEmailEvent, "html">>, model = noisyModel) {
  const event: InboundEmailEvent = { ...defaults, ...input };
  return resolveAgentTriageWithServerPolicy("owner", model, event, { sender: input.from } as EmailMessageTriageRow, {} as SupabaseLike);
}

describe("audited optional announcements and bot status", () => {
  it.each(updates)("keeps fallback $subject in Updates", event => {
    expect(fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false })).toMatchObject({ queue: "fyi", priority: "low", flags: [] });
  });
  it.each(updates)("overrides spurious model action/deadline for $subject", async event => {
    const result = await policy(event);
    expect(result.triage).toMatchObject({ queue: "fyi", action: "none", priority: "low", flags: [] });
    expect(result.triage.dueAt).toBeUndefined();
    expect(result.classifierSource).toBe("policy_guard");
  });
  it.each(obligations)("keeps real action visible: $subject", async event => {
    const result = await policy(event);
    expect(["to_do", "needs_reply", "review"]).toContain(result.triage.queue);
    expect(result.triage.disposition).toBe("inbox");
    expect(result.triage.dueAt).toBe(noisyModel.dueAt);
  });
});

it("moves a routine CI failure to FYI instead of an obligation", async () => {
 const result = await policy({ from: "notifications@github.com", subject: "Run failed: CI - main", text: "Build failed for your project. Fix the failing test before merging. Reply to this email directly or view it on GitHub." });
 expect(result.triage).toMatchObject({ queue: "fyi", action: "none", priority: "low" });
});

it("preserves provider Spam for an otherwise optional announcement", async () => {
  const event = { ...defaults, ...updates[0], gmailLabels: ["SPAM"] };
  const result = await resolveAgentTriageWithServerPolicy("owner", noisyModel, event, { sender: event.from } as EmailMessageTriageRow, {} as SupabaseLike);
  expect(result.triage).toMatchObject({ queue: "fyi", disposition: "spam" });
});

it("recognizes an HTML-only bot status without importing a quoted request", async () => {
  const result = await policy({ ...bot, subject: "Review status", text: "", html: "<p>review-worker[bot] left a comment</p><p>ClawSweeper status: review started.</p><p>This temporary status tracks the worker.</p><blockquote>Please submit the signed contract.</blockquote>" });
  expect(result.triage).toMatchObject({ queue: "fyi", action: "none" });
});

it("does not use a status template to dismiss a human message", async () => {
  const result = await policy({ ...updates.find(event => event.from === bot.from)!, from: "colleague@example.invalid" });
  expect(["to_do", "needs_reply", "review"]).toContain(result.triage.queue);
});


it.each(obligations.filter(event => event.from === "noreply@box.example"))("keeps recipient-specific folder access visible in fallback: $subject", event => {
  expect(["to_do", "needs_reply", "review"]).toContain(fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false }).queue);
});


it.each(obligations.filter(event => event.from === "noreply@box.example"))("rescues recipient-specific access from model FYI: $subject", async event => {
  const result = await policy(event, { ...noisyModel, action: "none", queue: "fyi", priority: "low", flags: [], dueAt: undefined });
  expect(result.triage).toMatchObject({ queue: "review", disposition: "inbox", priority: "medium" });
});
