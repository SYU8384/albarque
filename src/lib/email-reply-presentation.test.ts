import { describe, expect, it } from "vitest";
import { normalizeEmailDraftingPreferences, resolveReplyStyle } from "./email-drafting-preferences";
import { normalizeReplyGreeting, prepareReplyPresentation, renderReplyPresentation } from "./email-reply-presentation";
const preferences=normalizeEmailDraftingPreferences({closingPhrase:"Best,",signatureName:"Wen",languageOverrides:{ja:{closingPhrase:"よろしくお願いいたします。",signatureName:"林文"},zh:{closingPhrase:"此致",signatureName:"林文"}}});
describe("reply presentation",()=>{
  it.each(["杉本先生","何先生"])("keeps one grounded Japanese salutation: %s",greeting=>{
    const result=prepareReplyPresentation(`Alias様\n\n${greeting}\n\nご連絡ありがとうございます。\n\nBest,\nWen`,preferences,"ja","sender@example.com","Alias様");
    expect(result.body).toBe(`${greeting}\n\nご連絡ありがとうございます。`);
    expect(renderReplyPresentation(result.body,result.signature)).toBe(`${greeting}\n\nご連絡ありがとうございます。\n\nよろしくお願いいたします。\n林文`);
  });
  it("preserves organisation and substantive opening text",()=>{
    const text="桜庭大学\n人事課\n\nご連絡ありがとうございます。\n\n> 何先生\n> Quoted content";
    expect(normalizeReplyGreeting(text,"何先生")).toContain(text);
  });
  it("keeps institution lines and an existing salutation together",()=>{
    expect(normalizeReplyGreeting("桜庭大学\n人事課\n杉本先生\n\nお世話になっております。","Alias様")).toBe("桜庭大学\n人事課\n杉本先生\n\nお世話になっております。");
  });
  it("does not double an honorific",()=>expect(normalizeReplyGreeting("何先生様\n\n本文","何先生")).toBe("何先生\n\n本文"));
  it("adapts an English closing but preserves the exact saved name",()=>{
    const result=prepareReplyPresentation("Dear Maya,\n\nThank you.\n\nKind regards,\nWen",preferences,"en","maya@example.com","Hi Maya,");
    expect(result.signature).toEqual({closingPhrase:"Kind regards,",signatureName:"Wen"});
  });
  it("uses exact sender and language overrides",()=>{
    const prefs=normalizeEmailDraftingPreferences({...preferences,senderOverrides:{"MAYA@EXAMPLE.COM":{ja:{greeting:"何先生",closingPhrase:"敬具",signatureName:"林"}}}});
    const result=prepareReplyPresentation("Alias様\n\n本文\n\nよろしくお願いいたします。\n林文",prefs,"ja","Maya <maya@example.com>","Alias様");
    expect(result.body).toBe("何先生\n\n本文");expect(result.signature).toEqual({closingPhrase:"敬具",signatureName:"林"});
    expect(resolveReplyStyle(prefs,"en","maya@example.com").signatureName).toBe("Wen");
  });
  it("recognizes Chinese greetings and leaves quoted signatures alone",()=>{
    const result=prepareReplyPresentation("何老师，您好\n\n感谢您的来信。\n\n> Best,\n> Wen",preferences,"zh","hale@example.com","何老师，您好");
    expect(result.body).toBe("何老师，您好\n\n感谢您的来信。\n\n> Best,\n> Wen");
  });
  it("keeps an ambiguous terminal line as content",()=>{
    const result=prepareReplyPresentation("Hi Maya,\n\nThe account is called Taylor.",preferences,"en","maya@example.com","Hi Maya,");
    expect(result.body).toContain("The account is called Taylor.");
  });
  it("falls back without inventing a localized name",()=>expect(resolveReplyStyle(normalizeEmailDraftingPreferences({signatureName:"Wen"}),"ja").signatureName).toBe("Wen"));
  it("renders a frozen signature exactly once",()=>{
    const signature={closingPhrase:"Best,",signatureName:"Wen"};
    const rendered=renderReplyPresentation("Hi Maya,\n\nThank you.",signature);
    expect(renderReplyPresentation(rendered,signature)).toBe(rendered);
  });
});

it("keeps the office address block without prepending the mailbox alias",()=>{
 const result=normalizeReplyGreeting("都市経済学部事務所　臨時雇用担当\n白石様・杉本様\n\nお世話になっております。","Ssk様");
 expect(result).toBe("都市経済学部事務所　臨時雇用担当\n白石様・杉本様\n\nお世話になっております。");
});