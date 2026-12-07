import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

declare global {
  interface Window {
    opened: number;
    lastProposalAction: Record<string, unknown>;
    lastMembershipAction: { kind: string; tagId?: string; label?: string };
  }
}

for (const locale of ["en", "zh-CN"]) for (const theme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`relationship tags ${locale} ${width}px ${theme}`, async ({ page }, info) => {
    const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React,{useState} from "react";
      import {createRoot} from "react-dom/client";
      import {NextIntlClientProvider} from "next-intl";
      import {RelationshipCard} from "./src/components/relationships/RelationshipCard";
      import {RelationshipTagEditor} from "./src/components/relationships/RelationshipTagEditor";
      import messages from "./messages/${locale}.json";
      const contact={id:"person",label:"Clara Prescott",kind:"other",entityType:"person",status:"active",notes:"",email:"prescott@hollin.jp",updatedAt:"2026-11-09"};
      const initial=[
        {id:"professor",label:"Professor",contactIds:["person"],createdAt:"now",updatedAt:"now"},
        {id:"research",label:"Research collaborator",contactIds:[],createdAt:"now",updatedAt:"now"},
        {id:"mentor",label:"Mentor",contactIds:[],createdAt:"now",updatedAt:"now"},
      ];
      const suggestion={id:"mutation",proposalId:"proposal",contactId:"person",tagId:"mentor",tagLabel:"Mentor",reason:"Email evidence",evidence:["Cohost the seminar"],updatedAt:"v1"};
      function Fixture(){
        const[tags,setTags]=useState(initial);const[resolved,setResolved]=useState(false);
        window.opened=0;
        async function changed(){
          const action=window.lastMembershipAction;
          if(!action)return;
          if(action.kind==="remove")setTags(current=>current.map(tag=>({...tag,contactIds:tag.id===action.tagId?tag.contactIds.filter(id=>id!=="person"):tag.contactIds})));
          if(action.kind==="add")setTags(current=>current.map(tag=>({...tag,contactIds:tag.id===action.tagId?[...new Set([...tag.contactIds,"person"])]:tag.contactIds})));
          if(action.kind==="create")setTags(current=>[...current,{id:"new-tag",label:action.label,contactIds:["person"],createdAt:"now",updatedAt:"now"}]);
        }
        return <NextIntlClientProvider locale="${locale}" messages={messages}><main style={{maxWidth:900,margin:"auto",padding:12}}>
          <RelationshipCard contact={contact} tags={tags.filter(tag=>tag.contactIds.includes("person"))} tagSuggestions={resolved?[]:[suggestion]} onTagSuggestionResolved={async()=>setResolved(true)} onOpen={()=>window.opened++} onPatchColor={async()=>{}}/>
          <RelationshipTagEditor contactId="person" tags={tags} assignedTagIds={tags.filter(tag=>tag.contactIds.includes("person")).map(tag=>tag.id)} onChanged={changed}/>
          <button type="button" onClick={()=>setResolved(false)}>Reset suggestion</button>
        </main></NextIntlClientProvider>;
      }
      window.fetch=async(input,options)=>{
        const url=String(input);const body=JSON.parse(String(options?.body??"{}"));
        if(url.includes("/api/proposals/")){window.lastProposalAction=body;return Response.json({proposal:{id:"proposal",mutations:[],updatedAt:"v2"}});}
        if(url.includes("/api/relationships/tags")){window.lastMembershipAction={kind:"create",label:body.label};return Response.json({tag:{id:"new-tag",label:body.label}},{status:201});}
        if(url.includes("/tags")){window.lastMembershipAction=options?.method==="DELETE"?{kind:"remove",tagId:body.tagId}:{kind:"add",tagId:body.tagId};return Response.json({saved:true});}
        return Response.json({});
      };
      createRoot(document.getElementById("root")).render(<Fixture/>);
    ` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env.NODE_ENV": '"production"', "process.env": "{}",} });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://tags.fixture/**", route => route.fulfill({ contentType: "text/html", body: `<html data-theme="${theme}"><style>${readFileSync("src/app/globals.css", "utf8")}</style><div id="root"></div></html>` }));
    await page.goto("https://tags.fixture/relationships");
    await page.addScriptTag({ content: result.outputFiles[0].text });
    const reviewName = locale === "en" ? "Review suggested tag Mentor" : "查看建议标签“Mentor”";
    await page.screenshot({ path: info.outputPath("suggested.png"), fullPage: true });
    await page.getByRole("button", { name: reviewName }).click();
    await page.screenshot({ path: info.outputPath("decision.png"), fullPage: true });
    await page.getByRole("button", { name: locale === "en" ? "Confirm Mentor" : "确认“Mentor”" }).click();
    await expect(page.getByRole("button", { name: reviewName })).toHaveCount(0);
    expect(await page.evaluate(() => window.lastProposalAction)).toMatchObject({ action: "approve_selected", selectedMutationIds: ["mutation"], destination: "relationships" });
    expect(await page.evaluate(() => window.opened)).toBe(0);
    await page.getByRole("button", { name: "Reset suggestion" }).click();
    await page.getByRole("button", { name: reviewName }).click();
    await page.getByRole("button", { name: locale === "en" ? "Dismiss Mentor suggestion" : "忽略“Mentor”建议" }).click();
    expect(await page.evaluate(() => window.lastProposalAction)).toMatchObject({ action: "reject_selected" });

    const input = page.getByRole("combobox");
    await input.fill("res");
    await expect(page.getByRole("option", { name: /Research collaborator/ })).toBeVisible();
    await input.press("Enter");
    await expect(page.locator(".om-relationship-tag-editor-current")).toContainText("Research collaborator");
    await input.fill("Research mentor");
    await page.getByRole("button", { name: /Research mentor/ }).click();
    await expect(page.locator(".om-relationship-tag-editor-current")).toContainText("Research mentor");
    await page.getByRole("button", { name: locale === "en" ? "Remove Professor" : "移除“Professor”" }).click();
    await expect(page.locator(".om-relationship-tag-editor-current")).not.toContainText("Professor");
    expect(await page.evaluate(() => document.querySelector("button button"))).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath("tags.png"), fullPage: true });
  });
}
