import {describe,it,expect} from "vitest";
import {contactAffiliation,actualContactConflicts,additiveContactChanges,matchContactIdentity} from "./contact-reconciliation";
import type {WorkspaceContact} from "./types";
const saved={id:"person",label:"Hale",email:"primary@example.edu",organization:"SPSE",identities:[{type:"email",value:"other@gmail.com"}]} as WorkspaceContact;
describe("contact affiliation and alternate addresses",()=>{
 it.each(["gmail.com","GMAIL.COM","outlook.com","hollin.ac.jp","https://gmail.com","person@gmail.com"])("rejects mailbox/domain affiliation %s",value=>expect(contactAffiliation(value)).toBeUndefined());
 it("preserves explicit institution names",()=>expect(contactAffiliation("Faculty of Urban Studies and Economics (SPSE)")).toBe("Faculty of Urban Studies and Economics (SPSE)"));
 it("proposes an alternate email as an addition",()=>expect(additiveContactChanges({label:"Hale",email:"new@gmail.com"},saved)).toEqual({changes:{email:"new@gmail.com"},conflicts:[]}));
 it("matches an alternate incoming identity",()=>expect(matchContactIdentity({label:"Other spelling",identities:[{type:"email",value:"other@gmail.com"}]},[saved],[]).strong?.id).toBe("person"));
 it("retains actual affiliation differences and removes stale email/domain conflicts",()=>expect(actualContactConflicts([{field:"email",existingValue:"primary@example.edu",incomingValue:"other@gmail.com"},{field:"organization",existingValue:"SPSE",incomingValue:"gmail.com"},{field:"organization",existingValue:"SPSE",incomingValue:"GSPS"}])).toEqual([{field:"organization",existingValue:"SPSE",incomingValue:"GSPS"}]));
});