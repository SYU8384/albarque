import { describe, expect, it } from "vitest";
import { mergeSmtpSenderOptions, smtpSenderReadiness, suggestReplySender } from "./smtp-sender-options";
import { originalRecipientHints } from "./server/mail-recipient-hints";

const account = "receiving-mailbox";
const primary = {email:"me@example.org",displayName:"",isPrimary:true,isDefault:false,verified:true};
const profile = {id:"relay",enabled:true,verified_at:"today",revision:"r1"};
const identity = {id:"support",account_id:account,profile_id:profile.id,email:"support@example.org",
  display_name:"Support",enabled:true,ownership_verified_at:"today",preferred:true,accepted_revision:"r1"};
const alias = {...primary,email:identity.email,isPrimary:false};
const options = () => mergeSmtpSenderOptions(account,[primary],[identity],[profile]);

describe("SMTP readiness", () => {
  it.each([
    [identity, undefined, "server_disabled", false],
    [identity, { ...profile, enabled: false }, "server_disabled", true],
    [identity, { ...profile, verified_at: null }, "server_unverified", false],
    [{ ...identity, ownership_verified_at: null }, profile, "address_unconfirmed", true],
    [{ ...identity, accepted_revision: "r0", enabled: false }, profile, "provider_pending", false],
    [{ ...identity, enabled: false }, profile, "disabled", true],
    [identity, profile, "ready", true],
  ] as const)("keeps the picker aligned with effective sending readiness (%#)", (sender, server, status, accepted) => {
    expect(smtpSenderReadiness(sender, server)).toEqual({ status, accepted });
    expect(mergeSmtpSenderOptions(account, [primary], [sender], server ? [server] : [])[1].verified).toBe(status === "ready");
  });
});

describe("mailbox reply identity", () => {
  it("suggests the verified branded original recipient even with a personal Delivered-To copy", () => {
    const hints = originalRecipientHints([{name:"Delivered-To",value:primary.email},{key:"X-Original-To",value:"Support <SUPPORT@example.org>"}]);
    expect(suggestReplySender(primary.email,options(),hints)).toMatchObject({fromEmail:identity.email,smtpIdentityId:identity.id,smtpIdentityIds:{[identity.email]:identity.id}});
  });
  it("does not treat From, Reply-To, other owners' addresses, or the incoming author's address as routing authority", () => {
    const hints = originalRecipientHints([{name:"From",value:identity.email},{name:"Reply-To",value:identity.email}]);
    const choices = mergeSmtpSenderOptions("another-mailbox",[primary],[identity],[profile]);
    expect(hints).toEqual([]);
    expect(suggestReplySender(primary.email,choices,[identity.email])).toMatchObject({fromEmail:primary.email,smtpIdentityIds:{}});
  });
  it("asks for a choice when several aliases match, even when one is disabled", () => {
    const privacy = {...identity,id:"privacy",email:"privacy@example.org",enabled:false};
    const choices = mergeSmtpSenderOptions(account,[primary],[identity,privacy],[profile]);
    const result = suggestReplySender(primary.email,choices,[identity.email,privacy.email]);
    expect(result.fromEmail).toBeNull();
    expect(result.senders).not.toContain(privacy.email);
  });
  it.each([{enabled:false},{ownership_verified_at:null},{accepted_revision:"replaced"}])("blocks a matched unusable branded sender %o", override => {
    const choices = mergeSmtpSenderOptions(account,[primary,alias],[{...identity,...override}],[profile]);
    expect(suggestReplySender(primary.email,choices,[identity.email])).toMatchObject({fromEmail:null,smtpIdentityIds:{}});
  });
  it("retains the Gmail alias for duplicate addresses with a Gmail transport preference", () => {
    const choices = mergeSmtpSenderOptions(account,[primary,alias],[{...identity,preferred:false}],[profile]);
    expect(choices).toEqual([primary,alias]);
    expect(suggestReplySender(primary.email,choices,[alias.email])).toMatchObject({fromEmail:alias.email,smtpIdentityIds:{}});
  });
  it("supports independent SMTP during a Gmail alias lookup failure and requires a choice otherwise", () => {
    expect(suggestReplySender(primary.email,options(),[identity.email],true).smtpIdentityId).toBe(identity.id);
    expect(suggestReplySender(primary.email,options(),["unknown@example.org"],true).fromEmail).toBeNull();
  });
  it("keeps a non-preferred SMTP transport available for explicit selection when Gmail discovery fails", () => {
    const choices = mergeSmtpSenderOptions(account,[primary],[{...identity,preferred:false}],[profile]);
    const result = suggestReplySender(primary.email,choices,[identity.email],true);
    expect(result.fromEmail).toBeNull();
    expect(result.smtpIdentityId).toBeUndefined();
    expect(result.senders).toContain(identity.email);
    expect(result.smtpIdentityIds).toEqual({[identity.email]:identity.id});
    expect(suggestReplySender(primary.email,choices,[identity.email],false).smtpIdentityId).toBe(identity.id);
  });
  it("bounds and sanitizes forwarding hints including repeated RFC recipient headers", () => {
    expect(originalRecipientHints([{key:"original-recipient",value:"rfc822; Support@Example.ORG"},
      {key:"X-Forwarded-To",value:"support@example.org, contact@example.org"},
      {key:"delivered-to",value:"bad@example.org\r\nBcc: personal@example.org"}])).toEqual([identity.email,"contact@example.org"]);
    expect(originalRecipientHints(Array.from({length:50},(_,i)=>({key:"x-original-to",value:i+"@example.org"})))).toHaveLength(32);
  });
});
