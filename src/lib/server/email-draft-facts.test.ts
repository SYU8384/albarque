import live from "./__fixtures__/japanese-email-live.json";
import { describe, expect, it, vi } from "vitest";
import { emailFactSources, repairWeeklyCapUnits, repairJapaneseDraftWording, applyGroundedEdits } from "./email-draft-facts";
import { guardGeneratedEmailDrafts } from "./email-draft-quality";

const source = "The student works 19 hours 50 minutes/week. An alleged 20-hour/week cap is UNCONFIRMED. The employment form is NOT signed or submitted. No date promise is authorized.";
const draft = "Subject: 勤務時間について\nTo: professor@example.invalid\n\n森田先生\n\n上限が週20時間かは未確認です。\n\nいずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。\n\nよろしくお願いいたします。\n\n山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid";
const response = (text: string) => ({ reply: "```email\n" + text + "\n```", citations: [], proposedMutations: [] });

describe("source-grounded email factual safeguard", () => {
  it("catches and repairs the live 20分 versus 20時間 error without guessing when the semantic reviewer fails", async () => {
    const review = vi.fn().mockRejectedValue(new Error("offline"));
    const result = await guardGeneratedEmailDrafts(response(draft), {mode:"chat",userMessage:source}, review, 90000);
    expect(result.reply).not.toContain("週20分");
    expect(result.reply.match(/週20時間/g)).toHaveLength(3);
    expect(result.emailDraftReview?.needsReview).toBe(true);
    expect(result.reply).toContain("Email draft needs review");
    expect(review).toHaveBeenCalledTimes(2);
  });
});
const audit = (edits: unknown[] = [], uncertainties: string[] = [], verified = true) => ({reply:JSON.stringify({drafts:[{edits,uncertainties,verified}]}),citations:[],proposedMutations:[]});
const claim = "雇用申請書は署名済みで、提出も完了しております。";
const factDraft = draft.replace("いずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。",claim);
const fix = {kind:"fact",before:claim,after:"雇用申請書にはまだ署名しておらず、提出もしておりません。",sourceId:"request",quote:"The employment form is NOT signed or submitted."};

describe("factual review contract", () => {
  it("corrects an unsupported completed-signature/submission claim using an exact source quote",async()=>{
    const reviewer=vi.fn().mockResolvedValue(audit([fix],["Weekly cap is unconfirmed"]));
    const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},reviewer,90000);
    expect(result.reply).toContain(fix.after);expect(result.reply).not.toContain(claim);
    expect(result.emailDraftReview?.needsReview).toBe(true);
    expect(result.reply).toContain("Email draft needs review");
    expect(reviewer.mock.calls[0][2]).toEqual([{id:"request",text:source}]);
    expect(result.proposedMutations).toEqual([]);
  });
  it.each([
    {...fix,quote:"An invented quotation is not evidence."},
    {...fix,sourceId:"missing"},
    {...fix,after:"明日8時に必ず提出いたします。"},
    {...fix,before:"student@example.invalid",after:"other@example.invalid"},
    {...fix,before:"山田 太郎",after:"別の名前"},
    {...fix,before:"Subject: 勤務時間について",after:"Subject: 新しい件名"},
    {...fix,after:fix.after+"\n\n新しい段落"},
  ])("retains and flags an unsafe or ungrounded correction %#",async edit=>{
    const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn().mockResolvedValue(audit([edit])),90000);
    expect(result.reply).toContain(claim);expect(result.emailDraftReview?.needsReview).toBe(true);
  });
  it.each(["not json",JSON.stringify({drafts:[]}),JSON.stringify({drafts:[{edits:[],verified:true}]}),JSON.stringify({drafts:[{edits:[],verified:true,uncertainties:"none"}]})])("fails visibly closed on malformed semantic review %#",async reply=>{
    const reviewer=vi.fn().mockResolvedValue({reply,citations:[],proposedMutations:[]});
    const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},reviewer,90000);
    expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain(claim);expect(reviewer).toHaveBeenCalledTimes(2);
  });
  it("reviews fluent text even without heuristic corruption and leaves no warning only for supported complete review",async()=>{
    const reviewer=vi.fn().mockResolvedValue(audit());
    const result=await guardGeneratedEmailDrafts(response(factDraft.replace(claim,fix.after).replace("上限が週20時間かは未確認です。\n\n","")),{mode:"chat",userMessage:"The employment form is NOT signed or submitted."},reviewer,90000);
    expect(reviewer).toHaveBeenCalledTimes(1);expect(result.emailDraftReview).toBeUndefined();
  });
  it("flags an explicitly unverified reviewer result even without listed uncertainties",async()=>{
    const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn().mockResolvedValue(audit([],[],false)),90000);
    expect(result.emailDraftReview?.needsReview).toBe(true);
  });
  it("flags missing, oversized and truncated evidence instead of claiming complete verification",async()=>{
    for(const payload of [{mode:"chat" as const,userMessage:""},{mode:"chat" as const,userMessage:"x".repeat(24001)},{mode:"chat" as const,userMessage:source,emailChatContext:{requested:true,status:"ready" as const,windowLabel:"stored",messageCount:1,messages:[{messageId:"m",sender:"s",subject:"s",receivedAt:"now",categoryNames:[],bodyExcerpt:source,bodyTruncated:true}]}}]){
      const result=await guardGeneratedEmailDrafts(response(factDraft),payload,vi.fn().mockResolvedValue(audit()),90000);
      expect(result.emailDraftReview?.needsReview).toBe(true);
    }
  });
  it("does not treat a selected assistant reply as source evidence",()=>{
    const result=emailFactSources({mode:"chat",userMessage:source,selectedMessageContext:{messageId:"x",role:"assistant",body:"Wrong previous draft"}});
    expect(result.sources).toEqual([{id:"request",text:source}]);
  });
  it("keeps a review warning in structured Inbox summaries and never accepts audit mutations",async()=>{
    const original={...response(""),emailDraft:{summary:"Review",suggestedReply:factDraft,actionItems:[]}};
    const result=await guardGeneratedEmailDrafts(original,{mode:"process_email_event",userMessage:source},vi.fn().mockResolvedValue({...audit([fix],["Unknown procedure"]),proposedMutations:[{kind:"untrusted"}]}),90000);
    expect(result.emailDraft?.summary).toContain("Email draft needs review");expect(result.emailDraft?.suggestedReply).toContain(fix.after);expect(result.proposedMutations).toEqual([]);
  });
});

describe("weekly-cap unit disambiguation",()=>{
  it.each(["20-hour/week cap","週20時間の上限","上限は週20時間"])('repairs an unambiguous source cap %s',text=>{
    expect(repairWeeklyCapUnits(draft,[{id:"request",text}])).not.toContain("週20分");
  });
  it("preserves ambiguous competing source limits and unrelated body quantities",()=>{
    expect(repairWeeklyCapUnits(draft,[{id:"request",text:"20-hour/week cap; 20-minute/week cap"}])).toBe(draft);
    expect(repairWeeklyCapUnits(draft,[{id:"request",text:"15-hour/week cap"}])).toBe(draft);
    expect(repairWeeklyCapUnits(draft.replaceAll("週20分","週15分"),[{id:"request",text:source}])).toContain("週15分");
  });
  it("preserves CRLF headers, paragraphs and signatures",()=>{
    const crlf=draft.replaceAll("\n","\r\n");const result=repairWeeklyCapUnits(crlf,[{id:"request",text:source}]);
    expect(result).toBe(crlf.replaceAll("週20分","週20時間"));
  });
});
it("repairs both unit slips in the exact complete live Morita output while preserving signature and calculations",async()=>{
  const result=await guardGeneratedEmailDrafts({reply:live.morita.reply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.morita.prompt},vi.fn().mockRejectedValue(new Error("offline")),90000);
  expect(result.reply).not.toContain("週20分");
  expect(result.reply).toContain("削減後のRA勤務：週4時間10分");expect(result.reply).toContain("削減後のRA勤務：週4時間40分");
  expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
  expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("keeps the complete Ishida signature and flags unverified coordination even without text corruption",async()=>{
  const reviewer=vi.fn().mockResolvedValue(audit([], ["Direct coordination with Morita is not established"],false));
  const result=await guardGeneratedEmailDrafts({reply:live.ishida.reply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.ishida.prompt},reviewer,90000);
  expect(reviewer).toHaveBeenCalledOnce();expect(result.reply).toContain(live.ishida.reply);expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("does not rewrite a legitimate minutes quantity alongside an hours cap",()=>{
  const text=draft.replace("いずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。","上限は週20時間です。会議は週20分です。");
  expect(repairWeeklyCapUnits(text,[{id:"request",text:source}])).toBe(text);
});
it("leaves compound source limits for review rather than collapsing them to a simple unit",()=>{
  expect(repairWeeklyCapUnits(draft,[{id:"request",text:"上限は週20時間30分"}])).toBe(draft);
  expect(repairWeeklyCapUnits(draft.replaceAll("週20分","週30時間"),[{id:"request",text:"20 hours 30 minutes/week cap"}])).toContain("週30時間");
});
it("does not let a language edit silently change hours to minutes",async()=>{
  const valid=draft.replaceAll("週20分","週20時間");
  const reviewer=vi.fn().mockResolvedValue(audit([{kind:"language",before:"上限が週20時間かは未確認です。",after:"上限が週20分かは未確認です。"}]));
  const result=await guardGeneratedEmailDrafts(response(valid),{mode:"chat",userMessage:source},reviewer,90000);
  expect(result.reply).not.toContain("週20分");expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("cannot clear explicit source uncertainty or conflicting caps with a model-only clean verdict",async()=>{
  for(const facts of [source,"The applicable limit is unknown.","20-hour/week cap; 20-minute/week cap"]){
    const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:facts},vi.fn().mockResolvedValue(audit()),90000);
    expect(result.emailDraftReview?.needsReview).toBe(true);
  }
});
it("rejects an uncited factual status change disguised as a language edit",async()=>{
  const before="雇用申請書はまだ署名していません。",after="雇用申請書は署名しました。";
  const text=factDraft.replace(claim,before);
  const result=await guardGeneratedEmailDrafts(response(text),{mode:"chat",userMessage:"The employment form is unsigned."},vi.fn().mockResolvedValue(audit([{kind:"language",before,after}])),90000);
  expect(result.reply).toContain(before);expect(result.reply).not.toContain(after);expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("repairs the complete live unit fixture when the cap label is in a separate paragraph and the source also names a contract",async()=>{
  const result=await guardGeneratedEmailDrafts({reply:live.unitSeparated.reply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.unitSeparated.prompt},vi.fn().mockRejectedValue(new Error("offline")),90000);
  expect(result.reply).not.toContain("計算上はいずれも週20分");expect(result.reply).toContain("計算上はいずれも週20時間");
  expect(result.reply).toContain("残りは週4時間10分");expect(result.reply).toContain("残りは週4時間40分");expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("does not mistake a nearby nine-hour contract for the source cap",()=>{
  expect(emailFactSources({mode:"chat",userMessage:"仮に週20時間の上限が適用され、森田先生の契約が週9時間である場合"}).uncertain).toBe(false);
  expect(repairWeeklyCapUnits(draft,[{id:"request",text:"仮に週20時間の上限が適用され、森田先生の契約が週9時間である場合"}])).not.toContain("週20分");
});
it("repairs a calculation unit slip with the explicit cap in another paragraph, preserving unrelated minutes",()=>{
  const text=draft.replace("いずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。","計算上はいずれも週20分を超えます。");
  expect(repairWeeklyCapUnits(text,[{id:"request",text:source}])).toContain("計算上はいずれも週20時間");
  expect(repairWeeklyCapUnits(text.replace("計算上はいずれも","会議は"),[{id:"request",text:source}])).toContain("週20分");
});
it("reports a completed check separately from source uncertainty, without adopting a forged primary status",async()=>{
 const result=await guardGeneratedEmailDrafts({...response(factDraft),emailDraftCheck:{status:"completed",attempts:99,reviewedDrafts:99,elapsedMs:0,sourceComplete:true}},{mode:"chat",userMessage:source},vi.fn().mockResolvedValue(audit([], ["The cap is unconfirmed"])),240000);
 expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:1,reviewedDrafts:1});
 expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain("Draft check completed;");
});
it("distinguishes malformed protocol output from a runtime failure",async()=>{
 for(const [reviewer,reason] of [[vi.fn().mockResolvedValue({reply:"not json",citations:[],proposedMutations:[]}),"invalid_review"],[vi.fn().mockRejectedValue(new Error("aborted")),"runtime_error"]] as const){
  const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},reviewer,240000);
  expect(result.emailDraftCheck).toMatchObject({status:"unavailable",attempts:2,reviewedDrafts:0,reason});expect(result.reply).toContain("Draft check could not complete");
 }
});
it("fits the actual gateway byte limit, retains primary evidence, and makes omitted secondary records explicit",async()=>{
 const reviewer=vi.fn().mockResolvedValue(audit());
 const packet={mode:"chat" as const,userMessage:source,emailChatContext:{requested:true,status:"ready" as const,windowLabel:"stored",messageCount:8,messages:Array.from({length:8},(_,i)=>({messageId:String(i),sender:"s",subject:"s",receivedAt:"now",categoryNames:[],bodyExcerpt:"あ".repeat(1800),bodyTruncated:false}))}};
 const result=await guardGeneratedEmailDrafts(response(factDraft),packet,reviewer,240000);
 expect(reviewer).toHaveBeenCalledOnce();expect(reviewer.mock.calls[0][2][0]).toEqual({id:"request",text:source});
 const {emailRepairPrompt}=await import("./email-draft-quality");
 expect(new TextEncoder().encode(emailRepairPrompt(reviewer.mock.calls[0][0],reviewer.mock.calls[0][2])).byteLength).toBeLessThanOrEqual(32768);
 expect(result.emailDraftCheck).toMatchObject({status:"completed",sourceComplete:false});expect(result.reply).toContain("Some source context was unavailable");
});
it("never exceeds the remaining parent deadline or claims a skipped check completed",async()=>{
 const reviewer=vi.fn().mockResolvedValue(audit());
 const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},reviewer,35000);
 expect(reviewer.mock.calls[0][1]).toBeLessThanOrEqual(35000);expect(reviewer.mock.calls[0][1]).toBeGreaterThan(34000);expect(result.emailDraftCheck?.status).toBe("completed");
 const skipped=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn(),1000);
 expect(skipped.emailDraftCheck).toMatchObject({status:"unavailable",attempts:0,reason:"deadline"});
});
it("does not invoke the gateway for an oversized primary source or hide a protected-edit rejection",async()=>{
 const reviewer=vi.fn();
 const huge=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:"あ".repeat(15000)},reviewer,240000);
 expect(reviewer).not.toHaveBeenCalled();expect(huge.emailDraftCheck).toMatchObject({status:"unavailable",reason:"context_too_large",attempts:0});
 const unsafe=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn().mockResolvedValue(audit([{...fix,before:"山田 太郎",after:"別人"}])),240000);
 expect(unsafe.emailDraftCheck).toMatchObject({status:"unavailable",reason:"unsafe_review"});
});
it("accepts one explicit JSON fence but rejects explanatory or multi-object review text",async()=>{
 const valid=audit([], ["Unknown cap"]);
 const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn().mockResolvedValue({...valid,reply:"```json\n"+valid.reply+"\n```"}),240000);
 expect(result.emailDraftCheck).toMatchObject({status:"completed",reviewedDrafts:1});
 const invalid=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},vi.fn().mockResolvedValue({...valid,reply:valid.reply+"\n"+valid.reply}),240000);
 expect(invalid.emailDraftCheck).toMatchObject({status:"unavailable",reason:"invalid_review"});
});
it("recovers a timed-out complete review once with primary evidence intact and the original parent deadline",async()=>{
 vi.useFakeTimers();
 try {
  const packet={mode:"chat" as const,userMessage:source,emailChatContext:{requested:true,status:"ready" as const,windowLabel:"stored",messageCount:1,messages:[{messageId:"secondary",sender:"s",subject:"s",receivedAt:"now",categoryNames:[],bodyExcerpt:"Secondary source",bodyTruncated:false}]}};
  const reviewer=vi.fn().mockImplementationOnce(async()=>{vi.advanceTimersByTime(120805);return {reply:"",error:"unreachable",citations:[],proposedMutations:[]};}).mockResolvedValueOnce(audit([], ["The cap is unconfirmed"]));
  const result=await guardGeneratedEmailDrafts(response(factDraft),packet,reviewer,202000);
  expect(reviewer).toHaveBeenCalledTimes(2);
  expect(reviewer.mock.calls[1][0]).toEqual(reviewer.mock.calls[0][0]);
  expect(reviewer.mock.calls[1][2]).toEqual([{id:"request",text:source}]);
  expect(reviewer.mock.calls[1][1]).toBeLessThanOrEqual(81195);
  expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:2,reviewedDrafts:1,sourceComplete:false});
  expect(result.reply).toContain("Some source context was unavailable");
 } finally {vi.useRealTimers();}
});
it("does not retry an exhausted review or exceed two unavailable attempts",async()=>{
 vi.useFakeTimers();
 try {
  const expired=vi.fn().mockImplementation(async()=>{vi.advanceTimersByTime(120000);throw new Error("timeout");});
  const result=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},expired,120000);
  expect(expired).toHaveBeenCalledOnce();expect(result.emailDraftCheck).toMatchObject({status:"unavailable",attempts:1,reason:"runtime_error"});
  const failing=vi.fn().mockRejectedValue(new Error("timeout"));
  const unavailable=await guardGeneratedEmailDrafts(response(factDraft),{mode:"chat",userMessage:source},failing,240000);
  expect(failing).toHaveBeenCalledTimes(2);expect(unavailable.emailDraftCheck).toMatchObject({status:"unavailable",attempts:2,reason:"runtime_error"});
 } finally {vi.useRealTimers();}
});

it("repairs the observed Japanese speaker-role wording without touching hours, headers or signature",async()=>{
 const text="Subject: RAのご相談\nTo: professor@example.invalid\n\n森田先生\n\n石田先生より週5時間をお受けいただく場合、残りは週4時間10分です。\n石田先生より週4時間30分をお受けいただく場合、残りは週4時間40分です。\n\nよろしくお願いいたします。\n\n山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid";
 const result=await guardGeneratedEmailDrafts(response(text),{mode:"chat",userMessage:"石田先生 offers RA work, an additional 5 hours/week OR 4 hours 30 minutes/week; neither is accepted."},vi.fn().mockResolvedValue(audit()),90000);
 expect(result.reply).toContain("石田先生のRAを週5時間担当する場合");
 expect(result.reply).toContain("石田先生のRAを週4時間30分担当する場合");
 expect(result.reply).not.toContain("お受けいただく");
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 expect(result.reply).toContain("週4時間10分");expect(result.reply).toContain("週4時間40分");
});
it("repairs the observed Ishida offer thanks and holding-request grammar with source roles intact",async()=>{
 const text="Subject: RAのご提案について\n\n石田先生\n\nこの度は研究補助（RA）としてお仕事を引き受けていただけるとのご提案をいただき、誠にありがとうございます。\n\n大変恐縮ですが、何卒少しお時間をいただき、確認が取れ次第、石田先生にご連絡いたします。\n\nよろしくお願いいたします。\n\n山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid";
 const result=await guardGeneratedEmailDrafts(response(text),{mode:"chat",userMessage:"石田先生 offers RA work; neither option is accepted. Ask for a little time and contact her once confirmed."},vi.fn().mockResolvedValue(audit()),90000);
 expect(result.reply).toContain("研究補助（RA）のお仕事をご提案いただき");
 expect(result.reply).toContain("少しお時間をいただけますと幸いです。確認が取れ次第");
 expect(result.reply).not.toContain("引き受けていただける");
});

it("leaves unsupported or conflicting roles untouched and still flags a clean reviewer verdict",async()=>{
 const text="Subject: 石田先生より週5時間をお受けいただく場合\n\n森田先生\n\n石田先生より週5時間をお受けいただく場合、ご相談です。\n\nよろしくお願いいたします。\n\n山田 太郎";
 for(const facts of ["No source role is known.","It is unconfirmed whether 石田先生 offers RA work.","石田先生 offers RA work. 石田先生 has not offered RA work."]){
  expect(repairJapaneseDraftWording(text,[{id:"request",text:facts}])).toBe(text);
  const result=await guardGeneratedEmailDrafts(response(text),{mode:"chat",userMessage:facts},vi.fn().mockResolvedValue(audit()),90000);
  expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain("Japanese honorific or speaker-role wording needs review");
 }
});
it("never changes quoted language, headers, final signatures or CRLF layout during local wording repair",()=>{
 const phrase="石田先生より週5時間をお受けいただく場合";
 const text="Subject: RAのご相談 "+phrase+"\n\n森田先生\n\n「"+phrase+"」と書かれています。\n"+phrase+"、残りは週4時間10分です。\n\nよろしくお願いいたします。\n\n"+phrase;
 const result=repairJapaneseDraftWording(text.replaceAll("\n","\r\n"),[{id:"request",text:"石田先生 offers RA work."}]);
 expect(result).toBe(text.replace("\n"+phrase+"、","\n石田先生のRAを週5時間担当する場合、").replaceAll("\n","\r\n"));
});

it("does not introduce an RA job into unrelated professor-offered work",()=>{
 const text="Subject: 委員会業務の担当時間について\n\n森田先生\n\n石田先生より週5時間をお受けいただく場合、担当時間を確認いたします。\n\nよろしくお願いいたします。\n\n山田 太郎";
 expect(repairJapaneseDraftWording(text,[{id:"request",text:"石田先生 offers committee work for 5 hours/week."}])).toBe(text);
});
it("repairs the complete fresh Morita role ambiguity and wrong-addressee thanks",async()=>{
 const live=await import("./__fixtures__/japanese-email-wording-live.json");
 const result=await guardGeneratedEmailDrafts({reply:live.reply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input},vi.fn().mockResolvedValue(audit()),120000);
 expect(result.reply).not.toContain("森田先生にご担当いただいているRA");
 expect(result.reply).not.toContain("森田先生の勤務時間を");
 expect(result.reply).not.toContain("ご提案いただきありがとうございます。");
 expect(result.reply).not.toContain("ご都合のよい時に、少しお時間をいただけますと幸いです。");
 expect(result.reply).toContain("私のRA勤務時間");
 expect(result.reply).toContain("私が担当しているRA");
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 for(const value of ["週24時間50分","週24時間20分","週4時間50分","週4時間20分","週4時間10分","週4時間40分"])expect(result.reply).toContain(value);
});

it("retains thanks to the actual offerer and an explicitly requested meeting",async()=>{
 const live=await import("./__fixtures__/japanese-email-wording-live.json");
 const withMeeting=repairJapaneseDraftWording(live.reply,[{id:"request",text:live.input+" Please ask for a meeting."}]);
 expect(withMeeting).toContain("ご都合のよい時に、少しお時間をいただけますと幸いです。");
 const ishida="Subject: RAのご提案について\n\n石田先生\n\n石田先生よりRAのご提案をいただきました。ご提案いただきありがとうございます。\n\nよろしくお願いいたします。\n\n山田 太郎";
 expect(repairJapaneseDraftWording(ishida,[{id:"request",text:"Student 山田太郎. 石田先生 offers RA work."}])).toBe(ishida);
});
it("does not infer supervisor versus worker roles without source evidence and keeps them flagged",async()=>{
 const live=await import("./__fixtures__/japanese-email-wording-live.json");
 const result=await guardGeneratedEmailDrafts({reply:live.reply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:"The role and RA contract owner are unknown."},vi.fn().mockResolvedValue(audit()),120000);
 expect(result.reply).toContain("森田先生にご担当いただいているRA");
 expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain("Japanese honorific or speaker-role wording needs review");
});

it("accepts the complete captured reviewer edits that rephrase a generic time noun, preserving actual quantities",async()=>{
 const live=await import("./__fixtures__/japanese-email-unit-noun.json");
 const result=await guardGeneratedEmailDrafts(response(live.draft),{mode:"chat",userMessage:live.input},vi.fn().mockResolvedValue({reply:JSON.stringify(live.review),citations:[],proposedMutations:[]}),120000);
 expect(result.emailDraftCheck).toMatchObject({status:"completed",reviewedDrafts:1});
 expect(result.reply).toContain("上記の試算のとおり短縮");
 expect(result.reply).toContain("上限が設けられるという話はありますが");
 expect(result.emailDraftReview?.needsReview).toBe(true);
 for(const value of ["週24時間50分","週24時間20分","週4時間50分","週4時間20分","週4時間10分","週4時間40分"])expect(result.reply).toContain(value);
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
});
it("protects number-unit associations rather than just a bag of numbers and units",()=>{
 const before="RAは週20時間、会議は週30分です。",after="RAは週20分、会議は週30時間です。";
 const text=draft.replace("いずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。",before);
 expect(applyGroundedEdits(text,{verified:true,uncertainties:[],edits:[{kind:"language",before,after}]},[])).toBeNull();
});
it("keeps explicit bare unit labels, Japanese numeral quantities and short English units protected",()=>{
 for(const [before,after] of [["入力単位は時間です。","入力単位は分です。"],["勤務（時間）についてです。","勤務（分）についてです。"],["週二十時間です。","週二十分です。"],["Work is 20h per week.","Work is 20m per week."]]){
  const text=draft.replace("いずれも週20分を超えます。週20分の上限が適用される場合は確認が必要です。",before);
  expect(applyGroundedEdits(text,{verified:true,uncertainties:[],edits:[{kind:"language",before,after}]},[])).toBeNull();
 }
});

it("returns only the complete Ishida draft when explicitly requested and repairs the observed apology",async()=>{
 const live=await import("./__fixtures__/japanese-email-ishida-wording.json");
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input+" Return only the full email draft. No commentary."},vi.fn().mockResolvedValue(audit([], ["The cap and contracts are unconfirmed."])),120000);
 expect(result.reply).not.toContain("-going");expect(result.reply).not.toContain("お返事を遅くしてしまい");
 expect(result.reply).toContain("返信が遅くなり");expect(result.reply.trimStart()).toMatch(/^```email/);
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 expect(result.emailDraftCheck?.status).toBe("completed");expect(result.reply).toContain("Email draft needs review");
});
it("retains requested surrounding analysis when draft-only output was not requested",async()=>{
 const original=response(draft);original.reply="Requested analysis.\n\n"+original.reply+"\nNext steps.";
 const result=await guardGeneratedEmailDrafts(original,{mode:"chat",userMessage:"Explain the risks and draft a reply."},vi.fn().mockResolvedValue(audit()),120000);
 expect(result.reply).toContain("Requested analysis.");expect(result.reply).toContain("Next steps.");
});
it("never strips the server format-recovery warning or uncertainty notes in draft-only mode",async()=>{
 const result=await guardGeneratedEmailDrafts({...response(draft),runtimeMetadata:{formatRecovered:true},emailDraftReview:{needsReview:true}},{mode:"chat",userMessage:source+" Return only the full email draft. No commentary."},vi.fn().mockResolvedValue(audit()),120000);
 expect(result.reply).toContain("Draft formatting was recovered");expect(result.reply).toContain("Email draft needs review");
});

it("repairs the complete fresh holding reply without inventing delay reasons or professor contact",async()=>{
 const live=await import("./__fixtures__/japanese-email-holding-claims.json");
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input},vi.fn().mockResolvedValue(audit([], ["Contracts remain unconfirmed."])),120000);
 expect(result.reply).not.toContain("ご連絡をお待ちする中で");
 expect(result.reply).not.toContain("関係する先生との調整");expect(result.reply).not.toContain("\n\n敬具\n");
 expect(result.reply).toContain("返信が遅くなり、申し訳ございません。");
 expect(result.reply).toContain("既存の勤務時間と契約内容を確認しております。");
 expect(result.reply).toContain("まだ署名・提出をしておりません。");
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 expect(result.emailDraftCheck?.status).toBe("completed");expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("preserves documented delay reasons, confirmed coordination and paired letter closings",async()=>{
 const live=await import("./__fixtures__/japanese-email-holding-claims.json");
 const source=live.input+" I was waiting for Ishida's reply and have already contacted the other professor.";
 const result=repairJapaneseDraftWording(live.primaryReply,[{id:"request",text:source}]);
 expect(result).toContain("ご連絡をお待ちする中で");expect(result).toContain("関係する先生との調整");
 const letter="Subject: RA\n\n拝啓\n\n勤務時間についてご相談です。\n\n敬具\n\n山田 太郎";
 expect(repairJapaneseDraftWording(letter,[])).toBe(letter);
});

it("repairs the fresh unnatural confirmation phrase and renders foreign-language review notes as stable checklists",async()=>{
 const live=await import("./__fixtures__/japanese-email-review-notes.json");
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",locale:"en",userMessage:live.input},vi.fn().mockResolvedValue(audit([],live.reviewPoints)),120000);
 expect(result.reply).not.toContain("確認が固まりましたら");expect(result.reply).toContain("確認が取れましたら");
 expect(result.reply).not.toContain("中也");expect(result.reply).toContain("Confirm offer terms and decisions.");expect(result.reply).toContain("Confirm the applicable work-hour cap.");
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 expect(result.emailDraftCheck?.status).toBe("completed");expect(result.emailDraftReview?.needsReview).toBe(true);
});
it("retains clear English uncertainty details and keeps corrupt notes visibly reviewable",async()=>{
 const result=await guardGeneratedEmailDrafts(response(draft),{mode:"chat",locale:"en",userMessage:source},vi.fn().mockResolvedValue(audit([],["Confirm the 9-hour contract with administration.","\uFFFD"])),120000);
 expect(result.reply).toContain("Confirm the 9-hour contract with administration.");
 expect(result.reply).not.toContain("\uFFFD");expect(result.reply).toContain("The reviewer flagged unresolved details");
 expect(result.emailDraftReview?.needsReview).toBe(true);
});

it("retries the captured nonliteral edit anchor once without applying it or dropping evidence",async()=>{
 const live=await import("./__fixtures__/japanese-email-review-anchor.json");
 const reviewer=vi.fn().mockResolvedValueOnce(live.review).mockResolvedValueOnce(audit([],["Applicable contracts remain unconfirmed."]));
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input},reviewer,180000);
 expect(reviewer).toHaveBeenCalledTimes(2);expect(reviewer.mock.calls[1][0]).toEqual(reviewer.mock.calls[0][0]);expect(reviewer.mock.calls[1][2]).toEqual(reviewer.mock.calls[0][2]);
 expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:2,reviewedDrafts:1});expect(result.emailDraftReview?.needsReview).toBe(true);
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");expect(result.reply).not.toContain("少しお時間をいたします");
});
it("never accepts a matching protected signature edit across the bounded audit retry",async()=>{
 const reviewer=vi.fn().mockResolvedValue(audit([{kind:"language",before:"山田 太郎",after:"別人"}]));
 const result=await guardGeneratedEmailDrafts(response(draft),{mode:"chat",userMessage:source},reviewer,180000);
 expect(reviewer).toHaveBeenCalledTimes(2);expect(result.emailDraftCheck).toMatchObject({status:"unavailable",reason:"unsafe_review",attempts:2});
});

it("repairs the complete Morita ownership variant while preserving its recipient header",async()=>{
 const live=await import("./__fixtures__/japanese-email-duplicate-addressee.json");
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input},vi.fn().mockResolvedValue(audit([],["Applicable contracts and cap remain unconfirmed."])),196000);
 expect(result.reply).toContain("To: 森田先生");expect(result.reply).not.toContain("先生にご担当いただいている私のRA勤務時間");
 expect(result.reply).not.toContain("短縮についてご同意いただくものではなく");expect(result.reply).toContain("短縮について合意したものではなく");
 for(const quantity of ["19時間50分","24時間50分","24時間20分","4時間50分","4時間20分","4時間10分","4時間40分"])expect(result.reply).toContain(quantity);
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");expect(result.emailDraftCheck?.status).toBe("completed");
});
it("preserves actual recipient headers, unmatched To labels and quoted labels",()=>{
 const text="Subject: RA\nTo: professor@example.invalid\n\n森田先生\n\n勤務時間についてご相談です。\n\n山田 太郎";
 expect(repairJapaneseDraftWording(text,[])).toBe(text);
 for(const label of ["To: 別の先生","To: professor@example.invalid","> To: 森田先生"]){
  const candidate=text.replace("森田先生\n\n",label+"\n\n森田先生\n\n");
  expect(repairJapaneseDraftWording(candidate,[])).toBe(candidate);
 }
});
it("gives a complete long review up to 180 seconds within the unchanged parent remainder",async()=>{
 const reviewer=vi.fn().mockResolvedValue(audit([],["Unknown contract"]));
 await guardGeneratedEmailDrafts(response(draft),{mode:"chat",userMessage:source},reviewer,196000);
 expect(reviewer.mock.calls[0][1]).toBeLessThanOrEqual(180000);expect(reviewer.mock.calls[0][1]).toBeGreaterThan(179000);
});

it("corrects work-hour headcount terminology in the subject without changing real headcount or headers",()=>{
 const text="Subject: RA勤務時間の減員についてのご相談\nTo: professor@example.invalid\n\n森田先生\n\n私のRA勤務時間は週9時間です。\n\nよろしくお願いいたします。\n\n山田 太郎";
 const repaired=repairJapaneseDraftWording(text,[{id:"request",text:"Student asks to reduce RA working hours."}]);
 expect(repaired).toBe(text.replace("勤務時間の減員","勤務時間の短縮"));
 expect(repairJapaneseDraftWording(text.replace("勤務時間の減員","人数の減員"),[{id:"request",text:"Reduce RA headcount."}])).toBe(text.replace("勤務時間の減員","人数の減員"));
 expect(repairJapaneseDraftWording(text,[])).toBe(text);
});

it("keeps an explicit supplied-facts-only review scoped to the primary request and repairs aggregate labels",async()=>{
 const live=await import("./__fixtures__/japanese-email-aggregate-scope.json");
 const packet={mode:"chat" as const,userMessage:live.input,selectedMessageContext:{messageId:"private",role:"user" as const,body:"Excluded private secondary record"},emailChatContext:{requested:true,status:"ready" as const,windowLabel:"stored",messageCount:1,messages:[{messageId:"private",sender:"s",subject:"s",receivedAt:"now",categoryNames:[],bodyExcerpt:"Excluded private email",bodyTruncated:true}]}};
 const reviewer=vi.fn().mockResolvedValue(audit([],["Cap and applicable contract remain unconfirmed."]));
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},packet,reviewer,180000);
 expect(reviewer.mock.calls[0][2]).toEqual([{id:"request",text:live.input}]);
 expect(result.reply).not.toContain("私のRA勤務時間は合計で週19時間50分");expect(result.reply).toContain("私のTA・RAの合計勤務時間は週19時間50分");
 expect(result.reply).toContain("山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid");
 expect(result.emailDraftCheck).toMatchObject({status:"completed",sourceComplete:true});expect(result.emailDraftReview?.needsReview).toBe(true);
 const {emailRepairPrompt}=await import("./email-draft-quality");
 expect(new TextEncoder().encode(emailRepairPrompt(reviewer.mock.calls[0][0],reviewer.mock.calls[0][2])).byteLength).toBeLessThan(11000);
});
it("does not relabel a genuine RA-only total or resolve conflicting aggregate totals",()=>{
 const text="Subject: RA勤務時間\n\n森田先生\n\n私のRA勤務時間は合計で週19時間50分です。\n\nよろしくお願いいたします。\n\n山田 太郎";
 expect(repairJapaneseDraftWording(text,[{id:"request",text:"RA totaling 19 hours 50 minutes/week"}])).toBe(text);
 expect(repairJapaneseDraftWording(text,[{id:"request",text:"TA+RA totaling 19 hours 50 minutes/week. TA+RA totaling 18 hours 50 minutes/week."}])).toBe(text);
});

it("retries rejected factual-token rewrites without applying them and validates the second audit",async()=>{
 const live=await import("./__fixtures__/japanese-email-rejected-review.json");
 const bad=audit([{kind:"language",before:"いずれもまだ確認が取れておりません。",after:"いずれも確認が取れました。"}]);
 const reviewer=vi.fn().mockResolvedValueOnce(bad).mockResolvedValueOnce(audit([],["Cap and contracts remain unconfirmed."],false));
 const result=await guardGeneratedEmailDrafts({reply:live.primaryReply,citations:[],proposedMutations:[]},{mode:"chat",userMessage:live.input},reviewer,180000);
 expect(reviewer).toHaveBeenCalledTimes(2);expect(reviewer.mock.calls[1][0]).toEqual(reviewer.mock.calls[0][0]);expect(reviewer.mock.calls[1][2]).toEqual(reviewer.mock.calls[0][2]);
 expect(result.reply).toContain("いずれもまだ確認が取れておりません。");expect(result.reply).not.toContain("いずれも確認が取れました。");
 expect(result.reply).not.toContain("ご担当いただくRAについて、私の勤務時間");expect(result.reply).toContain("私が担当するRAについて、勤務時間");
 expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:2});expect(result.emailDraftReview?.needsReview).toBe(true);
});

it("rolls back a syntactically valid edit rejected by the post-edit language checks before retry",async()=>{
 const text=draft.replaceAll("週20分","週20時間").replace("上限が週20時間かは未確認です。","勤務時間についてご相談です。");
 const reviewer=vi.fn().mockResolvedValueOnce(audit([{kind:"language",before:"勤務時間についてご相談です。",after:"勤務時間についてご相談orBabylonです。"}])).mockResolvedValueOnce(audit([],["Unknown cap"],false));
 const result=await guardGeneratedEmailDrafts(response(text),{mode:"chat",userMessage:source},reviewer,180000);
 expect(reviewer).toHaveBeenCalledTimes(2);expect(reviewer.mock.calls[1][0]).toEqual(reviewer.mock.calls[0][0]);expect(result.reply).not.toContain("orBabylon");
 expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:2});expect(result.emailDraftReview?.needsReview).toBe(true);
});

it("normalizes the observed extra honorific on 打診 while preserving quotes, hours and signature",()=>{
 const text="Subject: RAのご相談\n\n森田先生\n\n石田先生からのお打診が週5時間の場合、勤務時間についてご相談です。\n「お打診」という表現は引用です。\n\nよろしくお願いいたします。\n\n山田 太郎";
 expect(repairJapaneseDraftWording(text,[])).toBe(text.replace("からのお打診","からの打診"));
});
