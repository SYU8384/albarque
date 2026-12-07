import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const taskId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";

test("Today reopens a historical run with the same reply and editable draft", async ({ page }) => {
  const result = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { TodayActivityFeed } from "./src/components/today/TodayActivityFeed";
        import { RecurringPublicationLinks } from "./src/components/manager-workspace/RecurringPublicationLinks";
        import { LinkedRecurringRun } from "./src/components/manager-workspace/LinkedRecurringRun";
        import { recurringFindingHref } from "./src/lib/recurring-run-link";
        const target = ${JSON.stringify({ taskId, runId })};
        const params = new URLSearchParams(location.search);
        const root = createRoot(document.getElementById("root"));
        const actions = <RecurringPublicationLinks publication={target}/>;
        const row = { key:"report", kind:"task", title:"Faculty openings", at:new Date().toISOString(), unread:false, actions,
          onOpen:()=>location.assign(recurringFindingHref({recurringPublication:target})) };
        root.render(location.pathname === "/today" ?
          <TodayActivityFeed rows={[row]} name="Mina" filter="all" loading={false} errors={[]} expanded onFilter={()=>{}} onExpand={()=>{}}/> :
          <LinkedRecurringRun managerName="Mina" target={{taskId:params.get("task"),runId:params.get("run")}} focus={params.get("focus")} />);
      `,
      loader: "tsx", resolveDir: process.cwd(),
    },
    platform: "browser", bundle: true, write: false, outdir: "out", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "isolated-owner", setup(builder) {
      builder.onResolve({ filter: /^next-intl$|^next\/link$|product-transport\/context$/ }, args => ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
        resolveDir: process.cwd(), loader: "tsx",
        contents: args.path === "next-intl" ? 'export const useLocale=()=>"en";' :
          args.path === "next/link" ? 'export default function Link(props){return <a {...props}/>;}' : `
            import { apiGet, apiSend } from "./src/lib/api/client";
            const transport = {
              recurringTasks:{conversation:input=>apiSend("/conversation","POST",input)},
              chat:{runs:()=>apiGet("/chat"),submit:input=>apiSend("/chat","POST",input)},
              mailDrafts:{getStandaloneDraft:id=>apiGet("/draft/"+id),upsertComposeDraft:(id,input)=>apiSend("/draft/"+id,"PATCH",input)}
            };
            export const useProductTransport=()=>transport;
          `,
      }));
    }}],
  });
  const bundle = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  let draft = { id: "inquiry", subject: "Eligibility", suggestedReply: "Initial draft", state: "draft",
    toEmails: ["office@example.org"], updatedAt: "2026-11-01T04:00:00Z" };
  const messages = [{ id: "suggestion", role: "assistant", body: "Review the draft.", emailDraftId: draft.id }];
  await page.route("http://findings.localhost/**", async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/fixture.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    if (pathname === "/today" || pathname === "/manager") return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><div id="root"></div><script src="/fixture.js"></script>' });
    if (pathname === "/conversation") {
      expect(route.request().postDataJSON()).toMatchObject({ taskId, runId });
      return route.fulfill({ json: { taskTitle: "Faculty openings", timeZone: "Asia/Tokyo", conversationId: "original-thread", seedId: "original-seed",
        messages, run: { id: runId, created_at: "2026-11-01T04:00:00Z", outcome: "matched", matches: [] } } });
    }
    if (pathname === "/chat" && route.request().method() === "POST") {
      const input = route.request().postDataJSON();
      expect(input).toMatchObject({ conversationId: "original-thread", replyToMessageId: "original-seed" });
      messages.push({ id: "reply", role: "assistant", body: "Contact the department.", emailDraftId: "" });
      return route.fulfill({ json: { id:"turn", status:"succeeded", conversationId:"original-thread", clientTurnId:input.clientTurnId,
        updatedAt:new Date().toISOString(), retryable:false } });
    }
    if (pathname === "/chat") return route.fulfill({ json: [] });
    if (pathname === "/draft/inquiry") {
      if (route.request().method() === "GET") return route.fulfill({json: draft});
      const input = route.request().postDataJSON();
      expect(input.expectedUpdatedAt).toBe(draft.updatedAt);
      draft = { ...draft, ...input, updatedAt: "2026-11-30T04:00:00Z" };
      return route.fulfill({ json: { draft } });
    }
    return route.abort();
  });

  await page.goto("http://findings.localhost/today");
  await page.getByRole("link", { name: "Discuss this run" }).click();
  const composer = page.getByRole("textbox", { name: /Reply to Mina/ });
  await expect(composer).toBeFocused();
  await composer.fill("Who should I contact?");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Contact the department.")).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "Open run drafts" }).click();
  const subject = page.getByRole("textbox", { name: "Subject" });
  await subject.fill("Request for clarification");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved")).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "Open run drafts" }).click();
  await expect(subject).toHaveValue("Request for clarification");
  await expect(page.getByText("Contact the department.")).toBeVisible();
});
