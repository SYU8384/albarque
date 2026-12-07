import { buildMaintenanceResponse } from "@/lib/maintenance";
import { NextRequest } from "next/server";
import { executeAgentRequest } from "@/lib/server/agent-chat-service";
export const runtime = "nodejs";
export async function POST(request: NextRequest) { return buildMaintenanceResponse(request) ?? executeAgentRequest(request); }
