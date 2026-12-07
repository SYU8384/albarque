// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRoot } from "./app-root";

afterEach(() => vi.unstubAllEnvs());

describe("appRoot", () => {
  it("uses the folder the desktop server names, which can be inside app.asar", () => {
    vi.stubEnv("ALBARQUE_APP_DIR", "/opt/Albarque/resources/app.asar");
    expect(appRoot()).toBe("/opt/Albarque/resources/app.asar");
  });

  it("falls back to the working folder", () => {
    vi.stubEnv("ALBARQUE_APP_DIR", "");
    expect(appRoot()).toBe(process.cwd());
  });
});
