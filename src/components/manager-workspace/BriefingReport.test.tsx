import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BriefingReport, SafeMessageMarkdown } from "./BriefingReport";
import { useLocale } from "next-intl";
import type { EmailSummaryReport } from "@/lib/types";
vi.mock("next-intl", () => ({ useLocale: vi.fn(() => "en") }));
afterEach(() => { cleanup(); vi.mocked(useLocale).mockReturnValue("en"); });
const report: EmailSummaryReport = {title:"Email action briefing",windowLabel:"Since last briefing",generatedAt:"2026-10-13T04:00:00Z",overview:"Four emails grouped by action priority.",groups:[{id:"needs_reply",label:"Priorities",priority:"high",totalItems:4,summary:"Research correspondence",items:[{id:"one",messageId:"email /1",subject:"エリート研究について",fromEmail:"hale@example.com",topic:"Research",status:"needs_reply",receivedAt:"2026-10-12T01:00:00Z",summary:"何先生の研究会への参加。".repeat(60)+"路線データ記入手引き.docx",suggestedAction:"Confirm 13:00 versus 21:00 by Tuesday."}]}]};
describe("saved briefing presentation",()=>{
 it("shows source metadata, capped counts and the complete next step while long text expands",()=>{
 const fetchSpy=vi.spyOn(globalThis,"fetch");render(<BriefingReport report={report}/>);
 expect(screen.getByRole("heading",{name:"エリート研究について"})).toBeVisible();
 expect(screen.getByText("Showing 1 / 4")).toBeVisible();
 expect(screen.getByText("Confirm 13:00 versus 21:00 by Tuesday.")).toBeVisible();
 expect(screen.getByRole("link",{name:"Open email"})).toHaveAttribute("href","/inbox?message=email%20%2F1");
 const toggle=screen.getByRole("button", {name:"Show details"});
 expect(toggle).toHaveAttribute("aria-expanded","false");
 const content=document.getElementById(toggle.getAttribute("aria-controls")!)!;
 expect(content).not.toHaveTextContent("路線データ記入手引き.docx");
 toggle.focus(); fireEvent.click(toggle);
 expect(toggle).toHaveAttribute("aria-expanded","true");
 expect(toggle).toHaveAccessibleName("Hide details"); expect(toggle).toHaveFocus();
 expect(content).toHaveTextContent("路線データ記入手引き.docx");
 fireEvent.click(toggle); expect(toggle).toHaveAccessibleName("Show details");
 expect(toggle).toHaveFocus();
 expect(fetchSpy).not.toHaveBeenCalled();fetchSpy.mockRestore();
 });
 it("supports Chinese/English text, empty groups and missing source ids",()=>{
 render(<BriefingReport report={{...report,groups:[{...report.groups[0],items:[{...report.groups[0].items[0],messageId:undefined,subject:"研究安排 / Research",summary:"请确认时间。"}]},{id:"fyi",label:"FYI",priority:"low",summary:"",items:[]}]}}/>);
 expect(screen.getByText("请确认时间。")).toBeVisible(); expect(screen.getByText("No emails in this group")).toBeVisible(); expect(screen.queryByRole("link",{name:"Open email"})).toBeNull();
 });
 it("hides retired analysis actions in saved reports and keeps source links and draft actions", () => {
   const savedReport: EmailSummaryReport = JSON.parse(JSON.stringify({
     ...report,
     groups: [{
       ...report.groups[0],
       items: [],
       topics: [{
         id: "research",
         title: "Research",
         summary: "Confirm the meeting time.",
         sourceMessageIds: ["email /1"],
         sources: [{ messageId: "email /1", subject: "Research email" }],
         actions: [
           { kind: "analyze_proposals", messageId: "email /1" },
           { kind: "review_draft", messageId: "email /1" },
         ],
       }],
     }],
   }));
   render(<BriefingReport report={savedReport} />);
   expect(screen.getByRole("link", { name: "Open email: Research email" })).toBeVisible();
   expect(screen.getByRole("button", { name: "Review draft" })).toBeVisible();
   expect(screen.queryByRole("button", { name: "Analyze for suggestions" })).not.toBeInTheDocument();
 });
 it("formats legacy Markdown and blocks HTML and unsafe URLs",()=>{
 const {container}=render(<SafeMessageMarkdown>{'# Briefing\n\n## Priorities\n\n- **Research**\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert)\n\n[safe](https://example.com)'}</SafeMessageMarkdown>);
 expect(screen.getByRole("heading",{name:"Briefing"})).toBeVisible();expect(container.querySelector("strong")).toHaveTextContent("Research");expect(container.querySelector("script")).toBeNull();expect(container.querySelector('a[href^="javascript:"]')).toBeNull();expect(screen.getByRole("link",{name:"safe"})).toHaveAttribute("href","https://example.com");
 });
});


describe("briefing detail thresholds", () => {
 const withSummary = (summary: string): EmailSummaryReport => ({
  ...report, groups: [{...report.groups[0], items: [{...report.groups[0].items[0], summary}]}],
 });
 it.each(["a".repeat(600), "😀".repeat(600), "Short line\n".repeat(8),
  "MUFG Bank 戦略財務（会計・税務）コース info session runs Nov 9, 17:00–18:00 in 11号館 907 (Accounting GS hosts; Hollin students welcome). Registration via the MyHollin form closes Nov 7, 23:59; walk-ins accepted but pre-registration preferred.",
  "学割証 issuance is paused Nov 16–22 across all campuses and partner offices while the format switches to the new style (2 sections per slip, 2 ticket pairs per 100km+ ride); new-format issuance resumes Nov 23. Old-format slips remain valid until expiry, so plan ahead if you need one that week."
 ])("shows short summaries fully without expansion (%#)", summary => {
  const {container}=render(<BriefingReport report={withSummary(summary)}/>);
  expect(container.querySelector(".manager-briefing-item .manager-message-markdown")?.textContent).toBe(summary.trimEnd());
  expect(container.querySelector(".manager-briefing-item .manager-briefing-details")).toBeNull();
  expect(screen.queryByRole("button",{name:"Show details"})).toBeNull();
 });
 it("trims a partially visible word from the preview", () => {
  const {container}=render(<BriefingReport report={withSummary("word ".repeat(89)+"boundaryword "+"more ".repeat(50))}/>);
  expect(container.querySelector(".manager-briefing-preview")?.textContent).toBe("word ".repeat(89).trimEnd()+"…");
 });
 it.each(["en","zh-CN"])("uses localized labels across all summary locations (%s)", locale => {
  vi.mocked(useLocale).mockReturnValue(locale);
  const long="Detailed summary. ".repeat(50);
  const topic={id:"topic",title:"Topic",summary:long,sourceMessageIds:[]};
  render(<BriefingReport report={{...withSummary(long),overview:long,groups:[
   {...report.groups[0],summary:long,items:[],topics:[topic]},
   {...report.groups[0],id:"fyi",summary:"",items:[{...report.groups[0].items[0],summary:long}]},
  ]}}/>);
  const toggles=screen.getAllByRole("button",{name:locale==="en"?"Show details":"显示详情"});
  expect(toggles).toHaveLength(4);
  expect(new Set(toggles.map(button=>button.getAttribute("aria-controls"))).size).toBe(4);
  for(const toggle of toggles) {
   fireEvent.click(toggle);
   expect(toggle).toHaveAccessibleName(locale==="en"?"Hide details":"隐藏详情");
  }
 });
 it.each(["word ".repeat(140), "日本語の詳細。".repeat(100), "中文详细信息。".repeat(100), "😀".repeat(601)])("preserves long Unicode text and Markdown (%#)", summary => {
  const {container}=render(<BriefingReport report={withSummary(summary+"\n\n**Complete evidence** [Source](https://example.com)")}/>);
  const toggle=screen.getByRole("button",{name:"Show details"});
  const preview=container.querySelector(".manager-briefing-preview")!.textContent!;
  expect(Array.from(preview).length).toBeLessThanOrEqual(451);
  expect(preview).not.toContain("�");
  fireEvent.click(toggle);
  expect(container.querySelector(".manager-briefing-item strong")).toHaveTextContent("Complete evidence");
  expect(screen.getByRole("link",{name:"Source"})).toHaveAttribute("href","https://example.com");
  expect(container.querySelector(".manager-briefing-item .manager-message-markdown")?.textContent).toContain(summary.trim());
 });
});
