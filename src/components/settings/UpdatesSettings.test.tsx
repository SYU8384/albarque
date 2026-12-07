import {afterEach,expect,it,vi} from "vitest";
import {fireEvent,screen,waitFor} from "@testing-library/react";
import {renderWithIntl} from "../../../tests/utils/renderWithIntl";
import {defaultUpdatesPreferences} from "@/lib/updates-policy";
import {UpdatesSettings} from "./UpdatesSettings";
afterEach(()=>vi.unstubAllGlobals());
it("saves source selection and all three language modes without changing history",async()=>{
 const fetch=vi.fn(async()=>new Response(JSON.stringify({preferences:defaultUpdatesPreferences,push:{webpush:false,fcm:false,publicKey:null}})));
 vi.stubGlobal("fetch",fetch);
 renderWithIntl(<UpdatesSettings/>,{locale:"en"});
 const mode=await screen.findByRole("combobox",{name:"Language for Activity history"});
 expect(mode).toHaveValue("product");
 fireEvent.change(mode,{target:{value:"source"}});expect(mode).toHaveValue("source");
 fireEvent.change(mode,{target:{value:"designated"}});
 fireEvent.change(screen.getByRole("combobox",{name:"A designated language"}),{target:{value:"Japanese"}});
 fireEvent.click(screen.getByRole("checkbox",{name:"Email"}));
 fireEvent.click(screen.getByRole("button",{name:"Save preferences"}));
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
 const body=JSON.parse((fetch.mock.calls[1] as unknown as [string,RequestInit])[1].body as string);
 expect(body).toMatchObject({languageMode:"designated",language:"ja"});
 expect(body.sources).not.toContain("email");
 expect(screen.getByText(/Language changes apply to future updates/)).toBeInTheDocument();
});
it("requires a successful load before preferences can be saved",async()=>{
 const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValueOnce(
  new Response(JSON.stringify({preferences:defaultUpdatesPreferences,push:{webpush:false,fcm:false,publicKey:null}}))
 );
 vi.stubGlobal("fetch",fetch);
 renderWithIntl(<UpdatesSettings/>,{locale:"en"});
 expect(await screen.findByRole("alert")).toBeVisible();
 expect(screen.queryByRole("button",{name:"Save preferences"})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("button",{name:"Try again"}));
 expect(await screen.findByRole("button",{name:"Save preferences"})).toBeEnabled();
});

it("does not request notification permission on load",async()=>{
 const requestPermission=vi.fn();vi.stubGlobal("Notification",{requestPermission});
 vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({preferences:defaultUpdatesPreferences,push:{webpush:false,fcm:false,publicKey:null}}))));
 renderWithIntl(<UpdatesSettings/>,{locale:"zh-CN"});
 await screen.findByRole("button",{name:"保存偏好"});
 expect(requestPermission).not.toHaveBeenCalled();
 expect(screen.getByRole("button",{name:"在此浏览器启用"})).toBeDisabled();
});
