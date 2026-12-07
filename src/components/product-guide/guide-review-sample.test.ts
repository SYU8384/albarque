import { expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import { createGuideTransport } from "./sample-transport";
import { GUIDE_REVIEW_MESSAGE } from "./guide-review-sample";

it.each(["en", "ja", "zh-CN"])("teaches shared review, revision and completion without account access in %s", async locale => {
  const original = structuredClone(initialWorkspace), network = vi.spyOn(globalThis, "fetch");
  try {
    const demo = createGuideTransport(locale, "Sora");
    const get = async (path:string) => (await demo.fetch(path)).json();
    const post = (path:string, body:unknown, method="POST") => demo.fetch(path,{method,body:JSON.stringify(body)});
    const resolve = async (kind:string,id:string) => demo.transport.todayActions.conversation({kind,id},locale);
    const update = await resolve("update",GUIDE_REVIEW_MESSAGE), review = await resolve("proposal","guide-proposal");
    expect(review).toEqual(update);
    const turn = {conversationId:update.conversationId,replyToMessageId:GUIDE_REVIEW_MESSAGE,reviewOnly:true,clientTurnId:"shorten",userMessage:"Please make this 30 minutes."};
    const { chat, updates } = demo.transport, submit = (body: unknown) => chat.submit(body as never);
    const initial = (await get("/api/review")).packets[0];
    await submit({...turn,clientTurnId:"question",userMessage:"Why?"});
    expect((await get("/api/review")).packets[0]).toEqual(initial);
    expect(await submit(turn)).toMatchObject({status:"succeeded",clientTurnId:"shorten"});
    const revised = (await get("/api/review")).packets[0];
    expect(revised.id).not.toBe(initial.id);
    expect(Date.parse(revised.mutations[0].calendarItem.endsAt)-Date.parse(revised.mutations[0].calendarItem.startsAt)).toBe(30*60000);
    expect(await submit(turn)).toMatchObject({clientTurnId:"shorten"});
    expect((await get("/api/review")).packets[0].id).toBe(revised.id);
    await expect(submit({...turn,userMessage:"different"})).rejects.toThrow("conflicts");
    const approve = {action:"approve_selected",selectedMutationIds:revised.selectedMutationIds,expectedUpdatedAt:revised.updatedAt};
    expect((await post("/api/proposals/"+initial.id,approve,"PATCH")).status).toBe(409);
    expect((await post("/api/proposals/"+revised.id,{...approve,expectedUpdatedAt:"stale"},"PATCH")).status).toBe(409);
    expect((await post("/api/proposals/"+revised.id,approve,"PATCH")).status).toBe(200);
    expect((await post("/api/proposals/"+revised.id,approve,"PATCH")).status).toBe(200);
    expect((await get("/api/review")).packets).toEqual([]);
    const shared = await demo.transport.updateActions.actionState([], []);
    expect(shared.ok && shared.value.actions?.[0].state).toBe("saved");
    expect(demo.workspace.calendarItems.filter(item=>item.id==="guide-rehearsal-saved")).toHaveLength(1);
    const history = await updates.messageHistory(GUIDE_REVIEW_MESSAGE);
    expect(history.messages[0]).toMatchObject({id:"guide-rehearsal-earlier"});
    expect(history.messages).toHaveLength(6);
    expect(history.messages.at(-1)!.reviewProposalIds).toEqual([revised.id]);
    const source=await demo.transport.email.message("guide-rehearsal-email",{request:"x",missingMessage:"missing"});
    expect(source.bodyText).toBeTruthy();
    expect((await resolve("update",GUIDE_REVIEW_MESSAGE)).message).toEqual(update.message);
    const fresh=createGuideTransport(locale,"Sora");
    expect((await (await fresh.fetch("/api/review")).json()).packets[0].id).toBe(initial.id);
    for(const body of [{...turn,conversationId:"real-account"},{...turn,replyToMessageId:"real-message"},{...turn,reviewOnly:false},{...turn,chatAttachments:[{id:"file"}]}]) {
      await expect(submit(body)).rejects.toThrow("refused");
    }
    expect((await post("/api/proposals/real-id",approve,"PATCH")).status).toBe(403);
    expect(initialWorkspace).toEqual(original);
    expect(network).not.toHaveBeenCalled();
  } finally {network.mockRestore();}
});
