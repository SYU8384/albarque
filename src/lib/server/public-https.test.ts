// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
const state = vi.hoisted(() => ({ answers: [{ address: "1.1.1.1", family: 4 }], options: undefined as any, requests: 0, oversized: false }));
vi.mock("node:dns/promises", () => ({ lookup: async () => state.answers }));
vi.mock("node:https", () => ({ request: (_url: unknown, options: any, callback: any) => {
  state.options = options; state.requests++;
  const req: any = new EventEmitter(); req.destroy = (error: Error) => req.emit("error", error);
  req.end = () => { const res: any = new EventEmitter(); res.statusCode = 200; res.headers = { "content-type": "text/plain" }; res.destroy = () => {}; callback(res); queueMicrotask(() => { res.emit("data", Buffer.from(state.oversized ? "x".repeat(30) : "proof")); res.emit("end"); }); }; return req;
} }));
import { readPublicHttps } from "./public-https";
beforeEach(() => { state.answers = [{ address: "1.1.1.1", family: 4 }]; state.requests = 0; state.oversized = false; });
it("pins both DNS callback forms to the validated IP while retaining TLS hostname verification", async () => {
  expect(await (await readPublicHttps("https://proof.example/profile")).text()).toBe("proof");
  state.answers = [{ address: "127.0.0.1", family: 4 }];
  const callback = vi.fn(); state.options.lookup("proof.example", { all: true }, callback);
  expect(callback).toHaveBeenCalledWith(null, [{ address: "1.1.1.1", family: 4 }]);
  callback.mockReset(); state.options.lookup("proof.example", {}, callback);
  expect(callback).toHaveBeenCalledWith(null, "1.1.1.1", 4);
  expect(state.options.servername).toBe("proof.example"); expect(state.options.rejectUnauthorized).not.toBe(false);
});
it("rejects private answers and nonstandard ports before opening a socket", async () => {
  state.answers = [{ address: "127.0.0.1", family: 4 }];
  await expect(readPublicHttps("https://proof.example/")).rejects.toThrow("public addresses");
  await expect(readPublicHttps("https://proof.example:8443/")).rejects.toThrow("port 443");
  expect(state.requests).toBe(0);
});
it("bounds streamed bodies", async () => { state.oversized = true; await expect(readPublicHttps("https://proof.example/", { maxBytes: 10 })).rejects.toThrow("too large"); });
