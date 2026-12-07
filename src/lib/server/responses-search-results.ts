/**
 * Reads the results of OpenAI's Responses `web_search` tool: the cited pages,
 * each with the line that cited it. Shared by recurring-task search and the
 * desktop app's web search.
 */
type SearchResult = { title: string; url: string; snippet: string };

export function readSearchResults(output: Record<string, unknown>[] | undefined, stopReason: string | undefined) {
  const searchCompleted = output?.some(item => item.type === "web_search_call"
    && item.status === "completed" && (item.action as { type?: string } | undefined)?.type === "search");
  if (!searchCompleted || stopReason !== "stop") return undefined;

  const results: SearchResult[] = [];
  let hasCitationsField = false;
  for (const item of output ?? []) {
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part?.type !== "output_text" || !Array.isArray(part.annotations)) continue;
      hasCitationsField = true;
      for (const citation of part.annotations) {
        if (citation?.type !== "url_citation") continue;
        if (typeof citation.url !== "string" || typeof citation.title !== "string") return undefined;
        // Capture only the cited line, so unavailable pages can still use attributable search evidence.
        let snippet = "";
        if (typeof part.text === "string" && Number.isInteger(citation.start_index) &&
            citation.start_index >= 0 && citation.start_index < part.text.length) {
          const start = part.text.lastIndexOf("\n", citation.start_index) + 1;
          snippet = part.text.slice(start, citation.start_index).trim();
        }
        results.push({ url: citation.url, title: citation.title, snippet });
      }
    }
  }
  return hasCitationsField ? { results } : undefined;
}
