import { expect, it } from "vitest";
import { mailOAuthClient, mailOAuthClientFields } from "./mail-oauth-client";

it("needs an ID and a secret for the hosted service", () => {
  expect(mailOAuthClient("gmail", { GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s" })).toEqual({ clientId: "g", clientSecret: "s" });
  expect(mailOAuthClient("gmail", { GOOGLE_CLIENT_ID: "g" })).toBeNull();
  expect(mailOAuthClient("outlook", { MICROSOFT_CLIENT_ID: "m" })).toBeNull();
  expect(mailOAuthClient("outlook", { MICROSOFT_CLIENT_ID: "m", MICROSOFT_CLIENT_SECRET: "x" })).toEqual({ clientId: "m", clientSecret: "x" });
});

it("signs in to Outlook from the desktop app as a public client, never sending a secret", () => {
  const client = mailOAuthClient("outlook", { ALBARQUE_DESKTOP: "1", MICROSOFT_CLIENT_ID: "m", MICROSOFT_CLIENT_SECRET: "left-over" });
  expect(client).toEqual({ clientId: "m" });
  expect(mailOAuthClientFields(client!)).toEqual({ client_id: "m" });
});

it("still sends Google's desktop client secret, which Google requires", () => {
  const client = mailOAuthClient("gmail", { ALBARQUE_DESKTOP: "1", GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s" });
  expect(mailOAuthClientFields(client!)).toEqual({ client_id: "g", client_secret: "s" });
  expect(mailOAuthClient("gmail", { ALBARQUE_DESKTOP: "1", GOOGLE_CLIENT_ID: "g" })).toBeNull();
});

it("is not set up without an ID", () => {
  expect(mailOAuthClient("outlook", { ALBARQUE_DESKTOP: "1" })).toBeNull();
  expect(mailOAuthClient("gmail", { GOOGLE_CLIENT_ID: "  ", GOOGLE_CLIENT_SECRET: "s" })).toBeNull();
});
