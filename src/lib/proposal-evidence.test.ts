import {expect,it} from "vitest";
import {groupProposalEvidence} from "./proposal-evidence";
import type {ProposalSource} from "./types";
it("retains source provenance while grouping identical excerpts and keeps different mutations and values separate",()=>{
  const sources:ProposalSource[]=[
    {id:"s1",type:"email",sourceKey:"legacy:1",emailMessageId:"email",label:"Email",relation:"source"},
    {id:"s2",type:"email",sourceKey:"new:1",emailMessageId:"email",label:"Email",relation:"source"},
    {id:"s3",type:"note",sourceKey:"note:other",sourceId:"other",label:"Email",relation:"source"},
  ];
  const base={proposalId:"p",mutationId:"m",field:"role",excerpt:"TA",value:"TA"};
  const rows=[{...base,id:"e1",sourceId:"s1"},{...base,id:"e2",sourceId:"s2"},{...base,id:"e3",sourceId:"s3"},
    {...base,id:"e4",sourceId:"s1",mutationId:"other"},{...base,id:"e5",sourceId:"s1",value:"Professor"}];
  const grouped=groupProposalEvidence(sources,rows);
  expect(grouped.sources.map(g=>g.ids)).toEqual([["s1","s2"],["s3"]]);
  expect(grouped.fields).toHaveLength(3);
  expect(grouped.fields[0].sourceIds).toEqual(["s1","s2","s3"]);
  expect(grouped.fields[0].sources).toHaveLength(2);
  expect(sources).toHaveLength(3);expect(rows).toHaveLength(5);
});
