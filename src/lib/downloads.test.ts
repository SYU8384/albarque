import { File as NodeFile } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserDownloadPreview, downloadPercent, safeDownloadName, streamDownload } from "./downloads";
const writer = () => ({ write: vi.fn(async (_chunk: Uint8Array) => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) });
describe("download streaming", () => {
  it.each(["gzip", "br", "deflate"])("saves decoded %s bodies without comparing encoded transport length", async encoding => {
    const output = writer(), progress = vi.fn();
    await streamDownload(new Response("A".repeat(10000), { headers: { "Content-Encoding": encoding, "Content-Length": "46" } }), output, new AbortController().signal, progress);
    expect(output.close).toHaveBeenCalledOnce();
    expect(output.abort).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith(10000, undefined);
  });
  it("writes bytes and closes the destination before resolving", async () => {
    const output = writer(), progress = vi.fn();
    let finish!: () => void;
    output.close.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    let done = false;
    const pending = streamDownload(new Response(new Uint8Array([1,2,3]), { headers: { "Content-Length": "3" } }), output, new AbortController().signal, progress).then(() => { done = true; });
    await vi.waitFor(() => expect(output.close).toHaveBeenCalled());
    expect(done).toBe(false); expect(progress).toHaveBeenLastCalledWith(3,3);
    finish(); await pending; expect(done).toBe(true);
    expect(Array.from(output.write.mock.calls[0][0])).toEqual([1,2,3]);
  });
  it("aborts incomplete files and never closes them as successful", async () => {
    const output = writer();
    await expect(streamDownload(new Response("short", { headers: { "Content-Length": "99" } }), output, new AbortController().signal, vi.fn())).rejects.toThrow("Incomplete");
    expect(output.abort).toHaveBeenCalled(); expect(output.close).not.toHaveBeenCalled();
  });
  it("aborts failed disk writes", async () => {
    const output = writer(); output.write.mockRejectedValue(new Error("Disk full"));
    await expect(streamDownload(new Response("data"), output, new AbortController().signal, vi.fn())).rejects.toThrow("Disk full");
    expect(output.abort).toHaveBeenCalled(); expect(output.close).not.toHaveBeenCalled();
  });
  it("cancels a stalled stream and aborts the destination", async () => {
    const output = writer(), controller = new AbortController(), cancel = vi.fn();
    const pending = streamDownload(new Response(new ReadableStream({ cancel })), output, controller.signal, vi.fn());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name:"AbortError" });
    expect(cancel).toHaveBeenCalled(); expect(output.abort).toHaveBeenCalled();
  });
  it("keeps unknown lengths indeterminate and reserves 100% for saved files", async () => {
    const progress=vi.fn();
    await streamDownload(new Response("bytes"),writer(),new AbortController().signal,progress);
    expect(progress).toHaveBeenLastCalledWith(5,undefined);
    expect(downloadPercent({received:5,state:"downloading"})).toBeUndefined();
    expect(downloadPercent({received:5,total:5,state:"downloading"})).toBe(99);
    expect(downloadPercent({received:5,total:5,state:"completed"})).toBe(100);
  });
  it("sanitizes suggested filenames",()=>expect(safeDownloadName("../a:b?.pdf")).toBe(".._a_b_.pdf"));
});

describe("browser preview trust boundary", () => {
  afterEach(() => vi.unstubAllGlobals());
  function file(name: string, type: string, bytes: string | Uint8Array) {
    vi.stubGlobal("File", NodeFile);
    return new File([bytes as BlobPart], name, { type });
  }
  it.each([["a.html", "text/html"], ["a.svg", "image/svg+xml"], ["a.xml", "application/xml"], ["a.pdf", "application/pdf"], ["a.bin", "application/octet-stream"], ["a.png", "image/png"], ["a.jpg", "image/jpeg"], ["a.webp", "image/webp"], ["a.html", "text/plain"]])("keeps active, unknown or disguised %s content download-only", async (name, mime) => {
    expect(await browserDownloadPreview(file(name, mime, "<script>throw 1</script>"))).toBeUndefined();
  });
  it("treats HTML in a text file only as text", async () => {
    expect(await browserDownloadPreview(file("source.txt", "text/plain", "<script>throw 1</script>"))).toEqual({kind:"text",mime:"text/plain"});
  });
  it.each([
    ["a.PNG", "image/png", [137,80,78,71,13,10,26,10]],
    ["a.jpeg", "image/jpeg", [255,216,255]],
    ["a.webp", "image/webp", [82,73,70,70,0,0,0,0,87,69,66,80]],
  ] as const)("accepts matching raster format %s", async (name, mime, bytes) => {
    expect(await browserDownloadPreview(file(name, mime, new Uint8Array(bytes)))).toEqual({kind:"image",mime});
  });
  it("rejects mismatched extensions and truncated image signatures", async () => {
    expect(await browserDownloadPreview(file("a.txt", "image/png", new Uint8Array([137,80,78,71,13,10,26,10])))).toBeUndefined();
    expect(await browserDownloadPreview(file("a.png", "image/png", new Uint8Array([137,80])))).toBeUndefined();
  });
});
