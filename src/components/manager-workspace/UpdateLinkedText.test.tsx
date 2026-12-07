import {afterEach,expect,it,vi} from "vitest";
import {cleanup,render,screen} from "@testing-library/react";
import {UpdateLinkedText} from "./UpdateLinkedText";
import {UpdatesHighlight} from "./UpdatesHighlight";
import {ConnectedUpdateFinding} from "./ConnectedUpdateFinding";
import {UpdatesSecurityDigest} from "./UpdatesSecurityDigest";
import type {ChatMessage} from "@/lib/types";
import type {UpdateRelatedLink} from "@/lib/updates-related-links";
vi.mock("next-intl",()=>({useTranslations:()=> (key:string)=>key,useLocale:()=>"en"}));
afterEach(cleanup);
const link:UpdateRelatedLink={url:"https://security.vendor.com/notice",label:"Account protection guidance",placement:"nextStep",provenance:{kind:"source",sourceType:"email",sourceId:"mail",sourceVersion:"v1"},verifiedAt:"2026-10-31T00:00:00Z"};
const message:ChatMessage={id:"m",role:"assistant",body:"Account breach.",proactive:{eventId:"e",sourceMessageId:"mail",sender:"Vendor",receivedAt:"2026-10-31",highlight:{topic:"security",kind:"attention",summary:"The vendor confirmed a breach.",significance:"Your account data was affected.",nextStep:"Review the **account protection steps**.",replyAppropriate:false,evidence:[{messageId:"mail",quote:"A breach was confirmed."}],relatedLinks:[link]}}};
it("puts only validated structured links inside the relevant paragraph and keeps generated Markdown inert",()=>{
 const {container}=render(<UpdateLinkedText text={'Review the steps.\n\nUse the guidance. [Injected](https://evil.com)'} links={[link,{...link,url:"javascript:alert(1)",label:"Unsafe"}]} placement="nextStep"/>);
 const destination=screen.getByRole("link",{name:link.label});expect(destination.closest("p")).toHaveTextContent("Use the guidance.");
 expect(screen.queryByRole("link",{name:"Injected"})).toBeNull();expect(screen.getAllByRole("link")).toHaveLength(1);
 expect(destination).toHaveAttribute("target","_blank");expect(destination).toHaveAttribute("rel","noopener noreferrer");expect(destination).toHaveAttribute("referrerpolicy","no-referrer");expect(container.querySelectorAll("p")).toHaveLength(2);
});
it("renders contextual destinations in grouped security updates while retaining original-source controls",()=>{
 render(<UpdatesSecurityDigest messages={[message]} renderItem={m=><UpdatesHighlight message={m} busy={false} actions={<button>Original email</button>} onReply={()=>{}} onDraft={()=>{}}/>}/>);
 expect(screen.getByText("account protection steps").tagName).toBe("STRONG");
 expect(screen.getByRole("link",{name:link.label}).closest("p")).toHaveTextContent("Review the account protection steps.");expect(screen.getByRole("button",{name:"Original email"})).toBeVisible();
});
it("renders program and venue links with connected findings and retains their source preview",()=>{
 const m:ChatMessage={id:"event",role:"assistant",body:"Conference tomorrow.",updateFinding:{id:"finding",summary:"The conference starts **tomorrow**.",significance:"The program has been finalized.",nextStep:"Check how to get to the venue.",urgent:false,sources:[{type:"calendar",id:"c",version:"v1",title:"Event source",body:"Tomorrow",links:[],quotes:["Tomorrow"]}],relatedLinks:[{...link,url:"https://conference.org/program",label:"Final program",placement:"significance"},{...link,url:"https://conference.org/access",label:"Venue directions",placement:"nextStep"}]}};
 render(<ConnectedUpdateFinding message={m} onReply={()=>{}}/>);
 expect(screen.getByText("tomorrow").tagName).toBe("STRONG");
 expect(screen.getByRole("link",{name:"Final program"}).closest("p")).toHaveTextContent("The program has been finalized.");expect(screen.getByRole("link",{name:"Venue directions"}).closest("p")).toHaveTextContent("Check how to get to the venue.");expect(screen.getByRole("button",{name:"Event source"})).toBeVisible();
});
it("keeps legacy cards usable without related-link metadata",()=>{
 render(<UpdatesHighlight message={{...message,proactive:{...message.proactive!,highlight:{...message.proactive!.highlight!,relatedLinks:undefined}}}} busy={false} actions={<button>Original email</button>} onReply={()=>{}} onDraft={()=>{}}/>);
 expect(screen.queryByRole("link")).toBeNull();expect(screen.getByText("The vendor confirmed a breach.")).toBeVisible();
});

it("links the exact natural ticket phrase without appending a separate ticket call to action", () => {
 render(<UpdateLinkedText text="Your Fever ticket is for Candlelight." links={[{...link,label:"View tickets",anchorText:"Fever ticket",placement:"summary"}]} placement="summary" inlineOnly />);
 expect(screen.getByRole("link",{name:"Fever ticket"}).closest("p")).toHaveTextContent("Your Fever ticket is for Candlelight.");
 expect(screen.queryByRole("link",{name:"View tickets"})).toBeNull();
});
