import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

let script: string;
let css: string;

test.setTimeout(60_000);

test.beforeAll(async () => {
  const result = await build({
    entryPoints: ["tests/responsive/today.fixture.tsx"],
    bundle: true,
    write: false,
    outdir: "out",
    platform: "browser",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env": "{}",
    },
    plugins: [
      {
        name: "today-fixture",
        setup(builder) {
          builder.onResolve(
            { filter: /next\/navigation$|^next\/link$|^next-intl$|ManagerWorkspaceProvider$/ },
            (args) => ({ path: args.path, namespace: "today-fixture" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "today-fixture" }, (args) => ({
            contents:
              args.path === "next-intl"
                ? `import {createFormatter, createTranslator} from "use-intl/core"; import en from "./messages/en.json"; import ja from "./messages/ja.json"; import zh from "./messages/zh-CN.json"; const locale=()=>new URLSearchParams(window.location.search).get('locale')||'en'; export function useLocale(){return locale();} export function useTranslations(namespace){const l=locale();return createTranslator({locale:l,messages:l==="ja"?ja:l==="zh-CN"?zh:en,namespace});}
                  export function useFormatter() {
                    return createFormatter({ locale: locale(), timeZone: "UTC" });
                  }`
                : args.path === "next/navigation"
                  ? `export function usePathname(){return window.location.pathname;} export function useSearchParams(){return new URLSearchParams(window.location.search);}`
                  : args.path === "next/link"
                    ? `import React from "react"; export default function Link({children,...props}){return <a {...props}>{children}</a>}`
                    : `export function useManagerWorkspace(){return window.__todayManager;}`,
            loader: "tsx",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  script = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css =
    readFileSync("src/app/globals.css", "utf8") +
    result.outputFiles.find((file) => file.path.endsWith(".css"))!.text +
    "html,body{height:auto;overflow:auto}#root{height:100vh;display:flex}.om-today{width:100%;height:100%}";
});

for (const scenario of ["today", "proposal", "conflicts"]) {
for (const width of [390, 1280]) {
  for (const locale of ["en", "zh-CN", "ja"]) {
    for (const theme of ["light", "dark"]) {
      test(`Global Today ${width} ${locale} ${theme} ${scenario}`, async ({ page }, info) => {
        const errors: string[] = [];
        const copy = (en: string, zh: string, ja: string) => locale === "ja" ? ja : locale === "zh-CN" ? zh : en;
        // Enough reply requests for the feed to overflow: it scrolls on desktop and expands with "Show N more" on phones.
        const mailCount = 20;
        const zemiSummary = copy("Six Thursday zemi entries are still on your calendar.", "日历里还保留了六场周四的研讨课。", "木曜のゼミが6件、まだカレンダーに残っています。");
        // Today words a grouped color suggestion itself, naming the event.
        const colorSummary = copy("“Joint seminar” uses a different color from your calendar scheme.", "「Joint seminar」使用的颜色与日历配色方案不同。", "「Joint seminar」の色がカレンダーの配色ルールと異なります。");
        page.on("pageerror", (error) => errors.push(error.message));
        const updateTime = new Date();
        updateTime.setHours(15, 0, 0, 0);
        await page.clock.setFixedTime(updateTime);
        await page.setViewportSize({ width, height: 900 });
        const fixtureMessages=new Map<string,unknown>();
        await page.route("http://today.localhost/**", (route) => {
          const url = new URL(route.request().url());
          const json = (body: unknown) => { const messages=(body as {messages?:Array<{id:string}>})?.messages; for(const message of messages??[]) fixtureMessages.set(message.id,message); return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) }); };
          if (url.pathname === "/api/workspace/capabilities") return json({ ai: { permitted: true, available: true, runtimeAvailable: true, workflowReady: true, reason: "available" } });
          if (url.pathname === "/api/today/completed-requests") return json({ requests: [] });
          if (url.pathname === "/api/today/focus") return json({ work: [], mail: [], incomplete: true, assessedAt: updateTime.toISOString() });
          if(url.pathname==="/api/today/conversation"){const kind=url.searchParams.get("kind"),id=url.searchParams.get("id");return json(kind==="update"?{conversationId:"updates-1",message:fixtureMessages.get(id!),standalone:false}:{conversationId:"review-"+id,standalone:true,...(kind==="proposal"?{proposalId:id}:{}),message:{id:"review-seed-"+id,role:"assistant",body:"Review this request.",todayReview:{kind,id,sourceIds:["mail-1"]},citations:[{id:"mail-1",sourceType:"email",label:"Read source email",excerpt:"",capturedAt:new Date().toISOString()}]}});}
          if(url.pathname.startsWith("/api/manager/conversations/review-"))return json({messages:[]});
          if (url.pathname === "/api/email/messages") {
            return json({
              counts: { suggestions: mailCount, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 },
              messages: Array.from({ length: mailCount }, (_, index) => ({
                id: `mail-${index + 1}`,
                sender: copy("Professor Chen", "陈教授", "陳教授"),
                fromEmail: "chen@example.edu",
                subject: copy("Could you send the revised abstract?", "你能发送修改后的摘要吗？", "修正したアブストラクトを送ってもらえますか？"),
                receivedAt: new Date().toISOString(),
                workflowState: "suggestions",
                recommendedAction: "reply",
                // A reply request the current rules recognize: kept in the Inbox and asking for a reply.
                triage: { queue: "needs_reply", disposition: "inbox", priority: "medium", flags: [], dueAt: null, suggestedAction: `Reply with revised abstract ${index + 1}` },
              })),
            });
          }
          if (url.pathname === "/api/approvals/proposal/proposal-1") {
            return json({
              item: { id: "proposal-1", kind: "proposal", title: "Save the workshop follow-up", status: "pending", view: "suggested" },
              proposal: {
                id: "proposal-1", title: "Save the workshop follow-up", status: "pending", updatedAt: new Date().toISOString(),
                reason: copy("The workshop discussion has a concrete follow-up that is worth keeping as a project.", "研讨会讨论产生了具体的后续事项，值得保存为项目。", "ワークショップで具体的なフォローアップが決まったため、プロジェクトとして保存します。"),
                mutations: [{ id: "mutation-1", kind: "create_plan", title: copy("Workshop follow-up", "研讨会后续事项", "ワークショップのフォローアップ"), plan: { title: "Workshop follow-up", summary: "Prepare the research outline and confirm the next discussion." } }],
                selectedMutationIds: ["mutation-1"], dependencies: [], knowledgeSuggestions: [], canApproveSelected: true,
                proposalSources: [{ id: "source-1", type: "email", label: "Professor Chen · Workshop follow-up", emailMessageId: "mail-1" }],
              },
            });
          }
          if (url.pathname === "/api/review") {
            return json({
              packets: [{
                id: "proposal-1",
                title: copy("Save the workshop follow-up", "保存研讨会后续事项", "ワークショップのフォローアップを保存"),
                // A suggestion from the Manager chat stays in Today until it is decided.
                source: { type: "chat" },
                status: "pending",
                updatedAt: new Date().toISOString(),
                mutations: [{ id: "mutation-1", kind: "create_plan" }],
                sourceCount: 1,
              }],
            });
          }
          if (url.pathname === "/api/projects/attention") {
            return json({ projects: [
              {
                id: "project-1", title: copy("Submit the research proposal", "提交研究计划书", "研究計画書を提出する"), kind: "other", status: "active", goalIds: [], summary: "", updatedAt: new Date().toISOString(), milestones: [],
                handoff: { state: "your_turn", status: copy("Your revision is next.", "下一步由你修改。", "次はあなたの修正です。"), nextStep: copy("Upload the revised draft.", "上传修改后的草稿。", "修正稿をアップロードする。"), sourceIds: ["mail-1"] },
              },
              {
                id: "project-2", title: "Workshop", kind: "other", status: "active", goalIds: [], summary: "", updatedAt: new Date().toISOString(), handoff: null,
                milestones: [{ id: "milestone-1", projectId: "project-2", title: copy("Workshop materials due", "研讨会材料截止", "ワークショップ資料の提出期限"), status: "open", dueAt: new Date(updateTime.getTime() - 3600000).toISOString(), sortOrder: 0, updatedAt: new Date().toISOString() }],
              },
            ] });
          }
          if (url.pathname === "/api/manager/updates/calendar-gaps" && url.searchParams.get("urgent") === "true") {
            return json({ gaps: [{ id: "booking-email", event: {
              title: "Candlelight: The World of Joe Hisaishi",
              startsAt: new Date(updateTime.getTime() + 86400000).toISOString(),
              location: "観世能楽堂",
              timeZone: "Asia/Tokyo",
            } }] });
          }
          if (url.pathname === "/api/manager/updates") {
            return json({ conversationId: "updates-1", readAt: new Date(updateTime.getTime() - 500).toISOString(), dismissedEventIds: [], available: true });
          }
          if (url.pathname === "/api/manager/updates/history") {
            const createdAt = new Date(updateTime.getTime() - 7 * 86400000).toISOString();
            const startsAt = new Date(updateTime.getTime() + 2 * 86400000).toISOString();
            const event = { id: "seminar", title: "Joint seminar", startsAt };
            const finding = { significance: "", nextStep: "", urgent: false, sources: [] };
            const conflicts = scenario === "conflicts" ? [
              { id:"schedule-review", role:"assistant", body:zemiSummary, createdAt, updateFinding:{
                ...finding, id:"schedule-finding", summary:zemiSummary, calendarReview:{key:"seminar",occurrences:[event]} }},
              { id:"color-review", role:"assistant", body:colorSummary, createdAt, updateFinding:{
                ...finding, id:"color-finding", summary:colorSummary, calendarComparison:{key:"seminar-color",kind:"color",suggestedColorId:"3",events:[event]} }},
            ] : [];
            return json({
              messages: [{id:"fever",role:"assistant",body:"Your Fever ticket was for Candlelight: The World of Joe Hisaishi at 観世能楽堂 on November 7 at 17:30. Would you like me to add it to your calendar?",createdAt:new Date(updateTime.getTime()+1000).toISOString(),calendarGap:{sourceId:"booking-email",sourceVersion:"v1",event:{title:"Candlelight",startsAt:new Date(updateTime.getTime()+86400000).toISOString(),location:"観世能楽堂",timeZone:"Asia/Tokyo"}}}, ...Array.from({ length: 19 }, (_, index) => ({
                id: `update-${index + 1}`,
                role: "assistant",
                createdAt: new Date(updateTime.getTime() - index * 1000).toISOString(),
                updateFinding: {
                  id: `finding-${index + 1}`,
                  summary: index === 0 ? copy("Your collaborator shared the feedback", "你的协作者分享了反馈", "共同研究者がフィードバックを共有しました") : `Update ${index + 1}`,
                  significance: copy("You can now finish the revision.", "你现在可以完成修改。", "これで修正を完了できます。"),
                  nextStep: "Review it",
                  urgent: false,
                  sources: [],
                },
              })), ...conflicts],
            });
          }
          if (url.pathname === "/api/calendar/google") {
            const now = new Date();
            return json({
              connected: true,
              events: [{
                id: "google-1",
                title: copy("Mentor call", "导师通话", "メンターとの通話"),
                startsAt: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 16).toISOString(),
                allDay: false,
                albarqueEvent: false,
              }],
            });
          }
          return route.fulfill({
            contentType: "text/html",
            body: `<html data-theme="${theme}"><body style="margin:0"><div id="root"></div></body></html>`,
          });
        });
        await page.goto(`http://today.localhost/today?locale=${locale}`);
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ content: script });

        if (scenario === "conflicts") {
          const activity = page.getByRole("region", {name: copy("From Mina", "来自 Mina", "Mina から")});
          await activity.getByRole("tab", {name: copy("Conflicts 2", "冲突 2", "不一致 2")}).click();
          const list = activity.getByRole("tabpanel");
          await expect(list.getByText(zemiSummary)).toBeVisible();
          await expect(list.getByText(colorSummary)).toBeVisible();
          expect(await list.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
          expect(errors).toEqual([]);
          return;
        }
        await page.waitForTimeout(100);
        expect(errors).toEqual([]);
        await expect(page.locator(".om-today-grid")).toBeVisible();
        await expect(page.locator(".om-today-section")).toHaveCount(2);
        await expect(page.getByText("Prepare the research outline")).toHaveCount(0);
        await expect(page.getByText("Send the revised workshop abstract", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: copy("Refresh", "刷新", "更新"), exact: true })).toBeEnabled();
        const schedule = page.getByRole("region", {name:copy("Schedule", "日程", "予定"), exact:true});
        const daySwitch = schedule.getByRole("group", {name:copy("Schedule day", "日程日期", "予定の日付")});
        expect(await daySwitch.evaluate(el => Boolean(el.closest("header")))).toBe(true);
        await expect(schedule.locator(".om-today-row-label")).toHaveCount(1); // Project attribution only.
        const headerFits = await schedule.locator("header").evaluate(el => {
          const children = [...el.children].map(child => child.getBoundingClientRect());
          const bounds = el.getBoundingClientRect();
          return children.every((box, index) => box.left >= bounds.left && box.right <= bounds.right &&
            (!index || box.left >= children[index - 1].right));
        });
        expect(headerFits).toBe(true);
        const populatedBox = await schedule.boundingBox();
        await daySwitch.getByRole("button", {name:copy("Tomorrow", "明天", "明日"), exact:true}).click();
        await expect(schedule.getByText(copy("Nothing scheduled for tomorrow.", "明天没有日程安排。", "明日の予定はありません。"))).toBeVisible();
        const emptyBox = await schedule.boundingBox();
        expect(emptyBox!.height).toBeCloseTo(populatedBox!.height);
        await expect(schedule.getByRole("link")).toBeVisible();
        await daySwitch.getByRole("button", {name:copy("Today", "今天", "今日"), exact:true}).click();
        await expect(schedule.locator(".om-today-row-label")).toHaveCount(1);
        if (scenario === "proposal") {
        // Phones list the first five rows; the proposal may be behind "Show N more".
        const moreRows = page.locator(".om-today-activity-more");
        if (await moreRows.isVisible()) await moreRows.click();
        await page.getByText(copy("Save the workshop follow-up", "保存研讨会后续事项", "ワークショップのフォローアップを保存"), {exact: true}).click();
        const proposal = page.getByRole("dialog", {name: copy("Proposal", "建议", "提案"), exact: true});
        await expect(proposal).toBeVisible();
        await expect(proposal.getByText(copy("The workshop discussion has a concrete follow-up that is worth keeping as a project.", "研讨会讨论产生了具体的后续事项，值得保存为项目。", "ワークショップで具体的なフォローアップが決まったため、プロジェクトとして保存します。"))).toBeVisible();
        await expect(page).toHaveURL(/\/today\?locale=/);
        await expect(page.getByText(/Suggested ·/)).toHaveCount(0);
        expect(await proposal.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({path: info.outputPath("proposal-window.png"), fullPage: false});
        await proposal.getByRole("button", {name: copy("Close", "关闭", "閉じる"), exact: true}).click();
        await expect(proposal).toHaveCount(0);
          expect(errors).toEqual([]);
          return;
        }
        await page.getByRole("button", { name: copy("Chat with Mina", "与 Mina 聊聊", "Mina と話す"), exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Mina", exact: true });
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute("aria-modal", "false");
        const bounds = (await dialog.boundingBox())!;
        expect(Math.abs(width - bounds.x - bounds.width - 12)).toBeLessThanOrEqual(1);
        expect(Math.abs(900 - bounds.y - bounds.height - 18)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: info.outputPath("today-chat.png"), fullPage: true });
        await dialog.getByRole("button", { name: copy("Close chat", "关闭对话", "チャットを閉じる") }).click();
        await expect(dialog).toHaveCount(0);
        const activity=page.getByRole("region",{name:copy("From Mina","来自 Mina","Mina から")});
        const updateList=activity.getByRole("tabpanel");
        const sections=page.locator(".om-today-section");
        await expect(sections).toHaveCount(2);
        await expect(sections.nth(0).locator(".om-today-row")).toHaveCount(3);
        await expect(sections.nth(1).locator(".om-today-row")).toHaveCount(3);
        // Phones show the first five rows and expand the rest in place with "Show N more".
        const phone=width<=700,feedRows=updateList.locator(".om-today-activity-open"),showMore=updateList.locator(".om-today-activity-more");
        const expectRows=async(count:number)=>{
          if(phone&&count>5){
            await expect(feedRows).toHaveCount(5);
            await expect(showMore).toHaveText(copy("Show "+(count-5)+" more","再显示 "+(count-5)+" 项","さらに "+(count-5)+" 件を表示"));
            expect((await showMore.boundingBox())!.height).toBeGreaterThanOrEqual(44);
            await showMore.click();
          }
          await expect(feedRows).toHaveCount(count);await expect(showMore).toHaveCount(0);
        };
        // Rows are the reply requests plus two proposals (the calendar gap and the chat suggestion).
        // The 19 informational updates stay in Updates history and are not rows.
        await expectRows(2+mailCount);
        await activity.getByRole("tab",{name:new RegExp("^"+copy("Reply","回复","返信")+" ")}).click();
        await expectRows(mailCount);
        await activity.getByRole("tab",{name:new RegExp("^"+copy("All","全部","すべて")+" ")}).click();
        await expectRows(2+mailCount);
        const footer=activity.getByRole("button",{name:copy("Show all activity","显示全部动态","すべてのアクティビティ")});
        await expect(footer).toBeVisible();
        if(phone){
          // One scroll on phones: the feed grows with its rows instead of scrolling inside the page.
          expect(await updateList.evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
          await feedRows.last().scrollIntoViewIfNeeded();
          await expect(feedRows.last()).toBeInViewport();
        }else{
          const before=await footer.boundingBox();
          await updateList.evaluate(el=>{el.scrollTop=el.scrollHeight;});
          await expect.poll(()=>updateList.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
          expect(await footer.boundingBox()).toEqual(before);
          await expect(updateList.locator(".om-today-activity-open").last()).toBeVisible();
          await updateList.evaluate(el=>{el.scrollTop=0;});
        }
        if(width===1280){
          const left=(await activity.boundingBox())!,right=(await sections.first().boundingBox())!;
          expect(left.x).toBeLessThan(right.x);expect(left.y).toBe(right.y);
          expect(left.height).toBeGreaterThan(right.height);
        }
        if(locale==="en"&&theme==="light")await page.screenshot({path:"artifacts/previews/updates-today-corrected-"+width+".png",fullPage:true,animations:"disabled"});

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(errors).toEqual([]);
        await page.screenshot({ path: info.outputPath("today.png"), fullPage: true, animations: "disabled" });
      });
    }
  }
}

}

test("Today shows fresh Manager activity while older unfinished history is pending", async ({ page }) => {
  const now = new Date(2026, 10, 9, 15);
  await page.clock.setFixedTime(now);
  await page.setViewportSize({ width: 1280, height: 900 });
  let finishHistory: (() => void) | undefined;
  const finding = (id: string, summary: string, createdAt: Date) => ({
    id, role: "assistant", body: summary, createdAt: createdAt.toISOString(),
    updateFinding: { id, summary, significance: "", nextStep: "Review it", urgent: false, sources: [],
      calendarReview: { key: id, occurrences: [
        { id, title: summary, startsAt: new Date(2026, 10, 11, 15).toISOString() },
      ] },
    },
  });
  await page.route("http://today.localhost/**", async route => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (url.pathname === "/api/today/completed-requests") return json({ requests: [] });
    if (url.pathname === "/api/manager/updates/history") {
      const older = url.searchParams.has("before");
      if (older) await new Promise<void>(resolve => { finishHistory = resolve; });
      return json({
        conversationId: "updates", readAt: "1970-01-01",
        nextCursor: older ? null : "older",
        messages: older
          ? [finding("earlier", "Earlier unfinished request", new Date(2026, 10, 8, 15))]
          : [finding("recent", "Recent Manager request", now)],
      });
    }
    if (url.pathname === "/api/manager/updates") return json({ conversationId: "updates", readAt: "1970-01-01", dismissedEventIds: [] });
    if (url.pathname === "/api/manager/updates/action-state") return json({ actions: [], hiddenMessageIds: [] });
    if (url.pathname === "/api/review") return json({ packets: [] });
    if (url.pathname === "/api/projects/attention") return json({ projects: [] });
    if (url.pathname === "/api/calendar/google") return json({ connected: true, events: [] });
    if (url.pathname === "/api/email/messages") return json({ messages: [] });
    if (url.pathname.startsWith("/api/")) return json({});
    return route.fulfill({ contentType: "text/html", body: '<style>' + css + '</style><div id="root"></div>' });
  });
  await page.goto("http://today.localhost/today");
  await page.addScriptTag({ content: script });
  const feed = page.getByRole("region", { name: "From Mina" });
  await expect.poll(() => Boolean(finishHistory)).toBe(true);
  try {
    await expect(feed.getByText("Recent Manager request")).toBeVisible();
    await expect(feed.getByText("Earlier unfinished request")).toHaveCount(0);
  } finally {
    finishHistory?.();
  }
  await expect(feed.getByText("Earlier unfinished request")).toBeVisible();
});

async function stabilityPage(page: Page, width: number, evening = false) {
 const now = new Date(2026,10,9,evening?21:15);
 await page.clock.setFixedTime(now);await page.setViewportSize({width,height:900});
 const keys=Array.from({length:7},(_,i)=>`email:stable-${i}`),day="2026-11-09";
 let calendarCalls=0,releaseCalendar: (()=>void)|undefined;
 await page.route("http://today.localhost/**",async route=>{
  const url=new URL(route.request().url()),json=(body:unknown)=>route.fulfill({contentType:"application/json",body:JSON.stringify(body)});
  if (url.pathname === "/api/workspace/capabilities") return json({ ai: { permitted: true, available: true, runtimeAvailable: true, workflowReady: true, reason: "available" } });
  if (url.pathname === "/api/today/completed-requests") return json({ requests: [] });
  if (url.pathname === "/api/projects/attention") return json({ projects: [{
    id: "stable-project", title: "Stable project", kind: "other", status: "active", goalIds: [],
    summary: "", updatedAt: now.toISOString(), milestones: [],
    handoff: { state: "your_turn", nextStep: "Stable work", status: "Waiting for your revision.", sourceIds: ["stable-source"] },
  }] });
  if(url.pathname==="/api/email/messages")return json({messages:keys.map((_,i)=>({id:`stable-${i}`,sender:`Sender ${i}`,fromEmail:`sender${i}@example.test`,subject:`Mail ${i}`,receivedAt:now.toISOString(),workflowState:"suggestions",recommendedAction:"reply",triage:{queue:"needs_reply",disposition:"inbox",priority:"high",flags:[],suggestedAction:"Reply with an update"}}))});
  if(url.pathname==="/api/review")return json({packets:[]});
  if(url.pathname==="/api/manager/updates")return json({conversationId:"updates",readAt:now.toISOString(),unread:0,dismissedEventIds:[]});
  if(url.pathname==="/api/manager/updates/history")return json({conversationId:"updates",messages:[],nextCursor:null});
  if(url.pathname==="/api/manager/updates/action-state")return json({actions:[],hiddenMessageIds:[]});
  if(url.pathname==="/api/today/focus")return json({work:[],mail:keys.map(key=>({key,reason:"Needs a reply"})),incomplete:false,assessedAt:now.toISOString()});
  if(url.pathname==="/api/calendar/google"){
   calendarCalls++;if(evening&&calendarCalls>1)await new Promise<void>(resolve=>{releaseCalendar=resolve;});
   return json({connected:true,events:[{id:"tomorrow",title:"Tomorrow appointment",startsAt:new Date(2026,10,10,10).toISOString(),allDay:false}]});
  }
  if(url.pathname.startsWith("/api/"))return json({});
  return route.fulfill({contentType:"text/html",body:'<html><head><style>'+css+'</style></head><body><div id="root"></div></body></html>'});
 });
 await page.goto("http://today.localhost/today?locale=en");
 await page.evaluate(({keys,day})=>localStorage.setItem("albarque:today-state:v1:fixture-user",JSON.stringify({done:{},dismissed:{},cards:{work:{day,ids:["project:stable-project:stable-source","task:task-2"],unseen:["project:stable-project:stable-source","task:task-2"],seen:[]},mail:{day,ids:keys,unseen:keys,seen:[]}}})),{keys,day});
 await page.addScriptTag({content:script});
 return {keys,calendarCalls:()=>calendarCalls,releaseCalendar:()=>releaseCalendar?.()};
}
for(const width of [390,1280]){
 test("Do next starts directly below its description at " + width, async ({page}) => {
  await stabilityPage(page, width);
  const work = page.getByRole("region", {name: "Do next", exact: true});
  await expect(work.getByText("Stable work", {exact: true})).toBeVisible();
  await page.addStyleTag({content: '[data-guide-card="work"] { min-height: 320px }'});
  const descriptionBottom = await work.locator(".om-today-section-description").evaluate(element => {
    const text = document.createRange();
    text.selectNodeContents(element);
    return text.getBoundingClientRect().bottom;
  });
  const firstRow = (await work.locator(".om-today-work-row").first().boundingBox())!;
  const gap = firstRow.y - descriptionBottom;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(20);
 });
 test(`stable shared New counts ${width}`,async({page})=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  const {keys}=await stabilityPage(page,width);
  const work=page.getByRole("region",{name:"Do next"}),mail=page.getByRole("region",{name:"From Mina"});
  await expect(work.locator(".om-today-new-count")).toHaveText("2 new");await expect(mail.locator(".om-today-new-count")).toHaveText("7 new");
  await mail.evaluate(root=>{(window as any).badgeHistory=[root.querySelector(".om-today-new-count")?.textContent];new MutationObserver(()=>{(window as any).badgeHistory.push(root.querySelector(".om-today-new-count")?.textContent)}).observe(root,{childList:true,subtree:true,characterData:true});});
  for(let i=0;i<8;i++){
   await page.evaluate(({keys,i})=>{const ids=i%2?[...keys,"email:other-view"]:keys;const key="albarque:today-state:v1:fixture-user";localStorage.setItem(key,JSON.stringify({done:{},dismissed:{},cards:{work:{day:"2026-11-09",ids:["project:stable-project:stable-source","task:task-2","task:other-view"],unseen:["project:stable-project:stable-source","task:task-2","task:other-view"],seen:[]},mail:{day:"2026-11-09",ids,unseen:ids,seen:[]}}}));window.dispatchEvent(new StorageEvent("storage",{key}));},{keys,i});
   await expect(mail.locator(".om-today-new-count")).toHaveText("7 new");await expect(work.locator(".om-today-new-count")).toHaveText("2 new");
  }
  expect(await page.evaluate(()=>(window as any).badgeHistory.every((value:string)=>value==="7 new"))).toBe(true);expect(errors).toEqual([]);
 });
 test(`holds the automatic schedule day during refresh ${width}`,async({page})=>{
  const fixture=await stabilityPage(page,width,true),schedule=page.getByRole("region",{name:"Schedule"}),tomorrow=schedule.getByRole("button",{name:"Tomorrow",exact:true});
  await expect(tomorrow).toHaveAttribute("aria-pressed","true");await page.getByRole("button",{name:"Refresh",exact:true}).click();
  await expect.poll(fixture.calendarCalls).toBe(2);await expect(tomorrow).toHaveAttribute("aria-pressed","true");
  await schedule.getByRole("button",{name:"Today",exact:true}).click();fixture.releaseCalendar();
  await expect(schedule.getByRole("button",{name:"Today",exact:true})).toHaveAttribute("aria-pressed","true");
 });
}
