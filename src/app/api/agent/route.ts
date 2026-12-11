import { buildMaintenanceResponse } from "@/lib/maintenance";
import { NextRequest } from "next/server";
import { executeAgentRequest } from "@/lib/server/agent-chat-service";
export const runtime = "nodejs";
// Auth: executeAgentRequest checks the caller with requireAuthenticatedUser.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) { return buildMaintenanceResponse(request) ?? executeAgentRequest(request); }
