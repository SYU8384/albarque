import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global { interface Window { actionCalls:Array<{url:string;body?:{stage?:string;actionId?:string}}> } }
let script:string;
const css=readFileSync("src/app/globals.css","utf8");
test.beforeAll(async()=>{const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {calendarSchemePreset} from "./src/lib/calendar-scheme";import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";import en from "./messages/en.json";import zh from "./messages/zh-CN.json";import {UpdatesContextActions} from "./src/components/manager-workspace/UpdatesContextActions";
const locale=location.pathname.includes("zh")?"zh-CN":"en";window.actionCalls=[];
const mutations={calendar:{id:"calendar",kind:"create_calendar_item",calendarItem:{title:"Hale meeting",startsAt:"2026-10-14T12:00:00Z",location:"",notes:"Zoom link has not arrived"}},task:{id:"task",kind:"create_task",task:{title:"Check research tables",status:"open",owner:"user",priority:"high"}},project:{id:"project",kind:"create_plan",plan:{title:"Research initiative",summary:"Ongoing collaboration",outcome:"Checked tables"}},contact:{id:"contact",kind:"create_contact",contact:{label:"Prof. Hale",email:"alternate@example.test",notes:"Research supervisor"}},knowledge:{id:"knowledge",kind:"create_note",title:"Research instructions",bodyMd:"Durable source-linked method",folderPath:"Reference",noteType:"knowledge"},affiliation:{id:"affiliation",kind:"create_affiliation",evidence:["Join the research group as an assistant."],affiliation:{title:"Research assistant",department:"Public policy",personId:"existing-contact",organizationId:"existing-org"}},taskupdate:{id:"taskupdate",kind:"update_task",taskId:"saved-task",patch:{title:"Update research tables",priority:"high"}},taskdepends:{id:"taskdepends",kind:"create_task",task:{title:"Coordinate research",projectId:"mutation:dep-project"}},taskconflict:{id:"taskconflict",kind:"create_task",task:{title:"Resolve source conflict"}},taskfail:{id:"taskfail",kind:"create_task",task:{title:"Keep this edited task"}},newcontact:{id:"newcontact",kind:"create_contact",evidence:["Please keep in touch about the research allocation."],contact:{label:"Nao Ishida",email:"nao@example.test",organization:"Research group",relationshipSummary:"Coordinate the research allocation"}},opportunity:{id:"opportunity",kind:"create_opportunity",opportunity:{title:"Research fellowship",summary:"A personal invitation"}}};
for(const id of ["calendar","task","project","knowledge","taskupdate"])mutations[id].evidence=["Please review the proposed research work."];
for(const [i,title] of ["Verify credential rotation","Review provider activity","Complete remediation"].entries())mutations["multi"+i]={id:"multi"+i,kind:"create_task",task:{title}};
const prescottDates=["11-10","11-17","11-24","12-01"];
for(const [i,date] of prescottDates.entries())mutations["prescott"+i]={id:"prescott"+i,kind:"create_calendar_item",evidence:["Joint sessions on Tuesdays, November 10, 17, 24 and December 1, 10:40–12:20 in room 8-105."],calendarItem:{title:"Prescott seminar",startsAt:"2026-"+date+"T10:40:00+09:00",endsAt:"2026-"+date+"T12:20:00+09:00",location:"8-105",notes:i===3?"You're presenting.":undefined}};
const savedFields={};const attempts={taskfail:0};
const kinds={affiliation:"affiliation",taskupdate:"task",taskdepends:"task",taskconflict:"task",taskfail:"task",newcontact:"contact",calendar:"calendar",task:"task",project:"project",contact:"contact",knowledge:"knowledge",opportunity:"opportunity"};const completed=new Set();for(let i=0;i<3;i++)kinds["multi"+i]="task";for(let i=0;i<4;i++)kinds["prescott"+i]="calendar";
const action=(id)=>({id,operation:id==="taskupdate"?"update":"create",mutationId:id,packetId:id,kind:kinds[id],title:mutations[id].title||mutations[id].task?.title||mutations[id].calendarItem?.title||id,state:completed.has(id)?"saved":"review"});
window.fetch=async(url,init)=>{if(String(url)==="/api/workspace")return new Response(JSON.stringify({workspace:{contacts:[],tasks:[],plans:[],calendarItems:[],notes:[],emailDrafts:[]}}));if(String(url).includes("/calendar/color-scheme/v2"))return new Response(JSON.stringify({scheme:calendarSchemePreset("simple")}));const event=String(url).split("/events/")[1]?.split("/")[0];const body=init?.body?JSON.parse(init.body):null;window.actionCalls.push({url:String(url),body});let payload;
if(init?.method==="PATCH"){Object.assign(mutations.newcontact.contact,body.fields);payload={proposal:{id:"newcontact",status:"pending",updatedAt:"v2",mutations:[mutations.newcontact]}};}else if(!body)payload={status:"succeeded",actions:event==="news"?[]:event==="prescott"?prescottDates.map((_,i)=>action("prescott"+i)):event==="multi"?["multi0","multi1","multi2"].map(action):event==="meeting"?["calendar","contact","knowledge","task"].map(action):[action(event)]};
else if(body.stage==="confirm"){if(body.actionId==="taskfail"&&!(attempts.taskfail++))return new Response(JSON.stringify({error:"Could not save. Your changes are retained."}),{status:500});completed.add(body.actionId);savedFields[body.actionId]=body.fields;payload={status:"approved",...(body.actionId==="calendar"?{calendarSync:[{status:"failed"}]}:{})};}
else {const a=action(body.actionId);if(completed.has(a.id)){const values=savedFields[a.id]||{};return new Response(JSON.stringify({action:a,object:{title:values.title||"Saved relationship",body_md:values.bodyMd,summary:values.summary||"Saved example context",notes:values.notes,outcome:values.outcome}}));}payload={action:a,packet:{id:a.id,title:a.title,summary:"Source-specific proposal",reason:"Supported by this email",updatedAt:a.id==="newcontact"&&mutations.newcontact.contact.label!=="Nao Ishida"?"v2":"v1",mutations:[mutations[a.id]],knowledgeSuggestions:[],proposalDependencies:[],conflicts:a.id==="taskconflict"?[{field:"title"}]:[]},dependencies:a.id==="taskdepends"?[{id:"required-project",title:"Research project",summary:"Required project review",mutations:[{id:"dep-project",kind:"create_plan",plan:{title:"Research project"}}]}]:[],internalDependencies:a.id==="taskdepends"?[{id:"dep-person",kind:"create_contact",contact:{label:"New collaborator"},reason:"Required collaborator"}]:[],projects:[{id:"existing-project",title:"Existing research",summary:"Current project"}],contacts:[{id:"existing-contact",label:"Prof. Hale",email:"primary@example.test",entityType:"person"},{id:"existing-org",label:"Research institute",entityType:"organization"}],suggestedContacts:a.kind==="contact"?[{contact:{id:"existing-contact",label:"Prof. Hale",email:"primary@example.test",entityType:"person"},reason:"The sender signed the supported correspondence"}]:[],timeZone:"Asia/Tokyo"};}
return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><textarea aria-label="Conversation draft" defaultValue="Keep my conversation draft"/><div>{["prescott","multi","meeting","task","project","contact","knowledge","opportunity","news","newcontact","affiliation","taskupdate","taskdepends","taskconflict","taskfail"].map(id=><section data-event={id} key={id}><h2>{id}</h2><UpdatesContextActions eventId={id}/></section>)}</div></NextIntlClientProvider>);
`},bundle:true,write:false,loader:{".css":"empty", ".module.css": "empty"},platform:"browser",jsx:"automatic",define:{"process.env": "{}", "process.env.NODE_ENV":'"production"',},plugins:[{name:"manager",setup(b){b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export const useManagerWorkspace=()=>({workspace:{contacts:[{id:"existing-contact",label:"Prof. Hale",email:"primary@example.test",entityType:"person"}]},updateWorkspaceState:()=>{}});',loader:"js"}));}}]});script=result.outputFiles[0].text;});

test("Prescott seminar shows four Tuesdays in one calendar review", async ({page}) => {
  await page.route("https://actions.test/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<style>${css}</style><div id="root"></div>`,
  }));
  await page.goto("https://actions.test/en");
  await page.addScriptTag({ content: script });
  const card = page.locator('[data-event="prescott"]');
  await expect(card.getByRole("button")).toHaveCount(1);
  await card.getByRole("button", { name: "Review calendar changes (4)" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: "Prescott seminar" })).toHaveCount(4);
  for (const date of ["Nov 10", "Nov 17", "Nov 24", "Dec 1"]) {
    await expect(dialog.getByText(new RegExp("Tue, " + date))).toBeVisible();
  }
  await expect(dialog.getByText("8-105", { exact: true })).toHaveCount(4);
  await expect(dialog.getByText("You're presenting.")).toBeVisible();
  await expect(dialog.getByText("Update calendar event")).toHaveCount(0);
  const choices = await dialog.getByRole("checkbox").all();
  for (const choice of choices) await choice.check();
  await dialog.getByRole("button", { name: "Save selected events (4)" }).click();
  await expect(dialog).not.toBeVisible();
  const confirmed = await page.evaluate(() => window.actionCalls.filter(call => call.body?.stage === "confirm").map(call => call.body?.actionId));
  expect(confirmed).toEqual(["prescott0", "prescott1", "prescott2", "prescott3"]);
});

for(const width of [320,390,1280])for(const locale of ["en","zh"])for(const theme of ["light","dark"])test(`contextual reviews ${locale} ${width}px ${theme}`,async({page},info)=>{
 await page.setViewportSize({width,height:width===320?640:900});await page.route("https://actions.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:`<style>${css}</style><div id="root"></div>`}));await page.goto(`https://actions.test/${locale}`);await page.addScriptTag({content:script});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
 const meeting=page.locator('[data-event="meeting"]');await expect(meeting.locator("button:visible")).toHaveCount(3);await expect(page.locator('[data-event="news"] button')).toHaveCount(0);
 await meeting.getByRole("button").first().click();const dialog=page.getByRole("dialog");await expect(dialog).toBeVisible();await expect(dialog.getByLabel(locale==="en"?"Calendar color":"日历颜色")).toContainText("Blueberry");const inputs=dialog.locator('input[type="datetime-local"]');await expect(inputs.nth(0)).toHaveValue("2026-10-14T21:00");await expect(inputs.nth(1)).toHaveValue("");await expect(dialog.locator('input[type="text"]').nth(1)).toHaveValue("");
 const end=inputs.nth(1);
 await expect(end).toHaveAccessibleName(locale==="en"?"End":"结束时间");
 const hint=dialog.locator(".updates-review-field-endsAt small");
 await expect(hint).toBeVisible();
 await expect(end).toHaveAccessibleDescription(await hint.innerText());
 expect((await hint.boundingBox())!.y).toBeGreaterThan((await end.boundingBox())!.y);
 expect((await hint.boundingBox())!.y).toBeLessThan((await dialog.locator(".updates-review-field-location").boundingBox())!.y);
 await dialog.locator('button[type="submit"]').click();expect(await page.evaluate(()=>window.actionCalls.filter(c=>c.body?.stage==="confirm").length)).toBe(0);await page.screenshot({path:info.outputPath("calendar-review.png"),fullPage:false});
 await page.keyboard.press("Escape");await expect(dialog).not.toBeVisible();await expect(meeting.getByRole("button").first()).toBeFocused();await expect(page.getByRole("textbox",{name:"Conversation draft"})).toHaveValue("Keep my conversation draft");
 await meeting.locator("summary").click();await expect(meeting.locator("button:visible")).toHaveCount(4);
 for(const kind of ["task","project","contact","knowledge","opportunity","affiliation"]){const row=page.locator('[data-event="'+kind+'"]');await row.getByRole("button").first().click();await expect(dialog).toBeVisible();if(kind==="task"){await expect(dialog.locator('input[type="date"]')).toHaveValue("");await dialog.locator("select").first().selectOption("existing-project");}if(kind==="contact"){await expect(dialog.getByText("alternate@example.test",{exact:true})).toBeVisible();await dialog.getByRole("button",{name:locale==="en"?"Edit details":"编辑详情",exact:true}).click();await dialog.locator("select").selectOption("existing-contact");}if(kind==="knowledge")await expect(dialog.locator("textarea")).toHaveValue("Durable source-linked method");
 await page.keyboard.press("Escape");await expect(dialog).not.toBeVisible();}
 const fresh=page.locator('[data-event="newcontact"]');await fresh.getByRole("button").click();
 await expect(dialog.getByRole("heading",{name:"Nao Ishida",exact:true})).toBeVisible();
 const submit=dialog.locator('.updates-review-footer button[type="submit"]');
 await expect(submit).toBeEnabled();expect(await dialog.evaluate(el=>el.getBoundingClientRect().height)).toBeCloseTo(Math.min(820,(width===320?640:900)-36),0);await expect(dialog.locator('details')).toHaveCount(1);
 await expect(dialog.getByText("Please keep in touch about the research allocation.")).not.toBeVisible();
 await dialog.locator('summary').click();await expect(dialog.getByText("Please keep in touch about the research allocation.")).toBeVisible();
 await page.screenshot({path:info.outputPath("relationship-review.png"),fullPage:false});
 await dialog.getByRole("button",{name:locale==="en"?"Edit details":"编辑详情",exact:true}).click();await expect(submit).toBeDisabled();
 await dialog.getByLabel(locale==="en"?"Name":"姓名",{exact:true}).fill("Nao Ishida reviewed");
 await dialog.getByRole("button",{name:locale==="en"?"Save changes":"保存修改",exact:true}).click();
 await expect(dialog.getByRole("heading",{name:"Nao Ishida reviewed",exact:true})).toBeVisible();await expect(submit).toBeEnabled();
 expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await dialog.getByRole("button",{name:locale==="en"?"Cancel":"取消",exact:true}).click();await expect(dialog).not.toBeVisible();await expect(fresh.getByRole("button")).toBeFocused();
 expect(await page.evaluate(()=>window.actionCalls.some(c=>c.body?.stage==="confirm"))).toBe(false);
 await fresh.getByRole("button").click();await dialog.locator('.updates-review-footer button[type="submit"]').click();await expect(dialog).not.toBeVisible();
 const confirmations=await page.evaluate(()=>window.actionCalls.filter(c=>c.body?.stage==="confirm"));expect(confirmations).toHaveLength(1);expect(confirmations[0].body).toMatchObject({actionId:"newcontact",expectedUpdatedAt:"v2",fields:{}});
 // Audit and confirm each editable action using its specific footer label and preserved payload.
 for(const kind of ["task","project","knowledge","opportunity","affiliation","taskupdate"]){
  const row=page.locator('[data-event="'+kind+'"]');await row.getByRole("button").first().click();
  await expect(dialog).toHaveClass(/updates-review-dialog/);
  const primary=dialog.locator('.updates-review-footer button[type="submit"]');await expect(primary).not.toHaveText(locale==="en"?"Confirm changes":"确认更改");
  const title=dialog.getByLabel(locale==="en"?(kind==="affiliation"?"Role":"Title"):(kind==="affiliation"?"任职":"标题"),{exact:true});
  await title.fill(kind+" reviewed");
  if(kind==="knowledge"){await dialog.getByRole("textbox",{name:locale==="en"?"Content":"正文",exact:true}).fill("## Reviewed note\n\nKeep the source-linked method.");await expect(dialog.getByText(locale==="en"?"Folder: Reference":"文件夹: Reference",{exact:true})).toBeVisible();}
  if(kind==="affiliation"){await expect(dialog.locator('.updates-review-related')).toContainText("Research institute");await expect(dialog.locator('.updates-review-related')).toContainText("Prof. Hale");}
  await expect(dialog.locator('.updates-review-evidence')).toHaveCount(kind==="opportunity"?0:1);
  if(kind!=="opportunity")await dialog.locator('.updates-review-evidence summary').click();
  await page.screenshot({path:info.outputPath(kind+"-review.png"),fullPage:false});
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await primary.click();await expect(dialog).not.toBeVisible();
  const calls=await page.evaluate(id=>window.actionCalls.filter(c=>c.body?.stage==="confirm"&&c.body?.actionId===id),kind);expect(calls).toHaveLength(1);expect(calls[0].body).toMatchObject({expectedUpdatedAt:"v1",fields:{title:kind+" reviewed"}});
  await row.getByRole("button").first().click();await expect(dialog.locator('.updates-saved-record')).toContainText(kind+" reviewed");await expect(dialog.locator('button[type="submit"]')).toHaveCount(0);
  if(kind==="knowledge")await expect(dialog.getByRole("heading",{name:"Reviewed note"})).toBeVisible();
  await dialog.locator('.updates-review-footer').getByRole("button",{name:locale==="en"?"Close":"关闭",exact:true}).click();await expect(dialog).not.toBeVisible();
 }
 // Dependencies and conflicting source evidence remain explicit approval gates.
 await page.locator('[data-event="taskdepends"]').getByRole("button").click();const dependencySubmit=dialog.locator('button[type="submit"]');await expect(dependencySubmit).toBeDisabled();await expect(dialog.getByRole("checkbox")).toHaveCount(2);await dialog.getByRole("checkbox").nth(0).check();await expect(dependencySubmit).toBeDisabled();await dialog.getByRole("checkbox").nth(1).check();await expect(dependencySubmit).toBeEnabled();await page.screenshot({path:info.outputPath("dependencies-review.png"),fullPage:false});await page.keyboard.press("Escape");
 await page.locator('[data-event="taskconflict"]').getByRole("button").click();await expect(dialog.getByRole("alert")).toBeVisible();await expect(dialog.locator('button[type="submit"]')).toBeDisabled();await page.keyboard.press("Escape");
 // A failed save retains fields and allows one explicit retry.
 await page.locator('[data-event="taskfail"]').getByRole("button").click();await dialog.getByLabel(locale==="en"?"Title":"标题",{exact:true}).fill("Retain my task edit");await dialog.locator('button[type="submit"]').click();await expect(dialog.getByRole("alert")).toHaveText("Could not save. Your changes are retained.");await expect(dialog.getByLabel(locale==="en"?"Title":"标题",{exact:true})).toHaveValue("Retain my task edit");await dialog.locator('button[type="submit"]').click();await expect(dialog).not.toBeVisible();
 // Provider sync failure records success once and keeps the product recovery guidance.
 await meeting.getByRole("button").first().click();await dialog.locator('input[type="datetime-local"]').nth(1).fill("2026-10-14T22:00");await dialog.locator('button[type="submit"]').click();await expect(dialog.getByRole("alert")).toContainText(locale==="en"?"calendar sync failed":"日历同步失败");await expect(dialog.locator('button[type="submit"]')).toBeDisabled();await page.keyboard.press("Escape");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});

for(const width of [320,1280])for(const locale of ["en","zh"])test(`select suggested todos ${locale} ${width}px`,async({page},info)=>{
 await page.setViewportSize({width,height:900});await page.route("https://actions.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:`<style>${css}</style><div id="root"></div>`}));await page.goto(`https://actions.test/${locale}`);await page.addScriptTag({content:script});
 const row=page.locator('[data-event="multi"]');const trigger=row.getByRole("button",{name:locale==="en"?"Review suggested to-dos (3)":"查看建议待办（3）"});
 await expect(row.getByRole("button")).toHaveCount(1);await trigger.click();const dialog=page.getByRole("dialog");
 await expect(dialog.getByRole("checkbox")).toHaveCount(3);await expect(dialog.getByRole("checkbox").first()).not.toBeChecked();
 const submit=dialog.getByRole("button",{name:locale==="en"?"Add selected to-dos (0)":"添加所选待办（0）"});await expect(submit).toBeDisabled();
 await dialog.getByRole("checkbox",{name:"Verify credential rotation"}).check();await dialog.getByRole("checkbox",{name:"Complete remediation"}).check();
 await page.screenshot({path:info.outputPath("suggested-todos.png")});expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await dialog.getByRole("button",{name:locale==="en"?"Add selected to-dos (2)":"添加所选待办（2）"}).click();await expect(dialog).not.toBeVisible();
 const confirmations=await page.evaluate(()=>window.actionCalls.filter(c=>c.body?.stage==="confirm").map(c=>c.body?.actionId));expect(confirmations).toEqual(["multi0","multi2"]);
 const remaining=row.getByRole("button",{name:locale==="en"?"Review suggested to-dos (1)":"查看建议待办（1）"});await remaining.click();await expect(dialog.getByRole("checkbox")).toHaveCount(1);await expect(dialog.getByRole("checkbox",{name:"Review provider activity"})).not.toBeChecked();await page.keyboard.press("Escape");await expect(remaining).toBeFocused();
});
