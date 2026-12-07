import {test,expect,type Page} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
const moduleCss=readFileSync("src/components/email/mailing-lists.module.css","utf8");
const css=readFileSync("src/app/globals.css","utf8")+moduleCss.replace(/\.([A-Za-z][\w-]*)/g,".ml_$1").replace(/:global\(\.ml_([^)]*)\)/g,".$1");
const classes=Object.fromEntries([...moduleCss.matchAll(/\.([A-Za-z][\w-]*)/g)].map(m=>[m[1],"ml_"+m[1]]));
let script:string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
 import {MailingListsPage} from "./src/components/email/MailingListsPage";
 const accounts=[{id:"personal",email:"personal.research.account@example.com",status:"connected",scanSupported:true},{id:"work",email:"work@example.com",status:"connected",scanSupported:true}];
 const row=(id,accountId,action)=>({id:id.repeat(64),accountId,accountEmail:accounts.find(a=>a.id===accountId).email,name:id==="c"?"LinkedIn":"Medium",sender:"Newsletter <news@example.com>",listId:"news.example.com",evidence:"headers",recentCount:id==="a"?8:12,lastReceivedAt:"2026-10-20T00:00:00Z",messageId:"message-"+id,action,status:"detected",...(action==="website"?{manualUrl:"https://example.com/leave"}:{})});
 const state={lists:[row("a","personal","one_click"),row("b","work","email"),row("c","personal","website")],scans:[],accounts,delay:{},writes:[],failId:null};window.fixtureState=state;
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 window.fetch=async(input,options)=>{
  const url=new URL(String(input),location.origin);
  if(options?.method==="POST"){
   const body=JSON.parse(options.body);state.writes.push(body);
   if(body.operation==="scan"){state.scans.push({account_id:body.accountId,status:"queued",inspected:0,updated_at:new Date().toISOString()});return Response.json({queued:true});}
   if(body.operation==="confirm"){const r=state.lists.find(r=>r.id===body.id);r.status="confirmed";r.attempt.canConfirm=false;return Response.json({ok:true});}
   if(body.operation==="block_sender"){if(state.failBlock)return Response.json({error:"offline"},{status:500});const sender=state.lists.find(r=>r.id===body.id).sender;for(const r of state.lists.filter(r=>r.sender===sender))r.senderBlocked=body.blocked;return Response.json({id:body.id,senderBlocked:body.blocked});}
   return Response.json({results:body.ids.map(id=>{const r=state.lists.find(r=>r.id===id);r.status=id===state.failId?"failed":"request_sent";return {id,status:r.status};})});
  }
  if(url.pathname.startsWith("/api/email/mailing-lists/")&&url.pathname.endsWith("/messages")){
   const id=url.pathname.split("/").at(-2),letter=id[0],offset=Number(url.searchParams.get("offset")||0);
   await wait(state.activityDelay?.[letter]||0);
   if(state.activityFail)return Response.json({error:"offline"},{status:500});
   const messages=state.activityEmpty?[]:[{id:"message-"+letter+(offset?"-more":""),subject:"Newsletter "+letter.toUpperCase()+(offset?" older":""),sender:"news@example.com",receivedAt:"2026-11-07T01:00:00Z"}];
   return Response.json({messages,...(state.activityPaging&&!offset?{nextOffset:50}:{})});
  }
  if(url.pathname.startsWith("/api/email/messages/")){
   await wait(state.bodyDelay||0);if(state.bodyFail)return Response.json({error:"offline"},{status:500});
   const id=url.pathname.split("/").at(-1);
   return Response.json({message:{bodyText:"Plain body for "+id,bodyHtml:"<p>Newsletter body for "+id+"</p>",hasBlockedRemoteImages:true,blockedRemoteImageCount:1}});
  }
  const account=url.searchParams.get("accountId")||"";
  const result=structuredClone({...state,lists:state.lists.filter(r=>!account||r.accountId===account)});
  await wait(state.delay[account]||0);return Response.json(result);
 };
 createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={window.fixtureLocale} messages={{}}><MailingListsPage/></NextIntlClientProvider>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"',},plugins:[{name:"fixture",setup(b){
  b.onLoad({filter:/ManagerWorkspaceProvider\.tsx$/},()=>({contents:'export const useManagerWorkspace=()=>({userId:window.fixtureUser ?? "fixture"});',loader:"js"}));
  b.onLoad({filter:/mailing-lists\.module\.css$/},()=>({contents:"export default "+JSON.stringify(classes),loader:"js"}));
  b.onResolve({filter:/^next\/(link|navigation)$/},args=>({path:args.path,namespace:"mock"}));
  b.onLoad({filter:/.*/,namespace:"mock"},args=>({resolveDir:process.cwd(),loader:"tsx",contents:args.path.endsWith("navigation")?'export const useSearchParams=()=>new URLSearchParams(location.search);':'import React from "react";export default function Link({href,children,...rest}){const url=typeof href==="string"?href:href.pathname+(href.search||(href.query&&Object.keys(href.query).length?"?"+new URLSearchParams(href.query):""));return <a {...rest} href={url}>{children}</a>}'}));
 }}]});
 script=result.outputFiles[0].text;
});
async function open(page:Page,locale="en",scheme="light",query=""){
 await page.route("https://mailing-fixture.invalid/**",route=>route.fulfill({contentType:"text/html",body:'<html><div id="root" style="height:100dvh;display:flex;flex-direction:column;min-height:0"></div></html>'}));
 await page.goto("https://mailing-fixture.invalid/inbox/mailing-lists"+query);
 await page.addStyleTag({content:css});
 await page.evaluate(({locale,scheme})=>{Object.assign(window,{fixtureLocale:locale});document.documentElement.dataset.theme=scheme;document.documentElement.dataset.colorScheme=scheme;document.documentElement.style.colorScheme=scheme;},{locale,scheme});
 await page.addScriptTag({content:script});await expect(page.locator("[data-mailing-list]")).toHaveCount(query.includes("accountId=work")?1:3);
}

for(const locale of ["en","zh-CN","ja"])for(const width of [390,1280]){
 test(`block and unblock a sender without unsubscribe headers ${locale} ${width}px`,async({page},info)=>{
  await page.setViewportSize({width,height:900});await open(page,locale);
  await page.evaluate(()=>{const row=(window as any).fixtureState.lists[0];Object.assign(row,{action:"unavailable",manualUrl:undefined,canBlockSender:true});});
  const labels=locale==="ja"?{account:"メールアカウント",block:"送信元をブロック",unblock:"ブロックを解除",status:"Albarque でブロック済み"}:locale==="zh-CN"?{account:"邮箱账户",block:"屏蔽发件人",unblock:"取消屏蔽",status:"已在 Albarque 屏蔽"}:{account:"Email account",block:"Block sender",unblock:"Unblock sender",status:"Blocked in Albarque"};
  await page.getByRole("combobox",{name:labels.account}).selectOption("work");
  await expect(page.locator("[data-mailing-list]")).toHaveCount(1);
  await page.getByRole("combobox",{name:labels.account}).selectOption("personal");
  const row=page.locator('[data-mailing-list="'+"a".repeat(64)+'"]');
  await expect(row.getByRole("button",{name:labels.block,exact:true})).toBeVisible();
  await expect(row.getByRole("checkbox")).toBeDisabled();
  const prompts:string[]=[];page.on("dialog",dialog=>{prompts.push(dialog.message());void dialog.accept();});
  await row.getByRole("button",{name:labels.block,exact:true}).click();
  await expect(row.getByText(labels.status,{exact:true})).toBeVisible();
  await expect(row.getByRole("button",{name:labels.unblock,exact:true})).toBeVisible();
  expect(prompts[0]).toContain("news@example.com");
  expect(prompts[0]).toContain(locale==="ja"?"全アカウント":locale==="zh-CN"?"所有已连接账户":"all your connected accounts");
  expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([{operation:"block_sender",id:"a".repeat(64),blocked:true}]);
  await page.screenshot({path:info.outputPath("sender-blocked.png"),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await row.getByRole("button",{name:labels.unblock,exact:true}).click();
  await expect(row.getByRole("button",{name:labels.block,exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).fixtureState.writes.at(-1))).toEqual({operation:"block_sender",id:"a".repeat(64),blocked:false});
 });
}

test("sender block cancellation and failures preserve the current state",async({page})=>{
 await open(page);await page.evaluate(()=>{Object.assign((window as any).fixtureState.lists[0],{action:"unavailable",canBlockSender:true});});
 await page.getByRole("combobox",{name:"Email account"}).selectOption("work");
 await expect(page.locator("[data-mailing-list]")).toHaveCount(1);
 await page.getByRole("combobox",{name:"Email account"}).selectOption("personal");
 const row=page.locator('[data-mailing-list="'+"a".repeat(64)+'"]');
 page.once("dialog",dialog=>dialog.dismiss());
 await row.getByRole("button",{name:"Block sender",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([]);
 await page.evaluate(()=>{(window as any).fixtureState.failBlock=true;});
 page.once("dialog",dialog=>dialog.accept());
 await row.getByRole("button",{name:"Block sender",exact:true}).click();
 await expect(page.getByRole("status")).toContainText("Could not update the sender block");
 await expect(row.getByRole("button",{name:"Block sender",exact:true})).toBeVisible();
 await expect(row.getByText("Blocked in Albarque",{exact:true})).toHaveCount(0);
});
for(const locale of ["en","zh-CN","ja"])for(const scheme of ["light","dark"])for(const width of [390,1280]){
 test(`mailing lists ${locale} ${scheme} ${width}px`,async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:900});
  await open(page,locale,scheme);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const row=page.locator("[data-mailing-list]").first();await row.locator("summary").focus();await page.keyboard.press("Enter");await expect(row.locator("details")).toHaveAttribute("open","");
  await expect(row.locator("details a")).toHaveAttribute("href",/accountId=personal.*message=message-a/);
  if(width===390){expect((await row.locator(".ml_action button").boundingBox())!.height).toBeGreaterThanOrEqual(44);}
  await page.screenshot({path:info.outputPath("mailing-lists.png"),fullPage:true});
  const last=page.locator("[data-mailing-list]").last();
  await last.scrollIntoViewIfNeeded();await expect(last.getByRole("link",{name:locale==="ja"?"購読解除ページを開く":locale==="en"?"Open unsubscribe page":"打开退订页面"})).toBeInViewport();
  if(width===390){await page.screenshot({path:info.outputPath("mailing-lists-bottom.png")});expect(await page.locator(".om-main-scroll").evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);}

  const select=page.getByRole("combobox",{name:locale==="ja"?"メールアカウント":locale==="en"?"Email account":"邮箱账户"});await select.selectOption("work");
  await expect(page.locator("[data-mailing-list]")).toHaveCount(1);await expect(page).toHaveURL(/accountId=work/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
 });
}
test("reviews recipient accounts, traps focus, cancels and submits a partial batch",async({page})=>{
 await open(page);
 await page.getByRole("checkbox",{name:"Select all supported lists"}).check();
 const bulk=page.getByRole("button",{name:"Unsubscribe selected"});await bulk.click();
 const dialog=page.getByRole("dialog");await expect(dialog).toBeVisible();await expect(dialog.getByRole("listitem")).toHaveCount(2);
 await expect(dialog.getByText("work@example.com")).toBeVisible();await expect(dialog.getByRole("button",{name:"Cancel"})).toBeFocused();
 await page.keyboard.press("Shift+Tab");await expect(dialog.getByRole("button",{name:"Send requests"})).toBeFocused();
 await page.keyboard.press("Escape");await expect(dialog).not.toBeVisible();await expect(bulk).toBeFocused();
 await page.evaluate(()=>{(window as any).fixtureState.failId="b".repeat(64);});await bulk.click();await dialog.getByRole("button",{name:"Send requests"}).click();
 await expect(page.getByText("Request sent · unconfirmed",{exact:true})).toHaveCount(1);await expect(page.getByText("Failed",{exact:true})).toBeVisible();
 await expect(page.getByRole("status")).toContainText("Some requests");
 expect(await page.evaluate(()=>(window as any).fixtureState.writes[0].ids.length)).toBe(2);
});
test("changing accounts fences an older delayed response",async({page})=>{
 await open(page);await page.evaluate(()=>{(window as any).fixtureState.delay.personal=450;});
 const selector=page.getByRole("combobox",{name:"Email account"});
 await selector.selectOption("personal");await selector.selectOption("work");
 await expect(page.locator("[data-mailing-list]")).toHaveCount(1);
 await page.waitForTimeout(600);await expect(page.locator("[data-mailing-list]")).toHaveCount(1);await expect(page.locator("[data-mailing-list]").getByText("work@example.com",{exact:true})).toBeVisible();
});
test("scan scopes to account and shows progress; search, sort and status persist in URL",async({page})=>{
 await open(page,"en","light","?accountId=work&returnTo=%2Finbox%3FaccountId%3Dwork%26workflow%3Dfyi");
 await expect(page.getByRole("link",{name:"Back to Inbox"})).toHaveAttribute("href","/inbox?accountId=work&workflow=fyi");
 await page.getByRole("button",{name:"Scan older mail"}).click();await expect(page.getByText(/work@example.com: Scanning/)).toBeVisible();
 expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([{operation:"scan",accountId:"work"}]);
 await page.getByRole("textbox",{name:"Search mailing lists"}).fill("Medium");await expect(page).toHaveURL(/q=Medium/);
 await page.getByRole("combobox",{name:"Sort mailing lists"}).selectOption("frequent");await expect(page).toHaveURL(/sort=frequent/);
 await page.getByRole("button",{name:"Requests sent",exact:true}).click();await expect(page.getByText("No mailing lists found",{exact:true})).toBeVisible();await expect(page).toHaveURL(/status=requested/);
});
test("unknown outcomes and manual links never expose a repeat automatic action",async({page})=>{
 await open(page);await page.evaluate(()=>{(window as any).fixtureState.lists[0].status="unknown";});
 await page.getByRole("combobox",{name:"Email account"}).selectOption("personal");
 const row=page.locator('[data-mailing-list="'+ "a".repeat(64)+'"]');await expect(row.getByText("Outcome unknown",{exact:true})).toBeVisible();await expect(row.locator(".ml_action button")).toHaveCount(0);await expect(row.getByRole("checkbox")).toBeDisabled();
 const website=page.getByRole("link",{name:"Open unsubscribe page"});await expect(website).toHaveAttribute("target","_blank");await expect(website).toHaveAttribute("rel","noopener noreferrer");
 expect(await page.evaluate(()=>(window as any).fixtureState.writes.length)).toBe(0);
});

test("account options from the previous signed-in user disappear before the next response",async({page})=>{
 await open(page);
 await page.evaluate(()=>{const state=(window as any).fixtureState;(window as any).fixtureUser="other-user";state.delay[""]=450;state.lists=[];state.accounts=[{id:"other",email:"other@example.com",status:"connected",scanSupported:true}];});
 await page.getByRole("textbox",{name:"Search mailing lists"}).fill("x");
 await expect(page.getByRole("option",{name:"work@example.com"})).toHaveCount(0);
 await expect(page.getByRole("option",{name:"personal.research.account@example.com"})).toHaveCount(0);
 await expect(page.getByRole("option",{name:"other@example.com"})).toHaveCount(1);
});

test("Back to Inbox retains repeated recipient account parameters", async ({page}) => {
 const back="/inbox?accountId=personal&accountId=work&workflow=fyi";
 await open(page,"en","light","?returnTo="+encodeURIComponent(back));
 await expect(page.getByRole("link",{name:"Back to Inbox"})).toHaveAttribute("href",back);
});
for(const locale of ["en","zh-CN","ja"])for(const width of [320,768,1440]){
 test("aligned actions and honest outcomes "+locale+" "+width+"px",async({page},info)=>{
  await page.setViewportSize({width,height:1000});
  await open(page,locale);
  await page.evaluate(()=>{
   const s=(window as any).fixtureState,base=s.lists[0];
   s.lists.push(
    {...base,id:"d".repeat(64),name:'サンプルオンラインクリニック"',status:"request_sent",attempt:{id:"attempt-d",method:"one_click",canConfirm:true}},
    {...base,id:"e".repeat(64),name:"Uncertain",status:"unknown",attempt:{id:"attempt-e",method:"email",reason:"provider",canConfirm:true}},
    {...base,id:"f".repeat(64),name:"Failed",status:"failed",fallbackWebsite:"https://example.com/preferences",attempt:{id:"attempt-f",method:"one_click",reason:"http",httpStatus:302,canConfirm:true}},
    {...base,id:"g".repeat(64),name:"Confirmed",status:"confirmed",attempt:{id:"attempt-g",method:"email",canConfirm:false}},
    {...base,id:"h".repeat(64),name:"Pending",status:"pending"});
  });
  const account=page.getByRole("combobox",{name:locale==="ja"?"メールアカウント":locale==="en"?"Email account":"邮箱账户"});
  await account.selectOption("work");await expect(page.locator("[data-mailing-list]")).toHaveCount(1);
  await account.selectOption("");await expect(page.locator("[data-mailing-list]")).toHaveCount(8);
  const article=(id:string)=>page.locator('[data-mailing-list="'+id.repeat(64)+'"]');
  const actions=page.locator(".ml_action").locator("button,a");
  const boxes=await actions.evaluateAll(nodes=>nodes.map(n=>{const b=n.getBoundingClientRect();return {width:b.width,height:b.height,right:b.right};}));
  expect(Math.max(...boxes.map(b=>b.width))-Math.min(...boxes.map(b=>b.width))).toBeLessThan(1);
  expect(Math.min(...boxes.map(b=>b.height))).toBeGreaterThanOrEqual(width<=1000?44:36);
  if(width===1440){
   expect(Math.max(...boxes.map(b=>b.right))-Math.min(...boxes.map(b=>b.right))).toBeLessThan(1);
   // Contextual next-step guidance intentionally adds a second row only where needed.
   const heights=await page.locator("[data-mailing-list]").evaluateAll(nodes=>nodes.filter(n=>!n.querySelector(".ml_rowHelp")).map(n=>n.getBoundingClientRect().height));
   expect(Math.max(...heights)-Math.min(...heights)).toBeLessThan(1);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(article("g").locator(".ml_action button")).toHaveCount(0);
  await expect(article("h").locator(".ml_action button")).toHaveCount(0);
  await expect(article("d").getByRole("checkbox")).toBeDisabled();
  await expect(article("e").getByRole("checkbox")).toBeDisabled();
  await expect(article("f").locator(".ml_action a")).toHaveAttribute("href","https://example.com/preferences");
  await expect(article("d").locator("strong")).toHaveText("サンプルオンラインクリニック");
  await expect(article("a").locator(".ml_identity span")).toHaveText("news@example.com");
  await page.screenshot({path:info.outputPath("aligned-subscriptions.png"),fullPage:true});
  expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([]);
 });
}

test("sender confirmation stays deliberate and failure details retain recovery actions",async({page})=>{
 await open(page);
 await page.evaluate(()=>{
  const r=(window as any).fixtureState.lists[0];
  Object.assign(r,{status:"failed",fallbackWebsite:"https://example.com/preferences",attempt:{id:"attempt-a",method:"one_click",reason:"http",httpStatus:302,canConfirm:true}});
 });
 await page.getByRole("combobox",{name:"Email account"}).selectOption("personal");
 const row=page.locator('[data-mailing-list="'+"a".repeat(64)+'"]');
 await row.locator("summary").click();
 await expect(row.getByText("The sender redirected the request (302)",{exact:true})).toBeVisible();
 await expect(row.getByRole("button",{name:"Retry",exact:true})).toBeVisible();
 page.once("dialog",dialog=>dialog.dismiss());
 await row.getByRole("button",{name:"Record confirmation",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).fixtureState.writes.length)).toBe(0);
 page.once("dialog",dialog=>dialog.accept());
 await row.getByRole("button",{name:"Record confirmation",exact:true}).click();
 await expect(row.getByText("Confirmed unsubscribed",{exact:true})).toBeVisible();
 await expect(row.getByRole("button",{name:"Retry",exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([{operation:"confirm",id:"a".repeat(64),attemptId:"attempt-a",senderConfirmed:true}]);
});

for(const locale of ["en","zh-CN","ja"])for(const width of [390,1280]){
 test(`activity popup list reader back and outside-close ${locale} ${width}px`,async({page},info)=>{
  await page.setViewportSize({width,height:900});await open(page,locale);
  const initialUrl=page.url(),trigger=page.locator(".ml_activityCount").first();
  if(width===390)expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  const popup=page.locator("dialog[open]");await expect(popup).toBeVisible();
  await expect(popup.getByRole("button",{name:/Newsletter A/})).toBeVisible();
  await page.screenshot({path:info.outputPath("activity-list.png"),fullPage:true});
  await popup.getByRole("button",{name:/Newsletter A/}).click();
  await expect(popup.getByText("Newsletter body for message-a",{exact:true})).toBeVisible();
  await expect(popup.getByRole("heading",{name:"Newsletter A",exact:true})).toBeVisible();
  const back=locale==="ja"?"メール一覧に戻る":locale==="zh-CN"?"返回邮件列表":"Back to email list";
  await popup.getByRole("button",{name:back,exact:true}).click();
  await expect(popup.getByRole("button",{name:/Newsletter A/})).toBeVisible();
  await expect(popup.getByRole("button",{name:/Newsletter A/})).toBeFocused();
  await popup.getByRole("button",{name:/Newsletter A/}).click();
  await expect(popup.getByText("Newsletter body for message-a",{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath("activity-reader.png"),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.mouse.click(2,2);await expect(popup).toHaveCount(0);await expect(trigger).toBeFocused();
  expect(page.url()).toBe(initialUrl);expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([]);
 });
}

test("activity popup supports paging, explicit close, Escape and focus containment",async({page})=>{
 await open(page);await page.evaluate(()=>{(window as any).fixtureState.activityPaging=true;});
 const trigger=page.locator(".ml_activityCount").first();await trigger.click();const popup=page.locator("dialog[open]");
 await popup.getByRole("button",{name:"Load more emails",exact:true}).click();
 await expect(popup.getByRole("button",{name:/Newsletter A older/})).toBeVisible();
 await expect(popup.getByRole("button",{name:"Load more emails",exact:true})).toHaveCount(0);
 await page.keyboard.press("Tab");expect(await popup.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press("Escape");await expect(popup).toHaveCount(0);await expect(trigger).toBeFocused();
 await trigger.click();await popup.getByRole("button",{name:"Close email window",exact:true}).click();await expect(popup).toHaveCount(0);
});

test("activity list and reader errors retry without losing Back or Close",async({page})=>{
 await open(page);await page.evaluate(()=>{(window as any).fixtureState.activityFail=true;});
 await page.locator(".ml_activityCount").first().click();const popup=page.locator("dialog[open]");
 await expect(popup.getByRole("alert")).toContainText("Could not load these emails");
 await page.evaluate(()=>{(window as any).fixtureState.activityFail=false;(window as any).fixtureState.bodyFail=true;});
 await popup.getByRole("button",{name:"Retry",exact:true}).click();await popup.getByRole("button",{name:/Newsletter A/}).click();
 await expect(popup.getByRole("alert")).toContainText("Could not open this email");
 await popup.getByRole("button",{name:"Back to email list",exact:true}).click();
 await popup.getByRole("button",{name:/Newsletter A/}).click();
 await expect(popup.getByRole("alert")).toContainText("Could not open this email");
 await page.evaluate(()=>{(window as any).fixtureState.bodyFail=false;});
 await popup.getByRole("button",{name:"Retry",exact:true}).click();
 await expect(popup.getByText("Newsletter body for message-a",{exact:true})).toBeVisible();
 await page.mouse.click(2,2);await expect(popup).toHaveCount(0);
});

test("activity closing aborts stale list and reader responses",async({page})=>{
 await open(page);await page.evaluate(()=>{(window as any).fixtureState.activityDelay={a:400};});
 await page.locator(".ml_activityCount").first().click();let popup=page.locator("dialog[open]");
 await expect(popup.getByRole("status")).toContainText("Loading emails");await page.keyboard.press("Escape");
 await page.locator(".ml_activityCount").nth(1).click();popup=page.locator("dialog[open]");
 await expect(popup.getByRole("button",{name:/Newsletter B/})).toBeVisible();
 await page.waitForTimeout(450);await expect(popup.getByRole("button",{name:/Newsletter A/})).toHaveCount(0);
 await page.evaluate(()=>{(window as any).fixtureState.bodyDelay=400;});
 await popup.getByRole("button",{name:/Newsletter B/}).click();
 await popup.getByRole("button",{name:"Back to email list",exact:true}).click();
 await page.waitForTimeout(450);await expect(popup.getByText("Newsletter body for message-b",{exact:true})).toHaveCount(0);
 await expect(popup.getByRole("button",{name:/Newsletter B/})).toBeVisible();
});

test("activity owner changes remove the previous user's popup immediately",async({page})=>{
 await open(page);await page.locator(".ml_activityCount").first().click();await expect(page.locator("dialog[open]")).toBeVisible();
 await page.evaluate(()=>{(window as any).fixtureUser="other";history.replaceState({},"","?q=changed-owner");window.dispatchEvent(new PopStateEvent("popstate"));});
 await expect(page.locator("dialog[open]")).toHaveCount(0);
});

for(const width of [390,1280])test(`activity empty coverage remains closable in dark mode ${width}px`,async({page},info)=>{
 await page.setViewportSize({width,height:900});await open(page,"en","dark");
 await page.evaluate(()=>{(window as any).fixtureState.activityEmpty=true;});
 await page.locator(".ml_activityCount").first().click();const popup=page.locator("dialog[open]");
 await expect(popup.getByText("No readable synced emails in the last 30 days.",{exact:true})).toBeVisible();
 await expect(popup.getByText(/header-only scan records/)).toBeVisible();
 await page.screenshot({path:info.outputPath("activity-empty-dark.png"),fullPage:true});
 await popup.getByRole("heading").click();await expect(popup).toBeVisible();
 await page.mouse.click(2,2);await expect(popup).toHaveCount(0);
});

for (const destination of ["success", "steps"]) test(`unsubscribe opens sender ${destination} page immediately without a background request`, async ({page}) => {
 await open(page);
 await page.evaluate(() => { (window as any).fixtureState.lists[0].manualUrl = "https://sender.example/unsubscribe"; });
 await page.getByRole("combobox", {name:"Email account"}).selectOption("personal");
 const row = page.locator('[data-mailing-list="' + "a".repeat(64) + '"]');
 const link = row.getByRole("link", {name:"Open unsubscribe page"});
 await expect(link).toBeVisible();
 await expect(link).toHaveAttribute("href", "https://sender.example/unsubscribe");
 await expect(link).toHaveAttribute("rel", "noopener noreferrer");
 await expect(row.getByRole("button", {name:"Unsubscribe", exact:true})).toHaveCount(0);
 await page.context().route("https://sender.example/**", route => route.fulfill({contentType:"text/html", body: destination === "success" ? "<h1>Successfully unsubscribed</h1>" : "<h1>Choose your email preferences</h1><button>Confirm unsubscribe</button>"}));
 const popupPromise = page.waitForEvent("popup");
 await link.click();
 const popup = await popupPromise;
 await expect(popup.getByRole("heading")).toHaveText(destination === "success" ? "Successfully unsubscribed" : "Choose your email preferences");
 expect(await page.evaluate(() => (window as any).fixtureState.writes)).toEqual([]);
 await expect(row.getByText("Confirmed unsubscribed", {exact:true})).toHaveCount(0);
 await popup.close();
});

test("sent requests retain the sender page and require explicit evidence before confirmation", async ({page}) => {
 await open(page);
 await page.evaluate(() => { Object.assign((window as any).fixtureState.lists[0], {manualUrl:"https://sender.example/unsubscribe", status:"request_sent", attempt:{id:"attempt-a", method:"one_click", canConfirm:true}}); });
 await page.getByRole("combobox", {name:"Email account"}).selectOption("personal");
 const row = page.locator('[data-mailing-list="' + "a".repeat(64) + '"]');
 await expect(row.getByRole("link", {name:"Open unsubscribe page"})).toBeVisible();
 await expect(row.getByText("Request sent · unconfirmed", {exact:true})).toBeVisible();
 await expect(row.getByText(/Complete any steps on the sender/)).toBeVisible();
 await expect(row.getByRole("checkbox")).toBeDisabled();
 await row.locator("summary").click();
 page.once("dialog", dialog => dialog.dismiss());
 await row.getByRole("button", {name:"Record confirmation"}).click();
 expect(await page.evaluate(() => (window as any).fixtureState.writes)).toEqual([]);
 page.once("dialog", dialog => dialog.accept());
 await row.getByRole("button", {name:"Record confirmation"}).click();
 await expect(row.getByText("Confirmed unsubscribed", {exact:true})).toBeVisible();
 expect(await page.evaluate(() => (window as any).fixtureState.writes)).toEqual([{operation:"confirm", id:"a".repeat(64), attemptId:"attempt-a", senderConfirmed:true}]);
});
for(const locale of ["en","zh-CN","ja"])for(const width of [390,1280])test(`website unsubscribe guidance ${locale} ${width}px`,async({page},info)=>{
 await page.setViewportSize({width,height:900});await open(page,locale);
 await page.evaluate(()=>{for(const row of (window as any).fixtureState.lists){row.manualUrl="https://sender.example/unsubscribe";if(row.action==="email"){row.status="request_sent";row.attempt={id:"attempt-b",method:"email",canConfirm:true};}}});
 const account=locale==="ja"?"メールアカウント":locale==="zh-CN"?"邮箱账户":"Email account";
 await page.getByRole("combobox",{name:account}).selectOption("work");
 const row=page.locator("[data-mailing-list]");
 const name=locale==="ja"?"購読解除ページを開く":locale==="zh-CN"?"打开退订页面":"Open unsubscribe page";
 await expect(row.getByRole("link",{name})).toHaveAttribute("href","https://sender.example/unsubscribe");
 await expect(row.locator(".ml_rowHelp")).toBeVisible();
 await expect(row.locator(".ml_badge")).toContainText(locale==="ja"?"未確認":locale==="zh-CN"?"未确认":"unconfirmed");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("website-unsubscribe.png"),fullPage:true});
 expect(await page.evaluate(()=>(window as any).fixtureState.writes)).toEqual([]);
});
