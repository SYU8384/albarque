import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getEmailAttachmentDownloadUrl: vi.fn(),
  fetch: vi.fn(),
  authState: { user: { id: "u1", email: "u@example.com" } as { id: string; email: string } | null }
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) throw new Error("Authentication required.");
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.message === "Authentication required."
    ? { status: 401, body: { error: error.message } }
    : undefined
}));

vi.mock("@/lib/server/email-inbox-projection", () => ({
  getEmailAttachmentDownloadUrl: mocks.getEmailAttachmentDownloadUrl
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));

import { GET } from "./route";

beforeEach(() => {
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockReset().mockImplementation(async () => new Response(new Uint8Array([80, 75, 3, 4]), { headers: { "content-disposition": "attachment; filename=encoded.docx" } }));
  mocks.authState.user = { id: "u1", email: "u@example.com" };
  mocks.getEmailAttachmentDownloadUrl.mockReset().mockResolvedValue({
    url: "https://storage.example.test/photo.jpg",
    filename: "photo.jpg",
    contentType: "image/jpeg"
  });
});

describe("GET /api/email/messages/[id]/attachments/[attachmentId]", () => {
  it("requests an inline signed URL only when the reader asks to display an attachment", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1?disposition=inline"), {
      params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" })
    });

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://storage.example.test/photo.jpg");
    expect(mocks.getEmailAttachmentDownloadUrl).toHaveBeenCalledWith("u1", "msg-1", "attachment-1", { inline: true });
  });

  it("sends a local file link to the app's own file route", async () => {
    mocks.getEmailAttachmentDownloadUrl.mockResolvedValueOnce({
      url: "http://albarque.local/storage/v1/object/sign/email-attachments/u1/photo.jpg?token=abc.def",
      filename: "photo.jpg",
      contentType: "image/jpeg"
    });
    const response = await GET(new NextRequest("http://localhost:3000/api/email/messages/msg-1/attachments/attachment-1?disposition=inline"), {
      params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" })
    });

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/api/local-files/email-attachments/u1/photo.jpg?token=abc.def");
  });

  it("keeps an ordinary attachment link as a download", async () => {
    await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1"), {
      params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" })
    });

    expect(mocks.getEmailAttachmentDownloadUrl).toHaveBeenCalledWith("u1", "msg-1", "attachment-1", { inline: false });
  });
});

it.each(["乗客アンケート票20261012.docx", "路线数据填写指南.docx", "研究資料（日本語）.docx", "author's notes (draft).docx"])("downloads with the original filename: %s", async (filename) => {
  mocks.getEmailAttachmentDownloadUrl.mockResolvedValue({ url: "https://storage.example.test/document", filename, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1"), { params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" }) });
  expect(response.status).toBe(200);
  const disposition = response.headers.get("content-disposition")!;
  const encodedName = disposition.split("filename*=UTF-8''")[1];
  expect(disposition).toContain("attachment;");
  expect(encodedName).toBeTruthy();
  expect(decodeURIComponent(encodedName)).toBe(filename);
  expect(encodedName).not.toMatch(/['()]/);
  expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([80, 75, 3, 4]);
  expect(response.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("does not fetch attachment content before authentication", async () => {
  mocks.authState.user = null;
  const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1"), { params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" }) });
  expect(response.status).toBe(401);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.getEmailAttachmentDownloadUrl).not.toHaveBeenCalled();
});

it("reports unavailable storage without returning its error body as a file", async () => {
  mocks.fetch.mockResolvedValue(new Response("private storage error", { status: 403 }));
  const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1"), { params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" }) });
  expect(response.status).toBe(502);
  expect(response.headers.get("content-disposition")).toBeNull();
  expect(await response.text()).not.toContain("private storage error");
});
it("sanitizes path separators and control characters in download metadata", async () => {
  mocks.getEmailAttachmentDownloadUrl.mockResolvedValue({ url: "https://storage.example.test/document", filename: "../研究\\資料\r\n.docx", contentType: "application/octet-stream" });
  const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1"), { params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" }) });
  expect(response.status).toBe(200);
  const disposition = response.headers.get("content-disposition")!;
  const filename = decodeURIComponent(disposition.split("filename*=UTF-8''")[1]);
  expect(filename).not.toMatch(/[\r\n/\\]/);
  expect(filename).toContain("研究_資料");
});

afterEach(() => vi.unstubAllGlobals());

it("preserves a known byte length for download progress",async()=>{
 mocks.fetch.mockResolvedValue(new Response(new Uint8Array([1,2,3]),{headers:{"Content-Length":"3"}}));
 const response=await GET(new NextRequest("http://localhost/api/email/messages/m/attachments/a"),{params:Promise.resolve({id:"m",attachmentId:"a"})});
 expect(response.headers.get("Content-Length")).toBe("3");expect(await response.arrayBuffer()).toHaveProperty("byteLength",3);
});
it("does not forward compressed wire lengths as decoded download sizes",async()=>{
 mocks.fetch.mockResolvedValue(new Response("decoded",{headers:{"Content-Length":"3","Content-Encoding":"gzip"}}));
 const response=await GET(new NextRequest("http://localhost/api/email/messages/m/attachments/a"),{params:Promise.resolve({id:"m",attachmentId:"a"})});
 expect(response.headers.get("Content-Length")).toBeNull();
});

it.each(["text/html", "image/svg+xml"])("downloads a %s attachment even when asked to show it inline", async (contentType) => {
  mocks.getEmailAttachmentDownloadUrl.mockResolvedValue({ url: "https://storage.example.test/page", filename: "page", contentType });
  const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1/attachments/attachment-1?disposition=inline"), { params: Promise.resolve({ id: "msg-1", attachmentId: "attachment-1" }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(response.headers.get("content-security-policy")).toContain("sandbox");
});
