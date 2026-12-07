import { NextRequest, NextResponse } from "next/server";
import { buildMaintenanceResponse } from "@/lib/maintenance";
import type { User } from "@supabase/supabase-js";
// Namespace import on purpose: many route tests mock "@/lib/server/supabase-server"
// with a partial factory (only the exports that route needs). Named imports of
// missing exports would throw under those mocks; property access on the namespace
// is deferred until the code path that needs it actually runs.
import * as supabaseServer from "./supabase-server";
import { AiAccessError } from "./ai-capabilities";
import { withEtag } from "./conditional-response";

/**
 * Deep module for the repeated route-handler envelope:
 * authenticate -> run handler -> map thrown errors to HTTP responses.
 *
 * A mapper may return:
 * - `{ status, body }`  -> responded as JSON (authApiErrorResponse, emailApiErrorResponse, ...)
 * - a status `number`   -> responded as `{ error: <message> }` with that status
 * - a `Response`/`NextResponse` -> returned untouched
 * - `undefined`/`null`  -> not handled; the next mapper runs
 *
 * Errors are always offered to `authApiErrorResponse` first (matching every
 * existing route), then to `options.mappers` in order. When nothing maps, the
 * fallback responds (default: `{ error: <message> }` with status 500), matching
 * the catch-all body every wrapped route used before.
 */

type RouteErrorMapping = { status: number; body: unknown };
type RouteErrorMapperResult = RouteErrorMapping | number | Response | undefined | null;
export type RouteErrorMapper = (error: unknown) => RouteErrorMapperResult;

type RouteErrorFallback =
  | {
      status?: number;
      message?: string | ((error: unknown) => string);
    }
  | ((error: unknown) => Response);

export interface WithRouteAuthOptions {
  /**
   * Pass the incoming request to requireAuthenticatedUser so `Authorization:
   * Bearer <token>` clients are accepted. Routes that historically called
   * requireAuthenticatedUser() with no request must leave this off.
   */
  bearer?: boolean;
  /**
   * Reads (GET and HEAD) accept a locally verified access token, so they skip the auth round trip;
   * a revoked session works on them until its token expires. Set this on a read that must see
   * revocation at once. Changes to data, admin and super-admin routes always ask the auth service.
   */
  freshAuth?: boolean;
  /** Domain error mappers, consulted in order after authApiErrorResponse. */
  mappers?: RouteErrorMapper[];
  /** Response when no mapper claims the error. Default: `{ error: message }`, status 500. */
  fallback?: RouteErrorFallback;
}

type RouteHandler<TPrincipal, TContext> = (
  principal: TPrincipal,
  request: NextRequest,
  context: TContext
) => Response | Promise<Response>;

/**
 * The Next.js route type checker validates every exported handler. Dynamic
 * routes ([id]/route.ts) require the second parameter to be present and
 * typed { params: Promise<...> }; static routes must not declare one at all
 * (a present optional parameter trips the validator's ParamCheck constraint
 * against undefined). We infer TContext from the handler and return:
 *   - a function with a *required* TContext second parameter for dynamic
 *     routes, so withRouteAuth((u, r, ctx: { params: ... }) => ...) lines
 *     up with the route file's GET = withRouteAuth(...) export;
 *   - a function with a `never` second parameter for static routes — never
 *     satisfies the ParamCheck constraint without introducing a runtime
 *     requirement on the argument that Next passes positionally.
 */
export type WithRouteAuthHandler<TContext> =
  unknown extends TContext
    ? (request: Request) => Promise<Response>
    : (request: Request, context: TContext) => Promise<Response>;

export function withRouteAuth<TContext>(
  handler: RouteHandler<User, TContext>,
  options?: WithRouteAuthOptions
): WithRouteAuthHandler<TContext>;
export function withRouteAuth<TContext>(
  // `never` keeps both overloads assignable (handler params are contravariant);
  // the actual principal type is declared on each overload.
  handler: (principal: never, request: NextRequest, context: TContext) => Response | Promise<Response>,
  options: WithRouteAuthOptions = {}
): WithRouteAuthHandler<TContext> {
  return async (request: Request, context?: TContext) => {
    const maintenance = buildMaintenanceResponse(request);
    if (maintenance) return maintenance;
    try {
      const principal = await supabaseServer.requireAuthenticatedUser(options.bearer ? request : undefined, {
            localCheck: !options.freshAuth && (request.method === "GET" || request.method === "HEAD"),
          });
      return await withEtag(request, await handler(principal as never, request as NextRequest, context as TContext));
    } catch (error) {
      return routeErrorResponse(error, options);
    }
  };
}

/**
 * Adapt a "status number or undefined" domain mapper (emailTriageFeedbackErrorStatus,
 * emailLabelRefinementErrorStatus, emailTriageRuleProposalErrorStatus,
 * productFeedbackErrorStatus) into a RouteErrorMapper. With `fallbackStatus` the
 * adapted mapper always responds, mirroring the `mapper(error) ?? 500` idiom.
 */
export function statusErrorMapper(
  statusOf: (error: unknown) => number | undefined,
  options: { fallbackStatus?: number; message?: (error: unknown) => string } = {}
): RouteErrorMapper {
  return (error) => {
    const status = statusOf(error) ?? options.fallbackStatus;
    if (status === undefined) return undefined;
    return { status, body: { error: options.message?.(error) ?? defaultErrorMessage(error) } };
  };
}

function routeErrorResponse(error: unknown, options: WithRouteAuthOptions): Response {
  if (error instanceof AiAccessError) return NextResponse.json({ error: error.message, code: error.code, ai: error.capabilities }, { status: error.status });
  const auth = supabaseServer.authApiErrorResponse(error);
  if (auth) return NextResponse.json(auth.body, { status: auth.status });

  for (const mapper of options.mappers ?? []) {
    const response = normalizeMapperResult(mapper(error), error);
    if (response) return response;
  }

  return fallbackErrorResponse(error, options.fallback);
}

function normalizeMapperResult(result: RouteErrorMapperResult, error: unknown): Response | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "number") {
    return NextResponse.json({ error: defaultErrorMessage(error) }, { status: result });
  }
  if (result instanceof Response) return result;
  return NextResponse.json(result.body, { status: result.status });
}

function fallbackErrorResponse(error: unknown, fallback?: RouteErrorFallback): Response {
  if (typeof fallback === "function") return fallback(error);
  const status = fallback?.status ?? 500;
  const message = fallback?.message;
  const text = typeof message === "function" ? message(error) : (message ?? defaultErrorMessage(error));
  return NextResponse.json({ error: text }, { status });
}

function defaultErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Cron-route guard. Returns a rejection response (401/500) or `undefined` when
 * the request may proceed, so routes read:
 *
 *   const rejected = requireCronSecret(request);
 *   if (rejected) return rejected;
 *
 * Default accepted secrets: ALBARQUE_CRON_SECRET and CRON_SECRET (trimmed).
 * With `allowInternalJobToken`, the `x-albarque-job-token` header matching
 * ALBARQUE_INTERNAL_JOB_TOKEN is accepted as an alternative. When nothing is
 * configured, non-production requests pass through (local dev); production gets
 * a 500 naming the missing configuration.
 *
 * Note: when only an internal job token is configured, requests without a valid
 * token are rejected (fail closed). The pre-consolidation email-triage route
 * accidentally allowed those through; every other route rejected them.
 */
export interface CronSecretOptions {
  secrets?: Array<string | undefined>;
  allowInternalJobToken?: boolean;
  missingSecretMessage?: string;
}

const DEFAULT_CRON_SECRETS_MESSAGE = "ALBARQUE_CRON_SECRET or CRON_SECRET is required in production.";

export function requireCronSecret(request: Request, options: CronSecretOptions = {}): NextResponse | undefined {
  const secrets = (options.secrets ?? [process.env.ALBARQUE_CRON_SECRET, process.env.CRON_SECRET])
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  const internalJobToken = options.allowInternalJobToken ? process.env.ALBARQUE_INTERNAL_JOB_TOKEN?.trim() : undefined;

  const authorization = request.headers.get("authorization") ?? "";
  const bearerAuthorized = secrets.some((secret) => authorization === `Bearer ${secret}`);
  const internalAuthorized = Boolean(internalJobToken) && request.headers.get("x-albarque-job-token") === internalJobToken;

  if ((secrets.length > 0 || internalJobToken) && !bearerAuthorized && !internalAuthorized) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  if (secrets.length === 0 && !internalJobToken && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: options.missingSecretMessage ?? DEFAULT_CRON_SECRETS_MESSAGE }, { status: 500 });
  }

  return undefined;
}

/**
 * Shared cron `limit` parsing: blank/absent/non-numeric input falls back,
 * everything else floors and clamps into [min, max].
 */
export function parseCronLimit(
  value: unknown,
  options: { fallback: number; max: number; min?: number }
): number {
  if (value === null || value === undefined || value === "") return options.fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return options.fallback;
  return Math.min(Math.max(Math.floor(numeric), options.min ?? 1), options.max);
}
