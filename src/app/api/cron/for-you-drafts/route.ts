/** Compatibility endpoint for existing cron dispatchers. */
export const runtime = "nodejs";
export const maxDuration = 180;
export { GET } from "@/app/api/cron/updates-drafts/route";
