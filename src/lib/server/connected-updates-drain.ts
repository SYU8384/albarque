import { processConnectedAssessments, processConnectedUpdates, processDueConnectedPublications } from "./connected-updates";
import { processConnectedDiscovery, separateConnectedUpdatesDiscovery } from "./connected-updates-discovery";
import { processCalendarReviews } from "./updates-calendar-reconciliation";
import { processUpdateNotifications } from "./updates-notifications";

/**
 * The one connected-updates drain (ADR-0004). The `/api/cron/connected-updates`
 * route and the host Background drain both call this, so which worker a
 * deployment's flags select is decided in exactly one place.
 */
export class ConnectedUpdatesScopeDisabled extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectedUpdatesScopeDisabled";
  }
}

type Env = Record<string, string | undefined>;

function capacityLimit(value: string | undefined, fallback: number, max: number) {
  const n = Number(value);
  return value?.trim() && Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback;
}

/**
 * Runs one scope and returns the body the route reports. `null` is the default
 * scope the scheduled trigger uses. A scope whose separate worker is disabled by
 * flags throws ConnectedUpdatesScopeDisabled.
 */
export async function runConnectedUpdates(
  scope: string | null,
  options: { signal?: AbortSignal; sampleQueue?: boolean } = {},
  env: Env = process.env,
): Promise<Record<string, unknown>> {
  if (scope === "calendar") return { calendar: await processCalendarReviews() };

  const separateAssessment = env.ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT === "true";
  const separateDiscovery = separateConnectedUpdatesDiscovery();
  const fast = separateDiscovery && env.ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS === "true";

  if (scope === "publication" || scope === "notifications") {
    if (!fast) throw new ConnectedUpdatesScopeDisabled("Separate delivery worker disabled");
    if (scope === "publication") return { publication: await processDueConnectedPublications() };
    return { notifications: await processUpdateNotifications(undefined, true) };
  }
  if (scope === "discovery") {
    if (!separateDiscovery) throw new ConnectedUpdatesScopeDisabled("Discovery worker disabled");
    return { discovery: await processConnectedDiscovery() };
  }
  if (scope === "assessment") {
    if (!separateAssessment) throw new ConnectedUpdatesScopeDisabled("Assessment worker disabled");
    const assessment = fast
      ? await processConnectedAssessments(options.signal, undefined, separateDiscovery, {
          normal: capacityLimit(env.ALBARQUE_UPDATES_NORMAL_SLOTS, 6, 36),
          backfill: capacityLimit(env.ALBARQUE_UPDATES_BACKFILL_SLOTS, 2, 12),
          sampleQueue: options.sampleQueue === true,
        })
      : await processConnectedAssessments(options.signal, undefined, separateDiscovery);
    return { assessment };
  }

  const updates = fast
    ? await processConnectedUpdates(undefined, false, false, false)
    : await processConnectedUpdates(undefined, !separateAssessment, !separateDiscovery);
  const notifications = fast ? undefined : await processUpdateNotifications();
  return { updates, notifications };
}

const count = (value: unknown) => {
  const processed = (value as { processed?: unknown } | undefined)?.processed;
  return typeof processed === "number" && Number.isFinite(processed) ? processed : 0;
};

/** Default scope, as the scheduled trigger runs it. */
export async function drainConnectedUpdates(signal?: AbortSignal): Promise<{ processed: number }> {
  const result = await runConnectedUpdates(null, { signal });
  return { processed: count(result.updates) + count(result.notifications) };
}

/** Calendar reviews. A deployment with calendar review switched off is idle, not failing. */
export async function drainConnectedUpdatesCalendar(): Promise<{ processed: number }> {
  return { processed: count((await runConnectedUpdates("calendar")).calendar) };
}
