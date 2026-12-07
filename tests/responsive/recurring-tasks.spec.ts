import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import type { RecurringTask } from "../../src/lib/recurring-tasks";

const endpoint = "/api/manager/recurring-tasks";
const now = new Date("2026-11-29T03:00:00.000Z");
let css: string;
let script: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: 'import {createRoot} from "react-dom/client"; import {RecurringTasksPanel} from "./src/components/manager-workspace/RecurringTasksPanel"; createRoot(document.getElementById("root")!).render(<RecurringTasksPanel managerName="Mina"/>);',
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    platform: "browser",
    bundle: true,
    write: false,
    outdir: "out",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "mock-recurring-transport",
      setup(builder) {
        builder.onResolve({ filter: /^next-intl$|product-transport\/context$/ }, args => ({ path: args.path, namespace: "recurring" }));
        builder.onLoad({ filter: /.*/, namespace: "recurring" }, args => ({
          contents: args.path === "next-intl" ? 'export const useLocale=()=>document.documentElement.lang || "en";' :
            'import {httpKnowledgeFiles} from "./src/lib/knowledge-files"; import {apiGet,apiSend} from "./src/lib/api/client"; const recurringTasks={list:signal=>apiGet("/api/manager/recurring-tasks",undefined,{signal}),change:input=>apiSend("/api/manager/recurring-tasks","POST",input),conversation:input=>apiSend("/api/manager/recurring-tasks/conversation","POST",input),draft:input=>apiSend("/api/manager/recurring-tasks/conversation/draft","POST",input)}; const chat={runs:()=>apiGet("/api/manager/chat-runs"),submit:input=>apiSend("/api/manager/chat-runs","POST",input)}; const mailDrafts={getStandaloneDraft:()=>apiGet("/api/email/drafts/test"),upsertComposeDraft:(_,input)=>apiSend("/api/email/drafts/test","PATCH",input)}; export const useProductTransport=()=>({recurringTasks,chat,mailDrafts,knowledgeFiles:httpKnowledgeFiles});',
          resolveDir: process.cwd(),
        }));
      },
    }],
  });
  css = readFileSync("src/app/globals.css", "utf8") + result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
});

const html = () => '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>' + css +
  '</style></head><body><main style="padding:12px"><div id="root"></div></main></body></html>';

for (const width of [320, 393, 1440]) {
  test("recurring form and automatic run progress at " + width + "px", async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 700 : width === 393 ? 851 : 950 });
    await page.clock.install({ time: now });
    let task: RecurringTask | undefined;
    let listReads = 0;
    let manualRequests = 0;
    const hit = { url: "https://example.org/funding", title: "University research grant", snippet: "A public grant call for researchers." };
    let firstRequest = true;
    let messages: Array<{id: string; role: string; body: string; chatRunId?: string; emailDraftId?: string}> = [];
    let draft = { id: "draft-1", toEmails: ["office@example.org"], subject: "Research grant eligibility", suggestedReply: "Could you clarify eligibility?", state: "draft", updatedAt: now.toISOString() };
    let chatRun: Record<string, unknown> | undefined;
    await page.route("http://recurring.localhost/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === endpoint + "/conversation") {
        const input = route.request().postDataJSON();
        return route.fulfill({ json: { conversationId: "chat-" + input.runId, seedId: "seed-" + input.runId, messages: input.runId === "run-1" ? messages : [] } });
      }
      if (path === endpoint + "/conversation/draft") {
        expect(route.request().postDataJSON()).toMatchObject({ taskId: "example-task", runId: "run-1", matchUrl: hit.url });
        messages.push({ id: "draft-message", role: "assistant", body: "Your draft is ready.", emailDraftId: draft.id });
        return route.fulfill({ json: { draft } });
      }
      if (path === "/api/email/drafts/test") {
        if (route.request().method() === "GET") return route.fulfill({ json: draft });
        const input = route.request().postDataJSON();
        expect(input).toMatchObject({ toEmails: ["new@example.org"], expectedUpdatedAt: draft.updatedAt, subject: "Updated subject", suggestedReply: "Updated body" });
        draft = { ...draft, ...input, updatedAt: "2026-11-29T04:00:00Z" };
        return route.fulfill({ json: { draft } });
      }
      if (path === "/api/manager/chat-runs") {
        if (route.request().method() === "GET") return route.fulfill({ json: chatRun ? [chatRun] : [] });
        const input = route.request().postDataJSON();
        expect(input).toMatchObject({ conversationId: "chat-run-1", replyToMessageId: "seed-run-1", userMessage: "Which office should I contact?" });
        messages = [...messages, { id: "question", role: "user", body: input.userMessage, chatRunId: "turn" }, { id: "answer", role: "assistant", body: "Contact the grants office." }];
        chatRun = { id: "turn", conversationId: input.conversationId, clientTurnId: input.clientTurnId, status: "succeeded", updatedAt: now.toISOString(), retryable: false };
        return route.fulfill({ json: chatRun });
      }
      if (path !== endpoint) return route.fulfill({ contentType: "text/html", body: html() });
      if (route.request().method() === "GET") {
        listReads++;
        return route.fulfill({ json: { enabled: true, tasks: task ? [task] : [] } });
      }
      const input = route.request().postDataJSON();
      if (firstRequest) {
        firstRequest = false;
        expect(input).toEqual({ action: "create", runImmediately: true, source: "web", title: "Research grants", query: "public university research grants", timeZone: "Asia/Tokyo", localTime: "09:00", weekdays: [0, 2, 3, 4, 5, 6] });
        task = {
          id: "example-task", revision: 1, title: input.title, query: input.query, time_zone: input.timeZone,
          local_time: input.localTime, weekdays: input.weekdays, paused: false, requested_at: now.toISOString(),
          next_due_at: "2026-11-30T00:00:00.000Z",
        };
        return route.fulfill({ json: { tasks: [task] } });
      }
      expect(input.action).toBe("run");
      manualRequests++;
      // Another tab can queue their task after this tab's last read.
      task!.requested_at = new Date().toISOString();
      return route.fulfill({ status: 409, json: { error: "run_unavailable" } });
    });

    await page.goto("http://recurring.localhost/");
    await page.addScriptTag({ content: script });
    const panel = page.locator(".recurring-tasks-panel");
    await expect(panel.getByRole("heading", {name:"Recurring Tasks"})).toBeVisible();
    await panel.getByRole("button", { name: "New recurring task" }).click();
    const instructions = panel.getByRole("textbox", { name: "What should Mina do?" });
    const suggestedName = panel.getByRole("textbox", { name: "Suggested name" });
    await instructions.fill("Find public grants");
    await expect(suggestedName).toHaveValue("Find public grants");
    await suggestedName.fill("Research grants");
    await instructions.fill("public university research grants");
    await expect(suggestedName).toHaveValue("Research grants");
    const preview = await panel.getByRole("complementary", { name: "Task preview" }).boundingBox();
    const fields = await panel.locator(".recurring-task-composer-fields").boundingBox();
    expect((await instructions.boundingBox())!.y).toBeLessThan((await suggestedName.boundingBox())!.y);
    if (width < 740) expect(preview!.y).toBeGreaterThanOrEqual(fields!.y + fields!.height);
    else expect(preview!.x).toBeGreaterThanOrEqual(fields!.x + fields!.width);
    const runOnce = panel.getByRole("checkbox", { name: "Run once now" });
    await expect(runOnce).not.toBeChecked();
    await runOnce.check();
    await panel.getByRole("combobox", { name: "Time zone" }).selectOption("Asia/Tokyo");
    await panel.getByRole("checkbox", { name: "Monday" }).uncheck();
    const weekday = panel.getByRole("checkbox", { name: "Sunday" }).locator("..");
    if (width < 600) expect((await weekday.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const save = panel.getByRole("button", { name: "Create task" });
    if (width < 600) expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await save.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("recurring-form.png") });
    await panel.getByRole("button", { name: "Create task" }).click();
    const run = panel.getByRole("button", { name: "Run now" });
    await expect(panel.getByText("Run queued")).toBeVisible();
    await expect(run).toBeDisabled();

    const nextManualRun = new Date(now.getTime() + 15 * 60_000).toISOString();
    task = { ...task!, requested_at: null, next_manual_run_at: nextManualRun,
      latest_run: { id: "run-1", created_at: now.toISOString(), outcome: "running", matches: [] } };
    await page.clock.runFor(5_100);
    await expect(panel.getByText(/^Running…/)).toBeVisible();
    await expect(run).toBeDisabled();

    task = { ...task, latest_run: { ...task.latest_run!, outcome: "matched", matches: [hit] } };
    await page.clock.runFor(5_100);
    await expect(panel.getByRole("link", { name: hit.title })).toBeVisible();
    await expect(run).toBeDisabled();
    await expect(run).toHaveAccessibleDescription(/Run again after/);
    await expect(panel.locator('time[datetime="' + nextManualRun + '"]')).toBeVisible();
    await page.screenshot({ path: info.outputPath("recurring-result.png") });

    const settledReads = listReads;
    await page.clock.fastForward(15 * 60_000);
    await expect(run).toBeEnabled();
    expect(listReads).toBe(settledReads);

    await run.click();
    await expect(panel.getByRole("alert")).toContainText("already requested or is still on cooldown");
    await expect(panel.getByText("Run queued")).toBeVisible();
    expect(manualRequests).toBe(1);

    const bubble = panel.locator(".recurring-run-bubble").first();
    await bubble.getByRole("textbox", { name: /Reply to Mina/ }).fill("Which office should I contact?");
    await bubble.getByRole("button", { name: "Send reply" }).click();
    await expect(bubble.getByText("Contact the grants office.")).toBeVisible();
    await expect(bubble.getByText("Which office should I contact?", { exact: true })).toHaveCount(1);
    await bubble.getByRole("button", { name: "Draft inquiry about " + hit.title }).click();
    await bubble.getByRole("textbox", { name: "To", exact: true }).fill("new@example.org");
    await bubble.getByRole("textbox", { name: "Subject" }).fill("Updated subject");
    await bubble.getByRole("textbox", { name: "Message", exact: true }).fill("Updated body");
    await bubble.getByRole("button", { name: "Save draft" }).click();
    await expect(bubble.getByText("Draft saved", { exact: true })).toBeVisible();
    task = { ...task!, previous_runs: [task!.latest_run!], requested_at: null,
      latest_run: { id: "run-2", created_at: nextManualRun, outcome: "failed", matches: [] } };
    await panel.getByRole("button", { name: "Refresh" }).click();
    const failed = panel.locator(".recurring-run-bubble").first();
    await expect(failed.getByText(/No further details are available/)).toBeVisible();
    await failed.locator(".recurring-run-toggle").click();
    await expect(failed.getByRole("button", { name: "Retry run" })).toBeVisible();
    await expect(failed.getByText("Contact the grants office.")).toHaveCount(0);
    await expect(panel.locator(".recurring-run-bubble").nth(1).getByText("Contact the grants office.")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const [locale, create, instruction, name, web, email, knowledge, createTask, edit, save] of [
  ["en", "New recurring task", "What should Mina do?", "Suggested name", "Public web", "My email", "Knowledge", "Create task", "Edit", "Save changes"],
  ["ja", "定期タスクを作成", "Minaに何をしてほしいですか？", "タスク名の候補", "公開ウェブ", "自分のメール", "ナレッジ", "タスクを作成", "編集", "変更を保存"],
  ["zh-CN", "新建定期任务", "你希望Mina做什么？", "建议名称", "公开网页", "我的邮件", "知识库", "创建任务", "编辑", "保存更改"],
]) {
  test(`creates and reopens a multi-source task on mobile in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const tasks: RecurringTask[] = [];
    let edited = false;
    await page.route("http://recurring.localhost/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === endpoint && route.request().method() === "GET") return route.fulfill({ json: { enabled: true, tasks } });
      if (path === endpoint) {
        const input = route.request().postDataJSON();
        if (input.action === "edit") {
          expect(input).not.toHaveProperty("runImmediately");
          expect(input.source).toBe("knowledge");
          edited = true;
          return route.fulfill({ json: { tasks } });
        }
        expect(input).toMatchObject({ action: "create", source: "web+email+knowledge", runImmediately: false,
          title: "Partner updates", query: "Summarize changes." });
        tasks.push({ id: "new", revision: 1, title: input.title, source: input.source, query: input.query,
          weekdays: [1], paused: false, next_due_at: now.toISOString(), requested_at: null, time_zone: "UTC", local_time: "09:00",
          latest_run: { id: "combined", source: "web+email+knowledge", created_at: now.toISOString(), outcome: "matched", matches: [
            { url: "/inbox?message=11111111-1111-4111-8111-111111111111", title: "Partner email", snippet: "Schedule confirmed." },
            { url: "/knowledge?view=memory&memoryEntry=22222222-2222-4222-8222-222222222222", title: "Saved context", snippet: "Weekday updates." },
          ] },
          previous_runs: [{ id: "historical", source: "web", created_at: "2026-11-21T09:00:00Z", outcome: "matched",
            matches: [{ url: "https://example.org/call", title: "Department fellowship", snippet: "Applications are open." }] }],
        });
        return route.fulfill({ json: { tasks } });
      }
      if (path === endpoint + "/conversation") return route.fulfill({ json: { conversationId: "chat", seedId: "seed", messages: [] } });
      if (path === "/api/manager/chat-runs") return route.fulfill({ json: [] });
      return route.fulfill({ contentType: "text/html", body: html().replace("<html>", `<html lang="${locale}">`) });
    });
    await page.goto("http://recurring.localhost/");
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: create, exact: true }).click();
    const webBox = page.getByRole("checkbox", { name: web, exact: true });
    const emailBox = page.getByRole("checkbox", { name: email, exact: true });
    const knowledgeBox = page.getByRole("checkbox", { name: knowledge, exact: true });
    await expect(webBox).toBeChecked();
    await expect(webBox).toBeDisabled();
    await emailBox.check();
    await knowledgeBox.check();
    await expect(webBox).toBeChecked();
    const instructions = page.getByRole("textbox", { name: instruction, exact: true });
    await instructions.fill("Find partner updates.");
    const taskName = page.getByRole("textbox", { name, exact: true });
    await expect(taskName).toHaveValue("Find partner updates.");
    await taskName.fill("Partner updates");
    await instructions.fill("Summarize changes.");
    await expect(taskName).toHaveValue("Partner updates");
    await expect(page.locator(".recurring-task-templates")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: createTask, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Partner updates" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Partner email", exact: true })).toHaveAttribute("href", /inbox.*message=/);
    await expect(page.getByRole("link", { name: "Saved context", exact: true })).toHaveAttribute("href", /knowledge.*memoryEntry=/);
    const earlierRun = page.locator(".recurring-run-bubble").nth(1);
    await earlierRun.locator(".recurring-run-toggle").click();
    await expect(earlierRun.getByRole("link", { name: "Department fellowship" })).toHaveAttribute("href", "https://example.org/call");
    await page.locator(".recurring-task-options > summary").click();
    await page.getByRole("button", { name: edit, exact: true }).click();
    await expect(webBox).toBeChecked();
    await expect(emailBox).toBeChecked();
    await expect(knowledgeBox).toBeChecked();
    await webBox.uncheck();
    await emailBox.uncheck();
    await expect(knowledgeBox).toBeDisabled();
    await page.getByRole("button", { name: save, exact: true }).click();
    await expect.poll(() => edited).toBe(true);
  });
}

test("recurring tasks explain when the page is disabled", async ({ page }) => {
  await page.route("http://recurring.localhost/**", route =>
    new URL(route.request().url()).pathname === endpoint
      ? route.fulfill({ json: { enabled: false, tasks: [] } })
      : route.fulfill({ contentType: "text/html", body: html() }));
  await page.goto("http://recurring.localhost/");
  const read = page.waitForResponse(response => new URL(response.url()).pathname === endpoint);
  await page.addScriptTag({ content: script });
  expect((await read).ok()).toBe(true);
  await expect(page.getByRole("status")).toHaveText("Recurring tasks are unavailable.");
});

test("keeps the draft on a stale revision and opens the latest version on request", async ({ page }) => {
  let task: RecurringTask = {
    id: "stale-task", revision: 1, title: "Original title", query: "Research grants",
    time_zone: "Asia/Tokyo", local_time: "09:00:00", weekdays: [1], paused: false,
    requested_at: null, next_due_at: "2026-12-07T00:00:00Z",
  };
  await page.route("http://recurring.localhost/**", route => {
    if (new URL(route.request().url()).pathname !== endpoint) return route.fulfill({ contentType: "text/html", body: html() });
    if (route.request().method() === "GET") return route.fulfill({ json: { enabled: true, tasks: [task] } });
    const input = route.request().postDataJSON();
    if (input.revision === 1) {
      task = { ...task, title: "Title from another tab", revision: 2 };
      return route.fulfill({ status: 409, json: { error: "stale" } });
    }
    expect(input).toMatchObject({ action: "edit", revision: 2, title: "Reviewed title" });
    task = { ...task, title: input.title, revision: 3 };
    return route.fulfill({ json: { tasks: [task] } });
  });
  await page.goto("http://recurring.localhost/");
  await page.addScriptTag({ content: script });
  await page.getByLabel("Task options").click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const title = page.getByRole("textbox", { name: "Name" });
  await title.fill("My draft");
  const save = page.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("This task changed elsewhere");
  await expect(title).toHaveValue("My draft");
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Discard draft and open latest" }).click();
  await expect(title).toHaveValue("Title from another tab");
  await title.fill("Reviewed title");
  await save.click();
  await expect(page.getByRole("button", { name: /Reviewed title/ })).toBeVisible();
});

test("uploads a task reference to Knowledge and saves its link without selecting the library", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = "11111111-1111-4111-8111-111111111111";
  let task: RecurringTask | undefined;
  let finishUpload!: () => void;
  const uploadStarted = new Promise<void>(resolve => { finishUpload = resolve; });
  let releaseUpload!: () => void;
  const uploadDone = new Promise<void>(resolve => { releaseUpload = resolve; });
  await page.route("http://recurring.localhost/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/knowledge/files" && route.request().method() === "POST") {
      expect(url.searchParams.get("folder")).toBe("Uploaded");
      expect(url.searchParams.get("title")).toBe("Brief.pdf");
      finishUpload();
      await uploadDone;
      return route.fulfill({ status: 201, json: { id } });
    }
    if (url.pathname === endpoint) {
      if (route.request().method() === "POST") {
        const def = route.request().postDataJSON();
        expect(def).toMatchObject({ source: "web", referenceFileIds: [id] });
        task = { id: "task", title: def.title, query: def.query, revision: 1, source: def.source,
          reference_file_ids: [id], referenceFiles: [{ id, title: "Brief.pdf" }], time_zone: "UTC",
          local_time: "09:00", weekdays: [1], paused: false, next_due_at: now.toISOString(), requested_at: null };
      }
      return route.fulfill({ json: { enabled: true, tasks: task ? [task] : [] } });
    }
    if (url.pathname === "/api/manager/chat-runs") return route.fulfill({ json: [] });
    return route.fulfill({ contentType: "text/html", body: html() });
  });
  await page.goto("http://recurring.localhost/");
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "New recurring task", exact: true }).click();
  await page.getByRole("textbox", { name: "What should Mina do?" }).fill("Find grants matching the brief.");
  await expect(page.getByRole("button", { name: "Upload files", exact: true })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ name: "Brief.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") });
  await uploadStarted;
  await expect(page.getByRole("button", { name: "Create task", exact: true })).toBeDisabled();
  releaseUpload();
  await expect(page.getByRole("link", { name: "Brief.pdf" })).toHaveAttribute("href", "/knowledge?view=files&file=" + id);
  await expect(page.getByRole("checkbox", { name: "Knowledge", exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await page.locator(".recurring-task-options > summary").click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("link", { name: "Brief.pdf" })).toBeVisible();
  await page.getByRole("button", { name: "Remove Brief.pdf" }).click();
  await expect(page.getByRole("link", { name: "Brief.pdf" })).toHaveCount(0);
});
