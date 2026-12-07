import {describe,it,expect} from "vitest";
import {contactNames} from "./contact-names";
import {matchContactIdentity} from "./contact-reconciliation";
import type {WorkspaceContact} from "./types";
const person:WorkspaceContact={id:"p",label:"Emi Kurata",localizedLabels:{en:"Emi Kurata",ja:"栗田恵美"},notes:"",status:"active",kind:"collaborator",updatedAt:"v1"};
describe("evidenced multilingual contact names",()=>{
 it("prefers interface language with stable saved-name fallback",()=>{
  expect(contactNames(person,"en")).toEqual({primary:"Emi Kurata",secondary:["栗田恵美"]});
  expect(contactNames(person,"ja-JP")).toEqual({primary:"栗田恵美",secondary:["Emi Kurata"]});
  expect(contactNames(person,"zh-CN").primary).toBe("Emi Kurata");
  expect(contactNames({...person,localizedLabels:{...person.localizedLabels,zh:"测试姓名"}},"zh-CN").primary).toBe("测试姓名");
 });
 it("does not invent a spelling or repeat equivalent names",()=>{
  expect(contactNames({label:"Matsuda-sensei"},"ja")).toEqual({primary:"Matsuda-sensei",secondary:[]});
  expect(contactNames({...person,localizedLabels:{en:"EMI KURATA",ja:"栗田恵美"}},"en").secondary).toEqual(["栗田恵美"]);
 });
 it("treats an alternate-name match only as a possible person",()=>{
  const result=matchContactIdentity({label:"栗田恵美先生"},[person],[]);
  expect(result.strong).toBeUndefined();expect(result.candidates).toEqual([person]);
  expect(matchContactIdentity({label:"Another",localizedLabels:{ja:"栗田恵美"}},[person],[]).candidates).toEqual([person]);
 });
});


it("shows a bilingual compound and its supplied components only once", () => {
  const contact={label:"Prof. HALE Ruo (何 若)",localizedLabels:{en:"Prof. HALE Ruo",ja:"何 若"}};
  expect(contactNames(contact,"en")).toEqual({primary:"Prof. HALE Ruo",secondary:["何 若"]});
  expect(contactNames(contact,"zh-CN")).toEqual({primary:"Prof. HALE Ruo (何 若)",secondary:[]});
});
it("preserves a parenthetical label when its components are not supplied aliases", () => {
  expect(contactNames({label:"Alex Smith (Research lead)",localizedLabels:{en:"Alex Smith"}},"en").secondary).toEqual(["Alex Smith (Research lead)"]);
});
