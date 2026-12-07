// @vitest-environment node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseArgs } from "./run-with-env.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "run-with-env.mjs");

describe("run-with-env", () => {
  it("splits variables from the command", () => {
    expect(parseArgs(["A=1", "B=x=y", "--", "next", "build"])).toEqual({ env: { A: "1", B: "x=y" }, command: "next", commandArgs: ["build"] });
    expect(parseArgs(["EMPTY=", "--", "electron", "."]).env).toEqual({ EMPTY: "" });
  });

  it("refuses a missing command or a malformed variable", () => {
    expect(() => parseArgs(["A=1"])).toThrow(/Usage/);
    expect(() => parseArgs(["A=1", "--"])).toThrow(/Usage/);
    expect(() => parseArgs(["--", "next"])).toThrow(/Usage/);
    expect(() => parseArgs(["1A=1", "--", "next"])).toThrow(/NAME=value/);
  });

  it("runs the command with the variables and passes its exit code back", () => {
    const output = execFileSync(process.execPath, [script, "ALBARQUE_PROBE=seen", "--", "node", "-e", "\"console.log(process.env.ALBARQUE_PROBE)\""], { encoding: "utf8" });
    expect(output.trim()).toBe("seen");
    let status;
    try {
      execFileSync(process.execPath, [script, "A=1", "--", "node", "-e", "\"process.exit(3)\""], { stdio: "ignore" });
    } catch (error) {
      status = /** @type {{ status?: number }} */ (error).status;
    }
    expect(status).toBe(3);
  });
});
