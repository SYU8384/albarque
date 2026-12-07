import type { NextRequest } from "next/server";
import { getReviewPackets, getReviewQueue } from "@/lib/server/review-read-handlers";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  return request.nextUrl.searchParams.get("resource") === "queue"
    ? getReviewQueue(request)
    : getReviewPackets(request);
}
