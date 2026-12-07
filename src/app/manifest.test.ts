import { describe, expect, it } from "vitest";
import manifest from "./manifest";

describe("Albarque web manifest", () => {
  it("declares the canonical Android TWA as a related application", () => {
    expect(manifest().related_applications).toEqual([
      {
        platform: "play",
        id: "com.albarque.app",
        url: "https://play.google.com/store/apps/details?id=com.albarque.app"
      }
    ]);
  });
});
