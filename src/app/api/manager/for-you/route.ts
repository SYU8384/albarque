/** Compatibility API for older clients. Canonical handlers live under /updates. */
export const runtime = "nodejs";
export { GET, PATCH } from "@/app/api/manager/updates/route";
