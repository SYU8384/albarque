import {expect,it,vi} from "vitest";
const rpc = vi.hoisted(()=>vi.fn());
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({rpc})}));
import {searchKnowledgeFilePassages} from "./knowledge-file-context";
it("finds a CV for a job search, excludes unrelated files and preserves passage locations",async()=>{
 rpc.mockResolvedValue({data:[{id:"a",title:"Academic CV.pdf",sections:[{location:"Page 2",text:"Urban studies"}]},{id:"b",title:"Travel.pdf",sections:[{location:"Page 1",text:"Rail tickets"}]}]});
 expect(await searchKnowledgeFilePassages("owner","研究職の公募")).toEqual([{id:"a",title:"Academic CV.pdf",text:"Page 2: Urban studies"}]);
 expect(rpc).toHaveBeenCalledWith("om_find_knowledge_files",expect.objectContaining({p_user:"owner",p_career:true}));
});
