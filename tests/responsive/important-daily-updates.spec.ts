import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script = "";
let css = "";
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from "react"; import {createRoot} from "react-dom/client";
    import {NextIntlClientProvider} from "next-intl";
    import {UpdateMessageCard} from "./src/components/manager-workspace/UpdateMessageCard";
    import {todayChangeUpdates} from "./src/lib/today-sections";
    import "./src/components/today/today.css";
    const locale=new URLSearchParams(location.search).get("locale")||"en";
    const copy=(en,zh,ja)=>locale==="ja"?ja:locale==="zh-CN"?zh:en;
    const rows=Array.from({length:6},(_,i)=>({id:String(i),role:"assistant",body:"",createdAt:new Date(2026,10,9,8,i).toISOString(),
      updateFinding:{id:"f"+i,summary:copy("Your project deadline moved to Friday.","项目截止日期改到了星期五。","プロジェクトの締切が金曜日に変更されました。"),
        significance:"Supported project change",nextStep:"Review the date",urgent:i===0,sources:[],
        importance:{category:"project",evidence:"Project deadline changed",consequence:copy("The revised date affects your research submission.","新的日期会影响你的研究投稿安排。","変更後の日付が研究の提出予定に影響します。"),situationKey:i===4?"s5":"s"+i}}}));
    const routine={...rows[0],id:"routine",updateFinding:{...rows[0].updateFinding,summary:"Your account was created. Verify your email."}};
    function App(){return <main className="om-today" style={{height:"auto",maxWidth:650,margin:"auto",padding:16}}>
      <section className="om-today-section" data-appearance="updates" aria-label="Updates">
        <header><h2>{copy("Updates from Mina","Mina 的动态","Minaからのアップデート")}</h2></header>
        <div className="om-today-rows">{todayChangeUpdates([routine,...rows],[],[],new Date(2026,10,9,12)).map(message=><UpdateMessageCard key={message.id} message={message} compact unread onOpen={()=>{window.opened=message.id}}/>)}</div>
        <a href="/updates">{copy("Show all updates","查看全部动态","すべてのアップデートを表示")}</a>
      </section></main>}
    createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={{}}><App/></NextIntlClientProvider>);
  ` }, bundle: true, write: false, outdir:"out", platform: "browser", jsx: "automatic", loader:{".css":"css"}, define:{"process.env.NODE_ENV":'"production"'} });
  script=result.outputFiles.find(file=>file.path.endsWith(".js"))!.text;
  css=readFileSync("src/app/globals.css","utf8")+result.outputFiles.find(file=>file.path.endsWith(".css"))!.text;
});
for(const locale of ["en","ja","zh-CN"]) for(const width of [390,1280]) for(const theme of ["light","dark"]) {
  test("important daily Updates "+width+" "+locale+" "+theme,async({page})=>{
    const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
    await page.setViewportSize({width,height:800});
    await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:'<html data-theme="'+theme+'"><style>'+css+'</style><div id="root"></div></html>'}));
    await page.goto("https://fixture.local/?locale="+locale);await page.addScriptTag({content:script});
    const items=page.getByRole("region",{name:"Updates"}).getByRole("button");
    await expect(items).toHaveCount(5);
    await expect(page.getByText("Your account was created. Verify your email.")).toHaveCount(0);
    expect(await items.evaluateAll(elements=>elements.map(element=>element.id))).toEqual(["update-5","update-3","update-2","update-1","update-0"]);
    await expect(page.locator(".om-update-message-prose")).toHaveCount(5);
    await expect(page.getByText(locale==="ja"?"変更後の日付が研究の提出予定に影響します。":locale==="zh-CN"?"新的日期会影响你的研究投稿安排。":"The revised date affects your research submission.",{exact:true})).toHaveCount(0);
    await expect(page.getByRole("link")).toHaveAttribute("href","/updates");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await items.first().focus();await page.keyboard.press("Enter");
    expect(await page.evaluate(()=>(window as any).opened)).toBe("5");
    await items.last().focus();await page.keyboard.press("Enter");expect(await page.evaluate(()=>(window as any).opened)).toBe("0");
    expect(errors).toEqual([]);
    if(theme==="light") await page.screenshot({path:".git/diagnostics/full-release-verification/important-preview-"+locale+"-"+width+".png",fullPage:true});
  });
}
