import { expect, it } from "vitest";
import { latestSupportedTextModel } from "./llm-model-defaults";
const models = (...ids: string[]) => ids.map((id) => ({ id, capabilities: ["text"] }));
it("prefers the newest stable MiniMax version over a stale runtime default", () => {
  expect(latestSupportedTextModel(models("MiniMax-M2.7", "MiniMax-M3", "MiniMax-M3.1-Flash"), "MiniMax-M3")?.id).toBe("MiniMax-M3.1-Flash");
});
it("compares numeric versions rather than lexicographic order for every provider", () => {
  expect(latestSupportedTextModel(models("vendor-v9", "vendor-v10", "vendor-v10.2"))?.id).toBe("vendor-v10.2");
  expect(latestSupportedTextModel(models("deepseek-v4-pro", "deepseek-v4.1-flash"))?.id).toBe("deepseek-v4.1-flash");
});
it("excludes preview and non-text models when a stable text model exists", () => {
  expect(latestSupportedTextModel([...models("vendor-v11-preview", "vendor-v10"), { id: "image-v20", capabilities: ["image"] }])?.id).toBe("vendor-v10");
});
it("uses an offered latest alias and never synthesizes missing model IDs", () => {
  expect(latestSupportedTextModel(models("vendor-v10", "vendor-latest"))?.id).toBe("vendor-latest");
  expect(latestSupportedTextModel([])).toBeUndefined();
  expect(latestSupportedTextModel(models("custom-a", "custom-b"), "custom-b")?.id).toBe("custom-b");
});
it("does not rank a dated older snapshot above a newer model generation", () => {
  expect(latestSupportedTextModel(models("claude-sonnet-4-20250514", "claude-sonnet-4-5"))?.id).toBe("claude-sonnet-4-5");
  expect(latestSupportedTextModel(models("deepseek-v4-flash", "deepseek-flash"))?.id).toBe("deepseek-flash");
});