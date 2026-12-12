import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl"; import en from "./messages/en.json"; import zh from "./messages/zh-CN.json";
import {CategoryManager} from "./src/components/email/CategoryManager";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const label={id:"hollin",name:"Hollin",slug:"hollin",kind:"custom",status:"active",description:"University mail",routingInstructions:"University mail",counterexamples:"",applicationMode:"auto",createdBy:"user",isPinned:false,isHidden:false};
window.calls=[]; let rule;
const listMode=new URLSearchParams(location.search).get("mode")==="list";
const scrollMode=new URLSearchParams(location.search).has("scroll");
const pageMode=new URLSearchParams(location.search).has("page");
const existingRules=[
 {id:"sender",groups:[{conditions:[{matchType:"exact_sender",matchValue:"ruohale@gmail.com"}]}],target:{kind:"category",labelId:"hollin"},enabled:true,source:"user_explicit",matchCount:5},
 {id:"scoped",groups:[{conditions:[{matchType:"subject_contains",matchValue:"都市分析入門"}]}],target:{kind:"workflow",view:"important"},scopeLabelId:"hollin",enabled:true,source:"user_explicit",matchCount:11}
];
if(scrollMode) existingRules.push(...Array.from({length:30},(_,i)=>({id:"long-"+i,groups:[{conditions:[{matchType:"exact_sender",matchValue:"long-"+i+"@example.com"}]}],target:{kind:"workflow",view:"important"},enabled:i%2===0,source:"user_explicit",matchCount:i})));
window.fetch=async(url,init)=>{const u=String(url),body=init?.body?JSON.parse(init.body):undefined;window.calls.push({url:u,method:init?.method,body});let payload={};
if(u==="/api/workspace/capabilities")payload={ai:{permitted:!new URLSearchParams(location.search).has("free"),runtimeAvailable:true,available:!new URLSearchParams(location.search).has("free"),reason:new URLSearchParams(location.search).has("free")?"not_entitled":"ready"}};
else if(u.startsWith("/api/email/labels?"))payload={labels:scrollMode?Array.from({length:14},(_,i)=>({...label,id:i===0?"hollin":"label-"+i,name:i===0?"Hollin":"Category "+i})): [label]};
else if(u.startsWith("/api/email/category-manager-config?"))payload={rules:[],ruleSets:listMode?existingRules:rule?[rule]:[]};
else if(u==="/api/email/triage-rule-proposals")payload={proposal:{originalIntent:body.instruction,target:body.target,groups:[{conditions:[{matchType:"exact_sender",matchValue:"ruohale@gmail.com"}]}],summary:"One OR group with one AND condition on the literal From header",warnings:[]}};
else if(u==="/api/email/triage-rule-sets"||u==="/api/email/triage-rule-sets/set-1"){rule={id:"set-1",source:"user_explicit",enabled:true,matchCount:0,...body};payload={ruleSet:rule};}
else if(u.endsWith("/apply-to-recent"))payload=init?.method==="POST"?{result:{enqueued:5,matched:5}}:{progress:{total:5,pending:0,running:0,succeeded:5,failed:0,deadLetter:0}};
else if(u==="/api/email/triage-rule-sets/preview")payload={preview:{id:"preview",status:"succeeded",total:2,completed:2,matched:2,failed:0,examples:[{id:"one",sender:"prof@example.org",subject:"Seminar",receivedAt:"2026-12-01T12:00:00Z"},{id:"two",sender:"office@example.org",subject:"Schedule"}]}};
return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}>{pageMode?<main style={{height:"100dvh",display:"flex",flexDirection:"column",overflow:"hidden"}}><div className="om-main-header">Settings</div><div className="om-main-scroll" tabIndex={0}><div className="om-settings-layout"><nav className="om-settings-nav">Categories</nav><div><CategoryManager variant="page" /></div></div></div></main>:<CategoryManager variant="sheet" open onClose={()=>{}}/>}</NextIntlClientProvider>);
` }, bundle:true, write:false, platform:"browser", jsx:"automatic", define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"}, plugins:[{name:"fixture",setup(b){
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="manager"?"export const useManagerWorkspace=()=>({setInput:()=>{}});":"export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({replace:()=>{}});",loader:"js"}));
 }}] }); script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"]) for(const width of [390,1280]) test(`additive category rule in ${locale} at ${width}px`,async({page},info)=>{
 const errors:string[]=[]; page.on("pageerror",error=>{ errors.push(error.message); console.log("BROWSER ERROR",error.message); });
 await page.setViewportSize({width,height:900});
 await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto(`https://fixture.local/inbox?manage=categories&manageCategory=custom:hollin&manageRule=new&locale=${locale}`);
 await page.addScriptTag({content:script});
 const toggle=page.getByRole("checkbox",{name:locale==="en"?"Also set mail status":"同时设置邮件状态"});
 await expect(toggle).not.toBeChecked(); await expect(page.locator(".om-rule-composer select")).toHaveCount(0);
 await expect(page.getByText(locale==="en"?"Add to Hollin":"添加到Hollin",{exact:true})).toBeVisible();
 const description=page.locator(".om-rule-composer textarea");await description.fill("emails from ruohale@gmail.com should also be in Hollin");
 await toggle.focus(); await page.keyboard.press("Space");
 await page.locator(".om-rule-composer select").selectOption("suggestions");
 await toggle.uncheck();await expect(description).toHaveValue("emails from ruohale@gmail.com should also be in Hollin");
 await page.screenshot({path:info.outputPath("category-only.png"),fullPage:true});
 await page.locator(".om-rule-composer .om-button-primary").click();
 await expect(page.locator(".om-rule-proposal")).toBeVisible();
 const plain=page.locator(".om-rule-plain");
 await expect(plain).toHaveText(locale==="en"?"Add emails from ruohale@gmail.com to Hollin. Continue reviewing each email individually.":"将来自ruohale@gmail.com的邮件添加到Hollin。 继续逐封判断邮件的处理方式。");
 await expect(page.getByText("One OR group with one AND condition on the literal From header")).toHaveCount(0);
 const logic=page.locator(".om-rule-logic");
 await expect(logic).not.toHaveAttribute("open","");
 await logic.locator("summary").focus();await page.keyboard.press("Enter");
 await expect(logic).toHaveAttribute("open","");
 await expect(page.locator(".om-rule-formula")).toHaveText('sender(email) = "ruohale@gmail.com" ⇒ addCategory(email, "Hollin")');
 expect(await page.locator(".om-rule-formula").evaluate(el=>getComputedStyle(el).fontFamily)).toContain("Cambria Math");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("plain-and-math.png"),fullPage:true});
 await page.getByRole("button",{name:locale==="en"?"Edit conditions":"编辑条件"}).click();
 const sender=page.locator(".om-rule-condition-row input").first(); await sender.fill("updated@hollin.jp");
 await expect(page.locator(".om-rule-preview")).toContainText("updated@hollin.jp");
 await page.getByRole("button",{name:locale==="en"?"Back to proposal":"返回建议"}).click();
 await expect(plain).toContainText("updated@hollin.jp");
 await logic.locator("summary").click();
 await expect(page.locator(".om-rule-formula")).toContainText('sender(email) = "updated@hollin.jp"');
 await page.locator(".om-rule-change textarea").fill("restore original sender");await page.locator(".om-rule-change button").click();
 await expect(plain).toContainText("ruohale@gmail.com");
 await expect(page.locator(".om-rule-formula")).toContainText('sender(email) = "ruohale@gmail.com"');
 await page.locator(".om-rule-proposal .om-button-primary").click();
 await expect(page.locator(".om-rule-management-actions")).toBeVisible();
 const saved=await page.evaluate(()=> (window as any).calls.find((c:any)=>c.url==="/api/email/triage-rule-sets"&&c.method==="POST").body);
 expect(saved.target).toEqual({kind:"category",labelId:"hollin"});expect(saved.scopeLabelId).toBeUndefined();
 await expect(page.getByRole("region",{name:locale==="en"?"Saved rule":"已保存的规则"})).toBeVisible();
 await expect(page.locator(".om-rule-condition-row")).toHaveCount(0);
 await expect(logic).not.toHaveAttribute("open","");
 await page.getByRole("button",{name:locale==="en"?"Preview recent matches":"预览最近匹配"}).click();
 await expect(page.getByText("prof@example.org")).toBeVisible();
 await expect(page.locator(".om-rule-results [role=status]")).toContainText(locale==="en"?"2 recent emails match":"最近有 2 封邮件符合");
 await page.screenshot({path:info.outputPath("saved-rule-summary.png"),fullPage:true});
 await page.getByRole("button",{name:locale==="en"?"Edit conditions":"编辑条件"}).click();
 await page.locator(".om-rule-condition-row input").first().fill("discard@hollin.jp");
 await page.getByRole("button",{name:locale==="en"?"Cancel":"取消",exact:true}).click();
 await expect(plain).toContainText("ruohale@gmail.com");
 await expect(plain).not.toContainText("discard@hollin.jp");
 await page.getByRole("button",{name:locale==="en"?"Edit conditions":"编辑条件"}).click();
 await expect(toggle).not.toBeChecked();await toggle.check();
 await page.locator(".om-rule-detail select").first().selectOption("suggestions");
 await page.locator(".om-rule-detail > .om-actions-row .om-button-primary").click();
 const revised=await page.evaluate(()=> (window as any).calls.find((c:any)=>c.url==="/api/email/triage-rule-sets/set-1"&&c.method==="PATCH").body);
 expect(revised.target).toEqual({kind:"category",labelId:"hollin",workflowView:"suggestions"});
 await expect(page.locator(".om-rule-condition-row")).toHaveCount(0);
 await expect(plain).toContainText(locale==="en"?"Needs action":"需要行动");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("category-with-workflow.png"),fullPage:true});
 expect(errors).toEqual([]);
});

for (const locale of ["en", "zh-CN"]) for (const width of [390, 1280]) test(`additional rule list in ${locale} at ${width}px`, async ({ page }, info) => {
 await page.setViewportSize({ width, height: 900 });
 await page.route("https://fixture.local/**", route => route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div>` }));
 await page.goto(`https://fixture.local/inbox?manage=categories&manageCategory=custom:hollin&mode=list&locale=${locale}`);
 await page.addScriptTag({ content: script });
 const section = page.getByRole("region", { name: locale === "en" ? "Additional triage rules" : "附加分诊规则" });
 await expect(section.locator(".om-rule-row")).toHaveCount(2);
 const sender = section.getByRole("button", { name: /ruohale@gmail.com/ });
 await expect(sender).toContainText(locale === "en" ? "Add to Hollin" : "添加到Hollin");
 await expect(section.getByRole("button", { name: /都市分析入門/ })).toContainText(locale === "en" ? "Within Hollin → For review" : "在Hollin内 → 待查看");
 await section.scrollIntoViewIfNeeded();
 expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({ path: info.outputPath("additional-rules.png"), fullPage: true });
 await sender.focus(); await page.keyboard.press("Enter");
 await expect(page.getByRole("region", { name: locale === "en" ? "Saved rule" : "已保存的规则" })).toContainText("ruohale@gmail.com");
 await expect(page).toHaveURL(/manageRule=sender/);
});

for (const locale of ["en", "zh-CN"]) for (const width of [390,1280]) test(`recent apply message in ${locale} at ${width}px`, async ({page},info) => {
 await page.setViewportSize({width,height:900});
 await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto(`https://fixture.local/inbox?manage=categories&manageCategory=custom:hollin&manageRule=sender&mode=list&locale=${locale}`);
 await page.addScriptTag({content:script});
 await page.getByRole("button",{name:locale==="en"?"Apply to recent":"应用到最近邮件"}).click();
 await expect(page.getByText(locale==="en"?"Queued 5 messages for processing":"已加入队列 5 封待处理邮件",{exact:true})).toBeVisible();
 await expect(page.getByText(locale==="en"?"Finished processing 5 emails.":"已完成 5 封邮件的处理。")).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("recent-apply-complete.png"),fullPage:true});
});

for (const width of [390,1280]) test("free saved rule remains readable and editable at "+width+"px", async ({page}) => {
  await page.setViewportSize({width,height:900});
  await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:"<style>"+css+"</style><div id='root'></div>"}));
  await page.goto("https://fixture.local/inbox?manage=categories&manageCategory=custom:hollin&manageRule=sender&mode=list&free=true");
  await page.addScriptTag({content:script});
  await expect(page.getByRole("region",{name:"Saved rule"})).toContainText("ruohale@gmail.com");
  await page.getByRole("button",{name:"Edit conditions"}).click();
  await expect(page.getByRole("textbox", {name:"Value",exact:true})).toHaveValue("ruohale@gmail.com");
  expect(await page.evaluate(()=>(window as any).calls.some((c:any)=>c.url==="/api/email/triage-rule-proposals"))).toBe(false);
});
for (const width of [390, 1280]) for (const variant of ["page", "sheet"]) test(`category scrolling and navigation ${variant} at ${width}px`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height: 844 });
  await page.route("https://fixture.local/**", route => route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div>` }));
  await page.goto(`https://fixture.local/settings/email/categories?manage=categories&mode=list&scroll=1${variant === "page" ? "&page=1" : ""}`);
  await page.addScriptTag({ content: script });
  const scroller = page.locator(variant === "page" ? ".om-main-scroll" : ".om-category-manager-body");
  const body = page.locator(".om-category-manager-body");
  await page.getByRole("button", { name: /Mail status rules/ }).click();
  if (variant === "page") {
    await expect(body).not.toHaveClass(/om-sheet-body/);
    expect(await body.evaluate(el => getComputedStyle(el).overflowY)).toBe("visible");
  } else {
    await expect(body).toHaveClass(/om-sheet-body/);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  }
  await scroller.evaluate(el => el.scrollTop = 0);
  await body.hover({ position: { x: 30, y: 30 } });
  await page.mouse.wheel(0, 450);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await scroller.evaluate(el => el.scrollTop = 0);
  // Small successive deltas exercise trackpad-style wheel input.
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 25);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await scroller.evaluate(el => el.scrollTop = 0);
  // Chromium's native touch gesture dispatch exercises scrolling rather than JS scroll calls.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const box = (await scroller.boundingBox())!;
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + Math.min(box.height - 40, 500));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let dy = 30; dy <= 240; dy += 30) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - dy }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await cdp.detach();
  // Tab to a real control, then let native keyboard scrolling reveal the final workflow.
  await page.getByRole("button", { name: /Mail status rules/ }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+End");
  await expect(page.getByRole("button", { name: /^Trash/ })).toBeInViewport();
  await page.getByRole("button", { name: /^Trash/ }).click();
  await expect(page.getByText("No rules yet.")).toBeVisible();
  await expect(page.locator(".om-banner-warning")).toBeVisible();
  await page.getByRole("button", { name: "Back to categories" }).click();
  await page.getByRole("button", { name: /^For review/ }).click();
  await expect(page.locator(".om-category-rules .om-rule-row")).toHaveCount(31);
  await page.locator(".om-category-rules .om-rule-row").first().focus();
  await page.keyboard.press("Control+End");
  await expect(page.getByRole("button", { name: /long-29@example.com/ })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("long-workflow.png"), fullPage: true });
  await page.getByRole("button", { name: /long-29@example.com/ }).click();
  await expect(page.getByRole("region", { name: "Saved rule" })).toContainText("long-29@example.com");
  await page.getByRole("button", { name: "Back to category" }).click();
  await expect(page.locator(".om-category-rules .om-rule-row")).toHaveCount(31);
  await page.getByRole("button", { name: "Back to categories" }).click();
  await page.getByRole("button", { name: "New category", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Unsaved category");
  await page.getByRole("button", { name: "Back to categories" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Discard" }).last()).toBeVisible();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Unsaved category");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (variant === "page") expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await page.screenshot({ path: info.outputPath("category-scroll.png"), fullPage: true });
});
for (const width of [390, 1280]) test(`category creation methods at ${width}px`, async ({page}, info) => {
  await page.setViewportSize({width, height: 840});
  await page.route("https://fixture.local/**", route => route.fulfill({contentType:"text/html", body:`<style>${css}</style><div id="root"></div>`}));
  await page.goto("https://fixture.local/inbox?manage=categories&manageCategory=new");
  await page.addScriptTag({content:script});
  await page.getByLabel("Name", {exact:true}).fill("GitHub · Albarque");
  await page.getByLabel("Definition", {exact:true}).fill("GitHub notifications about my repository SYU8384/albarque");
  await page.getByLabel("Use AI to judge each email by meaning").check();
  await expect(page.getByRole("button", {name:"Preview by meaning"})).toBeEnabled();
  await page.screenshot({path:info.outputPath("create.png"),animations:"disabled"});
  await page.getByLabel("Set conditions").check();
  await page.getByRole("combobox", {name:"Condition",exact:true}).selectOption("sender_domain");
  await page.getByLabel("Value", {exact:true}).fill("github.com");
  await expect(page.getByRole("button", {name:"Create category"})).toBeEnabled();
  await expect(page.locator(".om-rule-condition-row")).toBeVisible();
  expect(await page.locator(".om-category-create-fields").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({path:info.outputPath("conditions.png"),animations:"disabled"});
  await page.getByLabel("Add by hand").check();
  await expect(page.locator(".om-rule-condition-row")).toHaveCount(0);
});
