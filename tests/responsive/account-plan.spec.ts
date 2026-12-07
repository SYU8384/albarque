import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global { interface Window { fixturePlan: import("../../src/lib/account-plan").AccountPlan; changePlan: (plan: import("../../src/lib/account-plan").AccountPlan) => void; } }
let bundle: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: { contents: `
      import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
      import {NextIntlClientProvider} from 'next-intl';
      import {TopBar} from './src/components/chrome/TopBar';
      import {MobileDrawer} from './src/components/chrome/MobileDrawer';
      import PlanPage from './src/app/[locale]/(app)/settings/plan/page';
      function Fixture(){
        const [open,setOpen]=useState(false),[view,setView]=useState(false);
        const [plan,setPlan]=useState(window.fixturePlan); window.changePlan=setPlan;
        return <NextIntlClientProvider locale={window.fixtureLocale} messages={window.fixtureMessages}>
          <div onClick={e=>{ const a=e.target.closest('a[href="/settings/plan"]'); if(a){e.preventDefault();setView(true);} }}>
          <TopBar plan={plan} onMenuClick={()=>setOpen(true)}/>
          <MobileDrawer plan={plan} open={open} onClose={()=>setOpen(false)} active="inbox" onSelect={id=>{if(id==="settings-plan"){setView(true);setOpen(false)}}}/>
          {view?<main><PlanPage/></main>:null}</div>
        </NextIntlClientProvider>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);`,
      loader: "tsx", resolveDir: process.cwd() },
    bundle: true, write: false, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"',},
    plugins: [{ name: "next-shell-dependencies", setup(b) {
      b.onResolve({ filter: /^next\/(link|image)$/ }, args => ({ path: args.path, namespace: "stub" }));
      b.onResolve({ filter: /usePreferences$/ }, () => ({ path: "prefs", namespace: "stub" }));
      b.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "workspace", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ resolveDir: process.cwd(), loader: "tsx", contents:
        args.path === "next/link" ? 'export default function Link({children,...p}){return <a {...p}>{children}</a>}' :
        args.path === "next/image" ? 'export default function Image({priority,...p}){return <img {...p}/>}' :
        args.path === "prefs" ? 'export const usePreferences=()=>({resolved:"light",theme:"light",setTheme:()=>{}})' :
        args.path === "workspace" ? 'export const useOptionalManagerWorkspace=()=>({userId:"fixture"})' :
        'export const NavigationSections=()=> <nav>Inbox</nav>'
      }));
    }}]
  });
  bundle = result.outputFiles[0].text;
});
for (const width of [320,390,1280]) for (const locale of ["en","zh-CN"]) for (const theme of ["light","dark"]) {
  test(`Plan chrome and subscription page ${width} ${locale} ${theme}`, async ({page}) => {
    await page.setViewportSize({width,height:900});
    const css=readFileSync("src/app/globals.css","utf8");
    await page.setContent(`<html data-theme="${theme}"><head><style>${css}</style></head><body><div id="root"></div></body></html>`);
    await page.evaluate(({locale,messages})=>{
      const plan={tier:"free",source:"free",status:"expired",trialEndsAt:null};
      Object.assign(window,{fixtureLocale:locale,fixtureMessages:messages,fixturePlan:plan});
      window.fetch=async()=>new Response(JSON.stringify({plan:window.fixturePlan,entitlement:{aiFirstAllowance:0,aiFirstUsed:0}}));
    },{locale,messages:JSON.parse(readFileSync(`messages/${locale}.json`,"utf8"))});
    await page.addScriptTag({content:bundle});
    const current=locale==="en"?"Current plan: Free":"当前方案：免费";
    const subscribe=locale==="en"?"Subscribe":"订阅";
    await expect(page.locator("header").getByLabel(current)).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    if(width<1024){
      await page.locator("header button").first().click();
      const dialog=page.getByRole("dialog");
      await expect(dialog.getByLabel(current)).toBeVisible();
      await dialog.getByRole("link",{name:subscribe,exact:true}).click();
      await expect(dialog).not.toBeVisible();
    }else{
      await page.locator("header").getByRole("link",{name:subscribe,exact:true}).click();
    }
    await expect(page.getByText(locale==="en"?"Subscriptions are not yet available.":"订阅暂未开放。")).toBeVisible();
    await expect(page.locator("main")).toContainText(locale==="en"?"sender, domain":"域名");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/plan-${width}-${locale}-${theme}.png`,fullPage:true});
    await page.evaluate(()=>window.changePlan({tier:"pro",source:"grandfathered_alpha",status:"active",trialEndsAt:null}));
    await expect(page.locator("header").getByRole("link",{name:subscribe,exact:true})).toHaveCount(0);
    await expect(page.locator("header").getByLabel(locale==="en"?"Current plan: Pro":"当前方案：Pro")).toBeVisible();
    const proPlan={tier:"pro",source:"grandfathered_alpha",status:"active",trialEndsAt:null};
    await page.evaluate(plan=>{Object.assign(window,{fixturePlan:plan}); window.dispatchEvent(new Event("focus"));},proPlan);
    const badgeLink=page.locator("header").getByRole("link",{name:locale==="en"?"View subscription details — Pro":"查看订阅详情 — Pro",exact:true});
    await badgeLink.focus();
    await badgeLink.press("Enter");
    await expect(page.locator("main")).toContainText(locale==="en"?"does not start a paid subscription":"不会创建付费订阅");
    await expect(page.locator("main")).toContainText(locale==="en"?"Self-service billing is not connected":"自助账单管理尚未接入");
    if(width<1024){
      await page.locator("header button").first().click();
      const dialog=page.getByRole("dialog");
      await dialog.getByRole("link",{name:locale==="en"?"View subscription details — Pro":"查看订阅详情 — Pro",exact:true}).click();
      await expect(dialog).not.toBeVisible();
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
}