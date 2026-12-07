import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
test.beforeEach(async ({ page }) => { page.on("pageerror", error => { console.error(error.stack); }); });
let script: string;
const css =
  readFileSync("src/app/globals.css", "utf8") +
  readFileSync("node_modules/@xyflow/react/dist/style.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{NextIntlClientProvider}from'next-intl';import en from './messages/en.json';import zh from './messages/zh-CN.json';import{EmailConversationReader}from'./src/components/email/EmailConversationReader';
const locale=location.pathname.includes('zh')?'zh-CN':'en';
const m=(id,name,email,parent,body,time)=>({id,kind:'inbound',source:'stored',fromLabel:name,fromEmail:email,toEmails:['Wu <wu@example.org>','Ma <ma@example.org>'],ccEmails:['Wen <wen@example.org>'],messageHeaderId:id+'@mail',inReplyTo:parent?parent+'@mail':undefined,subject:'Research meeting',bodyText:body,occurredAt:'2026-10-13T'+time+':00:00Z'});
let messages=[m('root','Hale','hale@example.org',null,'Original proposal: discuss research roles.','01'),m('wu','Wu','wu@example.org','root','Wednesday afternoon and evening both work.','02'),m('ma','Ma','ma@example.org','wu','Evening also works for me.','03'),m('latest','Hale','hale@example.org','ma','Final confirmation: meeting at 9 PM.','11'),{...m('draft','You','wen@example.org','root','Unsent response','12'),kind:'draft',source:'draft',state:'failed'}];
if(locale==='zh-CN') {
 messages.find(m=>m.id==='root').summary='原提议是讨论研究分工。';
 messages.find(m=>m.id==='wu').summary='周三下午和晚上都可以。';
}
if(location.search.includes('selective')) messages=[
  {...m('digest','Department list','list@example.org',null,'This week’s reading roundup.','01'),omitGraphSummary:true},
  {...m('latest','Department list','list@example.org','digest','The submission deadline moved to Friday.','02'),summary:'Submission deadline moved to Friday.'},
];
if(location.search.includes('long')) messages=Array.from({length:9},(_,i)=>m(i===8?'latest':'step'+i,'Sender '+i,'sender'+i+'@example.org',i?'step'+(i-1):null,'Development '+i,String(i).padStart(2,'0')));
if(location.search.includes('middle')) {
 messages.push(m('later','Wu','wu@example.org','latest','A later development.','12'));
 messages.push({...m('undated','Unknown clock','unknown@example.org',null,'A source with no usable timestamp.','00'),occurredAt:''});
 const quote='\\n\\nOn 7/7/2026 11:36 PM, Wen Lin <mailto:wen@example.org> wrote:\\n> Quoted source only.';
 messages.find(m=>m.id==='ma').bodyText+=quote+'\\n\\nOn Oct 13, 2026, at 1:00 AM, Hale <hale@example.org> wrote:\\n> Original proposal: discuss research roles.';
 messages.find(m=>m.id==='latest').bodyText+=quote;
}
if(location.search.includes('quote-history')) {
 const latest=messages.find(m=>m.id==='latest');
 latest.bodyText='My answers:\\nOn Oct 13, 2026, at 3:00 AM, Ma <ma@example.org> wrote:\\n> Can you attend?\\nYes, I can.\\n\\nOn Oct 13, 2026, at 1:00 AM, Hale <hale@example.org> wrote:\\n> Original proposal: discuss research roles.';
 latest.bodyHtml='<p>My answers:</p><div>On Oct 13, 2026, at 3:00 AM, Ma &lt;ma@example.org&gt; wrote:</div><blockquote>Can you attend?</blockquote><p>Yes, I can.</p><div class="gmail_quote"><div class="gmail_attr">On Oct 13, 2026, at 1:00 AM, Hale &lt;hale@example.org&gt; wrote:</div><blockquote class="gmail_quote"><p>Original proposal: discuss <a href="https://example.org/roles">research roles</a>.</p></blockquote></div>';
}
if(location.search.includes('clocks')) {
 const stamps={root:'2026-10-10T01:00:00Z',wu:'2026-10-11T02:00:00Z',ma:'2026-10-12T03:00:00Z',latest:'2026-10-13T11:00:00Z',later:'2026-10-14T12:00:00Z'};
 messages=messages.map(m=>({...m,occurredAt:stamps[m.id]??m.occurredAt}));
 messages.push({...m('tie','Parallel reply','parallel@example.org','root','A simultaneous reply.','02'),occurredAt:stamps.wu});
 messages.push({...m('conflict','Recorded earlier clock','clock@example.org','ma','Clock conflict source.','01'),occurredAt:'2026-10-09T01:00:00Z'});
 messages.reverse();
}
if(location.search.includes('forward')) {
 const intro='事務所より以下のメールが届きました。';
 const quote='差出人: Wen Lin <wen@example.org>\\n送信日時: 2026年10月13日 13:53\\n宛先: Nao Ishida <ishida@example.org>\\n件名: Fw: TA 勤務時間\\n\\n'+intro;
 const original='差出人: Keiko <keiko@example.org>\\n送信日時: 2026年10月13日 11:00\\n宛先: Wen Lin <wen@example.org>\\n件名: TA 勤務時間\\n\\n勤務時間をご確認ください。';
 messages=[{...m('keiko','Keiko','keiko@example.org',null,'勤務時間をご確認ください。','02'),subject:'TA 勤務時間'},
   {...m('latest','Nao Ishida','ishida@example.org','sent','確認しました。\\n\\n'+quote,'11'),
     subject:'Re: TA 勤務時間',bodyHtml:'<p>確認しました。</p><div>Outlook quoted history</div>'}];
 if(location.search.includes('saved')) messages.push({...m('sent','Wen Lin','wen@example.org',null,intro+'\\n\\n'+original,'04'),
   subject:'Fw: TA 勤務時間',kind:'sent',accountEmail:'wen@hollin.example.org'});
}
const clean=location.search.includes('clean');
if(clean) {
 const image={id:'diagram',filename:'Diagram.png',contentType:'image/png',downloadUrl:'/diagram'};
 messages=[m('root','Earlier sender','earlier@example.org',null,'Earlier body','01'),{...m('latest','Hale','hale@example.org','root','','11'),bodyHtml:'<div><p>&nbsp;</p><br></div>',attachments:[{id:'doc',filename:'Lecture.docx',contentType:'application/octet-stream',downloadUrl:'/doc'},image,image]}];
}
window.outerEscapes=0;window.outerTabs=0;document.addEventListener('keydown',event=>{if(event.key==='Escape')window.outerEscapes++;if(event.key==='Tab')window.outerTabs++;});
window.calls=[];window.fetch=async(url)=>{window.calls.push(String(url));return new Response(JSON.stringify({message:{conversation:{messages:[m('older','Original author','author@example.org',null,'Earlier source message','00')],allowRemoteImages:false}}}),{headers:{'Content-Type':'application/json'}})};
const conversation={messages,nextOffset:50,allowRemoteImages:false};
function Fixture(){const[selected,setSelected]=React.useState(location.search.includes('middle')?'ma':'latest');const[visible,setVisible]=React.useState(true);window.selectMessage=setSelected;window.hideReader=()=>setVisible(false);return <NextIntlClientProvider locale={locale} messages={locale==='en'?en:zh}>{clean?<header><h1>Research meeting</h1><dl><dt>From</dt><dd>Hale &lt;hale@example.org&gt;</dd><dt>To</dt><dd>owner@example.org</dd><dt>Date</dt><dd>Oct 13, 2026</dd></dl></header>:null}{visible?<EmailConversationReader items={[]} conversation={conversation} selectedMessageId={selected} hostMetadata={clean?{messageId:'latest',fields:['from','to','date','subject','cc','bcc']}:undefined}/>:<p>Reader closed</p>}</NextIntlClientProvider>}
createRoot(document.getElementById('root')).render(<Fixture/>);
`,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    platform: "browser",
    loader: { ".css": "empty", ".module.css": "empty" },
    define: { "process.env.NODE_ENV": '"production"',},
    plugins: [
      {
        name: "dynamic",
        setup(b) {
          b.onResolve({ filter: /^next\/dynamic$/ }, () => ({
            path: "dynamic",
            namespace: "fixture",
          }));
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: `import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=>React.createElement(React.Suspense,{fallback:'Loading graph…'},React.createElement(C,props));}`,
            loader: "jsx",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  script = result.outputFiles[0].text;
});

for (const width of [390, 1280]) {
  test(`folds formatted history below inline answers at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://conversation.test/**", route => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><main><div id="root"></div></main>`,
    }));
    await page.goto("https://conversation.test/en?quote-history");
    await page.addScriptTag({ content: script });
    const current = page.locator('[data-message-id="latest"] .email-conversation-body');
    const toggle = current.getByRole("button", { name: "Show quoted history" });
    await expect(current.getByText("Can you attend?")).toBeVisible();
    await expect(current.getByText("Yes, I can.")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(current.getByRole("link", { name: "research roles" })).toHaveCount(0);
    await expect(page.locator('[data-source="quoted"]')).toHaveCount(0);
    await toggle.focus();
    await toggle.press("Enter");
    const history = current.locator(".email-conversation-trimmed");
    await expect(history.getByRole("link", { name: "research roles" })).toHaveAttribute("href", "https://example.org/roles");
    await expect(history.getByRole("link", { name: "research roles" })).toBeVisible();
    await expect(history).toHaveCSS("border-left-width", "2px");
    await expect(current.getByRole("button", { name: "Hide quoted history" })).toBeFocused();
  });
}
for (const locale of ["en", "zh-CN"])
  for (const width of [390, 1280])
    test(`shared conversation ${locale} at ${width}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.route("https://conversation.test/**", (r) =>
        r.fulfill({
          contentType: "text/html",
          body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>`,
        }),
      );
      await page.goto(`https://conversation.test/${locale}`);
      await page.addScriptTag({ content: script });
      await expect(
        page
          .getByText("Final confirmation: meeting at 9 PM.", { exact: true })
          .filter({ visible: true }),
      ).toBeVisible();
      await expect(
        page.locator("button.email-conversation-message-heading").first(),
      ).toHaveAttribute("aria-expanded", "false");
      await expect(
        page
          .locator(".email-conversation-message:not(.is-anchor)")
          .first()
          .locator(".email-conversation-body"),
      ).toHaveCount(0);
      const labels = await page
        .locator(".email-conversation-message-heading strong")
        .allTextContents();
      expect(labels).toEqual(["Hale", "Ma", "Wu", "Hale", "You"]);
      await page
        .getByRole("tab", {
          name: locale === "en" ? "Graph" : "关系图",
          exact: true,
        })
        .click();
      await expect(page.locator(".email-conversation-node").first()).toBeVisible();
      await page.getByRole("button", { name: locale === "en" ? "Fit all" : "查看全部", exact: true }).click();
      expect(
        await page.locator(".email-conversation-node strong").allTextContents(),
      ).not.toContain("You");
      await expect(page.locator(".email-conversation-node")).toHaveCount(4);
      const story = page.locator(".email-graph-callout");
      await expect(story.first()).toContainText(locale === "en" ? "Original proposal" : "原提议是讨论研究分工");
      await expect(story.first()).toContainText(locale === "en" ? "Wednesday afternoon" : "周三下午和晚上都可以");
      await story.first().click();
      await expect(page.locator(".email-graph-related")).toHaveCount(2);
      await expect(page.locator('.email-graph-related [data-message-id="root"]')).toHaveCount(1);
      await expect(page.locator('.email-graph-related [data-message-id="wu"]')).toHaveCount(1);
      await expect(story.first()).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".email-graph-canvas")).toBeVisible();
      await expect(page.locator('.email-conversation-node[data-message-id="root"]')).toBeInViewport();
      await expect(page.locator('.email-conversation-node[data-message-id="wu"]')).toBeInViewport();
      await page.screenshot({ path: info.outputPath("linked-summary.png"), fullPage: true });
      const route = page.locator('.email-conversation-node[data-message-id="root"] .email-message-node-route');
      await expect(route.locator("strong")).toHaveText(["Hale", "Wu +2"]);
      await expect(route.locator('[aria-hidden="true"]')).toHaveText("→");
      await expect(page.locator('.email-conversation-node[data-message-id="root"]')).not.toContainText("Original proposal");
      const wu = page.locator('.email-conversation-node[data-message-id="wu"] .email-message-node-open');
      await wu.focus();
      await page.keyboard.press("Enter");
      await expect(
        page
          .locator(".email-conversation-selected")
          .getByText("Wednesday afternoon and evening both work.", {
            exact: true,
          })
          .filter({ visible: true }),
      ).toBeVisible();
      if (width === 390)
        await page
          .getByRole("button", {
            name: locale === "en" ? "Back to graph" : "返回关系图",
          })
          .click();
      await page.getByRole("button", { name: locale === "en" ? "Earliest available message" : "最早可查看的邮件", exact: true }).click();
      const root = page.locator('.email-conversation-node[data-message-id="root"]');
      await root.locator("summary").click();
      await root
        .locator(".email-message-recipient-list button")
        .filter({ hasText: "Wen" })
        .click();
      await expect(
        page
          .locator(".email-conversation-selected")
          .getByText("Original proposal: discuss research roles.", {
            exact: true,
          })
          .filter({ visible: true }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath("graph-selected-email.png"),
        fullPage: true,
      });
      if (width === 390)
        await page
          .getByRole("button", {
            name: locale === "en" ? "Back to graph" : "返回关系图",
          })
          .click();
      await page
        .getByRole("tab", {
          name: locale === "en" ? "Timeline" : "时间线",
          exact: true,
        })
        .click();
      await page
        .getByRole("button", {
          name: locale === "en" ? "Load earlier messages" : "加载更早的邮件",
          exact: true,
        })
        .click();
      await expect(
        page.locator('[data-message-id="older"] .email-conversation-message-heading strong'),
      ).toHaveText("Original author");
      await expect(page.locator(".is-anchor")).toHaveAttribute("data-message-id", "latest");
      expect(await page.evaluate(() => window.calls)).toEqual([
        "/api/email/messages/latest?thread_offset=50&images=hide",
      ]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: info.outputPath("timeline.png"),
        fullPage: true,
      });
    });

test("routine mail stays readable alongside a meaningful Graph callout", async ({ page }) => {
  await page.route("https://conversation.test/**", route =>
    route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>`,
    }),
  );
  await page.goto("https://conversation.test/en?selective=1");
  await page.addScriptTag({ content: script });
  await page.getByRole("tab", { name: "Graph", exact: true }).click();
  const graph = page.locator(".email-conversation-graph");
  await expect(graph.locator(".email-conversation-node")).toHaveCount(2);
  await expect(graph.locator('.react-flow__edge[aria-label="Reply"]')).toHaveCount(1);
  const callout = graph.locator(".email-graph-callout");
  await expect(callout).toHaveCount(1);
  await expect(callout).toContainText("Submission deadline moved to Friday.");
  await expect(callout).toContainText("1 source email");
  await graph.getByRole("button", { name: "Fit all", exact: true }).click();
  await graph.locator('[data-message-id="digest"] .email-message-node-open').click();
  await expect(page.getByText("This week’s reading roundup.", { exact: true })).toBeVisible();
});

for (const width of [390, 1280])
  test(`all replies and story sources are available at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.route("https://conversation.test/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>`,
      }),
    );
    await page.goto("https://conversation.test/en?long=1");
    await page.addScriptTag({ content: script });
    await page.getByRole("tab", { name: "Graph", exact: true }).click();
    const graph = page.locator(".email-conversation-graph");
    await expect(graph.locator(".email-conversation-node")).toHaveCount(9);
    await expect(graph.locator('.react-flow__edge[aria-label="Reply"]')).toHaveCount(8);
    await expect(graph.locator(".email-graph-callout")).toHaveCount(5);
    await expect(graph.locator(".email-graph-callout").first()).toContainText("Development 0");
    await expect(graph.locator(".email-graph-callout").first()).toContainText("Development 1");
    await graph.getByRole("button", { name: "Fit all", exact: true }).click();
    await graph.locator(".email-graph-callout").first().click();
    await expect(graph.locator(".email-graph-related")).toHaveCount(2);
    await expect(graph.locator('[data-message-id="step0"]')).toBeInViewport();
    await expect(graph.locator('[data-message-id="step1"]')).toBeInViewport();
    await graph.getByRole("button", { name: "Open full screen", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Email conversation graph" });
    await expect(dialog.locator(".email-graph-related")).toHaveCount(2);
    await expect(dialog.locator('.email-graph-callout[aria-pressed="true"]')).toHaveCount(1);
    await dialog.getByRole("button", { name: "Close full screen", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(graph.getByRole("button", { name: "Open full screen", exact: true })).toBeFocused();
    await expect(graph.locator(".email-graph-related")).toHaveCount(2);
    const source = graph.locator('[data-message-id="step1"] .email-message-node-open');
    await source.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".email-conversation-selected")).toContainText("Development 1");
    if (width === 390) {
      await page.getByRole("button", { name: "Back to graph", exact: true }).click();
    }
    await expect(graph.locator('.email-graph-callout[aria-pressed="true"]')).toHaveCount(0);
    await graph.getByRole("button", { name: "Fit all", exact: true }).click();
    await expect(graph.locator('.email-conversation-node[data-message-id="step0"]')).toBeInViewport();
    await expect(graph.locator('.email-conversation-node[data-message-id="latest"]')).toBeInViewport();
    await page.screenshot({
      path: info.outputPath("all-replies-graph.png"),
      fullPage: true,
    });
  });

test("narrow desktop Inbox pane gives the graph full width", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.route("https://conversation.test/**", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><main style="width:500px;padding:18px"><div id="root"></div></main>`,
    }),
  );
  await page.goto("https://conversation.test/en");
  await page.addScriptTag({ content: script });
  await page.getByRole("tab", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Fit all", exact: true }).click();
  await expect(page.locator(".email-conversation-selected")).toBeHidden();
  const bounds = await page.locator(".email-conversation-graph").boundingBox();
  expect(bounds!.width).toBeGreaterThan(450);
  await page.locator('.email-conversation-node[data-message-id="root"] .email-message-node-open').click();
  await expect(
    page.getByRole("button", { name: "Back to graph", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".email-conversation-graph-pane")).toBeHidden();
  await page
    .getByRole("button", { name: "Back to graph", exact: true })
    .click();
  await expect(page.locator(".email-conversation-graph-pane")).toBeVisible();
  await page.screenshot({
    path: info.outputPath("narrow-desktop-graph.png"),
    fullPage: true,
  });
});

for (const locale of ["en", "zh-CN"])
  for (const width of [390, 1280])
    test(`clicked middle email stays anchored ${locale} at ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.route("https://conversation.test/**", r => r.fulfill({
        contentType: "text/html",
        body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>`,
      }));
      await page.goto(`https://conversation.test/${locale}?middle=1`);
      await page.addScriptTag({ content: script });
      const anchor = page.locator(".email-conversation-timeline .is-anchor");
      const later = page.locator(".email-conversation-later");
      await expect(anchor).toHaveAttribute("data-message-id", "ma");
      const current = page.locator(".email-conversation-current");
      const earlier = page.locator(".email-conversation-earlier");
      await expect(current.locator("summary")).toHaveText(locale === "en" ? "Current message" : "当前邮件");
      await expect(current).toHaveAttribute("open", "");
      await expect(earlier.locator("summary")).toHaveText(locale === "en" ? "3 earlier messages" : "3 封更早的邮件");
      await expect(earlier).not.toHaveAttribute("open", "");
      await expect(earlier.locator("article").first()).toBeHidden();
      await expect(anchor.locator(".email-conversation-body")).toContainText("Evening also works for me.");
      await expect(later).not.toHaveAttribute("open", "");
      await expect(later.locator("summary")).toContainText("2");
      await expect(page.locator('[data-message-id="latest"]')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("anchored-default.png"), fullPage: true });
      await current.locator("summary").click();
      await expect(anchor).toBeHidden();
      await earlier.locator("summary").click();
      await expect(earlier.locator("article").first()).toBeVisible();
      await expect(anchor).toBeHidden();
      await current.locator("summary").click();
      await expect(anchor).toBeVisible();
      expect(await earlier.locator("article").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-message-id")))).toEqual(["wu", "root", "quote:ma:quoted-1"]);
      await earlier.locator('[data-message-id="wu"] button.email-conversation-message-heading').click();
      await expect(anchor).toHaveAttribute("data-message-id", "ma");
      await expect(earlier.locator(".is-selected")).toHaveCount(0);
      await expect(earlier.locator('[data-message-id="wu"] .email-conversation-body')).toBeVisible();
      await later.locator("summary").focus();
      await page.keyboard.press("Enter");
      await expect(later.locator("article")).toHaveCount(2);
      expect(await later.locator("article").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-message-id")))).toEqual(["later", "latest"]);
      const positions = await page.locator(".email-conversation-timeline").evaluate(el => ({
        later: el.querySelector(".email-conversation-later")!.getBoundingClientRect().top,
        anchor: el.querySelector(".is-anchor")!.getBoundingClientRect().top,
      }));
      expect(positions.later).toBeLessThan(positions.anchor);
      await expect(page.locator(".email-conversation-history")).toHaveCount(0);
      const quotedCard = earlier.locator('[data-source="quoted"]');
      await expect(quotedCard.locator("strong")).toHaveText("Wen Lin");
      await expect(quotedCard.locator("small")).toContainText("7/7/2026 11:36 PM");
      await expect(quotedCard.locator("small")).toContainText(locale === "en" ? "Timezone unavailable" : "时区不明");
      await expect(quotedCard.locator("small")).not.toContainText(locale === "en" ? "Date unavailable" : "日期不可用");
      await expect(page.locator('[data-message-id="undated"] small')).toContainText(locale === "en" ? "Date unavailable" : "日期不可用");
      await expect(anchor.locator("time")).toHaveAttribute("datetime", "2026-10-13T03:00:00Z");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath("anchored-timeline.png"), fullPage: true });
      await current.locator("summary").click();
      await expect(anchor).toBeHidden();
      await page.evaluate(() => (window as unknown as { selectMessage: (id: string) => void }).selectMessage("wu"));
      await expect(anchor).toHaveAttribute("data-message-id", "wu");
      await expect(current).toHaveAttribute("open", "");
      await expect(later).not.toHaveAttribute("open", "");
      await expect(earlier).not.toHaveAttribute("open", "");
      await expect(anchor.locator(".email-conversation-body")).toContainText("Wednesday afternoon");
    });

for (const locale of ["en", "zh-CN"])
  for (const width of [390, 800, 1280])
    test(`full-screen temporal graph ${locale} at ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.route("https://conversation.test/**", r => r.fulfill({ contentType: "text/html",
        body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>` }));
      await page.goto(`https://conversation.test/${locale}?middle=1`);
      await page.addScriptTag({ content: script });
      await page.getByRole("tab", { name: locale === "en" ? "Graph" : "关系图", exact: true }).click();
      const graph = page.locator(".email-conversation-graph");
      await expect(graph.locator('.email-conversation-node[data-message-id="ma"]')).toBeInViewport();
      await expect(graph.locator(".email-graph-time-heading")).toContainText(locale === "en" ? "Older ↓ Newer" : "更早 ↓ 更新");
      await expect(graph.locator(".email-graph-timezone")).not.toBeEmpty();
      await page.evaluate(() => { (window as unknown as { graphElement: Element | null }).graphElement = document.querySelector(".react-flow"); });
      const viewportBefore = await graph.locator(".react-flow__viewport").getAttribute("style");
      const open = graph.getByRole("button", { name: locale === "en" ? "Open full screen" : "全屏打开", exact: true });
      await open.click();
      const dialog = page.getByRole("dialog", { name: locale === "en" ? "Email conversation graph" : "邮件对话关系图" });
      await expect(dialog).toBeVisible();
      const bounds = await dialog.boundingBox();
      expect(bounds!.width).toBe(width); expect(bounds!.height).toBe(1000);
      expect(await page.evaluate(() => (window as unknown as { graphElement: Element }).graphElement === document.querySelector(".react-flow"))).toBe(true);
      await expect(graph.locator(".react-flow__viewport")).toHaveAttribute("style", viewportBefore!);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
      expect(await page.evaluate(() => (window as unknown as { outerTabs: number }).outerTabs)).toBe(0);
      await dialog.getByRole("button", { name: locale === "en" ? "Fit all" : "查看全部", exact: true }).click();
      const timed = graph.locator('.email-conversation-node[data-time]');
      await expect(timed).toHaveCount(5);
      for (const id of ["root", "wu", "ma", "latest", "later", "undated"])
        await expect(graph.locator(`.email-conversation-node[data-message-id="${id}"]`)).toBeInViewport();
      const positions = await timed.evaluateAll(nodes => nodes.map(n => ({ id: n.getAttribute("data-message-id"), y: n.getBoundingClientRect().y })));
      expect(positions.map(p => p.id)).toEqual(["root", "wu", "ma", "latest", "later"]);
      expect(positions.every((p, i) => !i || p.y > positions[i - 1].y)).toBe(true);
      await expect(graph.locator(".is-untimed")).toContainText(locale === "en" ? "Time unavailable" : "时间不明");
      await graph.locator('[data-message-id="root"] .email-message-node-open').click();
      const reader = dialog.locator(".email-conversation-selected");
      await expect(reader).toContainText("Original proposal: discuss research roles.");
      await expect(graph.locator('[data-message-id="ma"]')).toHaveClass(/is-opened/);
      await expect(graph.locator('[data-message-id="root"]')).toHaveClass(/is-selected/);
      if (width < 900) {
        await expect(graph).toBeHidden();
        await reader.getByRole("button", { name: locale === "en" ? "Back to graph" : "返回关系图", exact: true }).click();
      } else await expect(graph).toBeVisible();
      await dialog.getByRole("button", { name: locale === "en" ? "Load earlier messages" : "加载更早的邮件", exact: true }).click();
      await expect(graph.locator('.email-conversation-node[data-message-id="older"]')).toHaveCount(1);
      await dialog.screenshot({ path: info.outputPath("fullscreen-graph.png") });
      const savedViewport = await graph.locator(".react-flow__viewport").getAttribute("style");
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(open).toBeFocused();
      await expect(graph.locator(".react-flow__viewport")).toHaveAttribute("style", savedViewport!);
      expect(await page.evaluate(() => (window as unknown as { outerEscapes: number }).outerEscapes)).toBe(0);
      expect(page.url()).toBe(`https://conversation.test/${locale}?middle=1`);
      await page.getByRole("tab", { name: locale === "en" ? "Timeline" : "时间线", exact: true }).click();
      await expect(page.locator(".is-anchor")).toHaveAttribute("data-message-id", "ma");
    });

for (const width of [390, 1280])
  test(`full-screen preserves all replies and closes cleanly at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.route("https://conversation.test/**", r => r.fulfill({ contentType: "text/html",
      body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>` }));
    await page.goto("https://conversation.test/en?long=1"); await page.addScriptTag({ content: script });
    await page.getByRole("tab", { name: "Graph", exact: true }).click();
    const graph = page.locator(".email-conversation-graph");
    await expect(graph.locator(".email-conversation-node")).toHaveCount(9);
    await expect(graph.locator(".email-graph-callout-action")).toHaveCount(9);
    await graph.getByRole("button", { name: "Fit all", exact: true }).click();
    await graph.locator(".react-flow__controls-zoomin").click();
    await graph.getByRole("button", { name: "Open full screen", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Email conversation graph" });
    await expect(dialog).toBeVisible(); await expect(graph.locator(".email-conversation-node")).toHaveCount(9);
    const viewport = await graph.locator(".react-flow__viewport").getAttribute("style");
    await dialog.getByRole("button", { name: "Close full screen", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(graph.locator(".react-flow__viewport")).toHaveAttribute("style", viewport!);
    await expect(graph.locator(".email-conversation-node")).toHaveCount(9);
    await expect(graph.getByRole("button", { name: "Open full screen", exact: true })).toBeFocused();
    await graph.getByRole("button", { name: "Open full screen", exact: true }).click();
    await page.evaluate(() => (window as unknown as { selectMessage: (id: string) => void }).selectMessage("step4"));
    await expect(dialog).not.toBeVisible();
    await expect(graph.locator('.email-conversation-node[data-message-id="step4"]')).toHaveClass(/is-opened/);
    await graph.getByRole("button", { name: "Open full screen", exact: true }).click();
    await expect(dialog).toBeVisible();
    await page.evaluate(() => (window as unknown as { hideReader: () => void }).hideReader());
    await expect(page.locator(".email-graph-fullscreen")).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });

for (const width of [390, 1280])
  test(`dated guides, equal clocks and conflict labels at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://conversation.test/**", r => r.fulfill({ contentType: "text/html",
      body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>` }));
    await page.goto("https://conversation.test/en?middle=1&clocks=1");
    if (width === 1280) await page.evaluate(() => document.documentElement.dataset.theme = "dark");
    await page.addScriptTag({ content: script });
    await page.getByRole("tab", { name: "Graph", exact: true }).click();
    const graph = page.locator(".email-conversation-graph");
    await expect(graph.locator('[data-message-id="ma"]')).toBeInViewport();
    await graph.getByRole("button", { name: "Open full screen", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Email conversation graph" });
    await dialog.getByRole("button", { name: "Fit all", exact: true }).click();
    await expect(graph.locator(".email-graph-date-guide:not(.is-untimed)")).toHaveCount(6);
    await expect.poll(() => graph.evaluate(el => {
      const canvas = el.querySelector(".email-graph-canvas")!.getBoundingClientRect();
      return Array.from(el.querySelectorAll(".email-graph-date-guide:not(.is-untimed) > span"))
        .every(n => n.getBoundingClientRect().left >= canvas.left && n.getBoundingClientRect().right <= canvas.right);
    })).toBe(true);
    const axisBounds = await graph.evaluate(el => {
      const canvas = el.querySelector(".email-graph-canvas")!.getBoundingClientRect();
      const labels = Array.from(el.querySelectorAll(".email-graph-date-guide:not(.is-untimed) > span"));
      return { left: canvas.left, right: canvas.right, labels: labels.map(n => ({ left: n.getBoundingClientRect().left, right: n.getBoundingClientRect().right })) };
    });
    for (const label of axisBounds.labels) {
      expect(label.left).toBeGreaterThanOrEqual(axisBounds.left);
      expect(label.right).toBeLessThanOrEqual(axisBounds.right);
    }
    await expect(graph.locator('[data-message-id="conflict"] .email-graph-clock-conflict')).toHaveText("Timestamp precedes the message it replies to");
    await expect(graph.locator('.react-flow__edge[data-id="reply:conflict"]')).toHaveAttribute("aria-label", "Timestamp precedes the message it replies to");
    const geometry = await graph.locator('.email-conversation-node[data-time]').evaluateAll(nodes =>
      Object.fromEntries(nodes.map(n => [n.getAttribute("data-message-id"), { x: n.getBoundingClientRect().x, y: n.getBoundingClientRect().y }])));
    expect(geometry.conflict.y).toBeLessThan(geometry.root.y);
    expect(geometry.root.y).toBeLessThan(geometry.ma.y);
    expect(geometry.ma.y).toBeLessThan(geometry.later.y);
    expect(geometry.wu.y).toBe(geometry.tie.y);
    expect(geometry.wu.x).not.toBe(geometry.tie.x);
    for (const label of await graph.locator('.email-conversation-node[data-time] .email-message-node-open > small:first-of-type').allTextContents()) expect(label).toContain("2026");
    await dialog.screenshot({ path: info.outputPath(width === 1280 ? "temporal-dark.png" : "temporal-mobile.png") });
    await page.keyboard.press("Escape"); await expect(dialog).not.toBeVisible();
  });

for (const locale of ["en", "zh-CN"])
 for (const width of [390, 1280])
  test(`nonredundant email ${locale} at ${width}`, async ({ page }, info) => {
   await page.setViewportSize({ width, height: 1000 });
   await page.route("https://conversation.test/**", r => r.request().url().includes("/attachments/diagram") ? r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="140"><rect width="300" height="140" fill="#e5f3ed"/><path d="M50 100L110 60L160 85L245 35" stroke="#18624e" fill="none" stroke-width="4"/><text x="90" y="125" fill="#18624e">Lecture diagram</text></svg>' }) : r.fulfill({ contentType: "text/html", body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>` }));
   await page.goto(`https://conversation.test/${locale}?clean=1`);
   await page.addScriptTag({ content: script });
   const reader = page.locator(".email-conversation-reader");
   const anchor = reader.locator('[data-message-id="latest"]');
   await expect(anchor.locator(".email-conversation-message-heading")).toHaveCount(0);
   await expect(anchor.locator(".email-conversation-addresses")).toHaveCount(0);
   await expect(anchor.locator(".om-email-thread-html")).toHaveCount(0);
   await expect(reader.getByText("Lecture.docx", { exact: true })).toHaveCount(1);
   await expect(reader.getByText("Diagram.png", { exact: true })).toHaveCount(1);
   await expect(reader.getByText(/Original email|邮件原文|Addresses and recipients/)).toHaveCount(0);
   // Exercise disclosure through keyboard traversal, preserving the reply source.
   await page.keyboard.press("Tab");
   await expect(reader.getByRole("tab", { name: locale === "en" ? "Timeline" : "时间线", exact: true })).toBeFocused();
   const earlier = reader.locator(".email-conversation-earlier");
   const earlierSummary = earlier.locator("summary");
   for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    if (await earlierSummary.evaluate(el => el === document.activeElement)) break;
   }
   await expect(earlierSummary).toBeFocused();
   await page.keyboard.press("Enter");
   await expect(earlier).toHaveAttribute("open", "");
   await page.keyboard.press("Tab");
   await expect(earlier.locator('button.email-conversation-message-heading')).toBeFocused();
   await page.keyboard.press("Enter");
   await expect(reader.getByText("Earlier body", { exact: true })).toBeVisible();
   await expect(anchor).toHaveAttribute("data-message-id", "latest");
   await page.screenshot({ path: info.outputPath("nonredundant-email.png"), fullPage: true });
   expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
   await reader.getByRole("tab", { name: locale === "en" ? "Graph" : "关系图", exact: true }).click();
   if(width === 390) await reader.locator('.email-message-node-open').filter({ hasText: 'Hale' }).click();
   await expect(reader.locator('[data-message-id="latest"] .email-conversation-message-heading')).toHaveCount(0);
   if(width === 390) await reader.getByRole('button', { name: locale === 'en' ? 'Back to graph' : '返回关系图' }).click();
   await reader.getByRole("button", {
     name: locale === "en" ? "Earliest available message" : "最早可查看的邮件",
     exact: true,
   }).click();
   await reader.locator('.email-conversation-node[data-message-id="root"] .email-message-node-open').click();
   await expect(reader.locator('article[data-message-id="root"] strong')).toHaveText('Earlier sender');
   await expect(reader.locator('article[data-message-id="root"] .email-conversation-addresses')).toBeVisible();
  });

for (const saved of [false, true])
  test(`Japanese Outlook forward with ${saved ? "a saved sent copy" : "quoted history only"}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.route("https://conversation.test/**", route => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><main style="padding:18px"><div id="root"></div></main>`,
    }));
    await page.goto(`https://conversation.test/en?forward=1${saved ? "&saved=1" : ""}`);
    await page.addScriptTag({ content: script });
    await page.getByRole("tab", { name: "Graph", exact: true }).click();
    await expect(page.locator(".email-conversation-node")).toHaveCount(3);
    const forward = page.locator(".email-message-node-open").filter({ hasText: "Wen Lin" });
    await expect(forward).toContainText(saved ? "wen@hollin.example.org" : "Quoted forward");
    await expect(page.locator('.react-flow__edge[aria-label="Quoted in"]')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge[aria-label="Reply"]')).toHaveCount(saved ? 1 : 0);
    await page.getByRole("button", { name: "Fit all", exact: true }).click();
    await forward.click();
    await expect(page.locator(".email-conversation-selected .email-conversation-body").first())
      .toContainText("事務所より以下のメールが届きました。");
    if (!saved) await expect(page.locator(".email-conversation-selected .email-conversation-addresses"))
      .toContainText("Nao Ishida");
  });
