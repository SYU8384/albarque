import { expect, test } from "@playwright/test";
import { guideFixture } from "../utils/product-guide-fixture";
import { readFile } from "node:fs/promises";
// The first guide run in a cold CI browser can exceed its step timings; retry only this spec.
test.describe.configure({ retries: 2 });

test("Japanese phone guide keeps the coach separate from drawer navigation", async ({ page }) => {
  const fixture = await guideFixture("ja");
  const copy = JSON.parse(await readFile("messages/ja.json", "utf8"));
  await page.route("https://guide.test/**", route => route.fulfill({
    contentType: "text/html",
    body: new URL(route.request().url()).pathname.includes("product-guide") ? fixture.frame : fixture.parent,
  }));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("https://guide.test/settings/manager");
  const frame = page.frameLocator("iframe");
  const coach = frame.locator(".product-guide-coach");
  await expect(coach.locator("h2")).toHaveText(copy.interactiveGuide.steps[0].title);
  const drawer = frame.getByRole("dialog", { name: copy.common.navigationMenu });
  const settings = drawer.getByRole("button", { name: copy.nav.settings, exact: true });
  await settings.scrollIntoViewIfNeeded();
  await settings.click();
  await expect(coach.locator("h2")).toHaveText(copy.interactiveGuide.steps[0].title);
  await drawer.locator('[data-guide-nav="today"]').click();
  await expect(coach.locator("h2")).toHaveText(copy.interactiveGuide.steps[1].title);
});
for (const locale of ["en","ja","zh-CN"]) for (const width of [390,1280]) {
  test(`interactive real-page guide ${locale} ${width}`, async ({page}, info) => {
    const fixture=await guideFixture(locale), copy=JSON.parse(await readFile(`messages/${locale}.json`,"utf8"));
    const errors:string[]=[], apiRequests:string[]=[];
    page.on("pageerror",error=>errors.push(error.message));
    page.on("request",request=>{if(new URL(request.url()).pathname.startsWith('/api/'))apiRequests.push(request.url())});
    await page.route('https://guide.test/**',route=>route.fulfill({contentType:'text/html',body:new URL(route.request().url()).pathname.includes('product-guide')?fixture.frame:fixture.parent}));
    await page.setViewportSize({width,height:1000});
    if(width<650)await page.emulateMedia({reducedMotion:"reduce",colorScheme:"dark"});
    await page.goto('https://guide.test/settings/manager');
    const frame=page.frameLocator('iframe'), coach=frame.locator('.product-guide-coach');
    for(let step=0;step<16;step++){
      await expect(coach.locator('h2')).toHaveText(copy.interactiveGuide.steps[step].title);
      // Step 1 explains that new accounts open on Today and the Sort my last 7 days choice at connect.
      if (step === 0) await expect(coach).toContainText(copy.interactiveGuide.steps[0].text);
      await expect(frame.locator('.product-guide-target')).toHaveCount(1);

      if (step === 4) {
        await expect(coach).toContainText(copy.interactiveGuide.steps[4].text);
        const comparison = coach.locator("details.product-guide-email-comparison");
        const example = copy.interactiveGuide.emailComparison;
        await comparison.getByText(example.title, { exact: true }).click();
        await expect(comparison.locator("blockquote")).toHaveText(example.email);
        await expect(comparison.locator("dt")).toHaveText([example.manual, example.ai]);
        await expect(comparison.locator("dd")).toHaveText([example.manualText, example.aiText]);
        await expect(comparison.getByText(example.optional, { exact: true })).toBeVisible();
        await comparison.locator("summary").click();
      }

      if (step === 1) await expect(coach).toContainText(copy.interactiveGuide.steps[1].text);
      if (step === 1 || step === 4) {
        const section = frame.locator(step === 1 ? '[data-guide-card="updates"]' : '[data-guide-card="work"]');
        const descriptions = locale === "en"
          ? ["Requests and decisions that need your attention.", "Saved to-dos and project steps."]
          : locale === "ja"
            ? ["対応や判断が必要な依頼を確認できます。", "保存済みの ToDo とプロジェクトの次のステップ。"]
            : ["需要你处理的请求和决定。", "已保存的待办和项目下一步。"];
        await expect(section.locator(".om-today-section-description")).toHaveText(descriptions[step === 1 ? 0 : 1]);
        if (step === 1) {
          const sort = section.getByRole("combobox");
          await expect(sort).toHaveValue("importance");
          await sort.selectOption("newest");
          await expect(sort).toHaveValue("newest");
          await sort.selectOption("importance");
        }
      }

      if(step===3){
        const label=locale==="en"?"Try calendar conflict review":locale==="ja"?"予定の確認を試す":"试用日历冲突审核";
        const exercise=coach.locator("details").filter({hasText:label});
        await exercise.locator("summary").click();
        await expect(exercise).toContainText(copy.interactiveGuide.dismissedConflictExample);
        const schedule=exercise.locator("section[aria-busy]");
        await expect(schedule.locator("blockquote")).toHaveCount(1);
        await schedule.getByRole("checkbox").check();
        const review = schedule.getByRole("button",{name:locale==="en"?/Review removals/:locale==="ja"?/削除内容を確認/:/审核移除项/});
        await expect(review).toHaveCSS("background-color","rgb(164, 43, 55)");
        await review.click();
        const confirm = schedule.getByRole("dialog");
        await confirm.getByRole("button",{name:locale==="en"?"Remove occurrence":locale==="ja"?"選択した 1 回を削除":"移除 1 次日程",exact:true}).click();
        // The row result and the footer summary both announce the removal.
        await expect(schedule.locator('[role="status"]').first()).toContainText(locale==="en"?"removed":locale==="ja"?"削除":"已移除");
        const colors=exercise.locator('section[aria-label]').last();
        await expect(colors.getByRole("checkbox")).toHaveCount(2);
        await colors.getByRole("checkbox").first().check();
        await colors.getByRole("button",{name:locale==="en"?"Apply to selected events":locale==="ja"?"選択した予定に適用":"应用到所选日程"}).click();
        await expect(colors.locator('p[role="status"]')).toContainText(locale==="en"?"applied":locale==="ja"?"適用":"已应用");
        await exercise.locator("summary").click();
      }
      if(step===3){
        const roomChange = locale === "en" ? "Workshop room change" : locale === "ja" ? "ワークショップの会場変更" : "工作坊教室变更";
        const feed = frame.locator("[data-guide-card=updates]");
        await expect(feed.getByText(roomChange)).toHaveCount(0);
        await expect(feed.locator("#today-filter-conflict")).toContainText("0");
        await frame.locator(".om-today-activity-history a").click();
        const historyRow = frame.locator(".om-updates-history-list section").filter({hasText:roomChange});
        await expect(historyRow).toContainText(locale==="en"?"Proposal dismissed":locale==="ja"?"提案を非表示にしました":"已忽略建议");
        await frame.locator(".om-updates-history-header a").click();
        await expect(feed.getByText(roomChange)).toHaveCount(0);
        const titles = locale === "en" ? ["All", "Reply", "Proposals", "Conflicts", "Tasks"]
          : locale === "ja" ? ["すべて", "返信", "提案", "不一致", "作業"] : ["全部", "回复", "提案", "冲突", "任务"];
        const earlier = locale === "en" ? "Earlier updates" : locale === "ja" ? "以前のアップデート" : "此前的动态";
        const sources = locale === "en" ? "2 source emails" : locale === "ja" ? "元のメール 2 件" : "2 封来源邮件";
        const activity = frame.locator(".om-today-activity");
        const filter = (label: string) => activity.getByRole("tab", {name:new RegExp("^" + label + " ")});
        const rows = activity.locator(".om-today-activity-open");
        const send=locale==="en"?"Send message":locale==="ja"?"メッセージを送信":"发送消息";
        const back=locale==="en"?"Back to Sora":locale==="ja"?"Sora との会話に戻る":"返回与 Sora 的对话";
        const revise=locale==="en"?"Review revised proposal":locale==="ja"?"修正された提案を確認":"审阅修改后的建议";
        await expect(activity.getByRole("tab")).toHaveCount(titles.length);
        for (const title of titles) await expect(filter(title)).toBeVisible();
        await filter(titles[2]).click();
        await expect(rows).toHaveCount(1);
        const rehearsalLabel = await rows.first().innerText();
        for (const title of [titles[1], titles[3], titles[4]]) {
          await filter(title).click();
          await expect(rows.filter({hasText:rehearsalLabel})).toHaveCount(0);
        }
        await filter(titles[2]).click();
        await rows.first().click();
        const dialog=frame.getByRole("dialog").first();
        const filename=locale==="en"?"rehearsal-notes.txt":locale==="ja"?"リハーサルメモ.txt":"彩排说明.txt";
        await expect(dialog.getByRole("link",{name:filename,exact:true})).toHaveAttribute("href",/attachments\/guide-rehearsal-notes$/);
        const note = dialog.locator(".om-update-latest-note");
        await expect(note.locator(".updates-linked-text strong")).toBeVisible();
        const history = dialog.locator(".om-update-earlier");
        await expect(history).not.toHaveAttribute("open", "");
        await history.getByText(earlier,{exact:true}).click();
        await expect(history.locator("article")).toBeVisible();
        await note.getByText(sources,{exact:true}).click();
        const emails = note.locator(".om-update-note-sources");
        await expect(emails.getByRole("heading")).toHaveCount(1);
        await expect(emails.locator("time")).toHaveCount(2);
        await emails.getByRole("button",{name:/16:00|16時/}).click();
        await expect(dialog.locator(".om-update-source-reader").getByText(/16:00|16時/).first()).toBeVisible();
        await dialog.getByRole("button",{name:back,exact:true}).click();
        const compose = locale === "en" ? "Compose email" : locale === "ja" ? "メールを作成" : "撰写邮件";
        const suggested = locale === "en" ? "Suggested email" : locale === "ja" ? "メールの下書き" : "建议邮件";
        const backToItem = locale === "en" ? "Back to item" : locale === "ja" ? "項目に戻る" : "返回事项";
        await dialog.getByRole("button", { name: compose, exact: true }).click();
        const editor = frame.getByRole("dialog", { name: suggested, exact: true });
        const toField = editor.locator('.om-recipient-field:has(input[aria-label="To"])');
        const ccField = editor.locator('.om-recipient-field:has(input[aria-label="Cc"])');
        await expect(toField.getByText("alex@example.invalid", { exact: true })).toBeVisible();
        await expect(toField.getByText("lee@example.invalid", { exact: true })).toBeVisible();
        await expect(ccField.getByText("workshop@example.invalid", { exact: true })).toBeVisible();
        await expect(editor.getByRole("textbox", { name: "Subject" })).not.toHaveValue("");
        await expect(editor.locator(".om-reply-subject")).toHaveCSS("display", "grid");
        await expect(editor.getByRole("checkbox", { name: locale === "en" ? "High priority" : locale === "ja" ? "重要度: 高" : "高重要性" }).locator("..")).toHaveCSS("display", "flex");
        await expect(editor.locator("textarea")).toHaveValue("");
        const draftWithAI = locale === "en" ? "Draft with AI" : locale === "ja" ? "AIで下書き" : "使用 AI 起草";
        await editor.getByRole("button", { name: draftWithAI, exact: true }).click();
        await expect(editor.locator("textarea")).toHaveValue(locale === "en" ? /proposed time/ : locale === "ja" ? /希望の時刻/ : /你建议的时间/);
        const attach = locale === "en" ? "Attach files" : locale === "ja" ? "ファイルを添付" : "添加附件";
        await expect(editor.getByRole("button", { name: attach, exact: true })).toBeVisible();
        await editor.locator("textarea").evaluate(element => {
          const data = new DataTransfer();
          data.items.add(new File(["example"], "guide-example.txt", { type: "text/plain" }));
          element.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
        });
        await expect(editor.locator(".attachment-list").getByText("guide-example.txt")).toBeVisible();
        await editor.getByRole("button", { name: /guide-example\.txt/ }).click();
        await expect(editor.locator(".attachment-list").getByText("guide-example.txt")).toBeHidden();
        await editor.getByRole("button", { name: backToItem, exact: true }).click();
        await expect(editor).toBeHidden();
        await expect(dialog.getByRole("button", { name: compose, exact: true })).toBeFocused();
        const input=dialog.getByRole("textbox").last();
        await input.fill(locale==="en"?"Please make this 30 minutes.":locale==="ja"?"30分にしてください。":"请改为30分钟。");
        await dialog.getByRole("button",{name:send,exact:true}).click();
        await expect(dialog.getByRole("button",{name:revise,exact:true})).toBeVisible();
        const approve=locale==="en"?"Approve selected":locale==="ja"?"選択したものを承認する":"批准所选";
        await dialog.getByRole("button",{name:approve,exact:true}).click();
        const saved=locale==="en"?"Added to calendar":locale==="ja"?"カレンダーに追加済み":"已添加到日历";
        await expect(dialog.getByText(saved,{exact:true})).toBeVisible();
        await dialog.press("Escape");
        await filter(titles[0]).click();
        await expect(rows.filter({hasText:rehearsalLabel})).toHaveCount(0);
        await page.screenshot({path:info.outputPath("guide-review-completed.png")});
      }
      if (step === 9) {
        await expect(coach).toContainText(copy.interactiveGuide.steps[9].text);
        const timeline = frame.locator('[data-guide-panel="timeline"]');
        const label = locale === "en" ? "From a linked conversation" : locale === "ja" ? "関連付け済みのスレッドから" : "来自已关联的会话";
        const reply = timeline.locator("[data-project-email]").filter({ hasText: label });
        await expect(reply.locator("time")).toHaveText(/\d{1,2}:\d{2}/);
        await reply.getByRole("button", { name: copy.projects.openEmail, exact: true }).click();
        await expect(frame.getByRole("dialog")).toContainText(locale === "en" ? "I will bring the sign-in sheet." : locale === "ja" ? "受付名簿は私が持参します。" : "我会带签到表。");
        await frame.getByRole("dialog").press("Escape");
      }
      if (step === 12) {
        await expect(frame.locator('[data-guide-tab="notes"]')).toHaveAttribute("aria-selected", "true");
        await expect(coach).toContainText(copy.interactiveGuide.steps[12].text);
        const notes = frame.locator(".om-notes-workspace");
        const title = notes.locator(".om-note-title");
        await expect(title).toBeVisible();
        const noteTitle = (await title.innerText()).trim();
        if (width === 390) {
          const browse = notes.getByRole("button", { name: copy.notesWorkspace.browseNotes, exact: true });
          await browse.press("Enter");
          await expect(title).toBeHidden();
        }
        const search = notes.getByRole("searchbox", { name: copy.notesWorkspace.searchNotes });
        await expect(search).toBeVisible();
        await search.fill(noteTitle);
        const result = notes.locator(".om-notes-list").getByRole("button").filter({ hasText: noteTitle });
        await expect(result).toHaveCount(1);
        await result.press("Shift+F10");
        const menu = frame.getByRole("menu", { name: noteTitle });
        await expect(menu.getByRole("menuitem", { name: copy.notesWorkspace.exportMarkdown })).toBeVisible();
        await menu.getByRole("menuitem", { name: copy.notesWorkspace.versionHistory }).press("Enter");
        const history = frame.getByRole("dialog", { name: copy.notesWorkspace.versionHistory });
        await history.getByRole("combobox").selectOption("1");
        await expect(history.locator("pre")).toHaveText(locale === "en" ? "Confirm the venue." : locale === "ja" ? "会場を確認する。" : "确认场地。");
        await history.getByRole("button", { name: copy.notesWorkspace.historyClose }).click();
        await result.click();
        await expect(title).toBeVisible();
        if (width === 390) await expect(search).toBeHidden();
      }
      if(step===13){await expect(frame.locator('.product-guide-target')).toHaveAttribute('data-guide-tab','memory');await frame.locator('[data-guide-tab="memory"]').click();await expect(frame.locator('[data-guide-tab="memory"]')).toHaveAttribute('aria-selected','true');}
      if (step === 14) {
        const labels = locale === "ja" ? ["定期タスクを作成", "公開ウェブ", "ナレッジ", "キャンセル"]
          : locale === "zh-CN" ? ["新建定期任务", "公开网页", "知识库", "取消"]
          : ["New recurring task", "Public web", "Knowledge", "Cancel"];
        await frame.getByRole("button", { name: labels[0], exact: true }).click();
        await expect(frame.getByRole("checkbox", { name: labels[1], exact: true })).toBeChecked();
        await frame.getByRole("checkbox", { name: labels[2], exact: true }).check();
        await expect(frame.getByRole("checkbox", { name: labels[1], exact: true })).toBeChecked();
        await expect(frame.getByRole("checkbox", { name: labels[2], exact: true })).toBeChecked();
        await frame.getByRole("button", { name: labels[3], exact: true }).click();
        const finding = frame.locator(".recurring-task-matches li").first();
        await expect(finding.locator("q")).toHaveText(locale === "en" ? "Comparative urbanism" : locale === "ja" ? "比較都市論" : "比较城市研究");
        const bubble = frame.locator(".recurring-run-bubble").first();
        const composer = bubble.locator(".recurring-run-composer");
        await composer.locator("textarea").fill("Confirm eligibility?");
        await composer.locator("button[type=submit]").click();
        await expect(bubble.getByText("Confirm eligibility?", { exact: true })).toBeVisible();
        await expect(bubble.getByText(locale === "en" ? /The fellowship fits/ : locale === "ja" ? /研究分野は募集内容/ : /你的研究方向与该职位相符/)).toBeVisible();
        await bubble.locator(".recurring-run-proposals button").first().click();
        const editor = bubble.locator(".recurring-run-draft").first();
        await editor.locator("input[name=subject]").fill("Eligibility inquiry");
        await editor.locator("textarea[name=body]").fill("Please confirm the eligibility requirements.");
        await editor.locator("button[type=submit]").click();
        await expect(editor.getByRole("status")).toHaveText(locale === "en" ? "Draft saved" : locale === "ja" ? "下書きを保存しました" : "草稿已保存");
        await finding.getByRole("link", { name: "Academic CV.docx" }).press("Enter");
        await expect(frame.locator('[data-guide-tab="files"]')).toHaveAttribute("aria-selected", "true");
      }
      if (step === 15) await expect(frame.locator(".om-docx-preview")).toContainText("Academic CV");
      const box=await coach.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);expect(box!.y+box!.height).toBeLessThanOrEqual(1001);
      if(step===10||step===12)await page.screenshot({path:info.outputPath(`step-${step}.png`)});
      if(step===15){await coach.locator('.product-guide-next').click();break;}
      if(step===0){await frame.getByRole('button',{name:copy.nav.settings,exact:true}).click();await expect(coach.locator('h2')).toHaveText(copy.interactiveGuide.steps[0].title);await expect(frame.locator('iframe')).toHaveCount(0);if(width<650)expect(await frame.locator('.product-guide-spotlight').evaluate(element=>getComputedStyle(element).transitionProperty)).toBe('none');const control=frame.locator('[data-guide-nav="today"]:visible').first();await control.focus();await control.press('Enter');continue;}
      await coach.locator('.product-guide-next').click();
      if([4,5,9,10].includes(step)){await expect(coach.locator('.product-guide-next')).toHaveText(copy.interactiveGuide.open);await coach.locator('.product-guide-next').click();await expect(coach.locator('.product-guide-next')).toHaveText(copy.interactiveGuide.next);}
    }
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.getByRole('button',{name:copy.bootstrap.introduction.replay,exact:true}).click();
    await expect(coach.locator('h2')).toHaveText(copy.interactiveGuide.steps[0].title);
    await page.getByRole('button',{name:copy.interactiveGuide.skip,exact:true}).click();
    await expect(page.locator('iframe')).toHaveCount(0);
    const saved=await page.evaluate(()=> (window as unknown as {guideSaves:Array<{bootstrapAnswers:{introductionStatus:string}}>}).guideSaves);
    expect(saved.map(item=>item.bootstrapAnswers?.introductionStatus).filter(Boolean)).toEqual(['completed','skipped']);
    expect(apiRequests).toEqual([]);expect(errors).toEqual([]);
  });
}
