/** Compatibility API for older clients. Canonical handlers live under /updates. */
export const runtime="nodejs";
export const maxDuration=180;
// Auth: re-exports the /manager/updates handlers, which are wrapped in withRouteAuth.
// nosemgrep: albarque-api-route-without-route-auth
export { GET, POST } from "@/app/api/manager/updates/events/[eventId]/draft-jobs/route";
