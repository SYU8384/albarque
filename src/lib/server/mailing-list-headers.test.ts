import {describe,it,expect} from "vitest";
import {mailingListHeaders,manualUnsubscribeWebsite,unsubscribeTargets} from "./mailing-list-headers";
import {inboxReturnHref,mailingListNavigation} from "@/lib/mailing-lists";
const headers=[
 {name:"List-ID",value:"Research <research.example.com>"},
 {name:"List-Unsubscribe",value:"<https://example.com/unsubscribe/token>, <mailto:leave@example.com?subject=leave>"},
 {name:"List-Unsubscribe-Post",value:"List-Unsubscribe=One-Click"},
 {name:"Authentication-Results",value:"mx.google.com; dkim=pass header.i=@example.com header.s=mail header.b=abcd1234; spf=pass"},
 {name:"DKIM-Signature",value:"v=1; d=example.com; s=mail; h=from:subject:list-unsubscribe:list-unsubscribe-post; b=abcd1234LONG"}
];
const newsletterHeaders = [
  ...headers.map(header => header.name === "DKIM-Signature"
    ? { ...header, value: header.value.replace("h=from:subject:", "h=from:subject:list-id:") }
    : header),
  { name: "From", value: "News Desk <news@example.com>" },
  { name: "Subject", value: "Weekly newsletter" },
];

it("proves signed newsletter sender evidence only on the opt-in Gmail path, including without List-ID", () => {
  expect(mailingListHeaders(newsletterHeaders.filter(header => header.name !== "List-ID"), "gmail_api", true).signedNewsletterSender).toBe(true);
  expect(mailingListHeaders(newsletterHeaders, "gmail_api", true).signedNewsletterSender).toBe(true);
  expect(mailingListHeaders(newsletterHeaders, "gmail_api").signedNewsletterSender).toBeUndefined();
  expect(mailingListHeaders(newsletterHeaders, "graph", true).signedNewsletterSender).toBeUndefined();
});

it.each([
  { name: "From", value: "News Desk <news@other.example>" },
  { name: "DKIM-Signature", value: headers[4].value.replace(":subject", "") },
  { name: "List-Unsubscribe", value: "<invalid>" },
  { name: "DKIM-Signature", value: newsletterHeaders[4].value + "; l=100" },
])("defers unaligned or partially signed newsletter evidence: $name", replacement => {
  const input = newsletterHeaders.map(header => header.name === replacement.name ? replacement : header);
  expect(mailingListHeaders(input, "gmail_api", true).signedNewsletterSender).toBeUndefined();
});

it("defers duplicate signed identity or provider authentication headers", () => {
  for (const name of ["From", "Subject", "List-Unsubscribe", "Authentication-Results"]) {
    const duplicate = newsletterHeaders.find(header => header.name === name)!;
    expect(mailingListHeaders([...newsletterHeaders, duplicate], "gmail_api", true).signedNewsletterSender).toBeUndefined();
  }
});

describe("mailing list evidence",()=>{
 it("accepts one-click only with matching provider DKIM evidence and signed headers",()=>{
  const meta=mailingListHeaders(headers,"gmail_api");
  expect(meta.listId).toBe("research.example.com");expect(meta.oneClickVerified).toBe(true);
  expect(unsubscribeTargets(meta).oneClick).toBe("https://example.com/unsubscribe/token");
 });
 it.each([undefined,"imap_smtp","graph"])("keeps unverified transport %s manual",transport=>{
  expect(mailingListHeaders(headers,transport).oneClickVerified).toBe(false);
 });
 it.each([
  {name:"Authentication-Results",value:"evil.example; dkim=pass header.i=@example.com header.s=mail header.b=abcd1234"},
  {name:"Authentication-Results",value:"mx.google.com; dkim=fail header.i=@example.com header.s=mail header.b=abcd1234"},
  {name:"DKIM-Signature",value:"v=1; d=evil.com; s=mail; h=list-unsubscribe:list-unsubscribe-post; b=abcd1234LONG"},
  {name:"DKIM-Signature",value:"v=1; d=example.com; s=mail; h=from:list-unsubscribe; b=abcd1234LONG"},
  {name:"DKIM-Signature",value:"v=1; d=example.com; s=other; h=list-unsubscribe:list-unsubscribe-post; b=abcd1234LONG"},
 ])("rejects forged or incomplete authentication $name",replacement=>{
  expect(mailingListHeaders(headers.map(h=>h.name===replacement.name?replacement:h),"gmail_api").oneClickVerified).toBe(false);
 });
 it("rejects an ambiguous forged signature sharing a verified prefix",()=>{
  const original=headers.map(h=>h.name==="DKIM-Signature"?{...h,value:h.value.replace(":list-unsubscribe:list-unsubscribe-post","")}:h);
  expect(mailingListHeaders([...original,headers[4]],"gmail_api").oneClickVerified).toBe(false);
 });
 it("rejects duplicate unsubscribe fields",()=>expect(mailingListHeaders([...headers,headers[1]],"gmail_api").oneClickVerified).toBe(false));
 it("rejects executable, credentialed, non-TLS and header-injection destinations",()=>{
  for(const url of ["javascript:alert(1)","http://example.com","https://user:pass@example.com","https://example.com:444","mailto:a@example.com?subject=x%0d%0aBcc:evil@example.com","mailto:a@example.com?cc=evil@example.com","mailto:a@example.com,b@example.com"]) {
   expect(unsubscribeTargets({...mailingListHeaders([]),unsubscribe:"<"+url+">"})).toEqual({website:undefined,email:undefined,oneClick:undefined});
  }
 });
 it("preserves only safe single-recipient email request fields",()=>{
  expect(unsubscribeTargets(mailingListHeaders(headers)).email).toMatchObject({to:"leave@example.com",subject:"leave",text:""});
 });
 it.each(["https://evil.example/inbox","//evil.example/inbox","/settings/account","/inbox/other","/inbox\\evil"])("rejects unsafe return destination %s",value=>expect(inboxReturnHref(value)).toBe("/inbox"));
 it("preserves the current account even before Inbox URL state catches up",()=>{
  const navigation=mailingListNavigation(new URLSearchParams("workflow=fyi&accountId=old"),"work");
  expect(navigation.accountId).toBe("work");expect(navigation.returnTo).toBe("/inbox?workflow=fyi&accountId=work");
  expect(mailingListNavigation(new URLSearchParams("workflow=fyi&accountId=old"),"").returnTo).toBe("/inbox?workflow=fyi");
 });
 it("retains Inbox filters",()=>expect(inboxReturnHref("/inbox?accountId=one&workflow=fyi")).toBe("/inbox?accountId=one&workflow=fyi"));
 it("preserves a multi-account Inbox return scope without treating it as one mailing-list account",()=>{
  const navigation=mailingListNavigation(new URLSearchParams("workflow=fyi&accountId=old"),["personal","work"]);
  expect(navigation.accountId).toBeUndefined();
  const returnTo=new URL(navigation.returnTo,"https://albarque.invalid");
  expect(returnTo.searchParams.getAll("accountId")).toEqual(["personal","work"]);
  expect(returnTo.searchParams.get("workflow")).toBe("fyi");
 });
});

it("uses the web link the message names, for every sender",()=>{
  const website="https://example.com/leave";
  expect(manualUnsubscribeWebsite("Shop <contact@shop.example.jp>",website)).toBe(website);
  expect(manualUnsubscribeWebsite("Other <contact@example.com>")).toBeUndefined();
});
