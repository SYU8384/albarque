const readOnlyMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Scheduled maintenance: while `ALBARQUE_MAINTENANCE_MODE=true`, every request that could
 * change data answers 503. The middleware applies it to pages, `withRouteAuth` to routes in the
 * route envelope, and each other route that changes data calls it directly
 * (`src/lib/maintenance.test.ts` fails when one does not). The value is read per request, so it
 * follows the deployment's environment.
 */
export function buildMaintenanceResponse(request: { method: string }): Response | undefined {
  if (process.env.ALBARQUE_MAINTENANCE_MODE !== "true" || readOnlyMethods.has(request.method)) {
    return undefined;
  }

  return Response.json(
    { error: "Scheduled maintenance is in progress. Please retry shortly." },
    {
      status: 503,
      headers: { "Retry-After": "900" }
    }
  );
}
