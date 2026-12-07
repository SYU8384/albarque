import { describe, it, expect } from "vitest";
import { conversationBody, hasEmailHtmlContent } from "./email-conversation-display";
import { conversationMessages } from "./email-conversation";
import type { EmailConversationMessage } from "./types";
const quote = "On Oct 13, 2026, at 1:00 AM, Hale <hale@example.org> wrote:";
const mail = (bodyText: string, bodyHtml?: string): EmailConversationMessage => ({ id: "latest", source: "stored", kind: "inbound", fromEmail: "ma@example.org", fromLabel: "Ma", toEmails: [], subject: "Meeting", occurredAt: "2026-10-14T00:00:00Z", bodyText, bodyHtml });
describe("nonredundant body projection", () => {
 it.each(["", "<p><br></p>", "<div>&nbsp; &#160; &#xA0; &#8203;</div>", "<!-- hidden --><style>p{color:red}</style>"])("omits empty HTML %s", html => {
   expect(hasEmailHtmlContent(html)).toBe(false);
   expect(conversationBody(mail("", html), true)).toEqual({ text: "", quotes: [] });
 });
 it("falls back to usable text and retains image-only HTML", () => {
   expect(conversationBody(mail("Readable", "<p>&nbsp;</p>"), true).text).toBe("Readable");
   expect(conversationBody(mail("", '<img src="/image.png" alt="Diagram">'), true).html).toContain("img");
 });
 it("preserves formatting and links for both sides of a verified quote", () => {
   const html = '<p><b>Confirmed</b></p><blockquote><a href="https://example.org/source">Earlier reply</a></blockquote>';
   const result = conversationBody(mail(`Confirmed\n\n${quote}\n> Earlier reply`, html), true);
   expect(result.html).toBe('<p><b>Confirmed</b></p>');
   expect(result.quotes).toHaveLength(1);
   expect(result.quotes[0].bodyHtml).toContain('href="https://example.org/source"');
 });
 it("preserves rich Gmail history when the plain alternative adds link and emphasis markers", () => {
   const text = `Confirmed\n\n${quote}\n> Hi everyone,\n>\n> See the venue\n> <https://example.org/venue> for the *details*.`;
   const html = '<p>Confirmed</p><div class="gmail_quote"><div class="gmail_attr">' +
     'On Oct 13, 2026, at 1:00 AM, Hale &lt;hale@example.org&gt; wrote:</div>' +
     '<blockquote class="gmail_quote"><p>Hi everyone,</p><p>See <a href="https://example.org/venue">the venue</a> for the <em>details</em>.</p></blockquote></div>';
   const result = conversationBody(mail(text, html), true);
   expect(result.html).toBe('<p>Confirmed</p>');
   expect(result.historyHtml).toContain('<p>Hi everyone,</p>');
   expect(result.historyHtml).toContain('<a href="https://example.org/venue">the venue</a>');
   expect(result.historyHtml).toContain('<em>details</em>');
 });
 it("keeps inline answers visible while folding a separate trailing quote", () => {
   const text = `My answers:\n${quote}\n> Can you attend?\nYes, I can.\n> Any allergies?\nNone.\n\nOn Oct 12, 2026, at 1:00 AM, Ken <ken@example.org> wrote:\n> Earlier details.\n>\n> Next paragraph.`;
   const result = conversationBody(mail(text), true);
   expect(result.text).toContain('> Can you attend?\nYes, I can.\n> Any allergies?\nNone.');
   expect(result.quotes.map(q => q.bodyText)).toEqual(['Earlier details.\n\nNext paragraph.']);
 });
 it("keeps uncertain rich boundaries in the source without a second extracted copy", () => {
   const m = mail(`Confirmed\n\n${quote}\n> Earlier reply`, '<p>Confirmed</p><div>Earlier reply <img src="/unique.png"></div>');
   expect(conversationBody(m, true)).toEqual({ text: m.bodyText, html: m.bodyHtml, quotes: [] });
   expect(conversationMessages([m], undefined, true)).toHaveLength(1);
 });
 it("reconciles quoted-only history against a later-loaded saved source", () => {
   const latest = mail(`Confirmed\n\n${quote}\n> Earlier reply`);
   expect(conversationMessages([latest])).toHaveLength(2);
   const earlier = { ...mail("Earlier reply"), id: "earlier", fromEmail: "hale@example.org" };
   expect(conversationMessages([latest, earlier])).toHaveLength(2);
   expect(conversationMessages([latest, earlier]).every(m => m.source === "stored")).toBe(true);
   expect(earlier.bodyHtml).toBeUndefined();
 });
 it("does not guess between distinct saved messages with identical short replies", () => {
   const latest = mail(`Confirmed\n\n${quote}\n> Yes`);
   const first = { ...mail("Yes"), id: "first", fromEmail: "hale@example.org" };
   const second = { ...first, id: "second", occurredAt: "2026-10-15T00:00:00Z" };
   expect(conversationMessages([latest, first, second]).filter(m => m.source === "stored")).toHaveLength(3);
   expect(conversationMessages([latest, first, second]).filter(m => m.source === "quoted")).toHaveLength(1);
 });
 it("matches equivalent zoned timestamps instead of their string formatting", () => {
   const latest = mail("Confirmed\n\nFrom: Hale <hale@example.org>\nDate: 2026-10-13T01:00:00Z\nTo: Ma <ma@example.org>\nSubject: Meeting\n\nEarlier reply");
   const earlier = { ...mail("Earlier reply"), id: "earlier", fromEmail: "hale@example.org", occurredAt: "2026-10-13T01:00:00+00:00" };
   expect(conversationMessages([latest, earlier]).filter(m => m.source === "quoted")).toHaveLength(0);
 });
 it("keeps distinct rich link targets with their messages without duplicating the saved source", () => {
   const latest = mail(`Confirmed\n\n${quote}\n> Earlier reply`, '<p>Confirmed</p><blockquote><a href="https://example.org/new">Earlier reply</a></blockquote>');
   const earlier = { ...mail("Earlier reply", '<a href="https://example.org/old">Earlier reply</a>'), id: "earlier", fromEmail: "hale@example.org" };
   const all = conversationMessages([latest, earlier], undefined, true);
   expect(all.some(m => m.source === "quoted")).toBe(false);
   expect(conversationBody(latest, true).quotes[0].bodyHtml).toContain('/new');
   expect(all.find(m => m.id === "earlier")?.bodyHtml).toContain('/old');
 });
 it("keeps HTML-only inline questions and answers visible", () => {
   const html = '<blockquote>Can you attend?</blockquote><p>Yes, I can.</p><blockquote>Any allergies?</blockquote><p>None.</p>';
   expect(conversationBody(mail('', html), true)).toEqual({ text: '', html, quotes: [] });
 });
 it("retains a quote's unique rich content when the saved source is text only", () => {
   const latest = mail(`Confirmed\n\n${quote}\n> Earlier reply`, '<p>Confirmed</p><blockquote><a href="https://example.org">Earlier reply</a></blockquote>');
   const earlier = { ...mail("Earlier reply"), id: "earlier", fromEmail: "hale@example.org" };
   const all = conversationMessages([latest, earlier], undefined, true);
   expect(all).toHaveLength(2);
   expect(all.find(m => m.id === "earlier")?.bodyHtml).toContain('href=');
   expect(earlier.bodyHtml).toBeUndefined();
 });
});

it("projects a Japanese Outlook forward from a rich email without replacing the original body", () => {
  const text = [
    "ご確認ください。", "", "差出人: Wen Lin <wen@example.org>",
    "送信日時: 2026年10月13日 13:53", "宛先: Nao Ishida <ishida@example.org>",
    "件名: Fw: TA 勤務時間", "", "事務所より以下のメールが届きました。",
  ].join("\n");
  const reply = mail(text, "<p>ご確認ください。</p><div>Outlook quoted history</div>");
  expect(conversationMessages([reply], reply.id, true)).toContainEqual(expect.objectContaining({
    source: "quoted", quotedInId: reply.id, quotedForward: true,
    fromLabel: "Wen Lin", dateLabel: "2026年10月13日 13:53",
    toEmails: ["Nao Ishida <ishida@example.org>"], occurredAt: "",
  }));
});

it("unnests multi-level reply blockquotes and inline Outlook headers from Current message HTML", () => {
  const bodyText = [
    "林さん",
    "公式データベースから記事をダウンロードして比較しましょう。",
    "森田",
    "",
    "On 7/22/2026 8:32 PM, Wen Lin wrote:",
    "> 森田さん",
    "> 2016年10月10日について確認しました。",
    ">",
    "> On 7/9/2026 3:35 AM, Daichi Morita wrote:",
    ">> 林さん",
    ">> ありがとうございます。次に何をするか相談しましょう。",
    ">>",
    ">> From: Daichi Morita <morita.daichi@gmail.com>",
    ">> Sent: Wednesday, July 8, 2026 1:49 PM",
    ">> To: Wen Lin <linwen@gmail.com>",
    ">> Subject: Re: RA in projects on China",
    ">>",
    ">> 早速ありがとうございます。だいたいの日付で95%ぐらいは一致しています。",
  ].join("\n");
  const bodyHtml = [
    "<div>林さん<br>公式データベースから記事をダウンロードして比較しましょう。<br>森田</div>",
    '<div class="gmail_attr">On 7/22/2026 8:32 PM, Wen Lin wrote:</div>',
    "<blockquote><div>森田さん<br>2016年10月10日について確認しました。</div>",
    '<div class="gmail_attr">On 7/9/2026 3:35 AM, Daichi Morita wrote:</div>',
    "<blockquote><div>林さん<br>ありがとうございます。次に何をするか相談しましょう。</div>",
    "<hr><div><b>From:</b> Daichi Morita &lt;morita.daichi@gmail.com&gt;<br><b>Sent:</b> Wednesday, July 8, 2026 1:49 PM<br><b>To:</b> Wen Lin &lt;linwen@gmail.com&gt;<br><b>Subject:</b> Re: RA in projects on China</div>",
    "<div>早速ありがとうございます。だいたいの日付で95%ぐらいは一致しています。</div>",
    "</blockquote></blockquote>",
  ].join("");
  const result = conversationBody(mail(bodyText, bodyHtml), true);
  expect(result.html).toContain("公式データベースから記事をダウンロードして比較しましょう。");
  expect(result.html).not.toContain("2016年10月10日について確認しました。");
  expect(result.html).not.toContain("On 7/22/2026 8:32 PM");
  expect(result.quotes).toHaveLength(3);
  expect(result.quotes[0].fromLabel).toBe("Wen Lin");
  expect(result.quotes[1].fromLabel).toBe("Daichi Morita");
  expect(result.quotes[2].fromEmail).toBe("morita.daichi@gmail.com");
});

it("strips inline Outlook div headers outside blockquotes together with nested blockquotes", () => {
  const bodyText = [
    "OK, thank you!",
    "",
    "From: Daichi Morita <morita.daichi@gmail.com>",
    "Sent: Tuesday, November 10, 2026 5:46 PM",
    "To: Yifan Xu <wenlin2@gmail.com>; linwen@gmail.com <linwen@gmail.com>",
    "Subject: Re: Fwd: RA in projects on China",
    "",
    "周さん",
    "おしらせありがとう。さきほど林さんにメールしました。",
    "森田",
    "",
    "On 11/10/2026 5:44 PM, Yifan Xu wrote:",
    "> 林さん",
    "> Cc: 森田先生",
    "> お疲れさまです。周です。",
  ].join("\n");
  const bodyHtml = [
    "<div>OK, thank you!</div>",
    "<hr>",
    '<div><b>From:</b> Daichi Morita &lt;morita.daichi@gmail.com&gt;<br><b>Sent:</b> Tuesday, November 10, 2026 5:46 PM<br><b>To:</b> Yifan Xu &lt;wenlin2@gmail.com&gt;; linwen@gmail.com &lt;linwen@gmail.com&gt;<br><b>Subject:</b> Re: Fwd: RA in projects on China</div>',
    "<div>周さん<br>おしらせありがとう。さきほど林さんにメールしました。<br>森田</div>",
    "<div>On 11/10/2026 5:44 PM, Yifan Xu wrote:</div>",
    "<blockquote><div>林さん<br>Cc: 森田先生<br>お疲れさまです。周です。</div></blockquote>",
  ].join("");

  const result = conversationBody(mail(bodyText, bodyHtml), true);
  expect(result.html).toBe("<div>OK, thank you!</div>");
  expect(result.html).not.toContain("From:");
  expect(result.html).not.toContain("おしらせありがとう");
  expect(result.html).not.toContain("Yifan Xu");
  expect(result.quotes).toHaveLength(2);
  expect(result.quotes[0].fromLabel).toBe("Daichi Morita");
  expect(result.quotes[1].fromLabel).toBe("Yifan Xu");
});

it("strips Thunderbird moz-cite-prefix + blockquote with bold plain-text headers and cid placeholders", () => {
  const bodyText = [
    "手続きが完了したようですね。森田",
    "",
    "On 11/16/2026 1:08 AM, Wen Lin wrote:",
    "> 森田先生、先ほどのお願いはご放念ください。",
    ">",
    "> ------------------------------------------------------------------------",
    "> *From:* Wen Lin <linwen@example.com>",
    "> *Sent:* Sunday, November 15, 2026 7:56 PM",
    "> *To:* Daichi Morita <morita@example.com>",
    "> *Subject:* Re: Fwd: RA",
    "> 連絡が遅くなり申し訳ございません。[cid:part1.img]",
  ].join("\n");
  const bodyHtml = [
    "<div><p>手続きが完了したようですね。森田</p>",
    '<div class="moz-cite-prefix">On 11/16/2026 1:08 AM, Wen Lin wrote:<br /></div>',
    '<blockquote type="cite"><div>森田先生、先ほどのお願いはご放念ください。</div><hr />',
    '<div><b>From:</b> Wen Lin &lt;linwen@example.com&gt;<br /><b>Sent:</b> Sunday, November 15, 2026 7:56 PM<br /><b>To:</b> Daichi Morita &lt;morita@example.com&gt;<br /><b>Subject:</b> Re: Fwd: RA</div>',
    '<div>連絡が遅くなり申し訳ございません。<span class="om-email-inline-image-unavailable">[inline image unavailable]</span></div>',
    "</blockquote></div>",
  ].join("");

  const result = conversationBody(mail(bodyText, bodyHtml), true);
  expect(result.html).toContain("手続きが完了したようですね。");
  expect(result.html).not.toContain("moz-cite-prefix");
  expect(result.html).not.toContain("ご放念ください");
  expect(result.html).not.toContain("From:");
  expect(result.quotes).toHaveLength(2);
});

it("strips inline div Outlook quotes via DOM boundary when body contains links or list bullets", () => {
  const bodyText = [
    "Dear Wen,",
    "Please visit osmansabrikiratli.com<http://osmansabrikiratli.com/>.",
    "",
    "1. Check title",
    "",
    "________________________________",
    "From: Wen Lin <linwen@example.com>",
    "Date: Monday, November 16, 2026 at 1:07",
    "To: Osman <osman@example.com>",
    "Subject: Contract",
    "",
    "Earlier body",
  ].join("\n");
  const bodyHtml = [
    '<div><p>Dear Wen,</p><p>Please visit <a href="http://osmansabrikiratli.com/">osmansabrikiratli.com</a>.</p><ol><li>Check title</li></ol></div>',
    '<div><hr /><div><b>From: </b>Wen Lin &lt;linwen@example.com&gt;<br /><b>Date: </b>Monday, November 16, 2026 at 1:07<br /><b>To: </b>Osman &lt;osman@example.com&gt;<br /><b>Subject: </b>Contract</div><div>Earlier body</div></div>',
  ].join("");

  const result = conversationBody(mail(bodyText, bodyHtml), true);
  expect(result.html).toContain("osmansabrikiratli.com");
  expect(result.html).not.toContain("From:");
  expect(result.html).not.toContain("Earlier body");
  expect(result.quotes).toHaveLength(1);
});
