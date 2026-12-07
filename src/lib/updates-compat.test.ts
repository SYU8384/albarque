import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {updatesFailure,updatesPublicationErrorCodes,updatesAssessmentKey,updatesActionConversationKey,persistedUpdatesAction,normalizeUpdatesAction} from "./updates-compat";
it("normalizes historical publication errors without changing admitted retry identities",()=>{
 for(const code of updatesPublicationErrorCodes)expect(updatesFailure(code)).toMatchObject({code:"UPDATES_EVIDENCE_CHANGED",phase:"publication"});
 expect(updatesFailure("LLM_BLOCKED: automatic_paused").phase).toBe("assessment");
 expect(updatesAssessmentKey("job",2)).toBe("for-you-job-2");expect(updatesActionConversationKey("mail")).toBe("for-you-actions-mail");expect(persistedUpdatesAction("draft")).toEqual({forYouAction:"draft"});expect(normalizeUpdatesAction({forYouAction:"draft"})).toEqual({valid:true,action:"draft"});
});
it("keeps legacy feature naming out of active evidence and publication code outside the compatibility adapter",()=>{
 for(const file of ["src/lib/server/email-evidence.ts","src/lib/server/manager-updates.ts","src/lib/server/connected-updates.ts"]){
  const source=readFileSync(file,"utf8");expect(source,file).not.toMatch(/FOR_YOU|forYou|for_you|for-you/);
 }
});
