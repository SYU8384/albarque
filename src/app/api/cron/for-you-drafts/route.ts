/** Compatibility endpoint for existing cron dispatchers. */
export const runtime = "nodejs";
export const maxDuration = 180;
// Auth: re-exports the updates-drafts cron handler, which checks the cron secret.
// nosemgrep: albarque-api-route-without-route-auth
export { GET } from "@/app/api/cron/updates-drafts/route";
