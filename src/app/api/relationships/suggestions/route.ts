import { NextRequest, NextResponse } from "next/server";
import { addSuggestedPeople, dismissSuggestedPeople, listPeopleSuggestions, undoAddedPeople, type PeopleSuggestionChoice } from "@/lib/server/relationship-people-suggestions";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const MAX_CHOICES = 100;
/** The longest an email address can be. */
const MAX_EMAIL = 320;

export const GET = withRouteAuth(async (user) => {
  return NextResponse.json({ suggestions: await listPeopleSuggestions(user.id) });
});

/** `{ add: [{ email, name }] }` saves people; `{ dismiss: [email] }` stops suggesting them; `{ undo: token }` takes back an add. */
export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const parsed: unknown = await request.json().catch(() => null);
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { add?: unknown; dismiss?: unknown; undo?: unknown };
  if (typeof body.undo === "string" && body.undo) {
    return NextResponse.json(await undoAddedPeople(user.id, body.undo));
  }
  const add = Array.isArray(body.add) ? body.add : [];
  const dismiss = Array.isArray(body.dismiss) ? body.dismiss : [];
  if ((!add.length && !dismiss.length) || add.length > MAX_CHOICES || dismiss.length > MAX_CHOICES) {
    return NextResponse.json({ error: "Choose at least one person." }, { status: 400 });
  }
  const choices: PeopleSuggestionChoice[] = add.flatMap(item => {
    const value = item as { email?: unknown; name?: unknown };
    return typeof value?.email === "string" && value.email.length <= MAX_EMAIL ? [{ email: value.email, name: typeof value.name === "string" ? value.name : undefined }] : [];
  });
  const emails = dismiss.filter((item): item is string => typeof item === "string" && item.length <= MAX_EMAIL);
  const dismissed = await dismissSuggestedPeople(user.id, emails);
  const added = choices.length ? await addSuggestedPeople(user.id, choices) : { added: 0 };
  return NextResponse.json({ ...dismissed, ...added });
}, { fallback: () => NextResponse.json({ error: "Could not save these people." }, { status: 500 }) });
