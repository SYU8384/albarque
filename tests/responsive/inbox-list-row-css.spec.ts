import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";

let css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";import en from "./messages/en.json";
import {InboxMessageListRow} from "./src/components/manager-workspace/inbox/message-list-row";
const triage={queue:"suggested",priority:"medium",disposition:"inbox",flags:[],labels:[{id:"research",name:"Research",kind:"custom",status:"active"}],suggestedLabels:[],dismissedLabels:[],source:"fallback",userLockedFields:[],version:2,reviewState:"ready"};
const subjects=["Re: ご連絡ありがとうございます。研究会の日程と参加についてのお知らせ", "Your research collaboration and replication materials for next week"];
window.events=[];
function Fixture(){
 const [checked,setChecked]=React.useState(false);
 const [selected,setSelected]=React.useState(false);
 const [flagged,setFlagged]=React.useState(true);
 const [pinned,setPinned]=React.useState(true);
 return <><div className="om-inbox-bulk-bar"><label><input type="checkbox"/>Select all 12 matching</label></div><div className="om-inbox-group-header">Pinned</div>{Array.from({length:12},(_,i)=>{
 const message={id:"m"+i,accountEmail:i%4===2?"linwen@ruri.hollin.jp":"linwen@gmail.com",fromEmail:"very-long-newsletter-sender@example.com",sender:i%2===0?'"森田 大地 — Research collaboration newsletter" <very-long-newsletter-sender@example.com>':"very-long-newsletter-sender@example.com",subject:subjects[i%2],preview:"資料を確認しました。分析の方針について、次の打ち合わせで相談しましょう。",cardPreview:"資料を確認しました。分析の方針について、次の打ち合わせで相談しましょう。",receivedAt:"2026-10-15T13:01:00Z",workflowState:"suggestions",isUnread:i%2===0,isFlagged:i===0&&flagged,isPinned:i===0&&pinned,attachments:i%2===0?[{id:"a"},{id:"b"}]:[],triage:{...triage,reviewState:i%3===0?"delayed":"ready"}};
 return <InboxMessageListRow key={i} message={message} checked={i===0&&checked} selected={i===0&&selected} pinBusy={false} showReceivingAccount={i%2===0} onSelect={event=>{if(event.ctrlKey||event.metaKey){window.events.push("check");setChecked(value=>!value);}else{window.events.push("open");setSelected(true);}}} onLongPress={()=>window.events.push("longpress")} onMarkerCommand={command=>{window.events.push(command);if(command==="unflag"||command==="flag")setFlagged(command==="flag");else setPinned(command==="pin");}}/>;
 })}</>;
}
createRoot(document.getElementById("list")).render(<NextIntlClientProvider locale="en" messages={en}><Fixture/></NextIntlClientProvider>);
` },
    bundle: true, write: false, outdir: "out", platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  script = result.outputFiles.find(file=>file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file=>file.path.endsWith(".css"))?.text ?? "";
});

for (const [viewport, width] of [[1440,280],[1440,320],[1440,360],[390,360]]) {
  for (const fontSize of [16,20]) {
    test(`three-line Inbox: viewport ${viewport}, pane ${width}, text ${fontSize}`, async ({page}, info) => {
      await page.setViewportSize({width:viewport,height:900});
      await page.setContent(`<style>${css}html{font-size:${fontSize}px}body{margin:0}#list{width:${width}px;height:575px}</style><div id="list" class="om-inbox-message-list" role="listbox" aria-label="Inbox messages"></div>`);
      await page.addScriptTag({content:script});
      const rows=page.getByRole("option");
      await expect(rows).toHaveCount(12);
      const senderLabel = "森田 大地 — Research collaboration newsletter (very-long-newsletter-sender@example.com)";
      await expect(rows.first().locator(".om-inbox-list-row-sender-text")).toHaveText(senderLabel);
      await expect(rows.first().locator(".om-inbox-list-row-sender-text")).toHaveAttribute("title", senderLabel);
      await expect(rows.first()).toHaveAttribute("aria-label", new RegExp(senderLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      await expect(rows.nth(1).locator(".om-inbox-list-row-sender-text")).toHaveText("very-long-newsletter-sender@example.com");
      await expect(rows.first().getByLabel("Received by linwen@gmail.com",{exact:true})).toBeVisible();
      await expect(rows.first().getByLabel("Received by linwen@gmail.com",{exact:true})).toHaveAttribute("title","Received by linwen@gmail.com");
      await expect(rows.nth(1).getByLabel("Received by linwen@ruri.hollin.jp",{exact:true})).toHaveCount(0);
      for(const [index,domain] of [[0,"@gmail.com"],[2,"@ruri.hollin.jp"]] as const){
        const badge=rows.nth(index).locator(".om-inbox-account-badge");
        const domainPart=badge.locator(".om-inbox-account-badge-domain");
        await expect(domainPart).toHaveText(domain);
        const badgeBox=await badge.boundingBox();const domainBox=await domainPart.boundingBox();
        expect(domainBox!.x).toBeGreaterThanOrEqual(badgeBox!.x);
        expect(domainBox!.x+domainBox!.width).toBeLessThanOrEqual(badgeBox!.x+badgeBox!.width);
      }
      const metrics=await rows.evaluateAll(rows=>rows.map(row=>{
        const rect=row.getBoundingClientRect();
        const parts=["sender","date","subject","preview"].map(name=>{
          const el=row.querySelector(".om-inbox-list-row-"+name)!;
          const box=el.getBoundingClientRect();
          return {name,x:box.x,right:box.right,y:box.y,bottom:box.bottom,height:box.height,lineHeight:parseFloat(getComputedStyle(el).lineHeight)};
        });
        return {height:rect.height,bottom:rect.bottom,right:rect.right,parts};
      }));
      for(const row of metrics){
        expect(row.right).toBeLessThanOrEqual(width+1);
        const [sender,date,subject,preview]=row.parts;
        expect(Math.abs(sender.y-date.y)).toBeLessThan(3);
        expect(sender.right).toBeLessThanOrEqual(date.x);
        expect(subject.y).toBeGreaterThanOrEqual(sender.bottom-1);
        expect(preview.y).toBeGreaterThanOrEqual(subject.bottom-1);
        for(const part of [subject,preview]){
          expect(part.height).toBeGreaterThanOrEqual(part.lineHeight-1);
          // Phone rows clamp the preview to two lines (globals.css, 1ec6f1593); every other part stays on one.
          const lines=viewport<=900&&part===preview?2:1;
          expect(part.height).toBeLessThanOrEqual(part.lineHeight*lines+1);
          expect(part.bottom).toBeLessThanOrEqual(row.bottom);
        }
        if(viewport>900&&fontSize===16){expect(row.height).toBeGreaterThanOrEqual(68);expect(row.height).toBeLessThanOrEqual(72);}
      }
      if(viewport>900&&fontSize===16)expect(metrics[5].bottom).toBeLessThanOrEqual(525);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport);
      await expect(page.locator(".om-inbox-list-row-chips")).toHaveCount(0);
      await expect(rows.first().getByRole("img",{name:"2 attachments"})).toBeVisible();
      await expect(rows.first().getByRole("status",{name:"Triage delayed"})).toBeVisible();
      const first=rows.first();
      await first.locator(".om-inbox-list-row-button").click({modifiers:["Control"]});
      await expect(first).toHaveAttribute("aria-selected","true");
      await expect(first.getByRole("checkbox")).toHaveCount(0);
      expect(await page.evaluate(()=>(window as any).events)).toEqual(["check"]);
      await first.hover();
      const flag=first.getByRole("button",{name:/^Unflag /});
      const pin=first.getByRole("button",{name:/^Unpin /});
      if(viewport<=900){const box=await pin.boundingBox();expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);}
      const subject=await first.locator(".om-inbox-list-row-subject").boundingBox();
      const flagBox=await flag.boundingBox();
      expect(subject!.x+subject!.width-parseFloat(await first.locator(".om-inbox-list-row-subject").evaluate(el=>getComputedStyle(el).paddingRight))).toBeLessThanOrEqual(flagBox!.x+1);
      const preview=await first.locator(".om-inbox-list-row-preview").boundingBox();
      // The preview reserves the marker width (globals.css) so taps on its text never land on the flag or pin.
      const previewReserve=parseFloat(await first.locator(".om-inbox-list-row-preview").evaluate(el=>getComputedStyle(el).paddingRight));
      expect(preview!.x+preview!.width-previewReserve).toBeLessThanOrEqual(flagBox!.x+1);
      await flag.click();
      await pin.click();
      expect(await page.evaluate(()=>(window as any).events)).toEqual(["check","unflag","unpin"]);
      const open=first.locator(".om-inbox-list-row-button");
      await open.focus();await page.keyboard.press("Enter");
      await expect(first).toHaveClass(/selected/);
      expect(await page.evaluate(()=>(window as any).events)).toEqual(["check","unflag","unpin","open"]);
      if(viewport<=900){
        await first.dispatchEvent("pointerdown",{pointerType:"touch",clientX:80,clientY:70});
        await expect.poll(()=>page.evaluate(()=>(window as any).events.includes("longpress"))).toBe(true);
        await first.dispatchEvent("pointerup",{pointerType:"touch"});
        await open.click();
        expect(await page.evaluate(()=>(window as any).events.filter((e:string)=>e==="open").length)).toBe(1);
      }
      await page.screenshot({path:info.outputPath("compact-inbox-rows.png")});
      await page.locator("#list").evaluate(el=>{el.scrollTop=el.scrollHeight;});
      await expect(rows.last()).toBeInViewport();
      await expect(rows.first()).not.toBeInViewport();
    });
  }
}
