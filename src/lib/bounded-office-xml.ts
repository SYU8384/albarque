import type JSZip from "jszip";

const officeXmlLimit = 24 * 1024 * 1024;

export class OfficeXmlTooLarge extends Error {}

/** Enforce the bound on inflated bytes even if the ZIP directory reports an incorrect size. */
export async function readOfficeXml(entry: JSZip.JSZipObject | null, limit = officeXmlLimit): Promise<string | undefined> {
  if (!entry) return undefined;
  // JSZip exposes internalStream on entries but currently only types its archive stream.
  const streamingEntry = entry as JSZip.JSZipObject & {
    internalStream(format: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
  };
  const stream = streamingEntry.internalStream("uint8array");
  const decoder = new TextDecoder();
  let size = 0;
  const parts: string[] = [];
  return new Promise((resolve, reject) => {
    stream.on("data", chunk => {
      size += chunk.byteLength;
      if (size > limit) {
        stream.pause();
        reject(new OfficeXmlTooLarge("Document XML exceeds the preview size limit"));
        return;
      }
      parts.push(decoder.decode(chunk, { stream: true }));
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(parts.join("") + decoder.decode()));
    stream.resume();
  });
}
