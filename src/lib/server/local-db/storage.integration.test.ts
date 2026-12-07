// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserUrlForSignedFile, createLocalSupabaseClient, LOCAL_FILES_ROUTE } from "./client";
import { openLocalDatabase, type LocalDatabase } from "./database";
import { safeObjectName, signObject, verifySignedObject } from "./storage";

/**
 * Phase 4g: supabase-js storage calls kept in the data folder. Each test
 * talks to the same client the server code uses.
 */
let database: LocalDatabase;
let dataDir: string;
let client: ReturnType<typeof createLocalSupabaseClient>;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  // Signed links are fetched through the process's shared database.
  store.__albarqueLocalDatabase = Promise.resolve(database);
  dataDir = await mkdtemp(path.join(os.tmpdir(), "albarque-data-"));
  // The local client finds the files folder through the data folder setting.
  process.env.ALBARQUE_DATA_DIR = dataDir;
  client = createLocalSupabaseClient("service_role", async () => database);
}, 120_000);

afterAll(async () => {
  delete process.env.ALBARQUE_DATA_DIR;
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
  await rm(dataDir, { recursive: true, force: true });
});

const files = () => path.join(dataDir, "files");
const objectRows = async (bucket: string, name: string) =>
  (await database.pg.query<{ metadata: { mimetype: string; size: number } }>("select metadata from storage.objects where bucket_id = $1 and name = $2", [bucket, name])).rows;

describe("uploading and downloading", () => {
  it("keeps the file in the bucket folder and records its type and size", async () => {
    const bytes = Buffer.from("%PDF-1.4 hello");
    const uploaded = await client.storage.from("email-attachments").upload("user-a/message-1/report.pdf", bytes, { contentType: "application/pdf", upsert: true });
    expect(uploaded.error).toBeNull();
    expect(uploaded.data?.fullPath).toBe("email-attachments/user-a/message-1/report.pdf");
    expect(await readFile(path.join(files(), "email-attachments", "user-a", "message-1", "report.pdf"))).toEqual(bytes);
    expect(await objectRows("email-attachments", "user-a/message-1/report.pdf")).toEqual([{ metadata: { mimetype: "application/pdf", size: bytes.length } }]);

    const downloaded = await client.storage.from("email-attachments").download("user-a/message-1/report.pdf");
    expect(downloaded.error).toBeNull();
    expect(downloaded.data?.type).toBe("application/pdf");
    expect(Buffer.from(await downloaded.data!.arrayBuffer())).toEqual(bytes);
  });

  it("keeps names with spaces and other scripts", async () => {
    const name = "user-a/会議 メモ.txt";
    expect((await client.storage.from("email-attachments").upload(name, Buffer.from("x"), { contentType: "text/plain" })).error).toBeNull();
    const downloaded = await client.storage.from("email-attachments").download(name);
    expect(await downloaded.data?.text()).toBe("x");
  });

  it("refuses a second upload to a taken name unless asked to replace it", async () => {
    const bucket = client.storage.from("email-attachments");
    expect((await bucket.upload("user-a/once.txt", Buffer.from("first"), { contentType: "text/plain" })).error).toBeNull();
    const again = await bucket.upload("user-a/once.txt", Buffer.from("second"), { contentType: "text/plain" });
    expect(again.error?.message).toBe("The resource already exists");
    expect(await (await bucket.download("user-a/once.txt")).data?.text()).toBe("first");

    expect((await bucket.upload("user-a/once.txt", Buffer.from("third"), { contentType: "text/plain", upsert: true })).error).toBeNull();
    expect(await (await bucket.download("user-a/once.txt")).data?.text()).toBe("third");
    expect((await objectRows("email-attachments", "user-a/once.txt"))[0].metadata.size).toBe(5);
  });

  it("applies the bucket's size and type limits", async () => {
    const avatars = client.storage.from("relationship-avatars");
    const tooLarge = await avatars.upload("user-a/big.png", Buffer.alloc(2_097_153), { contentType: "image/png" });
    expect(tooLarge.error?.message).toMatch(/maximum allowed size/);
    const wrongType = await avatars.upload("user-a/a.gif", Buffer.from("GIF89a"), { contentType: "image/gif" });
    expect(wrongType.error?.message).toMatch(/image\/gif is not supported/);
    expect((await avatars.upload("user-a/a.png", Buffer.from("png"), { contentType: "image/png" })).error).toBeNull();
    expect(await objectRows("relationship-avatars", "user-a/big.png")).toEqual([]);
  });

  it("answers a missing file or bucket with an error, not a crash", async () => {
    expect((await client.storage.from("email-attachments").download("user-a/none.txt")).error).not.toBeNull();
    expect((await client.storage.from("no-such-bucket").upload("a.txt", Buffer.from("x"))).error?.message).toBe("Bucket not found");
  });

  it("refuses names that would leave the bucket folder", async () => {
    for (const name of ["../escape.txt", "user-a/../../escape.txt", "a//b", "a\\b"]) {
      expect(safeObjectName(name)).toBeNull();
    }
    const escaped = await client.storage.from("email-attachments").upload("user-a/%2E%2E/%2E%2E/escape.txt", Buffer.from("x"), { contentType: "text/plain" });
    expect(escaped.error).not.toBeNull();
    await expect(stat(path.join(files(), "escape.txt"))).rejects.toThrow();
  });
});

describe("removing", () => {
  it("deletes the files and their rows, ignoring names that don't exist", async () => {
    const bucket = client.storage.from("knowledge-files");
    await bucket.upload("user-a/one.md", Buffer.from("1"), { contentType: "text/markdown" });
    await bucket.upload("user-a/two.md", Buffer.from("2"), { contentType: "text/markdown" });
    const removed = await bucket.remove(["user-a/one.md", "user-a/two.md", "user-a/missing.md"]);
    expect(removed.error).toBeNull();
    expect(removed.data?.map((row) => row.name).sort()).toEqual(["user-a/one.md", "user-a/two.md"]);
    await expect(stat(path.join(files(), "knowledge-files", "user-a", "one.md"))).rejects.toThrow();
    expect(await objectRows("knowledge-files", "user-a/two.md")).toEqual([]);
  });
});

describe("signed links", () => {
  it("serve one file until they expire, with a download name when asked", async () => {
    await client.storage.from("email-attachments").upload("user-a/signed.txt", Buffer.from("secret"), { contentType: "text/plain", upsert: true });
    const signed = await client.storage.from("email-attachments").createSignedUrl("user-a/signed.txt", 60, { download: "Résumé.txt" });
    expect(signed.error).toBeNull();
    const url = signed.data!.signedUrl;
    expect(url.startsWith("http://albarque.local/storage/v1/object/sign/email-attachments/user-a/signed.txt?token=")).toBe(true);

    const { fetchSignedFile } = await import("./client");
    const response = await fetchSignedFile(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("secret");
    expect(response.headers.get("Content-Disposition")).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9.txt");

    expect(browserUrlForSignedFile(url)).toBe(`${LOCAL_FILES_ROUTE}/${url.slice("http://albarque.local/storage/v1/object/sign/".length)}`);
    expect(browserUrlForSignedFile("https://example.test/file")).toBe("https://example.test/file");
  });

  it("are refused when tampered with, pointed at another file or expired", async () => {
    const token = signObject("email-attachments", "user-a/signed.txt", 60);
    expect(verifySignedObject(token, "email-attachments", "user-a/signed.txt")).toBe(true);
    expect(verifySignedObject(token, "email-attachments", "user-a/other.txt")).toBe(false);
    expect(verifySignedObject(`${token}x`, "email-attachments", "user-a/signed.txt")).toBe(false);
    expect(verifySignedObject(signObject("email-attachments", "user-a/signed.txt", 60, Date.now() - 120_000), "email-attachments", "user-a/signed.txt")).toBe(false);

    const { fetchSignedFile } = await import("./client");
    const other = await fetchSignedFile(`http://albarque.local/storage/v1/object/sign/email-attachments/user-a/once.txt?token=${token}`);
    expect(other.status).toBe(400);
  });

  it("are made in bulk, with an error for each missing file", async () => {
    await client.storage.from("product-feedback").upload("user-a/shot.png", Buffer.from("png"), { contentType: "image/png", upsert: true });
    const result = await client.storage.from("product-feedback").createSignedUrls(["user-a/shot.png", "user-a/gone.png"], 900);
    expect(result.error).toBeNull();
    expect(result.data?.[0].signedUrl).toMatch(/object\/sign\/product-feedback\/user-a\/shot\.png\?token=/);
    expect(result.data?.[1]).toMatchObject({ path: "user-a/gone.png", signedUrl: null });
  });
});
