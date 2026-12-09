import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { LocalAiError, readLocalAiStatus, removeLocalAiProvider, saveLocalAiProvider, type LocalAiInput } from "@/lib/server/local-ai";

/**
 * Your own AI provider, desktop app only (Phase 4f-ii). The desktop has one
 * local user, who owns the whole data folder, so any signed-in user may
 * change it. Errors carry a code the settings screen turns into a message.
 */
const STATUS: Record<LocalAiError["code"], number> = {
  not_desktop: 404, privacy_confirmation: 400,
  invalid_provider: 400, invalid_model: 400, invalid_address: 400, key_required: 400, task_model_address: 400,
  authentication_failed: 422, insufficient_balance: 422, invalid_output: 422, not_configured: 422,
  rate_limited: 503, unreachable: 503,
  request_refused: 422, no_answer: 422, thinking_limit: 422, unreadable_reply: 422,
};
const noStore = { "Cache-Control": "private, no-store" };
const options = {
  mappers: [(error: unknown) => error instanceof LocalAiError
    ? NextResponse.json({ error: error.code, ...(error.task ? { task: error.task } : {}), ...(error.detail ? { detail: error.detail } : {}) }, { status: STATUS[error.code], headers: noStore })
    : undefined],
  fallback: { status: 500, message: "ai_provider_unavailable" },
};

export const GET = withRouteAuth(async () => NextResponse.json(await readLocalAiStatus(), { headers: noStore }), options);

export const PUT = withRouteAuth(async (_user, request) => {
  const body = await request.json().catch(() => null) as Partial<LocalAiInput> | null;
  if (!body || typeof body !== "object") throw new LocalAiError("invalid_provider");
  const input: LocalAiInput = {
    provider: body.provider as LocalAiInput["provider"],
    model: typeof body.model === "string" ? body.model : "",
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    ...(body.noTrainingConfirmed === true ? { noTrainingConfirmed: true } : {}),
    taskModels: body.taskModels && typeof body.taskModels === "object" && !Array.isArray(body.taskModels) ? body.taskModels : undefined,
  };
  return NextResponse.json(await saveLocalAiProvider(input), { headers: noStore });
}, options);

export const DELETE = withRouteAuth(async () => {
  await removeLocalAiProvider();
  return NextResponse.json({ configured: false }, { headers: noStore });
}, options);
