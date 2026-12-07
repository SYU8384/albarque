import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { OutgoingMailSettingsPanel } from "./OutgoingMailSettingsPanel";
import type { MailAccount } from "@/lib/email-accounts";

const mailbox: MailAccount = {id:"mb",email:"owner@example.org",provider:"gmail",transport:"gmail_api",status:"connected",sync_actions:false,import_since:"2026-01-01",last_sync_at:null,retry_at:null,last_error:null,generation:1};
const profile = {id:"server",name:"Company relay",hostname:"mail.example.org",port:587,revision:"revision",enabled:true,verified_at:"2026-01-01"};
const identity = {id:"sender",display_name:"Help Desk",email:"help@example.org",account_id:"mb",profile_id:"server",reply_to:"",signature:"Help Desk",preferred:true,enabled:true,ownership_verified_at:"2026-01-01",accepted_revision:"revision"};
function open(options: { withIdentity?: boolean; failVerification?: boolean; needsConfirmation?: boolean; failFirstCode?: boolean } = {}) {
  const calls: Record<string,unknown>[] = [];
  vi.stubGlobal("fetch",vi.fn(async (url:string, init?:RequestInit)=>{
    if(init?.method==="POST"){
      const request=JSON.parse(String(init.body)); calls.push(request);
      if(options.failVerification && request.action==="verifyProfile") return Response.json({error:"Authentication failed."},{status:409});
      if(options.failFirstCode && request.action==="challenge" && calls.length===1) return Response.json({error:"Code could not be sent."},{status:409});
      return Response.json({id:"new"});
    }
    if(url.endsWith("/senders"))return Response.json({groups:[{accountId:"mb",accountEmail:mailbox.email,senders:[
      {email:mailbox.email,isPrimary:true,verified:true,displayName:"Owner"},
      {email:"help@example.org",displayName:"Help Desk",isPrimary:false,verified:true}
    ]}]});
    const verified_at = options.failVerification && calls.length ? null : profile.verified_at;
    return Response.json({profiles:[{...profile, verified_at}],identities:options.needsConfirmation ? [{...identity,ownership_verified_at:null,accepted_revision:null}] : options.withIdentity ? [identity] : []});
  }));
  renderWithIntl(<OutgoingMailSettingsPanel accounts={[mailbox]} />);
  return calls;
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
it("keeps immutable sender fields while editing presentation and outgoing profile settings",async()=>{
  const calls=open({withIdentity:true});
  expect(await screen.findByRole("region", { name: "Outgoing servers (SMTP)" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Sending identities" })).toBeVisible();
  expect(screen.getByText(/Ready to send/)).toBeVisible();
  expect(screen.queryByText(/Provider accepted sender check/)).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem",{name:"Edit identity"})).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button",{name:"help@example.org actions"}));
  expect(screen.getByText(/Provider accepted sender check/)).toBeVisible();
  fireEvent.click(screen.getByRole("menuitem",{name:"Edit identity"}));
  expect(screen.getByLabelText("Sender address")).toHaveAttribute("readonly");
  expect(screen.getByLabelText("Incoming mailbox")).toBeDisabled();
  expect(screen.getByLabelText("Outgoing SMTP server")).toHaveValue("server");
  fireEvent.change(screen.getByLabelText("Display name"),{target:{value:"Support"}});
  fireEvent.click(screen.getByRole("button",{name:"Save identity"}));
  await waitFor(()=>expect(calls).toEqual([{action:"editIdentity",id:"sender",displayName:"Support",replyTo:"",signature:"Help Desk",profileId:"server",preferred:true}]));
});
it("requests the confirmation code on the first click and shows retry results beside the identity", async () => {
  const calls = open({ needsConfirmation: true, failFirstCode: true });
  const trigger = await screen.findByRole("button", { name: "Confirm address" });
  fireEvent.click(trigger);
  expect(await screen.findByText("Code could not be sent.")).toBeVisible();
  expect(trigger).not.toBeVisible();
  expect(calls).toEqual([{ action: "challenge", id: "sender" }]);
  fireEvent.click(screen.getByRole("button", { name: "Send code again" }));
  expect(await screen.findByText("Check the sender inbox for the confirmation code.")).toBeVisible();
  const code = screen.getByLabelText("Confirmation code");
  expect(code).toHaveFocus();
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm code" }));
  await waitFor(() => expect(calls).toEqual([
    { action: "challenge", id: "sender" },
    { action: "challenge", id: "sender" },
    { action: "confirm", id: "sender", code: "123456" },
  ]));
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("requests confirmation before deleting an identity",async()=>{
  const calls=open({withIdentity:true});
  const confirm=vi.spyOn(window,"confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const menu=await screen.findByRole("button",{name:"help@example.org actions"});
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("menuitem",{name:"Delete identity"})); expect(calls).toEqual([]);
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("menuitem",{name:"Delete identity"})); expect(confirm).toHaveBeenCalledTimes(2);
  await waitFor(()=>expect(calls).toEqual([{action:"deleteIdentity",id:"sender"}]));
});
it("refreshes provider verification status after failed authentication",async()=>{
  open({failVerification:true});
  fireEvent.click(await screen.findByRole("button",{name:"Company relay actions"}));
  fireEvent.click(screen.getByRole("menuitem",{name:"Verify connection"}));
  expect(await screen.findByText("Authentication failed.")).toBeVisible();
  expect(await screen.findByText(/Authentication unverified/)).toBeVisible();
});
it("prepopulates a Gmail alias and preserves its mailbox while selecting a shared SMTP server",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Find Gmail aliases"}));
  fireEvent.click(await screen.findByRole("button",{name:"Configure independent SMTP"}));
  expect(screen.getByLabelText("Display name")).toHaveValue("Help Desk");
  expect(screen.getByLabelText("Sender address")).toHaveValue("help@example.org");
  expect(screen.getByLabelText("Incoming mailbox")).toHaveValue("mb");
  fireEvent.change(screen.getByLabelText("Outgoing SMTP server"),{target:{value:"server"}});
  fireEvent.click(screen.getByRole("button",{name:"Save identity"}));
  await waitFor(()=>expect(calls).toEqual([expect.objectContaining({action:"createIdentity",accountId:"mb",profileId:"server",email:"help@example.org",preferred:true})]));
});
it("defaults to Custom SMTP and restores custom settings without carrying credentials across providers",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Add SMTP server"}));
  expect(screen.getByRole("combobox",{name:"Provider"})).toHaveDisplayValue("Custom SMTP");
  expect(screen.getByLabelText("SMTP hostname")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Profile name"),{target:{value:"Work mail"}});
  fireEvent.change(screen.getByLabelText("SMTP hostname"),{target:{value:"smtp.example.org"}});
  fireEvent.change(screen.getByLabelText("Encryption and port"),{target:{value:"587"}});
  fireEvent.change(screen.getByLabelText("SMTP username"),{target:{value:"support"}});
  fireEvent.change(screen.getByLabelText("SMTP password or API key"),{target:{value:"fixture-key"}});
  const provider=screen.getByRole("combobox",{name:"Provider"});
  fireEvent.change(provider,{target:{value:"resend"}});
  expect(screen.getByLabelText("API key")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("API key"),{target:{value:"resend-fixture-key"}});
  fireEvent.change(provider,{target:{value:"custom"}});
  expect(screen.getByLabelText("SMTP password or API key")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("SMTP password or API key"),{target:{value:"fixture-key"}});
  fireEvent.click(screen.getByRole("button",{name:"Save server"}));
  await waitFor(()=>expect(calls).toEqual([expect.objectContaining({action:"saveProfile",hostname:"smtp.example.org",port:"587",username:"support"})]));
});
it("applies the Resend preset without supplying a credential and only verifies on request",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Add SMTP server"}));
  fireEvent.change(screen.getByRole("combobox",{name:"Provider"}),{target:{value:"resend"}});
  expect(screen.getByText("Advanced").closest("details")).not.toHaveAttribute("open");
  expect(screen.getByLabelText("SMTP hostname")).toHaveValue("smtp.resend.com");
  expect(screen.getByLabelText("SMTP username")).toHaveValue("resend");
  expect(screen.getByLabelText("Encryption and port")).toHaveValue("465");
  expect(screen.getByLabelText("API key")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Profile name"),{target:{value:"Service"}});
  fireEvent.change(screen.getByLabelText("API key"),{target:{value:"fixture-secret"}});
  fireEvent.click(screen.getByRole("button",{name:"Save server"}));
  await waitFor(()=>expect(calls).toEqual([expect.objectContaining({action:"saveProfile",hostname:"smtp.resend.com",port:"465",password:"fixture-secret"})]));
  expect(screen.queryByDisplayValue("fixture-secret")).not.toBeInTheDocument();
});

it("saves edited Resend settings after Advanced is closed",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Add SMTP server"}));
  fireEvent.change(screen.getByLabelText("Provider"),{target:{value:"resend"}});
  const advanced=screen.getByText("Advanced");
  fireEvent.click(advanced);
  expect(screen.getByLabelText("Encryption and port")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Encryption and port"),{target:{value:"587"}});
  fireEvent.click(advanced);
  expect(advanced.closest("details")).not.toHaveAttribute("open");
  fireEvent.change(screen.getByLabelText("Profile name"),{target:{value:"Support"}});
  fireEvent.change(screen.getByLabelText("API key"),{target:{value:"fixture-key"}});
  fireEvent.click(screen.getByRole("button",{name:"Save server"}));
  await waitFor(()=>expect(calls).toEqual([expect.objectContaining({hostname:"smtp.resend.com",port:"587",username:"resend"})]));
});

it("restores the identity form after cancelling server creation without losing any fields",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Add sending identity"}));
  expect(screen.getByLabelText("Display name")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Display name"),{target:{value:"Customer Care"}});
  fireEvent.change(screen.getByLabelText("Sender address"),{target:{value:"care@example.org"}});
  fireEvent.change(screen.getByLabelText("Signature (optional)"),{target:{value:"Care Team"}});
  fireEvent.change(screen.getByLabelText("Outgoing SMTP server"),{target:{value:"server"}});
  const create=screen.getByRole("button",{name:"Create a server profile"});
  fireEvent.click(create);
  expect(screen.getByLabelText("Profile name")).toHaveFocus();
  expect(screen.queryByRole("button",{name:"Save identity"})).not.toBeInTheDocument();
  expect(document.querySelector("form form")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(create).toHaveFocus();
  expect(screen.getByLabelText("Display name")).toHaveValue("Customer Care");
  expect(screen.getByLabelText("Sender address")).toHaveValue("care@example.org");
  expect(screen.getByLabelText("Signature (optional)")).toHaveValue("Care Team");
  expect(screen.getByLabelText("Outgoing SMTP server")).toHaveValue("server");
  expect(calls).toEqual([]);
});
it("returns to the converted Gmail alias with the newly saved relay selected and focused",async()=>{
  const calls=open();
  fireEvent.click(await screen.findByRole("button",{name:"Find Gmail aliases"}));
  fireEvent.click(await screen.findByRole("button",{name:"Configure independent SMTP"}));
  fireEvent.click(screen.getByRole("button",{name:"Create a server profile"}));
  fireEvent.change(screen.getByRole("combobox",{name:"Provider"}),{target:{value:"resend"}});
  fireEvent.change(screen.getByLabelText("Profile name"),{target:{value:"Second relay"}});
  fireEvent.change(screen.getByLabelText("API key"),{target:{value:"fixture-key"}});
  fireEvent.click(screen.getByRole("button",{name:"Save server"}));
  const relay=await screen.findByRole("combobox",{name:"Outgoing SMTP server"});
  expect(relay).toHaveFocus();
  expect(relay).toHaveValue("new");
  expect(screen.getByLabelText("Incoming mailbox")).toHaveValue("mb");
  expect(screen.getByLabelText("Sender address")).toHaveValue("help@example.org");
  fireEvent.click(screen.getByRole("button",{name:"Save identity"}));
  await waitFor(()=>expect(calls[1]).toMatchObject({action:"createIdentity",profileId:"new",accountId:"mb"}));
});

it("clears a failed load after refreshing successfully", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ profiles: [], identities: [] })));
  renderWithIntl(<OutgoingMailSettingsPanel accounts={[mailbox]} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load outgoing settings.");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("region", { name: "Outgoing servers (SMTP)" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
