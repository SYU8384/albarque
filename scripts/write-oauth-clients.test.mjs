// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fillClients } from "./write-oauth-clients.mjs";

const empty = { google: { clientId: "", clientSecret: "" }, microsoft: { clientId: "" } };

describe("fillClients", () => {
  it("fills the registrations from the environment", () => {
    expect(fillClients(empty, { GOOGLE_CLIENT_ID: " g ", GOOGLE_CLIENT_SECRET: "s", MICROSOFT_CLIENT_ID: "m" })).toEqual({
      google: { clientId: "g", clientSecret: "s" },
      microsoft: { clientId: "m" }
    });
  });

  it("keeps the file's values when the environment has none", () => {
    const committed = { google: { clientId: "g", clientSecret: "s" }, microsoft: { clientId: "m" } };
    // GitHub Actions passes a missing secret as an empty string.
    expect(fillClients(committed, { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" })).toEqual(committed);
  });

  it("refuses half a Google registration", () => {
    expect(() => fillClients(empty, { GOOGLE_CLIENT_ID: "g" })).toThrow(/both/);
  });
});
