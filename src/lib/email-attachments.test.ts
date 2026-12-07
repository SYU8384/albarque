import { describe, expect, it } from "vitest";
import {
  decodeMimeAttachmentHeaderFilename,
  isDegradedAttachmentFilename,
  resolveAttachmentFilename,
  uniqueEmailAttachments,
} from "./email-attachments";
import type { EmailAttachmentSummary } from "./types";

describe("uniqueEmailAttachments", () => {
  it("deduplicates attachments with identical id", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "att-1", filename: "doc.docx", contentType: "application/vnd.openxmlformats" },
      { id: "att-1", filename: "doc.docx", contentType: "application/vnd.openxmlformats" },
    ];
    expect(uniqueEmailAttachments(list)).toHaveLength(1);
  });

  it("deduplicates attachments with identical providerAttachmentId", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "row-1", providerAttachmentId: "gmail-1", filename: "photo.jpg", contentType: "image/jpeg" },
      { id: "row-2", providerAttachmentId: "gmail-1", filename: "photo.jpg", contentType: "image/jpeg" },
    ];
    expect(uniqueEmailAttachments(list)).toHaveLength(1);
    expect(uniqueEmailAttachments(list)[0].id).toBe("row-1");
  });

  it("suppresses placeholder attachments when a stored version with downloadUrl exists", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "ghost-1", filename: "paper.docx", contentType: "application/docx" },
      { id: "stored-1", filename: "paper.docx", contentType: "application/docx", downloadUrl: "/api/email/messages/m1/attachments/stored-1" },
      { id: "ghost-2", filename: "paper.docx", contentType: "application/docx" },
      { id: "ghost-3", filename: "paper.docx", contentType: "application/docx" },
    ];
    const result = uniqueEmailAttachments(list);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("stored-1");
    expect(result[0].downloadUrl).toBe("/api/email/messages/m1/attachments/stored-1");
  });

  it("collapses duplicate placeholder attachments that have no downloadUrl", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "ghost-1", filename: "paper.docx", contentType: "application/docx", size: 12345 },
      { id: "ghost-2", filename: "paper.docx", contentType: "application/docx", size: 12345 },
      { id: "ghost-3", filename: "paper.docx", contentType: "application/docx", size: 12345 },
    ];
    const result = uniqueEmailAttachments(list);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("ghost-1");
  });

  it("preserves distinct stored attachments even if they share a filename", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "att-1", filename: "image.png", contentType: "image/png", downloadUrl: "/att-1" },
      { id: "att-2", filename: "image.png", contentType: "image/png", downloadUrl: "/att-2" },
    ];
    const result = uniqueEmailAttachments(list);
    expect(result).toHaveLength(2);
  });

  it("preserves distinct files with different filenames", () => {
    const list: EmailAttachmentSummary[] = [
      { id: "att-1", filename: "paper.docx", contentType: "application/docx", downloadUrl: "/paper" },
      { id: "att-2", filename: "data.xlsx", contentType: "application/xlsx" },
    ];
    const result = uniqueEmailAttachments(list);
    expect(result).toHaveLength(2);
  });

  it("upgrades a degraded filename when a duplicate carries a clean filename", () => {
    const list: EmailAttachmentSummary[] = [
      {
        id: "att-1",
        providerAttachmentId: "prov-1",
        filename: "?????02_??????? ?RA???????.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        downloadUrl: "/att-1",
      },
      {
        id: "att-2",
        providerAttachmentId: "prov-1",
        filename: "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        downloadUrl: "/att-1",
      },
    ];
    const result = uniqueEmailAttachments(list);
    expect(result).toHaveLength(1);
    expect(result[0]?.filename).toBe("【林さん】02_契約条件変更届（RA・研究補助者）.xlsx");
  });
});

describe("attachment filename decoding and recovery", () => {
  it("detects degraded and placeholder attachment filenames accurately", () => {
    expect(isDegradedAttachmentFilename("?????02_??????? ?RA???????.xlsx")).toBe(true);
    expect(isDegradedAttachmentFilename("???.pdf")).toBe(true);
    expect(isDegradedAttachmentFilename("")).toBe(true);
    expect(isDegradedAttachmentFilename("bad\ufffdname.xlsx")).toBe(true);
    expect(isDegradedAttachmentFilename("attachment")).toBe(true);
    expect(isDegradedAttachmentFilename("=?UTF-8?B?5aWR57SE?=.xlsx")).toBe(true);
    expect(isDegradedAttachmentFilename("utf-8'ja'%E5%A5%91%E7%B4%84.xlsx")).toBe(true);
    expect(isDegradedAttachmentFilename("【林さん】02_契約条件変更届（RA・研究補助者）.xlsx")).toBe(false);
    expect(isDegradedAttachmentFilename("report-2026.pdf")).toBe(false);
  });

  it("decodes RFC 2231 single and continuation parameters and skips degraded fallbacks", () => {
    const target = "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx";
    const encoded = encodeURIComponent(target);
    expect(
      decodeMimeAttachmentHeaderFilename(
        `attachment; filename="?????02_??????? ?RA???????.xlsx"; filename*=UTF-8''${encoded}`,
      ),
    ).toBe(target);

    const mid = Math.floor(encoded.length / 2);
    // Avoid splitting inside a %XX triplet
    const safeSplit = encoded[mid - 1] === "%" ? mid - 1 : encoded[mid - 2] === "%" ? mid - 2 : mid;
    expect(
      decodeMimeAttachmentHeaderFilename(
        `attachment; filename*0*=utf-8'ja'${encoded.slice(0, safeSplit)}; filename*1*=${encoded.slice(safeSplit)}`,
      ),
    ).toBe(target);
  });

  it("decodes multi-word RFC 2047 UTF-8 and ISO-2022-JP header parameters", () => {
    const utf8Bytes = Buffer.from("【林さん】02_契約条件変更届.xlsx", "utf8");
    // Deliberately split mid-UTF-8 character to verify adjacent encoded-words join bytes before decoding
    const half = 7;
    const utf8Header = `application/octet-stream; name="=?UTF-8?B?${utf8Bytes.subarray(0, half).toString("base64")}?= =?UTF-8?B?${utf8Bytes.subarray(half).toString("base64")}?="`;
    expect(decodeMimeAttachmentHeaderFilename(utf8Header, ["name"])).toBe(
      "【林さん】02_契約条件変更届.xlsx",
    );

    const isoHeader =
      'application/vnd.ms-excel; name="=?ISO-2022-JP?B?GyRCN0BMcz5yN28bKEI=?= =?ISO-2022-JP?B?GyRCSlE5OUZPGyhC?=.xlsx"';
    expect(decodeMimeAttachmentHeaderFilename(isoHeader, ["name"])).toBe(
      "契約条件変更届.xlsx",
    );
  });

  it("prefers clean candidates over degraded or placeholder names", () => {
    expect(
      resolveAttachmentFilename(
        "attachment",
        "?????02_??????? ?RA???????.xlsx",
        "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx",
      ),
    ).toBe("【林さん】02_契約条件変更届（RA・研究補助者）.xlsx");

    expect(
      resolveAttachmentFilename("?????02_??????? ?RA???????.xlsx", "attachment"),
    ).toBe("?????02_??????? ?RA???????.xlsx");
  });
});
