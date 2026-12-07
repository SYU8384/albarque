import {expect,it} from "vitest";
import {profileSelfEmails} from "./email-self-identities";
it("recognizes explicit own alternate email without treating profile contacts as self",()=>{
 expect(profileSelfEmails([{section:"user_profile",status:"active",bodyMd:"Primary email: owner@example.com\nAutomated University notifications arrive at student@university.edu (a separate university student email).\nSupervisor's email: professor@university.edu\nContact office@university.edu for registration."}])).toEqual(["owner@example.com","student@university.edu"]);
});
it("ignores inactive or non-profile evidence",()=>expect(profileSelfEmails([{section:"contacts",status:"active",bodyMd:"Email: office@example.com"},{section:"user_profile",status:"superseded",bodyMd:"Email: previous@example.com"}])).toEqual([]));