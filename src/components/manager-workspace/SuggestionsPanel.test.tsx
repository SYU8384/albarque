import {beforeEach,expect,it,vi} from "vitest";
import {fireEvent,screen,act} from "@testing-library/react";
import {renderWithIntl} from "../../../tests/utils/renderWithIntl";
import {navigateClient} from "@/lib/client-navigation";
import {SuggestionsPanel} from "./SuggestionsPanel";
vi.mock("next/navigation",()=>({usePathname:()=>window.location.pathname,useSearchParams:()=>new URLSearchParams(window.location.search)}));
vi.mock("./ApprovalInbox",()=>({ApprovalInbox:()=> <p>Review queue</p>}));
beforeEach(()=>window.history.replaceState({},"","/relationships"));
it("opens a cold review link and can still be closed",()=>{
 window.history.replaceState({},"","/relationships?review=required-organization&reviewKind=proposal");
 renderWithIntl(<SuggestionsPanel destination="relationships"/>);
 expect(screen.getByRole("dialog",{name:"Suggestions"})).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Close"}));
 expect(screen.queryByRole("dialog",{name:"Suggestions"})).toBeNull();
});
it("reopens on a different review link reached through client navigation",()=>{
 renderWithIntl(<SuggestionsPanel destination="relationships"/>);
 expect(screen.queryByRole("dialog")).toBeNull();
 act(()=>navigateClient("/relationships?review=required-person&reviewKind=proposal"));
 expect(screen.getByRole("dialog",{name:"Suggestions"})).toBeVisible();
});
it("does not open an unrelated destination queue",()=>{
 window.history.replaceState({},"","/work?review=task");
 renderWithIntl(<SuggestionsPanel destination="relationships"/>);
 expect(screen.queryByRole("dialog")).toBeNull();
});
