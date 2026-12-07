import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";
for (const locale of ["en", "ja", "zh-CN"] as const)
    for (const width of [320, 390, 1280]) {
        test(`personal onboarding and animated guide ${locale} at ${width}px`, async ({ page }, testInfo) => {
            const css = await readFile("src/app/globals.css", "utf8");
            const fixture = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
   import React,{useState} from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";
   import{BootstrapScreen}from"./src/components/manager-desk/bootstrap";import{AnimatedIntroduction}from"./src/components/manager-desk/animated-introduction";import{PersonalProfileSettings}from"./src/components/manager-desk/personal-details";import{emptyBootstrapAnswers}from"./src/components/manager-desk/shared";import messages from "./messages/${locale}.json";
   function App(){const[a,setA]=useState(emptyBootstrapAnswers),[step,setStep]=useState("creator"),[mode,setMode]=useState("setup"),[status,setStatus]=useState("");return <NextIntlClientProvider locale="${locale}" messages={messages}>{mode==="setup"?<BootstrapScreen answers={a} busy={false} step={step} status={status} onChange={(k,v)=>setA(a=>({...a,[k]:v}))} onPersonalChange={p=>setA(a=>({...a,personalProfile:p}))} onStep={setStep} onUseBasicSetup={()=>setMode("guide")} onSubmit={e=>{e.preventDefault();setMode("guide")}}/>:mode==="guide"?<AnimatedIntroduction userId="personal-onboarding-test" assistantName={a.agentName||"Manager"} onFinish={async value=>{window.finishStatus=value;setMode("settings")}}/>:<PersonalProfileSettings value={a.personalProfile} onSave={async p=>{window.savedProfile=p;setA(a=>({...a,personalProfile:p}))}}/>}</NextIntlClientProvider>};createRoot(document.getElementById("root")).render(<App/>);` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
            await page.route("https://onboarding.test/**", route => { const path = new URL(route.request().url()).pathname; return route.fulfill(path === "/app.js" ? { contentType: "text/javascript", body: fixture.outputFiles[0].text } : path === "/app.css" ? { contentType: "text/css", body: css } : { contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>' }); });
            const errors: string[] = [];
            page.on("pageerror", e => errors.push(e.message));
            await page.setViewportSize({ width, height: 1000 });
            await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light", reducedMotion: "no-preference" });
            await page.goto("https://onboarding.test");
            await page.evaluate(dark=>document.documentElement.setAttribute("data-theme",dark?"dark":"light"),width<650);
            const messages = JSON.parse(await readFile(`messages/${locale}.json`, "utf8"));
            const personal = messages.bootstrap.personal;
            const intro = messages.interactiveGuide;
            await page.getByLabel(personal.name, { exact: true }).fill("Alex");
            await page.getByLabel(personal.about, { exact: true }).pressSequentially("Teacher and photographer");
            await page.getByRole("combobox", { name: personal.month, exact: true }).selectOption("9");
            await page.getByRole("combobox", { name: personal.day, exact: true }).selectOption("10");
            await page.getByRole("combobox", { name: personal.mbti, exact: true }).selectOption("INFJ");
            await page.getByLabel(personal.teasing, { exact: true }).check();
            await expect(page.locator(".bootstrap-memory-preview")).toContainText("INFJ");
            await page.screenshot({path:testInfo.outputPath("personal-onboarding.png"),fullPage:true});
            const next = locale === "en" ? "Next" : locale === "ja" ? "次へ" : "下一步";
            await page.getByRole("button", { name: next, exact: true }).click();
            const nameLabel = locale === "en" ? "Manager name" : locale === "ja" ? "マネージャーの名前" : "助手名字";
            await page.getByLabel(nameLabel, { exact: true }).fill("Sora");
            await expect(page.locator(".bootstrap-memory-preview h2")).toContainText("Sora");
            await page.locator('button[type="submit"]').click();
            await expect(page.getByTitle(intro.frame.replace("{name}", "Sora"))).toBeVisible();
            await expect(page.getByRole("button", { name: intro.skip, exact: true })).toBeEnabled();
            await page.screenshot({path:testInfo.outputPath("interactive-guide-host.png"),fullPage:true});
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await page.getByRole("button", { name: intro.skip, exact: true }).click();
            await expect(page.getByLabel(personal.about, { exact: true })).toHaveValue("Teacher and photographer");
            await page.getByLabel(personal.teasing, { exact: true }).uncheck();
            await page.getByRole("button", { name: personal.save, exact: true }).click();
            expect(await page.evaluate(() => (window as unknown as {
                savedProfile: {
                    friendlyTeasing: boolean;
                };
            }).savedProfile.friendlyTeasing)).toBe(false);
            expect(errors).toEqual([]);
        });
    }
