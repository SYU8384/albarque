import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { catalogExtension } from "@/lib/server/extensions/catalog";
import { ExtensionRecords, getInstall } from "@/lib/server/extensions/store";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { serializeCsv } from "@/lib/csv-export";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/**
 * Everything the extension keeps, as a ZIP: data.json with every record by
 * collection, and a CSV per collection for spreadsheets. Works whether or not
 * the extension is turned on, so a user can always take their data out.
 */
export const GET = withRouteAuth(async (user, _request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const manifest = catalogExtension(id);
  try {
    if (!manifest || !(await getInstall(user.id, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const records = await new ExtensionRecords(user.id, manifest).all();
    const zip = new JSZip();
    const exportedAt = new Date().toISOString();
    const collections = manifest.collections.map((collection) => ({
      id: collection.id,
      fields: collection.fields.map((f) => ({ name: f.name, type: f.type, unit: f.unit ?? null })),
      records: records.filter((r) => r.collection === collection.id).map((r) => ({ id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, source: r.source, ...r.data })),
    }));
    zip.file("data.json", JSON.stringify({ format: "albarque-extension-export", formatVersion: 1, extension: manifest.id, version: manifest.version, schemaVersion: manifest.schemaVersion, exportedAt, collections }, null, 2));
    for (const collection of collections) {
      const fields = collection.fields.map((f) => f.name);
      zip.file(`${collection.id}.csv`, serializeCsv(["id", "created_at", ...fields], collection.records.map((r) => [r.id, r.createdAt, ...fields.map((f) => (r as Record<string, unknown>)[f] ?? "")])));
    }
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    const name = `${manifest.toolPrefix}-${exportedAt.slice(0, 10)}.zip`;
    return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" } });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
