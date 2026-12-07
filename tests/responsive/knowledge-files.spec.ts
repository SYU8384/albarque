import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

test.use({channel:"chromium",launchOptions:{executablePath:process.env.ALBARQUE_TEST_CHROMIUM}});

test("selects a PDF, loads the original in Chromium's viewer and downloads identical bytes", async ({page,context}) => {
  const source = await context.newPage();
  await source.setContent("<h1>Academic CV</h1><p>Comparative urbanism and housing systems</p>");
  const pdf = await source.pdf();
  await source.close();
  const result = await build({
    stdin:{contents:'import {createRoot} from "react-dom/client"; import {KnowledgeFiles} from "./src/components/manager-workspace/KnowledgeFiles";createRoot(document.getElementById("root")).render(<KnowledgeFiles/>);',loader:"tsx",resolveDir:process.cwd()},
    bundle:true,platform:"browser",write:false,outdir:"out",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"files-environment",setup(builder){
      builder.onResolve({filter:/^next-intl$|^next\/navigation$|product-transport\/context$/},args=>({path:args.path,namespace:"files"}));
      builder.onLoad({filter:/.*/,namespace:"files"},args=>({resolveDir:process.cwd(),contents:
        args.path==="next-intl"?'import en from "./messages/en.json";const t=k=>en.route.knowledge.files[k];export const useTranslations=()=>t;export const useLocale=()=>"en";':
        args.path==="next/navigation"?'export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);':
        'import {httpKnowledgeFiles} from "./src/lib/knowledge-files";export const useProductTransport=()=>({knowledgeFiles:httpKnowledgeFiles});'}));
    }}],
  });
  const blocked:string[]=[];
  page.on("console",message=>{if (/Content Security Policy|violates.*policy/i.test(message.text())) blocked.push(message.text());});
  let textReads = 0;
  await page.route("http://knowledge.localhost/**",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname!=="/api/knowledge/files") return route.fulfill({contentType:"text/html",body:'<main id="root"></main>'});
    if(!url.searchParams.has("id")) return route.fulfill({json:{files:[{id:"sample",title:"Academic CV.pdf",kind:"pdf",truncated:false,folder:"Uploaded"}]}});
    expect(url.searchParams.get("id")).toBe("sample");
    if(url.searchParams.has("passages")) {
      if (++textReads === 1) return route.fulfill({status:503,json:{error:"Unavailable"}});
      return route.fulfill({json:{sections:[{location:"Page 1",text:"Comparative urbanism"}]}});
    }
    return route.fulfill({contentType:"application/pdf",headers:{"Content-Disposition":"attachment"},body:pdf});
  });
  await page.goto("http://knowledge.localhost/en/knowledge?view=files");
  await page.addScriptTag({content:result.outputFiles.find(f=>f.path.endsWith(".js"))!.text});
  await page.getByText("Uploaded",{exact:true}).click();
  await page.getByRole("button",{name:"Academic CV.pdf"}).click();
  const frame = page.locator('iframe[title="Academic CV.pdf"]');
  await expect(frame).toBeVisible();
  const url=await frame.getAttribute("src");
  expect(url).toMatch(/^blob:/);
  await expect.poll(()=>page.frames().some(f=>f.url()===url)).toBe(true);
  const previewBytes=await page.evaluate(async objectUrl=>Array.from(new Uint8Array(await (await fetch(objectUrl!)).arrayBuffer())),url);
  expect(Buffer.from(previewBytes)).toEqual(pdf);
  const downloaded=page.waitForEvent("download");
  await page.getByRole("link",{name:"Download original"}).click();
  const download=await downloaded;
  expect(download.suggestedFilename()).toBe("Academic CV.pdf");
  expect(await readFile((await download.path())!)).toEqual(pdf);
  await expect(page.getByRole("alert")).toHaveText("Could not check extracted text.");
  await page.getByRole("button", {name:"Retry"}).click();
  await expect(page.getByText("Manager can read this file.")).toBeVisible();
  await expect(page.getByRole("link", {name:"Download original"})).toBeVisible();
  expect(blocked).toEqual([]);
});
