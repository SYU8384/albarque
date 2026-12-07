import { afterEach, expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import { createGuideTransport, GUIDE_PROJECT, GUIDE_USER } from "./sample-transport";
afterEach(() => vi.restoreAllMocks());
it("serves disposable examples without reading or modifying account data", async () => {
  const original = structuredClone(initialWorkspace), network = vi.spyOn(globalThis, "fetch");
  const demo = createGuideTransport("en", "Sora");
  const state = await (await demo.fetch("/api/workspace")).json();
  expect(state.ownerId).toBe(GUIDE_USER); expect(state.workspace.bootstrapAnswers.agentName).toBe("Sora");
  const history = await demo.transport.projectsApi.correspondence<{ correspondence: { milestones: { sourceId: string }[] } }>(GUIDE_PROJECT);
  expect(history.correspondence.milestones).toHaveLength(2);
  for (const milestone of history.correspondence.milestones) {
    const detail = await demo.transport.email.message(milestone.sourceId,{request:"x",missingMessage:"missing"}); expect(detail.bodyText).toBeTruthy();
  }
  expect(initialWorkspace).toEqual(original); expect(network).not.toHaveBeenCalled();
});
it.each(["POST", "PATCH", "DELETE", "PUT"])("denies %s without network fallback or modifying examples", async method => {
  const demo = createGuideTransport("en", "Sora"), before = structuredClone(demo.workspace), network = vi.spyOn(globalThis, "fetch");
  for (const path of ["/api/workspace", "/api/email/send", "/api/manager/chat-runs", "/api/workspace/mutations", "/api/review/approve"]) {
    expect((await demo.fetch(path, { method, body: JSON.stringify({ ownerId: "real-owner" }) })).status).toBe(403);
  }
  expect(demo.workspace).toEqual(before); expect(network).not.toHaveBeenCalled();
});
it("blocks absolute URLs, protocol-relative URLs, Request-based writes and unknown routes without falling through", async () => {
  const demo = createGuideTransport("en", "Sora"), network = vi.spyOn(globalThis, "fetch");
  for (const input of ["https://provider.invalid/api", "//provider.invalid/api", new Request("https://provider.invalid/api", {method:"POST"})]) expect((await demo.fetch(input)).status).toBe(403);
  await demo.fetch("/api/unknown-endpoint"); expect(network).not.toHaveBeenCalled();
});
it.each(["en","ja","zh-CN"])("provides localized examples with freely chosen names in %s", async locale => {
  const demo = createGuideTransport(locale, "Nova"), another = createGuideTransport(locale, "Sora");
  expect(demo.workspace.bootstrapAnswers?.agentName).toBe("Nova");
  expect(demo.workspace.plans[0]).not.toBe(another.workspace.plans[0]);
  expect(demo.workspace.notes.some(note => note.id === "guide-checklist")).toBe(true);
});

it.each(["en","ja","zh-CN"])("serves only the known disposable source attachment in %s",async locale=>{
 const network=vi.spyOn(globalThis,"fetch"),demo=createGuideTransport(locale,"Sora");
 const history=await demo.transport.updates.history();
 const source=history.messages.find(message=>message.updateFinding?.sources?.length)!.updateFinding!.sources![0];
 const detail=await demo.transport.email.message(source.id,{request:"x",missingMessage:"missing"});
 expect(detail.attachments).toHaveLength(1);
 const file=detail.attachments![0];
 await expect(demo.transport.email.message("unknown-email",{request:"x",missingMessage:"missing"})).rejects.toMatchObject({status:404,message:"missing"});
 const attachment=await demo.fetch(`/api/email/messages/${source.id}/attachments/${file.id}`);
 expect(attachment.headers.get("content-type")).toContain("text/plain");
 expect(await attachment.text()).toBeTruthy();
 expect((await demo.fetch(`/api/email/messages/${source.id}/attachments/unknown`)).status).toBe(404);
 expect(network).not.toHaveBeenCalled();
});
it.each(["en","ja","zh-CN"])("isolates calendar review teaching operations in %s",async locale=>{
 const network=vi.spyOn(globalThis,"fetch"),demo=createGuideTransport(locale,"Sora");
 const {scheduleReview}=demo.transport;
 const saved=await scheduleReview.loadSaved("guide-schedule-finding");
 expect(saved[0].evidence[0].quote).toBeTruthy();
 const [live]=await scheduleReview.loadLive("guide-schedule-finding",["google:guide-instance"]);
 expect(live.available).toBe(true);
 expect(await scheduleReview.remove("guide-schedule-finding","google:guide-instance","stale")).toBe("unverified");
 expect(await scheduleReview.remove("other","google:guide-instance",live.revision!)).toBe("unverified");
 expect(await scheduleReview.remove("guide-schedule-finding","google:guide-instance",live.revision!)).toBe("deleted");
 expect((await scheduleReview.loadLive("guide-schedule-finding",["google:guide-instance"]))[0].available).toBe(false);
 expect(await scheduleReview.remove("guide-schedule-finding","google:guide-instance",live.revision!)).toBe("unverified");
 expect(network).not.toHaveBeenCalled();
});

it("answers calendar color reviews through the typed transport, without a request", async () => {
  const network = vi.spyOn(globalThis, "fetch"), demo = createGuideTransport("en", "Sora"), { calendarReview } = demo.transport;
  const color = await calendarReview.loadColor("guide-color-1");
  expect(color.comparison.suggestedColorName).toBe("Blueberry");
  await expect(calendarReview.decideColor("guide-color-1", "apply_color", "stale")).rejects.toMatchObject({ kind: "unavailable" });
  expect(await calendarReview.decideColor("guide-color-1", "apply_color", color.revision)).toBe("color_applied");
  await expect(calendarReview.decideColor("guide-color-1", "keep_color", color.revision)).rejects.toMatchObject({ kind: "unavailable" });
  await expect(calendarReview.loadColor("not-an-example")).rejects.toMatchObject({ kind: "unavailable" });
  expect((await demo.fetch("/api/manager/updates/calendar-review?id=guide-color-2")).status).not.toBe(500);
  expect(network).not.toHaveBeenCalled();
});

it("gives Today the same sources as its routes, without a request", async () => {
  const network = vi.spyOn(globalThis, "fetch"), demo = createGuideTransport("en", "Sora");
  const review = await (await demo.fetch("/api/review")).json();
  expect(await demo.transport.today.proposals(new AbortController().signal)).toEqual(review.packets);
  const feed = await demo.transport.updates.history();
  expect(await demo.transport.today.updatesHistory(undefined, new AbortController().signal)).toEqual(feed);
  const attention = await (await demo.fetch("/api/projects/attention")).json();
  expect(await demo.transport.today.projects(new AbortController().signal)).toEqual(attention.projects);
  expect(await demo.transport.today.inboxAll(new AbortController().signal, () => {})).toEqual([]);
  await expect(demo.transport.today.emailDetail("guide-handout", new AbortController().signal)).rejects.toThrow();
  expect(network).not.toHaveBeenCalled();
});

it("hands Today a copy, so Today cannot change the example", async () => {
  const demo = createGuideTransport("en", "Sora"), signal = new AbortController().signal;
  const [first] = await demo.transport.today.proposals(signal);
  first.title = "Changed by Today";
  expect((await demo.transport.today.proposals(signal))[0].title).not.toBe("Changed by Today");
});

it("stops offering the proposal to Today once the example approves it", async () => {
  const demo = createGuideTransport("en", "Sora"), signal = new AbortController().signal;
  const [pending] = await demo.transport.today.proposals(signal);
  const approved = await demo.fetch("/api/proposals/" + pending.id, { method: "PATCH", body: JSON.stringify({
    action: "approve_selected", selectedMutationIds: [pending.mutations[0].id], expectedUpdatedAt: pending.updatedAt }) });
  expect(approved.status).toBe(200);
  expect(await demo.transport.today.proposals(signal)).toEqual([]);
});
