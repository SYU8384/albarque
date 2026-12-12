import {expect,it} from "vitest";
import {personChatContext,preparePersonMutations,isPersonCardCommand,relationshipChatContext} from "./chat-person-context";
import type {WorkspaceContact,ProposedWorkspaceMutation} from "./types";
const seito:WorkspaceContact={id:"seito",label:"Seito",localizedLabels:{ja:"セイト"},kind:"other",status:"active",notes:"Friend from university",relationshipToUser:"friend",updatedAt:"2026-11-01"};
it("retrieves the saved card in any new chat, including literal aliases",()=>{expect(personChatContext("I am meeting セイト tomorrow",[seito]).matches[0]).toMatchObject({id:"seito",notes:"Friend from university"});expect(personChatContext("What do you know about Seito?",[seito]).matches[0].id).toBe("seito");});
it("does not confuse substrings or merge same-name people",()=>{expect(personChatContext("Seitolab",[seito]).matches).toHaveLength(0);expect(personChatContext("Seito",[seito,{...seito,id:"other"}]).ambiguous).toHaveLength(1);});
it("converts a duplicate create into an enrichment of the existing person",()=>{const source="Seito now works at Kyoto University";const mutation={id:"m",kind:"create_contact",contact:{...seito,id:undefined,organization:"Kyoto University",notes:source},evidence:[source]} as ProposedWorkspaceMutation;const result=preparePersonMutations(source,[seito],[mutation]);expect(result[0]).toMatchObject({kind:"update_contact",contactId:"seito",patch:{organization:"Kyoto University"}});expect(result[0].kind==="update_contact"&&result[0].patch.notes).toContain("Friend from university");});
it("rejects unsupported suggestions, ambiguous identity and no-op updates",()=>{const mutation={id:"m",kind:"update_contact",contactId:"seito",patch:{organization:"Invented"},evidence:["Seito is my friend"]} as ProposedWorkspaceMutation;expect(preparePersonMutations("Seito is my friend",[seito],[mutation])).toEqual([]);expect(preparePersonMutations("Seito",[seito],[{id:"noop",kind:"update_contact",contactId:"seito",patch:{label:"Seito"},evidence:["Seito"]}])).toEqual([]);});
it("proposes a card for an explicitly introduced friend without blocking calendar creation",()=>{const result=preparePersonMutations("I am meeting with a friend called Seito tomorrow, put it in my calendar",[],[]);expect(result[0]).toMatchObject({kind:"create_contact",contact:{label:"Seito",relationshipToUser:"friend"}});});

it("calendar authorization never grants unrelated person-card writes",()=>{expect(isPersonCardCommand("Add Seito to my calendar",[seito])).toBe(false);expect(isPersonCardCommand("Remember Seito's phone number is 123",[seito])).toBe(true);});
it("does not persist unsupported fields on a newly suggested card",()=>{const result=preparePersonMutations("My friend called Aya",[],[{id:"new",kind:"create_contact",contact:{label:"Aya",kind:"other",status:"active",notes:"My friend called Aya",phone:"guessed",email:"guessed@example.com"},evidence:["My friend called Aya"]}]);expect(result[0].kind==="create_contact"&&result[0].contact.phone).toBeUndefined();expect(result[0].kind==="create_contact"&&result[0].contact.email).toBeUndefined();});
it("requires identity clarification before changing same-name people",()=>{const other={...seito,id:"second"};const mutation={id:"change",kind:"update_contact",contactId:"seito",patch:{organization:"Kyoto University"},evidence:["Seito works at Kyoto University"]} as ProposedWorkspaceMutation;expect(preparePersonMutations("Update Seito's person card: Seito works at Kyoto University",[seito,other],[mutation],true)).toEqual([]);});
it("proposes evidenced alternate names on the same saved person, preserving existing aliases",()=>{const source="Seito's Japanese name is 清人";const result=preparePersonMutations(source,[seito],[{id:"alias",kind:"update_contact",contactId:"seito",patch:{localizedLabels:{zh:"清人"}},evidence:[source]}]);expect(result[0]).toMatchObject({kind:"update_contact",contactId:"seito",patch:{localizedLabels:{ja:"セイト",zh:"清人"}}});});
const icc:WorkspaceContact={id:"icc",label:"ICC",kind:"other",status:"active",notes:"Waseda's international community office",entityType:"organization",updatedAt:"2026-11-01"};
const tang:WorkspaceContact={id:"tang",label:"Tang",kind:"other",status:"active",notes:"Professor I TA for",updatedAt:"2026-11-01"};
it("brings in an organization card when the message names it",()=>{
 const context=relationshipChatContext("I have an ICC shift tomorrow",[icc,tang]);
 expect(context.organizations.map(c=>c.id)).toEqual(["icc"]);
 expect(context.matches).toHaveLength(0);
});
it("keeps cards named earlier in the conversation in context",()=>{
 const context=relationshipChatContext("What should I reply to him?",[icc,tang],["Tang emailed me about Thursday's section"]);
 expect(context.earlierInConversation.map(c=>c.id)).toEqual(["tang"]);
 expect(relationshipChatContext("Tang again",[tang],["Tang emailed me"]).earlierInConversation).toHaveLength(0);
});
it("leaves archived organizations out",()=>{
 expect(relationshipChatContext("ICC",[{...icc,status:"archived"}]).organizations).toHaveLength(0);
});
