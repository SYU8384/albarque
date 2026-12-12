import { getReviewQueue } from "@/lib/server/review-read-handlers";

export const runtime = "nodejs";
// Auth: getReviewQueue is wrapped in withRouteAuth.
// nosemgrep: albarque-api-route-without-route-auth
export const GET = getReviewQueue;
