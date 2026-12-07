import { beforeEach, expect, it, vi } from "vitest";
import { saveAccountSignature } from "./email-drafts";
const mocks=vi.hoisted(()=>({send:vi.fn()}));
vi.mock("./client",()=>({apiSend:mocks.send}));
beforeEach(()=>vi.clearAllMocks());
it("saves only the language profile while preserving other language and greeting fields",async()=>{
 await saveAccountSignature("work",{closingPhrase:"敬具",signatureName:"林"},{language:"ja",languageOverrides:{ja:{greeting:"{name}先生"},zh:{signatureName:"中文"}}});
 expect(mocks.send).toHaveBeenCalledWith("/api/email/accounts/work","PATCH",{draftingOverrides:{languageOverrides:{ja:{greeting:"{name}先生",closingPhrase:"敬具",signatureName:"林"},zh:{signatureName:"中文"}}}},expect.any(String));
});
it("keeps the existing English default-save contract",async()=>{
 await saveAccountSignature("work",{closingPhrase:"Best,",signatureName:"Work"});
 expect(mocks.send).toHaveBeenCalledWith("/api/email/accounts/work","PATCH",{draftingOverrides:{closingPhrase:"Best,",signatureName:"Work"}},expect.any(String));
});
