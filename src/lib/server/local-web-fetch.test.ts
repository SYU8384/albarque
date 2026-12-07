// @vitest-environment node
import { createServer, type Server } from "node:http";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchPublicPage, isFetchableUrl, isNonPublicAddress, pageText, type Resolver } from "./local-web-fetch";

describe("isNonPublicAddress", () => {
  it("refuses this computer, private networks and reserved ranges", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
      "::1", "::", "fd00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "not-an-ip"]) {
      expect(isNonPublicAddress(address), address).toBe(true);
    }
  });
  it("allows public addresses", () => {
    for (const address of ["93.184.216.34", "1.1.1.1", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isNonPublicAddress(address), address).toBe(false);
    }
  });
});

describe("isFetchableUrl", () => {
  it("takes public http(s) addresses only", () => {
    expect(isFetchableUrl("https://example.com/page?q=1")).toBe(true);
    for (const url of ["file:///etc/passwd", "ftp://example.com", "https://user:pw@example.com", "http://localhost:3000", "http://printer.local", "http://intranet", "http://127.0.0.1", "http://[::1]/", "http://192.168.0.1/admin", "not a url"]) {
      expect(isFetchableUrl(url), url).toBe(false);
    }
  });
});

describe("pageText", () => {
  it("keeps the title and the readable text, and drops scripts and navigation", () => {
    const { title, text } = pageText("<html><head><title>Call &amp; deadline</title><style>p{}</style></head><body><nav>Home Menu</nav><script>alert(1)</script><h1>Grant call</h1><p>Apply by 1&nbsp;March.</p><svg><text>logo</text></svg></body></html>");
    expect(title).toBe("Call & deadline");
    expect(text).toContain("Grant call");
    expect(text).toContain("Apply by 1 March.");
    for (const gone of ["alert", "Home Menu", "logo", "p{}"]) expect(text).not.toContain(gone);
  });
});

describe("fetchPublicPage", () => {
  let server: Server;
  let port = 0;
  // The test server is on this computer; this resolver lets the fixture name reach it.
  const fixture: Resolver = { resolve: async () => [{ address: "127.0.0.1", family: 4 }], isPublic: () => true };
  const signal = () => AbortSignal.timeout(5_000);
  const at = (path: string) => `http://pages.example.com:${port}${path}`;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = request.url ?? "/";
      if (path === "/page") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" });
        return response.end(zlib.gzipSync("<title>Fixture</title><p>Hello from the fixture page.</p>"));
      }
      if (path === "/moved") { response.writeHead(302, { location: "/page" }); return response.end(); }
      if (path === "/to-local") { response.writeHead(302, { location: "http://127.0.0.1/admin" }); return response.end(); }
      if (path === "/loop") { response.writeHead(302, { location: "/loop" }); return response.end(); }
      if (path === "/latin1") { response.writeHead(200, { "content-type": "text/plain; charset=iso-8859-1" }); return response.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); }
      if (path === "/pdf") { response.writeHead(200, { "content-type": "application/pdf" }); return response.end("%PDF"); }
      if (path === "/long") { response.writeHead(200, { "content-type": "text/plain" }); return response.end("x".repeat(5_000)); }
      response.writeHead(503); response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("reads a compressed page and follows a redirect", async () => {
    const page = await fetchPublicPage({ url: at("/moved"), maxChars: 1_000, signal: signal(), resolver: fixture });
    expect(page).toMatchObject({ url: at("/page"), title: "Fixture", text: "Hello from the fixture page.", truncated: false, status: 200 });
  });

  it("decodes the page's character set and cuts long text", async () => {
    expect((await fetchPublicPage({ url: at("/latin1"), maxChars: 1_000, signal: signal(), resolver: fixture })).text).toBe("café");
    expect(await fetchPublicPage({ url: at("/long"), maxChars: 1_000, signal: signal(), resolver: fixture })).toMatchObject({ truncated: true, text: "x".repeat(1_000) });
  });

  it("refuses a name that resolves to this computer or the local network", async () => {
    const rebinding: Resolver = { resolve: async () => [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }], isPublic: (address) => !isNonPublicAddress(address) };
    await expect(fetchPublicPage({ url: at("/page"), maxChars: 1_000, signal: signal(), resolver: rebinding })).rejects.toMatchObject({ message: expect.stringContaining("not a public web address"), retryable: false });
  });

  it("refuses a redirect to a local address, and endless redirects", async () => {
    await expect(fetchPublicPage({ url: at("/to-local"), maxChars: 1_000, signal: signal(), resolver: fixture })).rejects.toMatchObject({ retryable: false });
    await expect(fetchPublicPage({ url: at("/loop"), maxChars: 1_000, signal: signal(), resolver: fixture })).rejects.toThrow(/too many times/);
  });

  it("applies an extra rule to every address on the way", async () => {
    const allow = (url: string) => !url.endsWith("/page");
    await expect(fetchPublicPage({ url: at("/moved"), maxChars: 1_000, signal: signal(), resolver: fixture, allow })).rejects.toThrow(/not a public web address/);
  });

  it("refuses files that aren't text, and reports server errors as worth retrying", async () => {
    await expect(fetchPublicPage({ url: at("/pdf"), maxChars: 1_000, signal: signal(), resolver: fixture })).rejects.toMatchObject({ retryable: false, message: expect.stringContaining("application/pdf") });
    await expect(fetchPublicPage({ url: at("/missing"), maxChars: 1_000, signal: signal(), resolver: fixture })).rejects.toMatchObject({ retryable: true, message: expect.stringContaining("503") });
  });
});
