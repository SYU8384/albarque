import { describe, expect, it } from "vitest";
import { mailStatusExclusionPlacement, replacementMailStatus } from "./mail-status-exclusions";

describe("mail status exclusions", () => {
  it("moves each excluded status to its nearest allowed one", () => {
    expect(replacementMailStatus("suggestions", ["suggestions"])).toBe("important");
    expect(replacementMailStatus("important", ["important"])).toBe("fyi");
    expect(replacementMailStatus("waiting", ["waiting"])).toBe("important");
    expect(replacementMailStatus("fyi", ["fyi"])).toBe("important");
    expect(replacementMailStatus("done", ["done"])).toBe("fyi");
  });

  it("skips statuses that are also excluded and gives up when none is left", () => {
    expect(replacementMailStatus("suggestions", ["suggestions", "important"])).toBe("fyi");
    expect(replacementMailStatus("suggestions", ["suggestions", "important", "fyi"])).toBeUndefined();
  });

  it("leaves allowed statuses, Spam and Trash alone", () => {
    expect(replacementMailStatus("fyi", ["suggestions"])).toBeUndefined();
    expect(replacementMailStatus("spam", ["suggestions"])).toBeUndefined();
    expect(replacementMailStatus("trash", ["suggestions"])).toBeUndefined();
  });

  it("reads the proposal over the stored placement", () => {
    expect(mailStatusExclusionPlacement({
      stored: { queue: "fyi", disposition: "inbox" },
      proposed: { queue: "needs_reply" },
      excluded: ["suggestions"],
    })).toEqual({ from: "suggestions", to: "important", queue: "review", disposition: "inbox" });
    expect(mailStatusExclusionPlacement({
      stored: { queue: "needs_reply", disposition: "inbox" },
      proposed: { queue: "fyi" },
      excluded: ["suggestions"],
    })).toBeUndefined();
    expect(mailStatusExclusionPlacement({
      stored: { queue: "fyi", disposition: "inbox" },
      proposed: { disposition: "archived" },
      excluded: ["done"],
    })).toEqual({ from: "done", to: "fyi", queue: "fyi", disposition: "inbox" });
  });
});
