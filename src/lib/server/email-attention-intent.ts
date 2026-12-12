import { latestEmailText } from "@/lib/email-latest-text";
import type { EmailRelevanceInput } from "./email-triage-types";

function latestBody(event: EmailRelevanceInput): string {
  const html = (event.html ?? "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, " ")
    .replace(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return latestEmailText(event.text || html).normalize("NFKC").toLowerCase();
}

/** Only public opt-in notices may scope out prospective requirements. Keep
 * unrelated sentences intact: a real request appended to an invitation wins. */
function recipientEvidenceBody(event: EmailRelevanceInput): string {
  const body = latestBody(event);
  if (!hasBulkAnnouncementAudience(event)) return body;
  // A public notice can also contain an actual acceptance or personal issue.
  if (/あなた|貴殿|受講者全員|参加者各位|申込者各位|\byou (?:have been|were) (?:selected|accepted)|\byour (?:application|registration) (?:has been |was |is )?(?:accepted|confirmed)|\bdear (?:applicants?|participants?)\b/.test(body)) return body;
  const subject = event.subject.normalize("NFKC").toLowerCase();
  const optional = /(?:希望者|希望する方|関心のある方|興味のある方)|(?:出演者|発表者).{0,20}募集|(?:ご応募|応募を|応募をご).{0,12}(?:お待ち|歓迎|検討)|\b(?:participation is optional|apply if interested|if interested|may apply)\b/.test(body);
  const survey = /アンケート|\bsurvey\b/.test(subject) && /抽選|\blottery\b/.test(body);
  const advisory = /注意喚起|\bsafety advisory\b/.test(subject) && /在籍学生全員|all students/.test(body) && /以下のトラブル|examples? of/.test(body);
  if (!optional && !survey && !advisory) return body;
  return body
    // Conditions on a future selection are not proof that selection happened.
    .replace(/(?:申請が|応募が)?採用された場合(?:は|には)?[^。\n]*(?:。|\n|$)/g, " ")
    .replace(/\bif (?:you are |you have been )?(?:selected|accepted)[^.!?\n]*(?:[.!?\n]|$)/g, " ")
    // Announcement schedules describe a future result, not a recipient result.
    .replace(/選考結果[：:][^。\n]*(?:通知|お知らせ)[^。\n]*(?:。|\n|$)/g, " ")
    .replace(/選考結果メールにてお知らせします/g, " ")
    .replace(/\bselection results will be (?:sent|announced)[^.!?\n]*(?:[.!?\n]|$)/g, " ")
    .replace(/当選者には[^。\n]*(?:通知|連絡|お知らせ)[^。\n]*(?:。|\n|$)/g, " ")
    // Open application windows describe accepting future submissions.
    .replace(/応募を受け付けることと[^。\n]*(?:。|\n|$)/g, " ")
    // Advertised completion criteria belong to prospective participants. Do not
    // remove assignments addressed to enrolled participants (受講者全員 etc.).
    .replace(/参加には[^。\n]*必須です[。]?/g, " ")
    .replace(/(?:雇用|勤務)条件(?:[（(][^）)]*[）)])?については[^。\n]*募集要項[^。\n]*(?:。|\n|$)/g, " ")
    .replace(advisory ? /(?:[^。\n]*未払い[^。\n]*(?:例|ケース)[^。\n]*|[■●]\s*[（(][^）)\n]*場合[）)][^。\n]*未払い[^。\n]*)(?:。|\n|$)/g : /$^/, " ");
}

export function hasDirectRecipientRequest(event: EmailRelevanceInput): boolean {
  const body = recipientEvidenceBody(event);
  return /\b(?:please|can you|could you|would you) (?:send|share|approve|sign(?![ -](?:up|in)\b)|upload|prepare)\b|\bplease submit (?:your|the) (?:tax form|timesheet|signed contract)\b|\bplease review (?:the attached|(?:the|this|your) (?:draft|contract|invoice|paper|data|spreadsheet|report|document|proposal)|your application|the changes)\b|\bplease (?:fix|resolve|address) (?:the )?(?:issue|bug|error)\b|(?:スライド|原稿|契約書).{0,20}(?:送って|送付|確認して|署名)|(?:请|請)(?:发送|發送|签署|簽署)/.test(body);
}

/** Evidence of an existing commitment, rather than eligibility or job conditions
 * advertised to potential applicants. A date alone does not establish one. */
export function hasCommittedRecipientObligation(event: EmailRelevanceInput): boolean {
  const body = recipientEvidenceBody(event);
  if (isRecipientCollaborationInvitation(event)) return true;
  if (/\byour (?:application|booking|reservation|appointment)\b|(?:選考|採用|登録|申請|応募)結果|\b(?:application|selection) results?\b|今月.{0,15}(?:支払い|お支払い|請求)|お支払い方法変更|お引き落とし/.test(event.subject.normalize("NFKC").toLowerCase())) return true;
  return /\b(?:dear (?:applicants?|participants?)|thank you for registering|you (?:have been|were|are) (?:selected|accepted|registered)|your (?:registration|application) (?:has been |was |is )?(?:accepted|received|approved|confirmed)|your (?:appointment|booking|interview)|you (?:must|need to|are required to)|mandatory|compulsory|timesheets?|payroll|working hours input|payment (?:failed|due|overdue)|security alert|unusual sign[- ]?in|suspicious login|account (?:locked|suspended))\b|(?:申請|応募|登録|受講|予約|採用|申込(?:み)?|お申し込み)(?:を|が)?(?:受け付け|受付済|承認|決定|確定)|申込者各位|参加者各位|受講者全員|ご応募ありがとうございます|あなたを採用|あなたの.{0,12}(?:給与|支払い)|ご当選|当選|選考結果|雇用条件|勤務入力|勤務報告|勤務時間.{0,20}(?:入力|報告|調整)|問診|未払い|(?:必要)?書類.{0,25}(?:郵送|提出).{0,15}(?:してください|必要)|(?:出欠|参加).{0,20}(?:必ず回答|回答が必要)|参加.{0,30}キャンセル|participation.{0,60}cancel/.test(body);
}

/** Explicit publication/audience markers can establish a bulk announcement when
 * a forwarding provider omitted List-ID; a small group's "Dear all" cannot. */
export function hasBulkAnnouncementAudience(event: EmailRelevanceInput): boolean {
  return /\bbcc\b|faculty members.{0,35}graduate students|dear (?:graduate )?students|(?:掲載者|作成者)[：:]|(?:大学院生|博士課程|学生)(?:各位|の皆[様さま])/.test(latestBody(event));
}

export function hasEventInvitationSubject(subject: string): boolean {
  return /\b(?:invitations?|invited|seminar|webinar|workshop|colloquium|symposium|conference|roundtable|talk|briefing|meetup|retreat|event|training)\b|ご招待|セミナー|ワークショップ|講演|研究会|説明会|イベント|シンポジウム|交流会|邀请|邀請|研讨会|研討會|讲座|講座|活动|活動/i
    .test(subject.normalize("NFKC"));
}

/** Callers also require bulk-delivery evidence. Registration/application dates
 * and advertised job conditions are not proof of an existing commitment. */
export function isOptionalOpportunityAnnouncement(event: EmailRelevanceInput): boolean {
  const subject = event.subject.normalize("NFKC").toLowerCase();
  const body = latestBody(event);
  if (hasCommittedRecipientObligation(event) || hasDirectRecipientRequest(event)) return false;
  const announcement = hasEventInvitationSubject(subject) || /\b(?:recruiting|recruitment|job openings?|call for (?:applications|volunteers)|volunteer recruitment|seminar|webinar|workshop|colloquium|information session|job hunting|job fair|newsletter|invitation|event announcement|roundtable|conference|symposium|chat club|language exchange|internship program|lightning talks|art project)\b|募集|招募|(?:座席|固定席|本棚).{0,16}(?:希望|受付)|セミナー|ワークショップ|講演|説明会|開催|イベント|交流|パーティ|ランチ|クラブ|(?:ご|御)案内|ガイダンス|留学|講座|合同指導|ウィークリー|アンケート|カンファレンス|公募|コンペティション|試写会|フォト|プログラム|認定制度|参加受付|申込受付|エクスチェンジ|チューター|教科書販売|先取り履修|ホームカミング|マッチング会|応募フォーム/.test(subject);
  const optionalEvent = /本イベント/.test(body) && /ご関心のある方|ぜひ(?:お気軽に)?ご参加|参加は任意/.test(body);
  const publicAdvisory = /注意喚起/.test(subject) && /在籍学生全員/.test(body) && /以下のトラブル/.test(body);
  if (optionalEvent || publicAdvisory) return hasBulkAnnouncementAudience(event);
  if (!announcement) return false;
  const openCall = /\b(?:recruiting|recruitment|job openings?|call for|seminar|workshop|colloquium|roundtable|conference|chat club|language exchange|internship program|lightning talks)\b|募集|公募|ワークショップ|講演|開催|交流|パーティ|クラブ|講座|カンファレンス|コンペティション|試写会|フォト|プログラム|ウィークリー|認定制度|参加受付|申込受付|エクスチェンジ|チューター|教科書販売|先取り履修|ホームカミング|マッチング会|応募フォーム/.test(subject);
  // A public open call to a general audience can describe application steps
  // without spelling out "optional". Recipient/commitment vetoes above still win.
  if (openCall && hasBulkAnnouncementAudience(event)) return true;
  return /\b(?:we (?:are )?recruit|eligible applicants|if (?:you|interested)|may (?:apply|attend)|optional|volunteers? wanted|you are (?:cordially )?invited|we offer|here is the information|we (?:are pleased to|would like to) (?:announce|inform|invite))\b|(?:希望|関心|興味).{0,20}(?:方|学生)|(?:助手|スタッフ|監督員|ボランティア|チューター).{0,15}(?:を)?募集|新規募集|感兴趣|感興趣|欢迎报名|歡迎報名|参加(?:は任意|をご希望|をご検討)|ご参加(?:ください|をお待ち|いただけ)|開催(?:いたします|します)|ぜひご参加|皆[様さま].{0,15}ご参加|本日公開の記事|アンケート.{0,25}ご協力/.test(body);
}

/** Recognize status-only review-worker templates, never every message from a bot.
 * GitHub's generic reply footer is not a request from the reviewer. */
export function isBotReviewStatusUpdate(event: EmailRelevanceInput): boolean {
  if (!/(?:^|<)\s*notifications@github\.com\s*(?:>|$)/i.test(event.from)) return false;
  const body = latestBody(event)
    .split(/\n(?:--\s*\n)?reply to this email directly or view it on github/i)[0]
    // The quoted PR title describes code, not the worker verdict.
    .replace(/^i am (?:starting a fresh review of|applying the reviewed decision for) this pull request:[^\r\n]*(?:\r?\n|$)/gm, "\n");
  if (!/\[bot\]\s+(?:left a comment|commented)|\[bot\]/i.test(`${event.from} ${body}`)) return false;
  const status = /clawsweeper status: (?:review started|applying reviewed decision)\.|pull request received\.|review (?:is )?(?:queued|in progress)/.test(body);
  const placeholder = /(?:temporary status tracks|placeholder means the worker|transient lease prevents|i will update this pull request when review starts|(?:no action|no response) (?:is )?(?:required|needed))/.test(body);
  if (!status || !placeholder) return false;
  // Full-body veto: an edited status comment may now contain the actual review.
  return !/\b(?:findings?|changes requested|required actions?|blockers?|blocking|failed|error|timed out|needs (?:maintainer|evidence)|you must|action required|please (?:fix|add|change|update|send|submit|review|approve))\b|\[p[0-3]\]|提出して|修正して|対応して|请修改|請修改/.test(body);
}

/** An addressed invitation grants access to a particular work object. */
export function isRecipientCollaborationInvitation(event: EmailRelevanceInput): boolean {
  const subject = event.subject.normalize("NFKC").toLowerCase();
  return /\binvited you to (?:collaborate (?:on|in)|access|join) (?:the |a |your )?(?:shared )?(?:folder|document|workspace|project)\b/.test(latestBody(event)) ||
    /あなたを.{0,160}(?:フォルダ|共同作業).{0,40}招待/.test(subject);
}
