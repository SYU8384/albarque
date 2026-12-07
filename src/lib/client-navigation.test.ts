import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigateClient } from "./client-navigation";

describe("navigateClient history state", () => {
  beforeEach(() => {
    window.history.replaceState({ source: "inbox" }, "", "/inbox");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores an explicit state object on a pushed Refine entry", () => {
    const pushState = vi.spyOn(window.history, "pushState");

    navigateClient("/inbox?refine=filters", {
      state: { albarqueOverlay: "inbox-refine" }
    });

    expect(window.location.pathname + window.location.search).toBe("/inbox?refine=filters");
    expect(pushState).toHaveBeenCalledWith(
      { albarqueOverlay: "inbox-refine" },
      "",
      "/inbox?refine=filters"
    );
  });

  it("preserves the current state during filter replacements", () => {
    const marker = { albarqueOverlay: "inbox-refine" };
    window.history.replaceState(marker, "", "/inbox?refine=filters");
    const replaceState = vi.spyOn(window.history, "replaceState");

    navigateClient("/inbox?refine=filters&flagged=true", {
      preserveState: true,
      replace: true
    });

    expect(window.location.pathname + window.location.search).toBe("/inbox?refine=filters&flagged=true");
    expect(replaceState).toHaveBeenCalledWith(
      marker,
      "",
      "/inbox?refine=filters&flagged=true"
    );
  });
});