import {test,expect} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;
const css=readFileSync("src/app/globals.css","utf8")+readFileSync("src/components/manager-workspace/updates-highlight.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
 import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
 import {UpdatesHighlight} from "./src/components/manager-workspace/UpdatesHighlight";
 import {UpdatesSecurityDigest} from "./src/components/manager-workspace/UpdatesSecurityDigest";

 import {ConnectedUpdateFinding} from "./src/components/manager-workspace/ConnectedUpdateFinding";
 const locale=new URLSearchParams(location.search).get("locale")||"en",cn=locale!=="en";
 const link=(url,label,placement)=>({url,label,placement,provenance:{kind:"source",sourceType:"email",sourceId:"mail",sourceVersion:"v1"},verifiedAt:"2026-10-31T00:00:00Z"});
 const m={id:"security",role:"assistant",body:"Account security notice.",createdAt:"2026-10-31T00:00:00Z",proactive:{eventId:"e",sourceMessageId:"mail",sender:"Service",receivedAt:"2026-10-31",highlight:{topic:"security",kind:"attention",summary:cn?"服务商确认发生了数据泄露，涉及部分账户资料。":"The service confirmed a data breach affecting some account information.",significance:"A security notice.",nextStep:cn?"查看账户保护步骤；如果在其他服务使用了相同密码，也应更换。":"Review the account protection steps; change reused passwords on other services if needed.",replyAppropriate:false,evidence:[{messageId:"mail",quote:"A breach was confirmed."}],sourceReferences:[{messageId:"mail",label:cn?"原邮件":"Original notice"}],relatedLinks:[link("https://www.vercel.com/docs/security",cn?"账户保护指南":"Account protection guidance","nextStep")]}}};
 const event={id:"conference",role:"assistant",body:"Conference",updateFinding:{id:"f",summary:cn?"会议明天在大学礼堂开始。":"The conference begins tomorrow at the university hall.",significance:cn?"最终议程已公布，可以核对你关注的报告时间。":"The final program is available to check the sessions you are interested in.",nextStep:cn?"出发前查看会场交通。":"Check the venue directions before leaving.",urgent:false,sources:[{type:"calendar",id:"c",version:"v",title:cn?"会议记录":"Event source",body:"Conference",links:[],quotes:["Conference"]}],relatedLinks:[link("https://www.hollin.jp/program",cn?"最终议程":"Final program","significance"),link("https://www.hollin.jp/access",cn?"会场交通":"Venue directions","nextStep")]}};
 function render(m){return <UpdatesHighlight message={m} busy={false} actions={<button className="updates-source-link">{cn?"原邮件":"Original notice"}</button>} onReply={()=>{}} onDraft={()=>{}}/>}
 createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={cn?zh:en}><main style={{maxWidth:760,margin:"auto",padding:16}}><UpdatesSecurityDigest messages={[m]} renderItem={render}/><ConnectedUpdateFinding message={event} onReply={()=>{}}/></main></NextIntlClientProvider>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty",".module.css":"empty"},define:{"process.env.NODE_ENV":'"production"',}});
 script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"])for(const width of [390,1280])for(const theme of ["light","dark"])test(`contextual destinations ${locale} ${width}px ${theme}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:1000});
 await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}</style><body><div id="root"></div></body></html>`}));
 await page.goto(`https://fixture.local/?locale=${locale}`);await page.addScriptTag({content:script});
 const guidance=page.getByRole("link",{name:locale==="en"?"Account protection guidance":"账户保护指南"});
 await expect(guidance).toBeVisible();await expect(guidance.locator("..").locator("..")).toContainText(locale==="en"?"Review the account protection steps":"查看账户保护步骤");
 await expect(page.getByRole("link",{name:locale==="en"?"Final program":"最终议程"})).toBeVisible();await expect(page.getByRole("link",{name:locale==="en"?"Venue directions":"会场交通"})).toBeVisible();
 await expect(page.getByRole("button",{name:locale==="en"?"Original notice":"原邮件",exact:true})).toBeVisible();await expect(page.getByRole("button",{name:locale==="en"?"Event source":"会议记录",exact:true})).toBeVisible();
 await guidance.focus();await expect(guidance).toBeFocused();expect(await guidance.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe("none");
 await expect(guidance).toHaveAttribute("rel","noopener noreferrer");await expect(guidance).toHaveAttribute("referrerpolicy","no-referrer");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
 await page.screenshot({path:info.outputPath("contextual-links.png"),fullPage:true});
});
