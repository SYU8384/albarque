import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {ApprovalInbox} from "./src/components/manager-workspace/ApprovalInbox";
import en from "./messages/en.json";
const items=Array.from({length:8},(_,n)=>({id:'draft-'+n,kind:'email_reply',title:n===0?'Review the project timeline before replying':'Reply to the research team about next steps '+n,reason:'A decision is needed before the team can confirm the schedule.',status:'draft',created_at:'2026-09-22T00:00:00Z',updated_at:'2026-09-23T00:00:00Z',queue_updated_at:null,item_type:'email_reply',source_label:'Research team',group_key:'thread-'+Math.floor(n/2),due_at:null,priority:n===0?'high':'normal',view:'attention'}));
window.fetch=async(url,init)=>new Response(JSON.stringify(String(url).includes('/email_reply/')?{draft:{id:'draft-0',message_id:'m1',subject:items[0].title,to_email:'research@example.com',suggested_reply:'Dear team,\\n\\n'+('Here is the complete reply with the proposed timeline. '.repeat(30))+'\\n\\nBest regards',updated_at:'2026-09-23T00:00:00Z',stale_reason:null}}:String(url).endsWith('/batch')?{outcomes:[{outcome:'dismissed'}]}:{items,total:8,counts:{attention:8,suggestions:24,later:3,history:280},nextCursor:null}));
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale='en' messages={en}><ApprovalInbox/></NextIntlClientProvider>);
`,
    },
    loader: { ".css": "empty", ".module.css": "empty" },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [
      {
        name: "manager-fixture",
        setup(b) {
          b.onResolve({ filter: /^next\/navigation$/ },()=>({path:"navigation-fixture",namespace:"navigation-fixture"}));
          b.onLoad({filter:/.*/,namespace:"navigation-fixture"},()=>({contents:"export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>\"/review\";export const useRouter=()=>({replace:()=>{},push:()=>{}});",loader:"js"}));
          b.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({
            path: "manager-fixture",
            namespace: "fixture",
          }));
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents:
              "export const useManagerWorkspace=()=>({userId:'browser-owner',workspace:{proposalBatches:[]},updateWorkspaceState:()=>{}}); export const useOptionalManagerWorkspace=useManagerWorkspace;",
            loader: "js",
          }));
        },
      },
    ],
  });
  script = result.outputFiles[0].text;
});
for (const width of [360, 393, 1280])
  test(`decision inbox and keyboard review at ${width}px`, async ({
    page,
  }, info) => {
    page.on("pageerror", error => console.log("BROWSER ERROR",error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(`<style>${css}</style><div id="root"></div>`);
    await page.addScriptTag({ content: script });
    const row = page.getByRole("button", {
      name: /Review the project timeline/,
    });
    await expect(row).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: info.outputPath("approval-inbox.png"),
      fullPage: true,
    });
    await row.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Best regards/)).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Approve & send" }),
    ).toBeEnabled();
    const box = await dialog.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: info.outputPath("approval-detail.png"),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(page.getByRole("checkbox", { name: "Select this page" })).toHaveCount(0);
    await page.getByRole("button", { name: "View all 8 suggestions" }).click();
    await expect(page.getByRole("button", { name: /Reply to the research team about next steps 7/ })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
