/** Compatibility API for older clients. Canonical handlers live under /updates. */

// Auth: re-exports the /manager/updates handlers, which are wrapped in withRouteAuth.
// nosemgrep: albarque-api-route-without-route-auth
export { GET } from "@/app/api/manager/updates/draft-jobs/route";
