import { beforeEach, describe, expect, it, vi } from "vitest";
const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ ...dns, default: dns }));
import { isPublicMailAddress, resolveMailEndpoint, resolveMailEndpoints } from "./mail-network";
describe("mail endpoint boundary", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.1.1.1",
    "::1",
    "::ffff:127.0.0.1",
    "2001:db8::1",
    "198.18.0.1",
  ])("rejects non-public destination %s", (value) =>
    expect(isPublicMailAddress(value)).toBe(false),
  );
  it.each(["8.8.8.8", "2606:4700:4700::1111"])(
    "accepts public address %s",
    (address) => expect(isPublicMailAddress(address)).toBe(true),
  );
  it("pins the checked address and retains TLS servername", async () => {
    dns.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    expect(await resolveMailEndpoint("imap.example.com", 993, "imap")).toEqual({
      host: "8.8.8.8",
      servername: "imap.example.com",
      port: 993,
    });
  });
  it("rejects mixed public/private DNS responses", async () => {
    dns.lookup.mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(
      resolveMailEndpoint("imap.example.com", 993, "imap"),
    ).rejects.toThrow("public");
  });
  it.each([
    [25, "smtp"],
    [80, "smtp"],
    [465, "imap"],
  ] as const)("rejects unsupported port %s", async (port, protocol) => {
    await expect(
      resolveMailEndpoint("imap.example.com", port, protocol),
    ).rejects.toThrow("port");
    expect(dns.lookup).not.toHaveBeenCalled();
  });
});

it("retains distinct validated alternatives with IPv4 preference and the TLS identity",async()=>{
 dns.lookup.mockResolvedValue([{address:"2606:4700:4700::1111",family:6},{address:"8.8.8.8",family:4},{address:"8.8.8.8",family:4},{address:"1.1.1.1",family:4}]);
 expect(await resolveMailEndpoints("imap.example.com",993,"imap")).toEqual([
  {host:"8.8.8.8",port:993,servername:"imap.example.com"},
  {host:"1.1.1.1",port:993,servername:"imap.example.com"},
  {host:"2606:4700:4700::1111",port:993,servername:"imap.example.com"},
 ]);
});
