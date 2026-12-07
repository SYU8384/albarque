import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import en from "../../messages/en.json";
import zh from "../../messages/zh-CN.json";

let css = readFileSync("src/app/globals.css", "utf8");
let script: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {EmailMessageCard} from "./src/components/manager-workspace/inbox/email-message-card";
import {normalizeEmailDraftingPreferences} from "./src/lib/email-drafting-preferences";
import {CategoryManager} from "./src/components/email/CategoryManager";
import {ToastProvider} from "./src/components/primitives/Toast";
import {useClientSearchParams,navigateClient} from "./src/lib/client-navigation";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
const params=new URLSearchParams(location.search),locale=params.get("locale")||"en";
const triage={queue:"review",priority:"medium",disposition:"inbox",flags:[],reason:"Promotional mailing list",summary:"Newsletter",suggestedAction:"Read",labels:[],suggestedLabels:[],dismissedLabels:[],source:"fallback",userLockedFields:[],version:2,reviewState:"ready"};
const message={id:"routing-fixture",provider:"gmail",fromEmail:"offers@example.com",sender:"Example newsletters",listId:params.has("senderOnly")?undefined:"promotions.example.com",recipients:["test@example.com"],subject:"Newsletter routing browser acceptance",preview:"Weekly promotional offers",cardPreview:"Weekly promotional offers",cardContentFlags:[],triage,verificationMatched:false,attachments:[],receivedAt:"2026-10-25T00:00:00Z",isUnread:false};
window.calls=[];window.commands=[];window.undo=[];
let saved;
window.fetch=async(url,init)=>{
 const u=String(url),body=init?.body?JSON.parse(init.body):undefined;
 window.calls.push({url:u,method:init?.method,body});
 if(u.startsWith("/api/email/messages/routing-fixture"))return Response.json({message:{...message,bodyText:"Weekly promotional offers",thread:[]}});
 if(u==="/api/workspace/capabilities")return Response.json({ai:{permitted:true,runtimeAvailable:true,available:true,reason:"available"}});
 if(u.startsWith("/api/email/labels"))return Response.json({labels:[]});
 if(u.startsWith("/api/email/category-manager-config"))return Response.json({rules:[],ruleSets:saved?[saved]:[]});
 if(u==="/api/email/triage-rule-sets" && init?.method==="POST"){
   if(window.failSave)return Response.json({error:"Could not save test rule."},{status:500});
   saved={id:"saved-routing",enabled:true,source:"user_explicit",matchCount:0,...body};return Response.json({ruleSet:saved});
 }
 if(u==="/api/email/triage-rule-sets/preview")return Response.json({preview:{id:"preview-routing",status:"succeeded",total:2,completed:2,matched:1,failed:0,examples:[{id:"offer-1",sender:"offers@example.com",subject:"Weekly research conference announcements"}]}});
 return Response.json({});
};
const noop=()=>{};
function App(){
 const [visible,setVisible]=useState(true);
 const search=useClientSearchParams(new URLSearchParams(location.search));
 return <><main style={{maxWidth:920,margin:"0 auto",padding:16}}>
 <h1>Inbox routing acceptance</h1>
 {visible?<EmailMessageCard userId="routing-user" message={message} availableLabels={[]} forwardSignature={{closingPhrase:"Best,",signatureName:"Test"}} draftingPreferences={normalizeEmailDraftingPreferences({closingPhrase:"Best,",signatureName:"Test"})} onSaveForwardSignature={async()=>{}} layout="pane"
 onCommand={async(command)=>{window.commands.push(command);if(params.has("failMove"))throw Error("Could not move test email.");setVisible(false);return {id:message.id,updatedAt:"2026-11-04T09:00:00Z",conversationHeadId:message.id};}}
 onTriageChange={async(update)=>{window.undo.push(update);setVisible(true);}}
 onDraft={noop} onReviseDraft={noop} onDraftChange={noop} onDraftReplyModeChange={noop} onRejectDraft={noop} onSaveDraft={noop} onSendDraft={noop} onManualDraftSaved={noop} onReanalyze={async()=>{}} />:<p>Moved email is outside the current view.</p>}
 </main><CategoryManager variant="sheet" open={search.get("manage")==="categories"} onClose={()=>{const next=new URLSearchParams(location.search);for(const key of ["manage","manageCategory","manageRule","ruleMatch","ruleValue"])next.delete(key);navigateClient("/inbox?"+next);}}/></>;
}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><ToastProvider><App/></ToastProvider></NextIntlClientProvider>);
` },
    bundle: true, write: false, outfile: "similar-routing-fixture.js", platform: "browser", jsx: "automatic", loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{ name: "fixture", setup(b) {
      b.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "manager", namespace: "fixture" }));
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
      b.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ loader: "js", contents: path === "manager"
        ? "export const useManagerWorkspace=()=>({setInput:()=>{}});export const useOptionalManagerWorkspace=useManagerWorkspace;"
        : "export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({replace:()=>{},push:()=>{}});" }));
    } }],
  });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});

async function open(page: Page, width: number, locale: string, extra = "") {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setViewportSize({ width, height: 900 });
  await page.route("https://fixture.local/**", route => route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div>` }));
  await page.goto(`https://fixture.local/inbox?workflow=important&accountId=work&locale=${locale}${extra}`);
  await page.addScriptTag({ content: script });
  await expect(page.getByLabel("Actions for Newsletter routing browser acceptance", { exact: true })).toBeVisible();
  return errors;
}

async function moveToFyi(page: Page) {
  const zh = new URL(page.url()).searchParams.get("locale") === "zh-CN";
  await page.getByRole("button", { name: zh ? "调整状态" : "Adjust status", exact: true }).click();
  await page.getByRole("menuitem", { name: "FYI", exact: true }).click();
}

async function openRoutingAfterMove(page: Page) {
 const locale = new URL(page.url()).searchParams.get("locale") === "zh-CN" ? zh : en;
 await page.getByRole("button", { name: locale.inbox.conversationStatus.undo, exact: true }).click();
 await page.getByRole("button", { name: "More", exact: true }).click();
 await expect(page.getByRole("menuitem", { name: locale === zh ? "设置类似邮件的去向…" : "Route similar emails…", exact: true })).toHaveCount(0);
 await page.keyboard.press("Escape");
 await openRuleDraft(page, { listId: "promotions.example.com", fromEmail: "offers@example.com" });
}

async function openRuleDraft(page: Page, sender: { listId?: string; fromEmail: string }) {
  const url = new URL(page.url());
  url.searchParams.set("manage", "categories");
  url.searchParams.set("manageCategory", "workflow:important");
  url.searchParams.set("manageRule", "new");
  url.searchParams.set("ruleMatch", sender.listId ? "list_id" : "exact_sender");
  url.searchParams.set("ruleValue", sender.listId ?? sender.fromEmail);
  await page.evaluate(path => {
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, url.href);
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280]) {
  const c = (locale === "en" ? en : zh).inbox.conversationStatus;
  const managerCopy = (locale === "en" ? en : zh).route.email.categoryManager;
  test(`status Undo and explicit routing preserve approval in ${locale} at ${width}px`, async ({ page }, info) => {
    const errors = await open(page, width, locale);
    await moveToFyi(page);
    await expect(page.getByText("Moved email is outside the current view.")).toBeVisible();
    await expect(page.getByRole("button", { name: locale === "zh-CN" ? "创建规则" : "Create rule", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: c.undo, exact: true })).toBeVisible();
    if (width <= 900) expect(await page.locator(".om-toast-actions button").evaluateAll(buttons => buttons.every(button => button.getBoundingClientRect().height >= 44))).toBe(true);
    await page.screenshot({ path: info.outputPath("move-prompt.png"), fullPage: true, animations: "disabled" });
    await openRoutingAfterMove(page);
    await expect(page.locator(".om-rule-plain")).toContainText("promotions.example.com");
    expect(new URL(page.url()).searchParams.get("manageCategory")).toBe("workflow:important");
    expect(new URL(page.url()).searchParams.get("accountId")).toBe("work");
    expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.url === "/api/email/triage-rule-sets" && c.method === "POST"))).toBe(false);
    expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.url.includes("triage-rule-proposals")))).toBe(false);
    await page.getByRole("button", { name: managerCopy.previewMatches, exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.url.endsWith("/preview")))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath("rule-review.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: managerCopy.approveRule, exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.url === "/api/email/triage-rule-sets" && c.method === "POST")?.body)).toMatchObject({ target: { kind: "workflow", view: "important" }, groups: [{ conditions: [{ matchType: "list_id", matchValue: "promotions.example.com" }] }] });
    await expect(page.locator(".om-rule-proposal")).toContainText(managerCopy.savedRuleTitle);
    expect(errors).toEqual([]);
  });

  test(`Undo restores the removed email in ${locale} at ${width}px`, async ({ page }) => {
    const errors = await open(page, width, locale);
    await moveToFyi(page);
    await page.getByRole("button", { name: c.undo, exact: true }).click();
    await expect(page.getByLabel("Actions for Newsletter routing browser acceptance", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).undo)).toEqual([expect.objectContaining({ queue: "review", priority: "medium", disposition: "inbox", flags: [], dueAt: null, expectedUpdatedAt: "2026-11-04T09:00:00Z", expectedConversationHeadId: "routing-fixture" })]);
    expect(errors).toEqual([]);
  });

  test(`a saved sender draft link opens routing without moving mail in ${locale} at ${width}px`, async ({ page }, info) => {
    const errors = await open(page, width, locale, "&senderOnly=1");
    await openRuleDraft(page, { fromEmail: "offers@example.com" });
    await expect(page.locator(".om-rule-plain")).toContainText("offers@example.com");
    expect(await page.evaluate(() => (window as any).commands)).toEqual([]);
    await page.getByRole("button", { name: managerCopy.editConditions, exact: true }).click();
    await page.getByRole("combobox", { name: managerCopy.destination, exact: true }).selectOption("workflow:fyi");
    await page.locator(".om-rule-condition-row input").fill("promotions@example.com");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath("edit-sender-rule.png"), fullPage: true, animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(page.locator(".om-category-manager")).toBeHidden();
    const params = new URL(page.url()).searchParams;
    expect(params.get("workflow")).toBe("important");
    expect(params.get("accountId")).toBe("work");
    expect(params.has("ruleValue")).toBe(false);
    expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.url === "/api/email/triage-rule-sets" && c.method === "POST"))).toBe(false);
    expect(errors).toEqual([]);
  });
}

test("a failed move offers no routing prompt", async ({ page }) => {
  await open(page, 390, "en", "&failMove=1");
  await moveToFyi(page);
  await expect(page.getByText("Could not move test email.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create rule", exact: true })).toHaveCount(0);
});

test("a failed rule save keeps the review available for retry", async ({ page }) => {
  await open(page, 1280, "en"); await moveToFyi(page);
  await openRoutingAfterMove(page);
  await page.evaluate(() => { (window as any).failSave = true; });
  await page.getByRole("button", { name: "Approve rule", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Rule", exact: true }).getByRole("alert")).toContainText("Could not save test rule.");
  await expect(page.getByRole("button", { name: "Approve rule", exact: true })).toBeEnabled();
});

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280]) {
 test(`semantic workflow preview and approval in ${locale} at ${width}px`, async ({page}) => {
  const copy = (locale === "en" ? en : zh).route.email.categoryManager;
  const errors = await open(page, width, locale);
  await moveToFyi(page);
  await openRoutingAfterMove(page);
  await page.getByRole("button", {name: copy.meaningInstead, exact: true}).click();
  const meaning = "Research conference announcements, excluding invoices and messages requiring my response";
  await page.locator(".om-rule-group input").fill(meaning);
  const save = page.getByRole("button", {name: copy.approveRule, exact: true});
  await expect(save).toBeDisabled();
  await page.getByRole("button", {name: copy.previewMatches, exact: true}).click();
  await expect(page.getByText("Weekly research conference announcements", {exact: false})).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", await page.evaluate(() => document.documentElement.clientWidth));
  await save.click();
  const requests = await page.evaluate(() => (window as any).calls.filter((call:any) => call.url === "/api/email/triage-rule-sets" && call.method === "POST"));
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toMatchObject({target:{kind:"workflow",view:"important"},groups:[{conditions:[{matchType:"semantic_matches",matchValue:meaning}]}]});
  expect(errors).toEqual([]);
 });
}
