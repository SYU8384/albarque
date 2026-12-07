/** Compatibility API for older clients. Canonical handlers live under /updates. */
export const runtime="nodejs";
export const maxDuration=180;
export { GET, POST } from "@/app/api/manager/updates/events/[eventId]/draft-jobs/route";
