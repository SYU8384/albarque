import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css=readFileSync("src/app/globals.css","utf8");
let script:string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {BriefingReport} from "./src/components/manager-workspace/BriefingReport";
const zh=window.fixtureLocale==="zh-CN";window.calls=[];window.fetch=async(...args)=>{window.calls.push(args);throw Error("Unexpected request");};
const report={title:zh?"早稻田邮件简报":"Hollin email briefing",windowLabel:"Since last briefing",generatedAt:"2026-10-17T00:00:00Z",overview:zh?"先处理待办行动，再浏览仅供参考的通知。":"Handle the Actions first, then browse optional FYI notices.",groups:[
{id:"actions",label:zh?"待办行动":"Actions",priority:"high",summary:"",items:[],topics:[
{id:"registration",title:zh?"银行说明会：请在11月7日前报名":"MUFG Bank info session: register by Nov 7",summary:zh?"说明会于11月9日举行。请在11月7日前报名。":"The session runs Nov 9. Register through the university form by Nov 7.",sourceMessageIds:["source-1"],sources:[{messageId:"source-1",subject:zh?"银行校园说明会完整原始邮件主题与报名说明":"Original MUFG campus information session email and registration details"}]},
{id:"deadline",title:zh?"提前申请学割证":"Get a student-discount certificate early",summary:(zh?"11月16日至22日暂停办理学割证。请提前申请并核对出行日期。":"Certificate issuance pauses Nov 16–22. Apply early and check your travel dates. ").repeat(24),sourceMessageIds:["source-2"],sources:[{messageId:"source-2",subject:"Student-discount certificate issuance notice"}]}
]},
{id:"fyi",label:zh?"仅供参考——可选活动与学校通知":"FYI — optional events and university notices",priority:"low",summary:"",items:[{id:"event",subject:zh?"日本茶交流会":"Japanese Tea Party",fromEmail:"events@example.com",receivedAt:"2026-10-17T00:00:00Z",summary:zh?"10月19日举行。带上学生证，有兴趣即可参加。":"An optional event on Oct 19. Bring your student ID if attending."}]}
]};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={window.fixtureLocale} messages={{}}><main className="manager-routine-briefings" style={{maxWidth:960,margin:"16px auto",padding:"0 12px"}}><article className="message assistant"><BriefingReport report={report}/></article></main></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty", ".module.css": "empty"},define:{"process.env.NODE_ENV":'"production"',}});
 script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"]) for(const theme of ["light","dark"]) for(const width of [390,1280]) {
 test(`briefing group hierarchy ${locale} ${theme} ${width}px`,async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.setViewportSize({width,height:1000});
  await page.setContent(`<html data-theme="${theme}"><head><style>${css}body{margin:0}</style></head><body><div id="root"></div></body></html>`);
  await page.evaluate(value=>Object.assign(window,{fixtureLocale:value}),locale);await page.addScriptTag({content:script});
  const groups=page.locator(".manager-briefing-group");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).locator(".manager-briefing-group-label")).toHaveText(locale==="en"?"Actions":"待办行动");
  await expect(groups.nth(1).locator(".manager-briefing-group-label")).toContainText(locale==="en"?"FYI":"仅供参考");
  await expect(groups.nth(0).locator(".manager-briefing-count")).toHaveText("2");await expect(groups.nth(1).locator(".manager-briefing-count")).toHaveText("1");
  const visual=await page.locator(".manager-briefing-report").evaluate(report=>{
   const luminance=(color:string)=>{const rgb=color.match(/[\d.]+/g)!.slice(0,3).map(Number).map(v=>{const c=v/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
   const contrast=(a:string,b:string)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
   const sections=[...report.querySelectorAll(".manager-briefing-group")],items=[...report.querySelectorAll(".manager-briefing-topic,.manager-briefing-item")];
   const heading=getComputedStyle(sections[0].querySelector("h3")!),badge=getComputedStyle(sections[0].querySelector(".manager-briefing-count")!);
   return {
    reportSize:getComputedStyle(report.querySelector("header > h2")!).fontSize,groupSize:heading.fontSize,groupWeight:heading.fontWeight,bodySize:getComputedStyle(report).fontSize,
    itemSizes:items.map(item=>getComputedStyle(item.querySelector("h4")!).fontSize),gap:getComputedStyle(sections[1]).marginTop,
    contrast:[contrast(heading.color,heading.backgroundColor),contrast(badge.color,badge.backgroundColor)],
    band:heading.backgroundColor!==getComputedStyle(sections[0]).backgroundColor,boundaries:sections.map(el=>getComputedStyle(el).borderTopWidth),
    divider:getComputedStyle(sections[0]).borderTopColor!==getComputedStyle(items[1]).borderTopColor,counts:sections.map(el=>el.querySelectorAll(".manager-briefing-topic,.manager-briefing-item").length),
    enclosed:items.every(item=>{const outer=item.closest(".manager-briefing-group")!.getBoundingClientRect(),inner=item.getBoundingClientRect();return inner.left>=outer.left&&inner.right<=outer.right&&inner.top>=outer.top&&inner.bottom<=outer.bottom;}),
    unclipped:sections.every(el=>getComputedStyle(el).overflow==="visible"&&getComputedStyle(el.querySelector(".manager-briefing-group-body")!).overflow==="visible"),
    labelsFit:sections.every(el=>{const label=el.querySelector(".manager-briefing-group-label")!;return label.scrollWidth<=label.clientWidth;}),
   };
  });
  expect(visual).toMatchObject({reportSize:"20px",groupSize:"18px",bodySize:"14px",itemSizes:["15px","15px","15px"],gap:"16px",band:true,boundaries:["1px","1px"],divider:true,counts:[2,1],enclosed:true,unclipped:true,labelsFit:true});
  expect(Number(visual.groupWeight)).toBeGreaterThanOrEqual(700);for(const ratio of visual.contrast)expect(ratio).toBeGreaterThanOrEqual(4.5);
  const source=groups.nth(0).getByRole("link").first();await source.focus();await expect(source.getByRole("tooltip")).toBeVisible();
  const toggle=groups.nth(0).locator(".manager-briefing-details").getByRole("button");
  await toggle.focus();const before=await toggle.boundingBox();await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded","true");await expect(toggle).toHaveAccessibleName(locale==="en"?"Hide details":"隐藏详情");await expect(toggle).toBeFocused();
  const after=await toggle.boundingBox();expect(after!.x).toBeCloseTo(before!.x,1);expect(after!.y).toBeCloseTo(before!.y,1);
  await page.keyboard.press("Space");await expect(toggle).toHaveAttribute("aria-expanded","false");await expect(toggle).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(await page.evaluate(()=>(window as unknown as {calls:unknown[]}).calls)).toEqual([]);expect(errors).toEqual([]);
  await page.getByRole("heading",{level:2}).click();await page.screenshot({path:info.outputPath("briefing-groups.png"),fullPage:true});
 });
}
