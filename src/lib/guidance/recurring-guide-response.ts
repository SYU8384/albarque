export function createRecurringGuideResponse(locale: string) {
  const l = (en: string, ja: string, zh: string) => locale === "ja" ? ja : locale === "zh-CN" ? zh : en;
  return {
  enabled: true,
  tasks: [{
    id: "guide-recurring-research", source: "web+knowledge", revision: 1, title: l("Research fellowships", "研究員の募集", "研究员招聘"), query: "Comparative urbanism fellowships",
    time_zone: "UTC", local_time: "09:00", weekdays: [1], paused: false,
    next_due_at: "2026-12-07T09:00:00Z", requested_at: null,
    latest_run: { source: "web+knowledge", id: "guide-research-run", created_at: "2026-11-30T09:00:00Z", outcome: "matched", matches: [{
      title: l("Comparative Urbanism Fellowship", "比較都市論の研究員募集", "比较城市研究研究员职位"), url: "https://example.org/fellowships", snippet: "",
      summary: l("A sample fellowship for researchers studying comparative urban institutions.", "比較都市制度を研究する人を対象にした架空の募集です。", "示例职位面向研究比较城市制度的学者。"),
      recommendation: l("Review this opening first. Its research focus matches the comparative urbanism work in your CV.", "履歴書にある比較都市論の研究と合うため、最初に確認しましょう。", "建议优先查看。研究方向与你简历中的比较城市研究经历相符。"),
      contextSources: [{ kind: "file", id: "11111111-1111-4111-8111-111111111111", title: "Academic CV.docx", quote: l("Comparative urbanism", "比較都市論", "比较城市研究") }],
    }] },
  }],
  } as const;
}

export const recurringGuideResponse = createRecurringGuideResponse("en");
