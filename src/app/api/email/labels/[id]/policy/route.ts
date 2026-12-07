import { after, NextResponse, type NextRequest } from "next/server";
import { advanceCategoryInterpretation, cancelCategoryInterpretation, readCategoryInterpretation, startDirectCategoryInterpretation, startOrReplaceCategoryInterpretation, type DirectCategoryPolicy } from "@/lib/server/email-category-interpretation-lifecycle";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 300;

async function advancePolicyWork(labelId: string, policyVersionId: string) {
  await advanceCategoryInterpretation(labelId, policyVersionId);
}

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const startedAt = performance.now();
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { definition?: unknown; counterexamples?: unknown; expectedPendingVersionId?: unknown; directPolicy?: unknown };
  if (typeof body.definition !== "string" || !body.definition.trim()) {
    return NextResponse.json({ error: "Category matching instructions are required." }, { status: 400 });
  }
  if (body.counterexamples !== undefined && typeof body.counterexamples !== "string") {
    return NextResponse.json({ error: "Counterexamples must be text." }, { status: 400 });
  }
  if (body.expectedPendingVersionId !== undefined && body.expectedPendingVersionId !== null && typeof body.expectedPendingVersionId !== "string") {
    return NextResponse.json({ error: "Expected policy version must be a string or null." }, { status: 400 });
  }
  let directPolicy: DirectCategoryPolicy | undefined;
  if (body.directPolicy !== undefined) {
    if (
      !body.directPolicy
      || typeof body.directPolicy !== "object"
      || !["authenticated_sender", "authenticated_domain_family", "text_contains"].includes((body.directPolicy as { kind?: unknown }).kind as string)
      || typeof (body.directPolicy as { value?: unknown }).value !== "string"
      || !(body.directPolicy as { value: string }).value.trim()
    ) {
      return NextResponse.json({ error: "Direct matching must use a verified sender, verified sender domain, or exact phrase." }, { status: 400 });
    }
    directPolicy = {
      kind: (body.directPolicy as DirectCategoryPolicy).kind,
      value: (body.directPolicy as DirectCategoryPolicy).value
    };
  }
  const input = {
    definition: body.definition,
    counterexamples: body.counterexamples as string | undefined,
    expectedPendingVersionId: body.expectedPendingVersionId as string | null | undefined
  };
  const version = directPolicy
    ? await startDirectCategoryInterpretation(user.id, id, { ...input, directPolicy })
    : await startOrReplaceCategoryInterpretation(user.id, id, input);
  after(() => advancePolicyWork(id, version.id).catch((error) => console.error("[email-label-policy] policy worker failed", error)));
  return NextResponse.json({ version }, { status: 202, headers: { "Server-Timing": "category-policy-enqueue;dur=" + Math.round(performance.now() - startedAt) } });
}, { mappers: [emailApiErrorResponse] });

export const GET = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const versionId = request.nextUrl.searchParams.get("versionId");
  if (!versionId) return NextResponse.json({ error: "Policy version is required." }, { status: 400 });
  const preview = await readCategoryInterpretation(user.id, id, versionId);
  if (preview.lifecycleState === "preview") {
    after(() => advancePolicyWork(id, versionId).catch((error) => console.error("[email-label-policy] policy worker failed", error)));
  }
  return NextResponse.json({ preview });
}, { mappers: [emailApiErrorResponse] });

export const DELETE = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { versionId?: unknown };
  if (typeof body.versionId !== "string") {
    return NextResponse.json({ error: "Policy version is required." }, { status: 400 });
  }
  const label = await cancelCategoryInterpretation(user.id, id, body.versionId);
  return NextResponse.json({ cancelled: true, label });
}, { mappers: [emailApiErrorResponse] });
