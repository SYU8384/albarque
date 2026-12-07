import {beforeEach,describe,it,expect,vi} from "vitest";
import {render,waitFor} from "@testing-library/react";
const mocks=vi.hoisted(()=>({detail:vi.fn(),path:"/proposals",params:new URLSearchParams()}));
vi.mock("next/navigation",()=>({usePathname:()=>mocks.path,useSearchParams:()=>mocks.params}));
vi.mock("@/lib/api/approvals",()=>({getApprovalDetail:mocks.detail}));
vi.mock("./ApprovalInbox",()=>({ApprovalInbox:()=> <div>Work Proposal review</div>}));
import {LegacyReviewRedirect} from "./LegacyReviewRedirect";
beforeEach(()=>{mocks.detail.mockReset();mocks.path="/proposals";mocks.params=new URLSearchParams();});
describe("legacy contextual review links",()=>{
 it("opens old packet links in their owning tab",async()=>{window.history.replaceState(null,"","/proposals?packet=p");mocks.params=new URLSearchParams("packet=p");mocks.detail.mockResolvedValue({proposal:{mutations:[{kind:"create_contact"}]}});render(<LegacyReviewRedirect/>);await waitFor(()=>expect(window.location.pathname).toBe("/relationships"));expect(window.location.search).toContain("review=p");});
 it("keeps work Proposals on the available legacy host",async()=>{window.history.replaceState(null,"","/proposals?review=p&reviewKind=proposal");mocks.params=new URLSearchParams("review=p&reviewKind=proposal");mocks.detail.mockResolvedValue({proposal:{mutations:[{kind:"create_task"}]}});render(<LegacyReviewRedirect/>);await waitFor(()=>expect(document.body.textContent).toContain("Work Proposal review"));expect(window.location.pathname).toBe("/proposals");});
 it("sends bare legacy routes to Manager",async()=>{window.history.replaceState(null,"","/proposals");render(<LegacyReviewRedirect/>);await waitFor(()=>expect(window.location.pathname).toBe("/manager"));});
 it("does not redirect another active tab from a cached hidden surface",async()=>{mocks.path="/work";window.history.replaceState(null,"","/work?review=p");render(<LegacyReviewRedirect/>);await new Promise(resolve=>setTimeout(resolve,10));expect(mocks.detail).not.toHaveBeenCalled();expect(window.location.pathname).toBe("/work");});
});
