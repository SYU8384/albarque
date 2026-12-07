import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React,{useState} from "react"; import {createRoot} from "react-dom/client";
    import {NextIntlClientProvider} from "next-intl"; import {EmailSearchTools} from "./src/components/email/EmailSearchTools";
    import {normalizeInboxQuery} from "./src/lib/inbox-query";
    function App(){const [query,setQuery]=useState(normalizeInboxQuery({category:["clients"],workflows:["important"],flagged:true}));const [owner,setOwner]=useState("owner");const [filters,setFilters]=useState(false);const [advancedTarget,setAdvancedTarget]=useState(null);
    return <NextIntlClientProvider locale={new URLSearchParams(location.search).get("locale") || "zh-CN"} messages={{}}><button onClick={()=>setOwner("other")}>Switch owner</button><button onClick={()=>setFilters(!filters)}>Filters</button>{filters && <section role="dialog" aria-label="Filters" ref={setAdvancedTarget}/>}<EmailSearchTools directAdvancedSearch={new URLSearchParams(location.search).has("compact")} advancedTarget={advancedTarget} statusSelection={query.workflows.includes("important") ? ["important", "!done"] : undefined} userId={owner} query={query} accountsLoaded={true} accounts={[{id:"11111111-1111-4111-8111-111111111111",email:"work@example.com",import_since:"2026-10-01T00:00:00Z",last_sync_at:null,status:"connected"},{id:"22222222-2222-4222-8222-222222222222",email:"personal@example.com",import_since:"2026-10-15T00:00:00Z",last_sync_at:null,status:"reauth_required"}]} onApply={q=>{window.applied=q;setQuery(q)}}/><output data-testid="query">{JSON.stringify(query)}</output></NextIntlClientProvider>}
    createRoot(document.getElementById("root")).render(<App/>);
  ` }, bundle: true, write: false, outfile: "email-search-fixture.js", platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "css", setup(b) { b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"})); b.onLoad({filter:/.*/,namespace:"fixture"},()=>({resolveDir:process.cwd(),loader:"js",contents:'import React from "react"; export default function Link({href,children}) {return React.createElement("a",{href},children)}'})); b.onLoad({ filter: /EmailSearchTools\.module\.css$/ }, () => ({ loader: "local-css", contents: readFileSync("src/components/email/EmailSearchTools.module.css", "utf8") })); } }] });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});
for (const width of [390,1280]) test(`search filters, saved search and scope at ${width}px`, async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  let saved: Array<{ id: string; name: string; query: unknown }> = [], failSave = true;
  await page.route("https://search-fixture.test/api/email/searches**", async route => {
    const request = route.request();
    if (request.method() === "POST") {
      if (failSave) { failSave = false; return route.fulfill({ status: 503, json: { error: "Temporary save failure" } }); }
      const payload = request.postDataJSON(); saved.push({ id: "33333333-3333-4333-8333-333333333333", name: payload.name, query: payload.query }); return route.fulfill({ status: 201, json: { search: saved[0] } });
    }
    if (request.method() === "DELETE") { saved = []; return route.fulfill({ json: { deleted: true } }); }
    return route.fulfill({ json: { enabled: true, searches: saved } });
  });
  await page.setViewportSize({ width, height: 900 });
  await page.route("https://search-fixture.test/", route => route.fulfill({ contentType: "text/html", body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px}*{box-sizing:border-box}output{display:none}${css}</style><div id="root"></div>` }));
  await page.goto("https://search-fixture.test/"); await page.addScriptTag({ content: script });
  await expect(page.getByText("高级搜索", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByText("高级搜索", { exact: true }).click();
  await expect(page.getByLabel("发件人", { exact: true })).toBeEnabled();
  await page.getByLabel("搜索邮件", { exact: true }).fill("客户合同 100%_");
  await page.getByLabel("发件人", { exact: true }).fill("alice@example.com");
  await page.getByLabel("开始日期", { exact: true }).fill("2026-11-01");
  await page.getByLabel("结束日期（含当天）", { exact: true }).fill("2026-11-30");
  await page.getByLabel("附件名包含", { exact: true }).fill("合同");
  await page.getByRole("combobox", { name: "附件类型", exact: true }).selectOption("pdf");
  await page.getByLabel("仅未读", { exact: true }).check();
  await page.getByText("邮箱与导入范围", { exact: true }).click();
  await page.getByLabel("work@example.com", { exact: true }).check();
  await page.getByLabel("结束日期（含当天）", { exact: true }).fill("2026-10-31");
  await page.getByRole("button", { name: "应用条件", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("请检查日期范围");
  await expect(page.getByTestId("query")).not.toContainText("om-search-v1");
  await page.getByLabel("结束日期（含当天）", { exact: true }).fill("2026-11-30");
  await expect(page.getByTestId("query")).not.toContainText("om-search-v1");
  await page.getByLabel("常用搜索名称", { exact: true }).fill("客户合同");
  await page.getByRole("button", { name: "保存这些条件", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Temporary save failure");
  await expect(page.getByLabel("发件人", { exact: true })).toHaveValue("alice@example.com");
  await page.getByRole("button", { name: "保存这些条件", exact: true }).click();
  await expect(page.getByRole("button", { name: "客户合同", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "客户合同", exact: true }).click();
  await expect(page.getByTestId("query")).toContainText('"unread":true');
  const applied = await page.evaluate(() => (window as typeof window & { applied: { q: string; accountId: string; category: string[]; workflows: string[]; statusSelection?: string[]; flagged: boolean } }).applied);
  expect(applied).toMatchObject({ category: ["clients"], workflows: ["important"], statusSelection: ["important", "!done"], flagged: true, accountId: "11111111-1111-4111-8111-111111111111" });
  const spec = JSON.parse(Buffer.from(applied.q.split(":")[1], "base64url").toString("utf8"));
  expect(spec).toMatchObject({ text: "客户合同 100%_", from: "alice@example.com", filename: "合同", fileType: "pdf" });
  expect(Date.parse(spec.before) - Date.parse(spec.after)).toBe(30 * 86400000);
  await page.getByText("邮箱与导入范围", { exact: true }).click();
  await expect(page.getByText(/仅搜索已导入的收件/)).toBeVisible();
  await expect(page.getByText(/请求导入起始/)).toContainText("work@example.com");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.evaluate(() => { window.scrollTo(0, 0); document.body.scrollTo(0, 0); });
  await page.screenshot({ path: info.outputPath("email-search.png"), fullPage: true });
  await page.getByRole("button", { name: "删除 客户合同", exact: true }).click();
  await expect(page.getByRole("button", { name: "客户合同", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await expect(page.getByTestId("query")).toContainText('"q":""');
  expect(errors).toEqual([]);
});
test("missing migration keeps legacy keyword search available", async ({ page }) => {
  await page.route("https://search-fixture.test/api/email/searches**", route => route.fulfill({ json: { enabled: false, searches: [] } }));
  await page.route("https://search-fixture.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://search-fixture.test/"); await page.addScriptTag({ content: script });
  await expect(page.getByText("高级搜索", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByText("高级搜索", { exact: true }).click();
  await expect(page.getByText("此服务器尚未启用高级搜索。仍可使用关键词搜索。")).toBeVisible();
  await expect(page.getByLabel("发件人", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  await page.getByLabel("搜索邮件", { exact: true }).fill("contract");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByTestId("query")).toContainText('"q":"contract"');
});
test("a failed capability request can be retried inside Filters", async ({ page }) => {
  let attempts = 0;
  await page.route("https://search-fixture.test/api/email/searches**", route => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
      : route.fulfill({ json: { enabled: true, searches: [] } });
  });
  await page.route("https://search-fixture.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://search-fixture.test/");
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  expect(attempts).toBe(0);
  const filters = page.getByRole("dialog", { name: "Filters" });
  await filters.getByText("高级搜索", { exact: true }).click();
  await expect(filters.getByText("无法加载高级搜索。仍可使用关键词搜索。")).toBeVisible();
  await filters.getByRole("button", { name: "重试", exact: true }).click();
  await expect(filters.getByLabel("发件人", { exact: true })).toBeEnabled();
  expect(attempts).toBe(2);
});

test("reopening a saved range in another timezone preserves its exact instants", async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: "America/New_York" });
  const page = await context.newPage();
  const spec = { text: "", after: "2026-10-31T15:00:00.000Z", before: "2026-11-30T15:00:00.000Z", fileType: "pdf" };
  const q = "om-search-v1:" + Buffer.from(JSON.stringify(spec)).toString("base64url");
  await page.route("https://search-fixture.test/api/email/searches**", route => route.fulfill({ json: { enabled: true, searches: [{ id: "saved", name: "Tokyo month", query: { q } }] } }));
  await page.route("https://search-fixture.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://search-fixture.test/"); await page.addScriptTag({ content: script });
  await expect(page.getByText("高级搜索", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByText("高级搜索", { exact: true }).click();
  await page.getByRole("button", { name: "Tokyo month", exact: true }).click();
  await expect(page.getByLabel("开始日期", { exact: true })).toHaveValue("2026-10-31");
  await expect(page.getByLabel("结束日期（含当天）", { exact: true })).toHaveValue("2026-11-30");
  await page.getByRole("button", { name: "应用条件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { applied: { q: string } }).applied.q)).toBe(q);
  await context.close();
});

test("Japanese advanced search renders filters and errors on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route("https://search-fixture.test/api/email/searches**", route => route.fulfill({ json: { enabled: true, searches: [] } }));
  await page.route("https://search-fixture.test/?locale=ja", route => route.fulfill({
    contentType: "text/html",
    body: "<meta name='viewport' content='width=device-width,initial-scale=1'><style>body{margin:16px}*{box-sizing:border-box}output{display:none}" + css + "</style><div id='root'></div>",
  }));
  await page.goto("https://search-fixture.test/?locale=ja");
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog").getByText("詳細検索", { exact: true }).click();
  await expect(page.getByLabel("送信者", { exact: true })).toBeEnabled();
  await page.getByLabel("開始日", { exact: true }).fill("2026-11-01");
  await page.getByLabel("終了日（当日を含む）", { exact: true }).fill("2026-10-31");
  await page.getByRole("button", { name: "条件を適用", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("終了日は開始日以降");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const width of [390, 1280]) test(`compact search focus includes hint at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.route("https://search-fixture.test/?locale=en&compact=1", route => route.fulfill({
    contentType: "text/html", body: `<style>body{margin:16px}*{box-sizing:border-box}output{display:none}${css}</style><div id="root"></div>`,
  }));
  await page.goto("https://search-fixture.test/?locale=en&compact=1");
  await page.addScriptTag({ content: script });
  const input = page.getByRole("searchbox", { name: "Search mail" });
  const field = input.locator("..");
  const submit = page.getByRole("button", { name: "Search", exact: true });
  // The hint is hidden on narrow or coarse-pointer layouts (EmailSearchTools.module.css, 1ec6f1593).
  const hint = page.getByText("Enter to search", { exact: true });
  if (width <= 760) await expect(hint).toBeHidden(); else await expect(hint).toBeVisible();
  await input.click();
  await expect(field).toHaveCSS("outline-style", "solid");
  await expect(field).toHaveCSS("outline-width", "2px");
  await expect(input).toHaveCSS("outline-style", "none");
  const fieldBox = await field.boundingBox(), hintBox = await submit.boundingBox();
  expect(hintBox!.x + hintBox!.width).toBeLessThanOrEqual(fieldBox!.x + fieldBox!.width);
  await page.screenshot({ path: info.outputPath("search-focused.png") });
  await input.fill("contract");
  await input.press("Enter");
  await expect(page.getByTestId("query")).toContainText('"q":"contract"');
  await page.getByRole("searchbox").focus();
  await page.keyboard.press("Tab");
  const clear = page.getByRole("button", { name: "Clear search" });
  await expect(clear).toBeFocused();
  await expect(clear).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
  await expect(submit).toHaveCSS("outline-style", "solid");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(field).toHaveCSS("outline-style", "none");
});
