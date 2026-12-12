import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh-CN.json";
import type { EmailTriageRuleConditionGroup, EmailTriageRuleMatchType, EmailTriageRuleTarget } from "@/lib/types";
import { mathematicalRuleDescription, plainRuleDescription } from "./rule-presentation";

const names = { category: "Hollin", workflow: "Suggestions" };
const draft = (groups: EmailTriageRuleConditionGroup[], target: EmailTriageRuleTarget = { kind: "category", labelId: "hollin" }) => ({ groups, target });
const group = (matchType: EmailTriageRuleMatchType, matchValue: string) => ({ conditions: [{ matchType, matchValue }] });
for (const locale of ["en", "zh-CN"] as const) {
  const copy = createTranslator({ locale, messages: locale === "en" ? en : zh, namespace: "route.email.categoryManager" });
  describe(`rule presentation in ${locale}`, () => {
    it("shows category addition and individual review without implying routing", () => {
      const rule = draft([group("exact_sender", "ruohale@gmail.com")]);
      expect(plainRuleDescription(rule, names, copy)).toBe(locale === "en" ? 'Add emails from “ruohale@gmail.com” to “Hollin”. Continue reviewing each email individually.' : '将来自“ruohale@gmail.com”的邮件添加到“Hollin”。 继续逐封判断邮件的处理方式。');
      expect(mathematicalRuleDescription(rule, names)).toBe('sender(email) = "ruohale@gmail.com" ⇒ addCategory(email, "Hollin")');
    });
    it("preserves all/any grouping, scope and both actions", () => {
      const rule = { ...draft([{ conditions: [...group("authenticated_sender", "teacher@hollin.jp").conditions, ...group("subject_contains", "exam").conditions] }, group("list_id", "course.hollin.jp")], { kind: "category", labelId: "hollin", workflowView: "suggestions" }), scopeLabelId: "existing" };
      const scopedNames = { ...names, scope: "Existing category" };
      const plain = plainRuleDescription(rule, scopedNames, copy);
      expect(plain).toContain(locale === "en" ? "any of these groups match" : "任意一组条件符合");
      expect(plain).toContain(locale === "en" ? "all of these match" : "条件全部符合");
      expect(plain).toContain("Existing category");
      expect(plain).toContain("Suggestions");
      expect(plain).not.toContain(locale === "en" ? "Continue reviewing" : "继续逐封");
      expect(mathematicalRuleDescription(rule, scopedNames)).toBe('inCategory(email, "Existing category") ∧ ((fromWithAuthData(email) = "teacher@hollin.jp" ∧ containsIgnoreCase(subject(email), "exam")) ∨ (mailingList(email) = "course.hollin.jp")) ⇒ addCategory(email, "Hollin") ∧ setWorkflow(email, "Suggestions")');
    });
    it.each([
      ["exact_sender", "sender(email) =", "the sender is", "发件人是"],
      ["authenticated_sender", "fromWithAuthData(email) =", "the From address is", "发件地址为"],
      ["authenticated_domain", "sendingDomainWithAuthData(email) =", "the sending domain from authentication data is exactly", "认证信息中的发送域名恰好是"],
      ["list_id", "mailingList(email) =", "the mailing list is", "邮件列表是"],
      ["subject_contains", "containsIgnoreCase(subject(email),", "the subject contains", "主题包含"],
      ["text_contains", "containsIgnoreCase(emailText(email),", "the subject or message text contains", "主题或邮件内容包含"]
    ] as const)("describes %s accurately", (type, formula, english, chinese) => {
      const rule = draft([group(type, "example")], { kind: "workflow", view: "suggestions" });
      expect(plainRuleDescription(rule, names, copy)).toContain(locale === "en" ? english : chinese);
      expect(mathematicalRuleDescription(rule, names)).toContain(formula);
      expect(mathematicalRuleDescription(rule, names)).not.toContain("addCategory");
    });
    it("describes the new condition types and Except when", () => {
      const rule = draft([{ conditions: [{ matchType: "sender_domain", matchValue: "hollin.jp" }, { matchType: "account", matchValue: "acct-1" }, { matchType: "has_attachment", matchValue: "yes", negated: true }] }]);
      const accountNames = { ...names, displayValue: (condition: { matchType: EmailTriageRuleMatchType; matchValue: string }) => condition.matchType === "account" ? "work@example.com" : condition.matchValue };
      const plain = plainRuleDescription(rule, accountNames, copy);
      expect(plain).toContain("hollin.jp");
      expect(plain).toContain("work@example.com");
      expect(plain).not.toContain("acct-1");
      if (locale === "en") expect(plain).toContain("not when it has an attachment");
      expect(mathematicalRuleDescription(rule, accountNames)).toBe('senderDomain(email) ∈ domainFamily("hollin.jp") ∧ account(email) = "work@example.com" ∧ ¬(hasAttachment(email)) ⇒ addCategory(email, "Hollin")');
    });
    it("escapes literal values and preserves an incomplete draft placeholder", () => {
      expect(mathematicalRuleDescription(draft([group("subject_contains", 'say "yes"')]), names)).toContain('"say \\"yes\\""'.replaceAll('\\\\', '\\'));
      expect(plainRuleDescription(draft([group("subject_contains", "")]), names, copy)).toContain("…");
    });
  });
}
