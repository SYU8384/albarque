import type { KnowledgeFilesTransport } from "@/lib/knowledge-files";

export const guideKnowledgeFileId = "11111111-1111-4111-8111-111111111111";
export function createGuideKnowledgeFiles(locale: string): KnowledgeFilesTransport {
  const text = locale === "ja" ? "比較都市論、住宅制度、大学での教育経験。" : locale === "zh-CN" ? "比较城市研究、住房制度及大学教学经验。" : "Comparative urbanism, housing systems and university teaching experience.";
  const title = "Academic CV.docx";
  function check(id:string) { if (id !== guideKnowledgeFileId) throw new Error("Example file unavailable"); }
  return {
    list: async () => ({files:[{id:guideKnowledgeFileId,title,kind:"docx",truncated:false}]}),
    passages: async id => {check(id);return {sections:[{location:"Paragraph 1",text}]};},
    original: async id => {
      check(id);
      const {default:JSZip} = await import("jszip");
      const zip = new JSZip();
      zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Academic CV</w:t></w:r></w:p><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:body></w:document>');
      return zip.generateAsync({type:"blob",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
    },
    upload: async () => { throw new Error("Example file is read-only"); },
  };
}
