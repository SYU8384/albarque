import {test,expect} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;
const css=readFileSync("src/app/globals.css","utf8")+readFileSync("src/components/manager-workspace/updates-highlight.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
import {ConnectedUpdateFinding} from "./src/components/manager-workspace/ConnectedUpdateFinding";
import {UpdatesSettings} from "./src/components/settings/UpdatesSettings";
import {defaultUpdatesPreferences} from "./src/lib/updates-policy";
const params=new URLSearchParams(location.search),locale=params.get("locale")||"en",chinese=locale==="zh-CN";
window.requests=[];window.replies=[];window.fetch=async(url,init)=>{
 window.requests.push({url:String(url),body:init?.body});
 let payload={ok:true};
 if(String(url).includes("/preferences"))payload={preferences:defaultUpdatesPreferences,push:{webpush:false,fcm:false,publicKey:null}};
 else if(!init?.method)payload={title:chinese?"Amazon 配送通知":"Amazon delivery notice",body:chinese?"三件商品合计 ¥4,826，今天是最后调整日。":"Three items total JPY 4,826. The adjustment deadline is today.",changed:false};
 return new Response(JSON.stringify(payload),{headers:{"content-type":"application/json"}});
};
const make=(id,summary,nextStep,title,quote)=>({id,role:"assistant",createdAt:"2026-10-28T00:30:00Z",body:summary+"\\n\\n"+nextStep,updateFinding:{id,summary,nextStep,significance:chinese?"今天仍可调整配送。":"You can still adjust this delivery today.",urgent:false,sources:[{type:"email",id:"email-"+id,version:"v1",title,body:quote,links:[],quotes:[quote]}]}});
const a=make("one",chinese?"Amazon 11月2日的三件定期配送：红茶、鱼油和复合维生素合计 ¥4,826，比上次贵 ¥148；今天（10月28日）是最后调整日。":"Amazon’s November 2 delivery contains black tea, fish oil and multivitamins: JPY 4,826, up JPY 148. Today, October 28, is the last adjustment day.",chinese?"如果这次不需要，可今天在配送管理中调整。最终价格仍可能变化。":"If you do not need these this time, adjust the delivery today. The final price may still change.",chinese?"Amazon 配送通知":"Amazon delivery notice","Black tea, fish oil and multivitamins total JPY 4,826. Last adjustment day: October 28.");
const b=make("two",chinese?"Jason Mraz 的票已可领取，须下载并提前打印，现场不能打印。":"Jason Mraz tickets are ready. Download and print them in advance; onsite printing is unavailable.",chinese?"领取时再核对实际票面及交付说明。":"Check the ticket and collection instructions when downloading.",chinese?"领取通知":"Ticket collection notice","You must print tickets in advance. No onsite printing.");
document.documentElement.dataset.theme=params.get("theme")||"light";
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={chinese?zh:en}><main className="om-main" style={{padding:16,minHeight:"100vh"}}>{params.has("settings")?<UpdatesSettings/>:<div className="connected-update-group">{[a,b].map(m=><ConnectedUpdateFinding key={m.id} message={m} onReply={()=>window.replies.push(m.id)}/>)}</div>}</main></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}});
 script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"])for(const width of [390,1280])for(const theme of ["light","dark"])test(`connected findings ${locale} ${width} ${theme}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:900});
 await page.route("https://connected.test/**",r=>r.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto(`https://connected.test/?locale=${locale}&theme=${theme}`);await page.addScriptTag({content:script});
 const first=page.locator(".connected-finding").first();
 await expect(first).toContainText("4,826");await expect(first).toContainText("148");
 await expect(page.locator(".connected-finding").nth(1)).toContainText(locale==="en"?"onsite printing is unavailable":"现场不能打印");
 const source=first.getByRole("button",{name:locale==="en"?"Amazon delivery notice":"Amazon 配送通知"});
 await source.click();await expect(page.getByRole("dialog")).toBeVisible();
 await page.keyboard.press("Escape");await expect(page.getByRole("dialog")).not.toBeVisible();await expect(source).toBeFocused();
 await first.getByText(locale==="en"?"Details":"详情",{exact:true}).click();await expect(first.locator("blockquote")).toContainText("Last adjustment day");
 await first.getByRole("button",{name:locale==="en"?"Ask about this":"询问这条动态"}).click();
 expect(await page.evaluate(()=>(window as any).replies)).toEqual(["one"]);
 await page.screenshot({path:info.outputPath("connected-updates.png"),fullPage:true});
 await first.getByRole("button",{name:locale==="en"?"Not important":"不重要"}).click();await expect(page.locator(".connected-finding")).toHaveCount(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
});
for(const locale of ["en","zh-CN"])for(const width of [390,1280])test(`settings ${locale} ${width}`,async({page})=>{
 await page.setViewportSize({width,height:900});await page.route("https://connected-settings.test/**",r=>r.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto(`https://connected-settings.test/?settings=1&locale=${locale}`);await page.addScriptTag({content:script});
 const mode=page.getByRole("combobox",{name:locale==="en"?"Language for Activity history":"活动历史的语言"});
 await mode.selectOption("source");await mode.selectOption("designated");
 await page.getByRole("combobox",{name:locale==="en"?"A designated language":"指定语言"}).fill("ja");
 await page.getByRole("button",{name:locale==="en"?"Save preferences":"保存偏好"}).click();
 await expect(page.getByRole("status")).toHaveText(locale==="en"?"Saved.":"已保存。");
 const requests=await page.evaluate(()=>(window as any).requests);
 expect(JSON.parse(requests.at(-1).body)).toMatchObject({languageMode:"designated",language:"ja"});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
