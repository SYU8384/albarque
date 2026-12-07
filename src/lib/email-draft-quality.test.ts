import { describe, expect, it } from "vitest";
import { emailDraftIssues } from "./email-draft-quality";
describe("email draft text signals",()=>{
 it.each(["それ}^{-—} -","ご署名(orBabylon)が必要です。","ご返答したい Sparrow的都是olybelowthoughtPhoibniz Rooney。","Hello \uFFFD friend","<|im_end|>"])("flags known corruption: %s",text=>expect(emailDraftIssues(text).length).toBeGreaterThan(0));
 it.each(["Dear Dr. McDonald,\n\nPlease review Albarque and internationalization.\n\nBest,\nTest User","石田先生\n\nRA契約K20269K0029について、AlbarqueとGitHubをご確認ください。\n\n林文","Please visit https://example.com/abcdefghijklmnopqrstuvwxyz and email longprofessionaladdress@example.com.","张老师您好！\n\n请查收附件。\n\n谢谢！\n张三"])("allows normal professional content",text=>expect(emailDraftIssues(text)).toEqual([]));
 it.each(["{{日付}}","[Your decision needed]","[要確認：参加するかどうか]","TBD"])("flags unfinished facts without pretending corruption",text=>expect(emailDraftIssues(text)).toEqual(["placeholder"]));
});
it("flags an unexpected Korean fragment inside Japanese prose without rejecting ordinary Korean email",()=>{
  expect(emailDraftIssues("石田先生からのお話という 말씀をいただきました。")).toContain("stray_tokens");
  expect(emailDraftIssues("안녕하세요. 다음 주에 뵙겠습니다.")).toEqual([]);
});