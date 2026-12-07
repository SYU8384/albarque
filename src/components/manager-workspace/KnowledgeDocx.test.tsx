import { render, screen } from "@testing-library/react";
import JSZip from "jszip";
import { expect,it } from "vitest";
import { previewDocx } from "./KnowledgeDocx";

it("previews headings, list items and tables without embedding untrusted document controls",async()=>{
  const zip=new JSZip();
  zip.file("word/document.xml",'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Curriculum vitae</w:t></w:r></w:p><w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Teaching experience</w:t></w:r><w:del><w:r><w:t>Deleted</w:t></w:r></w:del></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Publications</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>');
  const data=await zip.generateAsync({type:"arraybuffer"});
  const blob=new Blob();
  Object.defineProperty(blob,"arrayBuffer",{value:async()=>data});
  render(<article>{await previewDocx(blob)}</article>);
  expect(screen.getByRole("heading",{name:"Curriculum vitae"})).toBeTruthy();
  expect(screen.getByText("• Teaching experience")).toBeTruthy();
  expect(screen.getByRole("cell",{name:"Publications"})).toBeTruthy();
  expect(screen.queryByText("Deleted")).toBeNull();
});
