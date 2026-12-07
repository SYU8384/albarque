import { after, NextResponse } from "next/server";
import { isAppLocale } from "@/lib/preferences";
import { getProjectChat, submitProjectChat } from "@/lib/server/project-chat";
import { ProjectInputError, projectUuid } from "@/lib/server/project-correspondence";
import { processManagerChatRun } from "@/lib/server/manager-chat-runs";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const maxDuration = 300;
type Context = { params: Promise<{ id: string }> };
const options = {
  mappers: [ (error: unknown) => error instanceof ProjectInputError ? { status: error.status, body: { error: error.message } } : undefined ],
  fallback: { status: 503, message: "Project chat is unavailable. Your submitted messages are preserved." }
};
export const GET = withRouteAuth(async (user, _request, context: Context) => {
  const { id } = await context.params;
  if (!projectUuid.test(id)) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  return NextResponse.json(await getProjectChat(user.id, id));
}, options);
export const POST = withRouteAuth(async (user, request, context: Context) => {
  const { id } = await context.params, input = await request.json().catch(() => null);
  if (!projectUuid.test(id) || !input || !projectUuid.test(String(input.requestId)) || typeof input.message !== "string" || !input.message.trim() || input.message.length > 24000 || !isAppLocale(input.locale) || typeof input.timeZone !== "string" || input.timeZone.length > 100) return NextResponse.json({ error: "Invalid project message." }, { status: 400 });
  try { new Intl.DateTimeFormat("en", { timeZone: input.timeZone }); } catch { return NextResponse.json({ error: "Invalid time zone." }, { status: 400 }); }
  const run = await submitProjectChat(user.id, id, input);
  if (run.status === "queued") after(async () => { await processManagerChatRun(run.id); });
  return NextResponse.json({ run }, { status: 202 });
}, { ...options, mappers: [...options.mappers, (error: unknown) => error instanceof Error && ["CHAT_ALREADY_ACTIVE", "CHAT_REQUEST_CONFLICT"].includes(error.message) ? { status: 409, body: { error: "A message is already processing or this submission changed. Refresh the chat." } } : undefined] });
