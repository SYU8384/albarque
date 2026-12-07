import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSubmissionIdentities } from "./submission-identity";

let counter: number;
const make = () => createSubmissionIdentities(() => "id-" + ++counter);
beforeEach(() => { counter = 0; sessionStorage.clear(); });

describe("an unconfirmed submission", () => {
  it("keeps its request ID while the same thing is submitted again", () => {
    const identities = make();
    expect(identities.identify("chat", "hello")).toBe("id-1");
    expect(identities.identify("chat", "hello")).toBe("id-1");
  });

  it("gets a new request ID as soon as it is something else", () => {
    const identities = make();
    identities.identify("chat", "hello");
    expect(identities.identify("chat", "hello again")).toBe("id-2");
    // Going back to the earlier text is a new submission, not the old one.
    expect(identities.identify("chat", "hello")).toBe("id-3");
  });

  it("keeps scopes apart", () => {
    const identities = make();
    expect(identities.identify("a", "same")).toBe("id-1");
    expect(identities.identify("b", "same")).toBe("id-2");
    expect(identities.identify("a", "same")).toBe("id-1");
  });

  it("is forgotten once the request is accepted", () => {
    const identities = make();
    identities.identify("chat", "hello");
    identities.settle("chat");
    expect(identities.peek("chat")).toBeUndefined();
    expect(identities.identify("chat", "hello")).toBe("id-2");
  });
});

describe("surviving a reload", () => {
  it("retries the saved identity for the same thing in a new instance", () => {
    expect(make().identify("chat", "hello", "key")).toBe("id-1");
    expect(make().identify("chat", "hello", "key")).toBe("id-1");
    expect(counter).toBe(1);
  });

  it("does not reuse a saved identity for something else", () => {
    make().identify("chat", "hello", "key");
    expect(make().identify("chat", "different", "key")).toBe("id-2");
    expect(JSON.parse(sessionStorage.getItem("key")!)).toEqual({ id: "id-2", signature: "different" });
  });

  it("ignores an unreadable or unrelated entry", () => {
    sessionStorage.setItem("key", "{not json");
    expect(make().identify("chat", "hello", "key")).toBe("id-1");
    sessionStorage.setItem("other", JSON.stringify({ signature: "hello", id: 7 }));
    expect(make().identify("chat", "hello", "other")).toBe("id-2");
  });

  it("forgets the saved identity when the request is accepted", () => {
    const identities = make();
    identities.identify("chat", "hello", "key");
    identities.settle("chat", "key");
    expect(sessionStorage.getItem("key")).toBeNull();
    expect(make().identify("chat", "hello", "key")).toBe("id-2");
  });

  it("works without storage", () => {
    const failing = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const reading = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      const identities = make();
      expect(identities.identify("chat", "hello", "key")).toBe("id-1");
      expect(identities.identify("chat", "hello", "key")).toBe("id-1");
      expect(() => identities.settle("chat", "key")).not.toThrow();
    } finally { failing.mockRestore(); reading.mockRestore(); }
  });
});

describe("a scope that is renamed", () => {
  it("holds one identity under both names until the request is accepted, and saves it on request", () => {
    const identities = make();
    identities.identify("new-chat:", "hello");
    identities.share("new-chat:", "chat:42");
    expect(identities.peek("chat:42")).toEqual(identities.peek("new-chat:"));
    identities.keep("chat:42", "admission:42");
    expect(JSON.parse(sessionStorage.getItem("admission:42")!)).toEqual({ id: "id-1", signature: "hello" });
    identities.settle(["chat:42", "new-chat:"], "admission:42");
    expect(identities.peek("chat:42")).toBeUndefined();
    expect(identities.peek("new-chat:")).toBeUndefined();
    expect(sessionStorage.getItem("admission:42")).toBeNull();
  });

  it("ignores sharing or keeping a scope that holds nothing", () => {
    const identities = make();
    identities.share("none", "other");
    identities.keep("none", "key");
    expect(identities.peek("other")).toBeUndefined();
    expect(sessionStorage.getItem("key")).toBeNull();
  });
});
