import { NextIntlClientProvider } from "next-intl";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import { ProjectsSurface } from "./ProjectsSurface";

vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search) }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

afterEach(() => vi.unstubAllGlobals());

it("keeps the review open while inspecting a match and saves only checked emails", async () => {
  window.history.replaceState(null, "", "/projects?new=1");
  const example = {
    id: "example", subject: "Revised table", sender: "Prof. Hale <hale@example.invalid>",
    recipients: [], receivedAt: "2026-11-01T00:00:00Z", direction: "incoming", example: true,
    sameConversation: false, participant: true, matchedTerms: ["table"]
  };
  const alternate = { ...example, id: "alternate", subject: "Fresh subject", sender: "Prof. Hale <alt@example.invalid>", example: false };
  const fetcher = vi.fn(async (path: string, _options?: RequestInit) => {
    if (path === "/api/projects/email-matches") return Response.json({
      matches: [example, alternate], more: false, guide: "I’ll look for the revised table.", terms: ["table"]
    });
    if (path.startsWith("/api/email/messages/")) return Response.json({ message: { ...alternate, bodyText: "Full matched email", attachments: [] } });
    if (path === "/api/projects") return Response.json({ id: "saved" });
    if (path.split("?")[0].endsWith("/correspondence")) return Response.json({ correspondence: null });
    return Response.json({ project: { id: "saved", title: "Research", summary: "Paper 1" } });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);

  await userEvent.type(screen.getByLabelText("Project name"), "Research");
  await userEvent.type(screen.getByLabelText("What should Alba look for?"), "Find the revised table.");
  await userEvent.click(screen.getByRole("button", { name: "Find email matches" }));
  expect(await screen.findByText("I’ll look for the revised table.")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /Fresh subject/ })).not.toBeChecked();
  await userEvent.click(screen.getByRole("checkbox", { name: /Fresh subject/ }));
  const open = screen.getAllByRole("button", { name: "Open email" })[1];
  await userEvent.click(open);
  const reader = screen.getByRole("dialog", { name: "Email preview" });
  expect(await within(reader).findByText("Full matched email")).toBeVisible();
  await userEvent.click(within(reader).getByRole("button", { name: "Close email" }));
  expect(open).toHaveFocus();
  expect(window.location.search).toBe("?new=1");
  expect(screen.getByRole("checkbox", { name: /Fresh subject/ })).toBeChecked();
  await userEvent.click(screen.getByRole("checkbox", { name: /Revised table/ }));
  await userEvent.click(screen.getByRole("button", { name: "Create project" }));
  expect(await screen.findByRole("heading", { name: "Research" })).toBeInTheDocument();
  const [, options] = fetcher.mock.calls.find(([path]) => path === "/api/projects")!;
  expect(JSON.parse(String(options?.body)).ids).toEqual(["alternate"]);
});

it("shows the handoff, filters to milestones, and opens files from their original messages", async () => {
  window.history.replaceState(null, "", "/projects?project=paper");
  const emails = [
    { id: "incoming", subject: "Table changes", sender: "Prof. Hale", receivedAt: "2026-10-24T00:00:00Z", direction: "incoming", summary: "Prof. Hale requested changes." },
    { id: "outgoing", subject: "Revised table", sender: "Me", receivedAt: "2026-10-28T00:00:00Z", direction: "outgoing", summary: "You sent the revised table." }
  ];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/email/messages/outgoing") return Response.json({
      message: { ...emails[1], bodyText: "Full project source", recipients: [], attachments: [] },
    });
    if (path.endsWith("/attachments/file?save_as=1")) return new Response("worksheet", {
      headers: { "Content-Disposition": 'attachment; filename="Table 11.xlsx"' },
    });
    return Response.json(path.split("?")[0].endsWith("/correspondence") ? {
    correspondence: {
      emails, files: [{ id: "file", messageId: "outgoing", filename: "Table 11.xlsx" }],
      milestones: [{ title: "Revision delivered", summary: "The revised table was sent.", sourceId: "outgoing" }],
      handoff: { state: "waiting", status: "Awaiting confirmation.", nextStep: "Prof. Hale to review.", sourceIds: ["outgoing"] },
      unavailableCount: 0
    }
  } : { project: { title: "Paper revisions" } });
  }));
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  expect(await screen.findByText("Awaiting confirmation.")).toBeInTheDocument();
  expect(screen.getByText("Prof. Hale to review.")).toBeInTheDocument();
  expect(screen.getByText("The revised table was sent.")).toBeVisible();
  expect(screen.queryByText("You sent the revised table.")).not.toBeInTheDocument();
  expect(screen.getByText("Table 11.xlsx")).not.toBeVisible();
  await userEvent.click(screen.getByText("1 attachment", { selector: "summary" }));
  expect(screen.getByRole("link", { name: "Table 11.xlsx" })).toBeVisible();
  const source = screen.getByRole("button", { name: "Source 1" });
  await userEvent.click(source);
  const reader = screen.getByRole("dialog");
  expect(await within(reader).findByText("Full project source")).toBeVisible();
  await userEvent.click(within(reader).getByRole("button", { name: "Close email" }));
  expect(source).toHaveFocus();
  await userEvent.click(screen.getByRole("checkbox", { name: "Key updates only" }));
  expect(screen.getByText("Revision delivered")).toBeVisible();
  expect(screen.queryByText("Prof. Hale requested changes.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "Files 1" }));
  const write = vi.fn();
  const picker = vi.fn()
    .mockResolvedValueOnce({ createWritable: async () => new WritableStream<Uint8Array>({ write: bytes => { write(bytes); } }) })
    .mockRejectedValueOnce(new DOMException("Canceled", "AbortError"));
  vi.stubGlobal("showSaveFilePicker", picker);
  const attachment = screen.getByRole("link", { name: "Save Table 11.xlsx as…" });
  expect(attachment).toHaveAttribute("href", "/api/email/messages/outgoing/attachments/file?save_as=1");
  await userEvent.click(attachment);
  expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: "Table 11.xlsx" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(new TextEncoder().encode("worksheet")));
  await userEvent.click(attachment);
  expect(picker).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(window.location.search).toBe("?project=paper");
});


it("reviews an existing project's full history without requiring a new example or description", async () => {
  window.history.replaceState(null, "", "/projects?project=paper");
  const linked = {
    id: "linked", subject: "Earlier revisions", sender: "Prof. Hale", recipients: [],
    receivedAt: "2026-10-24T00:00:00Z", direction: "incoming", summary: "Prof. Hale requested changes.",
  };
  const fetcher = vi.fn(async (path: string, _options?: RequestInit) => {
    if (path === "/api/projects/email-matches") return Response.json({
      matches: [{ ...linked, id: "candidate", subject: "New thread", participant: true, matchedTerms: [] }],
      more: false, guide: null, terms: [],
    });
    if (path.split("?")[0].endsWith("/correspondence")) return Response.json({
      correspondence: { emails: [linked], files: [], milestones: [], handoff: null, unavailableCount: 0 },
    });
    return Response.json({ project: { title: "Paper revisions", summary: "" } });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "Review more email" }));
  await userEvent.click(screen.getByRole("button", { name: "Find email matches" }));
  expect(await screen.findByRole("checkbox", { name: /New thread/ })).not.toBeChecked();
  const [, options] = fetcher.mock.calls.find(([path]) => path === "/api/projects/email-matches")!;
  expect(JSON.parse(String(options?.body))).toMatchObject({ projectId: "paper", query: "", seeds: [] });
});


it("opens Inbox examples in their own window and closes the reader independently", async () => {
  window.history.replaceState(null, "", "/projects?email=seed");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    message: {
      id: "seed", subject: "Inbox example", sender: "Prof. Hale", recipients: [],
      receivedAt: "2026-11-01T00:00:00Z", bodyText: "Full example email", attachments: [],
    },
  })));
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  await userEvent.click(screen.getByText("Example emails (1)"));
  const trigger = screen.getByRole("button", { name: "View 1 selected email" });
  await userEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Selected example emails" });
  const row = await within(dialog).findByRole("button", { name: /Inbox example/ });
  await userEvent.click(row);
  expect(await within(dialog).findByText("Full example email")).toBeVisible();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(row).toHaveFocus();
  expect(within(dialog).queryByText("Full example email")).toBeNull();
  await userEvent.click(within(dialog).getByRole("button", { name: "Close selected emails" }));
  expect(trigger).toHaveFocus();
  expect(window.location.search).toBe("?email=seed");
});

it("renders project overview immediately while correspondence is still resolving", async () => {
  window.history.replaceState(null, "", "/projects?project=fast-load");
  let finishCorrespondence!: (value: unknown) => void;
  const correspondencePromise = new Promise(resolve => { finishCorrespondence = resolve; });
  const fetcher = vi.fn(async (path: string) => {
    if (path.split("?")[0].endsWith("/correspondence")) {
      return correspondencePromise;
    }
    return Response.json({
      project: {
        id: "fast-load",
        title: "Fast Paper Project",
        summary: "Paper description ready immediately"
      }
    });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);

  expect(await screen.findByRole("heading", { name: "Fast Paper Project" })).toBeVisible();
  expect(screen.getByText("Paper description ready immediately")).toBeVisible();

  expect(screen.queryByText("No status recorded yet.")).not.toBeInTheDocument();
  expect(screen.queryByText("No next step recorded.")).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Files 0" })).not.toBeInTheDocument();
  expect(screen.getByRole("status", { name: messages.projects.loading })).toBeVisible();

  finishCorrespondence(Response.json({
    correspondence: {
      emails: [{ id: "m1", subject: "Review Done", sender: "Prof. Hale", receivedAt: "2026-11-02T00:00:00Z", direction: "incoming", summary: "Finished review" }],
      files: [],
      milestones: [],
      handoff: null,
      unavailableCount: 0
    }
  }));

  expect(await screen.findByText("Finished review")).toBeVisible();
});


it("reopens loaded projects immediately, refreshes in parallel and isolates project snapshots", async () => {
  window.history.replaceState(null, "", "/projects?project=paper");
  let hold = false;
  const fetcher = vi.fn(async (path: string) => {
    if (hold) return new Promise<Response>(() => {});
    if (path.endsWith("/chat")) return Response.json({ messages: [], updates: [], run: null, context: null });
    if (path.split("?")[0].endsWith("/correspondence")) return Response.json({ correspondence: {
      emails: [], files: [], milestones: [], unavailableCount: 0,
      handoff: { state: "waiting", status: "Cached project status", nextStep: "Review manuscript", sourceIds: [] }
    } });
    if (path === "/api/projects?summary=1") return Response.json({ projects: [
      { id: "paper", title: "Paper project", summary: "Research", status: "active" },
      { id: "other", title: "Other project", summary: "Other research", status: "active" }
    ] });
    return Response.json({ project: { id: "paper", title: "Paper project", summary: "Research", status: "active" } });
  });
  vi.stubGlobal("fetch", fetcher);
  const rendered = render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  expect(await screen.findByText("Cached project status")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "All projects" }));
  const row = await screen.findByRole("button", { name: /Paper project Research/ });
  hold = true;
  fetcher.mockClear();
  await userEvent.click(row);
  expect(screen.getByText("Cached project status")).toBeVisible();
  expect(screen.queryByRole("status", { name: messages.projects.loading })).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith("/api/projects/paper", expect.anything());
  expect(fetcher).toHaveBeenCalledWith("/api/projects/paper/correspondence?locale=en", expect.anything());
  await userEvent.click(screen.getByRole("button", { name: "All projects" }));
  await userEvent.click(screen.getByRole("button", { name: /Other project Other research/ }));
  expect(screen.queryByText("Cached project status")).not.toBeInTheDocument();
  expect(screen.queryByText("No status recorded yet.")).not.toBeInTheDocument();
  rendered.unmount();
  window.history.replaceState(null, "", "/projects?project=paper");
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  expect(screen.queryByText("Cached project status")).not.toBeInTheDocument();
});

it("keeps failed history distinct from an empty project and retries it", async () => {
  window.history.replaceState(null, "", "/projects?project=retry");
  let fail = true;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.split("?")[0].endsWith("/correspondence")) {
      if (fail) throw new Error("offline");
      return Response.json({ correspondence: { emails: [], files: [], milestones: [], handoff: null, unavailableCount: 0 } });
    }
    if (path.endsWith("/chat")) return Response.json({ messages: [], updates: [], run: null, context: null });
    return Response.json({ project: { id: "retry", title: "Retry project", summary: "Research" } });
  }));
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("No status recorded yet.")).not.toBeInTheDocument();
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: messages.projects.retry }));
  expect(await screen.findByText("No status recorded yet.")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("reuses a fresh project list when returning from another surface", async () => {
  window.history.replaceState(null, "", "/projects");
  const fetcher = vi.fn(async () => Response.json({ projects: [] }));
  vi.stubGlobal("fetch", fetcher);
  const content = (active: boolean) => <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active={active} /></NextIntlClientProvider>;
  const view = render(content(true));
  await screen.findByText("Keep a piece of work together");
  view.rerender(content(false));
  view.rerender(content(true));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("refreshes a project list when its freshness window expires", async () => {
  window.history.replaceState(null, "", "/projects");
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const fetcher = vi.fn(async () => Response.json({ projects: [] }));
  vi.stubGlobal("fetch", fetcher);
  const content = (active: boolean) => <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active={active} /></NextIntlClientProvider>;
  try {
    const view = render(content(true));
    await screen.findByText("Keep a piece of work together");
    view.rerender(content(false));
    clock.mockReturnValue(31_001);
    view.rerender(content(true));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  } finally {
    clock.mockRestore();
  }
});
it("refreshes an open timeline and shows the synced reply with its local time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  window.history.replaceState(null, "", "/projects?project=paper");
  const reviewed = {
    id: "reviewed", subject: "Paper", sender: "Hale", direction: "incoming",
    receivedAt: "2026-11-20T02:10:00Z", summary: "Earlier revision", accountKey: "mailbox", threadKey: "paper"
  };
  const reply = {
    ...reviewed, id: "reply", receivedAt: "2026-11-20T05:27:00Z",
    summary: "Newly synced reply", fromLinkedConversation: true
  };
  let imported = false;
  let historyReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.split("?")[0].endsWith("/correspondence")) {
      historyReads++;
      return Response.json({ correspondence: {
        emails: imported ? [reviewed, reply] : [reviewed], files: [], milestones: [], handoff: null, unavailableCount: 0
      } });
    }
    return Response.json({ project: { title: "Paper revisions" } });
  }));

  try {
    const mounted = render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
    await act(async () => {});
    expect(screen.getByText("Earlier revision")).toBeVisible();
    expect(screen.queryByText("Newly synced reply")).toBeNull();

    imported = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(historyReads).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    const entry = screen.getByText("Newly synced reply").closest<HTMLElement>("[data-project-email]")!;
    expect(screen.getByText("1 new reply to review")).toBeVisible();
    expect(screen.getByText("1 earlier message in this conversation")).toBeVisible();
    expect(screen.getByText("Earlier revision")).not.toBeVisible();
    expect(within(entry).getByText("From a linked conversation")).toBeVisible();
    expect(entry.querySelector("time")).toHaveAttribute("datetime", reply.receivedAt);
    expect(entry.querySelector("time")).toHaveTextContent(new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(reply.receivedAt)));
    expect(historyReads).toBe(2);
    mounted.rerender(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active={false} /></NextIntlClientProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(historyReads).toBe(2);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("drafts status from new replies and clears the notice only after saving the review", async () => {
  window.history.replaceState(null, "", "/projects?project=paper");
  const time = "2026-11-20T05:27:00Z";
  const draftContext = { state: "needs_review", status: "The revisions are attached.", nextStep: "Open the manuscript to verify the changes.", reviewedMailThrough: time };
  const reply = { id: "recent", subject: "Manuscript", sender: "Hale", direction: "incoming",
    receivedAt: time, summary: "Please see the revised manuscript.", fromLinkedConversation: true };
  const replies = { emails: [reply], files: [{ id: "file", messageId: reply.id, filename: "Manuscript.docx" }],
    milestones: [], handoff: null, unavailableCount: 0 };
  let accepted = false;
  const project = { id: "paper", title: "Paper", summary: "Research collaboration", updatedAt: "2026-11-20T01:00:00Z" };
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.split("?")[0].endsWith("/correspondence")) return Response.json({ correspondence: replies });
    if (path.endsWith("/workspace")) {
      const body = JSON.parse(String(options?.body));
      if (body.action === "draft") return Response.json({ draft: { description: project.summary, context: draftContext, expectedUpdatedAt: project.updatedAt } });
      accepted = true;
      return Response.json({ saved: true });
    }
    return Response.json({ project: { ...project, ...(accepted ? { context: draftContext } : {}) } });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "View new replies" }));
  expect(screen.getByRole("button", { name: "Show full timeline" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show full timeline" }));
  await userEvent.click(screen.getByRole("button", { name: "Draft status from replies" }));
  const editor = screen.getByRole("dialog", { name: "Review suggested overview" });
  expect(within(editor).getByRole("textbox", { name: "Next step" })).toHaveValue(draftContext.nextStep);
  expect(screen.getByText("1 new reply to review")).toBeInTheDocument();
  expect(accepted).toBe(false);
  await userEvent.click(within(editor).getByRole("button", { name: "Save overview" }));
  await waitFor(() => expect(screen.queryByText("1 new reply to review")).toBeNull());
  expect(screen.getByText(draftContext.nextStep)).toBeVisible();
  const writes = fetcher.mock.calls.filter(([path]) => path.endsWith("/workspace")).map(([, options]) => JSON.parse(String(options?.body)));
  expect(writes[0]).toMatchObject({ action: "draft", reviewRecentMail: true });
  expect(writes[1]).toMatchObject({ action: "overview", context: { reviewedMailThrough: time } });
});

it("distinguishes an empty search page and displays sourced match evidence on the next page", async () => {
  window.history.replaceState(null, "", "/projects?new=1");
  vi.stubGlobal("fetch", vi.fn(async (_path: string, options?: RequestInit) => {
    const input = JSON.parse(String(options?.body));
    return Response.json({ matches: input.offset === 0 ? [] : [{
      id: "match", subject: "Research revisions", sender: "Hale", direction: "incoming", recipients: [],
      receivedAt: "2026-11-20T05:27:00Z", matchedTerms: [], relevanceEvidence: "Table 2 estimates"
    }], more: input.offset === 0, terms: [], guide: null });
  }));
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  await userEvent.type(screen.getByLabelText("Project name"), "Paper");
  await userEvent.type(screen.getByLabelText("What should Alba look for?"), "Paper revisions");
  await userEvent.click(screen.getByRole("button", { name: "Find email matches" }));
  expect(await screen.findByText("No strong matches on this page. You can check more results.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: messages.projects.more }));
  expect(await screen.findByText(/Matched text.*Table 2 estimates/)).toBeVisible();
});
