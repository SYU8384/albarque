import {describe,expect,it} from "vitest";
import {buildRelationshipMapLayout,relationshipMapFocus,RELATIONSHIP_MAP_CARD_WIDTH,RELATIONSHIP_MAP_CARD_HEIGHT,type RelationshipMapData,type RelationshipMapNode} from "./relationship-graph-layout";
const org=(id:string):RelationshipMapNode=>({id,label:id,entityType:"organization"});
const person=(id:string):RelationshipMapNode=>({id,label:id,entityType:"person"});
const sample:RelationshipMapData={nodes:[org("Hollin"),org("GSPS"),org("SPSE"),org("Other"),person("A"),person("B"),person("C"),person("D")],edges:[
 {id:"h1",source:"GSPS",target:"Hollin",kind:"organization_parent"},
 {id:"h2",source:"SPSE",target:"Hollin",kind:"organization_parent"},
 {id:"a",source:"A",target:"GSPS",kind:"affiliation"},
 {id:"b",source:"B",target:"GSPS",kind:"affiliation"},
 {id:"c",source:"C",target:"SPSE",kind:"affiliation"},
 {id:"d",source:"D",target:"Other",kind:"affiliation"}
]};
describe("relationship map layout",()=>{
 it("keeps members beside their organization's branch and separate families apart",()=>{
  const p=buildRelationshipMapLayout(sample).positions;
  expect(p.get("A")!.y).toBeLessThan(p.get("C")!.y);
  expect(p.get("B")!.y).toBeLessThan(p.get("C")!.y);
  expect(p.get("GSPS")!.y).toBe((p.get("A")!.y+p.get("B")!.y)/2);
  expect(p.get("Hollin")!.x).toBeLessThan(p.get("GSPS")!.x);
  expect(p.get("GSPS")!.x).toBeLessThan(p.get("A")!.x);
 });
 it("never overlaps cards, including several organizations at the same level",()=>{
  const p=[...buildRelationshipMapLayout(sample).positions.values()];
  for(let a=0;a<p.length;a++)for(let b=a+1;b<p.length;b++)expect(Math.abs(p[a].x-p[b].x)>=RELATIONSHIP_MAP_CARD_WIDTH||Math.abs(p[a].y-p[b].y)>=RELATIONSHIP_MAP_CARD_HEIGHT).toBe(true);
 });
 it("uses current primary membership for placement while retaining secondary and former edges",()=>{
  const data:RelationshipMapData={nodes:[org("A"),org("B"),person("P")],edges:[
   {id:"former",source:"P",target:"A",kind:"affiliation",status:"former",isPrimary:true},
   {id:"current",source:"P",target:"B",kind:"affiliation",status:"current"}
  ]};
  const result=buildRelationshipMapLayout(data);
  expect(result.preferredOrganization.get("P")).toBe("B");expect(result.validEdges).toHaveLength(2);
 });
 it("is independent of API row order and does not mutate saved data",()=>{
  const before=JSON.stringify(sample);
  const a=buildRelationshipMapLayout(sample),b=buildRelationshipMapLayout({...sample,nodes:[...sample.nodes].reverse()});
  for(const [id,position] of a.positions)expect(b.positions.get(id)).toEqual(position);
  expect(JSON.stringify(sample)).toBe(before);
 });
 it("handles cycles, missing endpoints, and organizations without members",()=>{
  const result=buildRelationshipMapLayout({nodes:[org("A"),org("B"),person("P")],edges:[
   {id:"a",source:"A",target:"B",kind:"organization_parent"},{id:"b",source:"B",target:"A",kind:"organization_parent"},
   {id:"missing",source:"P",target:"absent",kind:"affiliation"}
  ]});
  expect(result.positions.size).toBe(3);expect(result.validEdges).toHaveLength(2);
  expect([...result.positions.values()].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))).toBe(true);
 });
 it("shows people-only graphs without empty organization columns",()=>{
  const p=buildRelationshipMapLayout({nodes:[person("A"),person("B")],edges:[]}).positions;
  expect(p.get("A")!.x).toBe(0);expect(p.get("B")!.y).toBe(0);
 });
 it("focuses exact saved connections and searches alternate-language names",()=>{
  const data={...sample,nodes:sample.nodes.map(node=>node.id==="A"?{...node,localizedLabels:{ja:"検証用氏名"}}:node)};
  const result=relationshipMapFocus(data,"検証用");
  expect([...result.matches]).toEqual(["A"]);expect(result.visible.has("GSPS")).toBe(true);expect(result.visible.has("SPSE")).toBe(false);
  expect(relationshipMapFocus(data,"No such person").matches.size).toBe(0);
 });
});
