import { NextRequest,NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/server/route-envelope";
import { runManagerChatRecovery } from "@/lib/server/manager-chats-drain";
export const runtime="nodejs";
export const maxDuration=300;
export async function POST(request:NextRequest){const denied=requireCronSecret(request);if(denied)return denied;return NextResponse.json(await runManagerChatRecovery());}
export async function GET(request: NextRequest) { return POST(request); }
