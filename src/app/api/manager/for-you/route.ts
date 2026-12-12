/** Compatibility API for older clients. Canonical handlers live under /updates. */
export const runtime = "nodejs";
// Auth: re-exports the /manager/updates handlers, which are wrapped in withRouteAuth.
// nosemgrep: albarque-api-route-without-route-auth
export { GET, PATCH } from "@/app/api/manager/updates/route";
