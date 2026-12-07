import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/types";
import { UpdatesMessageActions } from "./UpdatesMessageActions";
vi.mock("next-intl", () => ({useTranslations:()=> (key:string)=>key}));
vi.mock("./UpdatesContextActions",()=>({UpdatesContextActions:()=> <button>Work actions</button>}));
vi.mock("./EmailSourcePreviewSheet",()=>({EmailSourcePreviewSheet:({emailId,onBack}:any)=> <div role="dialog"><span>{emailId}</span><button onClick={onBack}>Close</button></div>}));
afterEach(cleanup);
const message:ChatMessage={id:"h",role:"assistant",body:"Update",proactive:{eventId:"event",sourceMessageId:"primary",sender:"Office",receivedAt:"2026-10-20",highlight:{kind:"attention",summary:"Update",significance:"Context",nextStep:"Check source",replyAppropriate:false,evidence:[{messageId:"primary",quote:"Primary evidence"},{messageId:"thread",quote:"Thread evidence"}],sourceReferences:[{messageId:"thread",label:"His follow-up email"}]}}};
it("opens the referenced evidence source and restores its trigger",()=>{
 render(<UpdatesMessageActions message={message} dismissed={false}/>);
 const link=screen.getByRole("button",{name:"His follow-up email"});fireEvent.click(link);
 expect(screen.getByRole("dialog")).toHaveTextContent("thread");fireEvent.click(screen.getByRole("button",{name:"Close"}));expect(link).toHaveFocus();
 expect(screen.queryByRole("button",{name:"notImportant"})).toBeNull();
});
it("falls back to primary email for absent or invalid references",()=>{
 const legacy={...message,proactive:{...message.proactive!,highlight:{...message.proactive!.highlight!,sourceReferences:[{messageId:"foreign",label:"Foreign"}]}}};
 render(<UpdatesMessageActions message={legacy} dismissed/>);fireEvent.click(screen.getByRole("button",{name:"viewEmail"}));expect(screen.getByRole("dialog")).toHaveTextContent("primary");expect(screen.queryByText("Work actions")).toBeNull();expect(screen.getByText("dismissed")).toBeVisible();
});
