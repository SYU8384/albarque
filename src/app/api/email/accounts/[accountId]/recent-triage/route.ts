import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { loadMailAccount, mailAccountError, requireMailAccounts } from "@/lib/server/mail-accounts";
import { recentMailTriageStatus } from "@/lib/server/email-recent-triage";
export const runtime = "nodejs";
type Context = { params: Promise<{ accountId: string }> };

/** Progress of the owner's latest recent-mail triage request for this account. */
export const GET = withRouteAuth(
  async (user, _request, context: Context) => {
    requireMailAccounts();
    const id = (await context.params).accountId;
    await loadMailAccount(user.id, id);
    return NextResponse.json({ recentTriage: await recentMailTriageStatus(user.id, id) });
  },
  { mappers: [mailAccountError], fallback: { message: "Unable to load recent-mail sorting." } },
);

/** Stops admitting messages. Jobs already queued finish without AI once the grant is gone. */
export const DELETE = withRouteAuth(
  async (user, _request, context: Context) => {
    requireMailAccounts();
    const id = (await context.params).accountId;
    await loadMailAccount(user.id, id);
    return NextResponse.json({ recentTriage: await recentMailTriageStatus(user.id, id, { cancel: true }) });
  },
  { mappers: [mailAccountError], fallback: { message: "Unable to cancel recent-mail sorting." } },
);
