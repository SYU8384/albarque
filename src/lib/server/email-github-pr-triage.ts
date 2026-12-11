import { createHash } from "node:crypto";
import { extractEmailAddress } from "./email-routing";
import { latestEmailText } from "@/lib/email-latest-text";
import { isBotReviewStatusUpdate } from "./email-attention-intent";
import type { InboundEmailEvent } from "@/lib/types";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";

const prSubject = /^(?:(?:re|fw|fwd):\s*)*\[([a-z0-9-]+\/[a-z0-9_.-]+)\].*\(PR #([1-9]\d*)\)\s*$/i;
const prLink = /https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/([1-9]\d*)(?=[\s#?/<>"')\]]|$)/gi;
const reviewRequest = /\b(?:requested (?:[^\n]{1,80} )?review|review requested|review request(?:ed)? from|changes requested)\b/i;
const finding = /\b(?:findings?|blockers?)\b|\[p[0-3]\]/i;
const resolution = /\b(?:resolved|addressed|fixed|dismissed) (?:a |the |this )?(?:review |inline )?(?:comment|conversation|thread)\b/i;
const cleanBotReport = /^(?:(?:automated )?security review (?:completed\.?\s*)?)?(?:no (?:security )?(?:issues|findings|vulnerabilities)(?: (?:were )?(?:found|identified|detected))?|(?:automated )?security (?:review|check) passed)(?:[.!])?$/i;

const cleanSecurityReceiptHeading = [
  "<!-- codex-review-receipt:v1 -->",
  "### 🛡️ Codex Security Review · _Automatically triggered_",
  "Security review completed. No security issues were found in this pull request.",
].join(" ");

const cleanSecurityReceiptMetadata = /^\*\*Reviewed commit:\*\* `[a-f0-9]{7,40}` \[View security finding report\]\(https:\/\/chatgpt\.com\/codex\/cloud\/tasks\/task_[a-z0-9_]+\) _Only the user who started this review can view the report in Codex\._$/;

const cleanSecurityReceiptHelp = [
  "<details> <summary>ℹ️ About Codex security reviews in GitHub</summary>",
  "<br/>",
  "This is an experimental Codex feature. Security reviews are triggered when:",
  '- You comment "@codex security review"',
  '- A regular code review gets triggered (for example, "@codex review" or when a PR is opened), and you’re opted in so security review runs alongside code review',
  "Once complete, Codex will leave suggestions, or a comment if no findings are found.",
  "</details>",
].join(" ");

function isCleanCodexSecurityReceipt(body: string) {
  const receipt = body.replace(/\s+/g, " ");
  const heading = cleanSecurityReceiptHeading + " ";
  const help = " " + cleanSecurityReceiptHelp;
  return receipt.startsWith(heading) && receipt.endsWith(help) &&
    cleanSecurityReceiptMetadata.test(receipt.slice(heading.length, -help.length));
}

export function githubPullRequestNotice(
  message: Pick<EmailMessageTriageRow, "attachment_summaries" | "dmarc_result">,
  event: Pick<InboundEmailEvent, "from" | "subject" | "text" | "html">,
) {
  if (extractEmailAddress(event.from).toLowerCase() !== "notifications@github.com" ||
      message.dmarc_result === "fail") return undefined;

  const subject = prSubject.exec(event.subject);
  if (!subject) return undefined;
  const key = subject[1].toLowerCase() + "#" + subject[2];
  const original = event.text?.trim();
  const source = original || event.html || "";
  const links = [...source.matchAll(prLink)];
  if (!links.some(link => link[1].toLowerCase() + "#" + link[2] === key)) return undefined;

  // Keep the full authored text for vetoes. Quoted email and the GitHub footer
  // cannot turn a status notice into a new review request.
  const body = latestEmailText(original || "")
    .split(/\n(?:--\s*\n)?reply to this email directly or view it on github/i, 1)[0]
    .replace(/^\s*[\w-]+\[bot\] (?:left a comment|commented) \([^)\n]+\)\s*/i, "")
    .trim();

  const bot = /\[bot\]"?\s*</i.test(event.from);
  const codexBot = /^"?chatgpt-codex-connector\[bot\]"?\s*<notifications@github\.com>$/i.test(event.from.trim());
  const hasAttachments = Array.isArray(message.attachment_summaries) && message.attachment_summaries.length > 0;
  const routine = !hasAttachments && (
    isBotReviewStatusUpdate(event) ||
    (bot && cleanBotReport.test(body)) ||
    (codexBot && isCleanCodexSecurityReceipt(body))
  );
  const material = !routine && (reviewRequest.test(body) || finding.test(body) || resolution.test(body));
  const fingerprint = material && !hasAttachments
    ? createHash("sha256").update(JSON.stringify([event.from.toLowerCase(), body])).digest("hex")
    : undefined;

  return { key, routine, material, fingerprint };
}

export async function previousGithubPullRequestSummary(
  message: EmailMessageTriageRow,
  key: string,
  db: SupabaseLike,
  olderConversationMessageIds: string[] = [],
) {
  const summaryColumns = "id,triage_summary,triage_decision_evidence,triage_queue,triage_priority,triage_disposition";
  function inMailbox<Columns extends string>(columns: Columns) {
    const query = db.from("email_messages").select(columns)
      .eq("user_id", message.user_id)
      .or(`received_at.lt.${message.received_at},and(received_at.eq.${message.received_at},id.lt.${message.id})`)
      .order("received_at", { ascending: false })
      .order("id", { ascending: false });
    if (message.account_id) return query.eq("account_id", message.account_id);
    return query.is("account_id", null).eq("route_key", message.route_key ?? "");
  }

  // Routine copies never become summary sources. Use delivery order so a slow
  // worker processing an older email can't supersede a newer finding.
  const { data, error } = await inMailbox(summaryColumns)
    .eq("triage_decision_evidence->>githubPrSummaryKey", key)
    .limit(1);
  if (error) throw new Error(error.message);
  let row = data?.[0];
  let legacyFingerprint: string | undefined;
  if (!row && olderConversationMessageIds.length) {
    const historic = await inMailbox(`${summaryColumns},sender,subject,text_body,html_body,dmarc_result,attachment_summaries` as const)
      .in("id", olderConversationMessageIds)
      .eq("llm_called", true);
    if (historic.error) throw new Error(historic.error.message);
    // Reuse a substantive summary triaged before PR keys were introduced.
    for (const previous of historic.data ?? []) {
      const notice = githubPullRequestNotice(previous, {
        from: previous.sender,
        subject: previous.subject,
        text: previous.text_body ?? undefined,
        html: previous.html_body ?? undefined,
      });
      if (notice?.key !== key || !notice.material || !previous.triage_summary?.trim()) continue;
      row = previous;
      legacyFingerprint = notice.fingerprint;
      break;
    }
  }
  const summary = row?.triage_summary?.trim();
  if (!row || !summary) return undefined;
  const evidence = row.triage_decision_evidence as { githubPrFingerprint?: string } | null;
  // A routine copy can carry a newer workflow state, including a user correction,
  // while the substantive message remains the source of the summary.
  const { data: copies, error: copyError } = await inMailbox("triage_queue,triage_priority,triage_disposition")
    .eq("triage_decision_evidence->>githubPrSummarySourceId", row.id)
    .limit(1);
  if (copyError) throw new Error(copyError.message);
  const attention = copies?.[0] ?? row;
  const queue = attention.triage_queue;
  const needsAttention = attention.triage_disposition === "inbox" &&
    (queue === "review" || queue === "needs_reply" || queue === "to_do");
  const priority = attention.triage_priority;
  return {
    messageId: row.id,
    summary,
    fingerprint: evidence?.githubPrFingerprint ?? legacyFingerprint,
    attention: needsAttention ? {
      queue: queue as "review" | "needs_reply" | "to_do",
      priority: priority === "high" || priority === "low" ? priority : "medium" as const,
    } : undefined,
  };
}
