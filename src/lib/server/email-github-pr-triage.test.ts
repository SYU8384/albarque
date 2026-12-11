import { describe, expect, it } from "vitest";
import type { InboundEmailEvent } from "@/lib/types";
import { githubPullRequestNotice } from "./email-github-pr-triage";
import type { EmailMessageTriageRow } from "./email-triage-types";

const message = { attachment_summaries: [], dmarc_result: "pass" } as unknown as EmailMessageTriageRow;
const sender = "chatgpt-codex-connector[bot] <notifications@github.com>";
const subject = "Re: [Owner/project] Fix API (PR #42)";
const footer = "\n\n--\nReply to this email directly or view it on GitHub:\nhttps://github.com/Owner/project/pull/42#issuecomment-123";
const notice = (body: string, overrides: Partial<InboundEmailEvent> = {}, row = message) =>
  githubPullRequestNotice(row, { from: sender, subject, text: body + footer, ...overrides } as InboundEmailEvent);

describe("GitHub PR notification triage", () => {
  it.each([
    "ClawSweeper status: review started.\nThis temporary status tracks the active review worker.",
    "chatgpt-codex-connector[bot] left a comment (Owner/project#42)\n\nNo security issues found.",
    "Security check passed.",
  ])("skips a status-only update (%s)", (body) => {
    expect(notice(body)).toEqual({
      key: "owner/project#42", routine: true, material: false, fingerprint: undefined,
    });
  });

  it.each([
    "octocat requested your review on this pull request.",
    "Review completed. Changes requested.\n[P1] The code bypasses the configured restriction.",
    "Review is in progress. No action is required.\n## Findings\n[P2] Update the timeout.",
    "Security check passed.\nThe P1 timeout finding was resolved in commit c0ffee.",
    "The timeout finding was addressed in commit c0ffee.",
  ])("keeps material review evidence eligible for triage (%s)", (body) => {
    expect(notice(body)).toMatchObject({ key: "owner/project#42", routine: false, material: true, fingerprint: expect.any(String) });
  });

  it("accepts the full Codex clean-security notification and rejects added review evidence", () => {
    const body = [
      "chatgpt-codex-connector[bot] left a comment (Owner/project#42)",
      "<!-- codex-review-receipt:v1 -->",
      "### 🛡️ Codex Security Review · _Automatically triggered_",
      "Security review completed. No security issues were found in this pull request.",
      "**Reviewed commit:** " + String.fromCharCode(96) + "9f7f3e2db6" + String.fromCharCode(96),
      "[View security finding report](https://chatgpt.com/codex/cloud/tasks/task_example)",
      "_Only the user who started this review can view the report in Codex._",
      "<details> <summary>ℹ️ About Codex security reviews in GitHub</summary>",
      "<br/>",
      "This is an experimental Codex feature. Security reviews are triggered when:",
      '- You comment "@codex security review"',
      '- A regular code review gets triggered (for example, "@codex review" or when a PR is opened), and you’re opted in so security review runs alongside code review',
      "Once complete, Codex will leave suggestions, or a comment if no findings are found.",
      "</details>",
    ].join("\r\n\r\n");
    const from = '"chatgpt-codex-connector[bot]" <notifications@github.com>';
    expect(notice(body, { from })?.routine).toBe(true);
    expect(notice(body + "\n\n[P1] Please correct the review finding.", { from })?.routine).toBe(false);
    expect(notice(body.replace("</details>", "[P1] Additional review finding.\n</details>"), { from })?.routine).toBe(false);
  });

  it("recognizes duplicate delivery without hiding a changed finding", () => {
    const finding = "Changes requested.\n[P1] Validate the timeout.";
    const original = notice(finding);
    expect(notice(finding, { text: finding + footer.replace("123", "456") })?.fingerprint).toBe(original?.fingerprint);
    expect(notice(finding.replace("timeout", "input"))?.fingerprint).not.toBe(original?.fingerprint);
  });

  it("leaves unrecognized bot and human comments to normal triage", () => {
    expect(notice("Check the rollout logs.")?.routine).toBe(false);
    expect(notice("Security check passed.", { from: "octocat <notifications@github.com>" })?.routine).toBe(false);
    expect(notice("Security check passed.", {}, { ...message, attachment_summaries: [{}] })?.routine).toBe(false);
  });

  it("requires a matching sender, repository and PR", () => {
    expect(notice("No issues found.", { from: "build[bot] <notify@example.org>" })).toBeUndefined();
    expect(notice("No issues found.", { subject: subject.replace("#42", "#41") })).toBeUndefined();
    expect(notice("No issues found.", { subject: subject.replace("Owner", "Other") })).toBeUndefined();
    expect(notice("No issues found.", {}, { ...message, dmarc_result: "fail" })).toBeUndefined();
  });
});
