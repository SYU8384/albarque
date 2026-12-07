import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const localEnv = readLocalEnvFiles();
const supabaseUrl = getEnv("SUPABASE_URL") ?? getEnv("NEXT_PUBLIC_SUPABASE_URL");
const supabaseServiceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
const hasSupabaseE2EEnv = Boolean(
  getEnv("NEXT_PUBLIC_SUPABASE_URL") &&
  getEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY") &&
  supabaseUrl &&
  supabaseServiceRoleKey
);
const testPassword = "e2e-memory-password-1234";

type MemoryFixture = {
  admin: SupabaseClient;
  email: string;
  password: string;
  userId: string;
  activePreferenceText: string;
  movedPreferenceText: string;
  approveSuggestionText: string;
  rejectSuggestionText: string;
};

test.describe("Auto Memory E2E", () => {
  test.skip(!hasSupabaseE2EEnv, "Supabase E2E env is required for memory browser tests.");

  test("supports inline personal Memory review and editing", async ({ page }) => {
    test.setTimeout(420_000);
    const fixture = await createMemoryFixture({ seedPanelData: true });

    try {
      const signInResult = await signIn(page, fixture.email, fixture.password);
      test.skip(
        signInResult === "blocked",
        "OpenChamber password gate is blocking the Playwright target before Albarque loads."
      );
      if (signInResult === "blocked") return;
      const monitor = monitorMemoryFlow(page);
      await openMemoryPanel(page, "safe");
      monitor.clear();

      for (const section of ["About you", "Preferences", "Important context"]) {
        await expect(page.locator("section", { hasText: section }).first()).toBeVisible();
      }
      await expect(page.getByText(/Operating rules|Routines/)).toHaveCount(0);

      const directItemText = `Manager remembers this important context (${fixture.userId}).`;
      await page.getByRole("combobox", { name: "Memory section" }).selectOption("durable_memory");
      await page.getByRole("textbox", { name: "Add memory" }).fill(directItemText);
      await page.getByRole("button", { name: "Save memory" }).click();
      const importantContextSection = page.getByRole("region", { name: "Important context" });
      await expect(importantContextSection).toContainText(directItemText, { timeout: 60_000 });

      await expect(page.getByText(fixture.activePreferenceText)).toBeVisible();
      await openMemoryView(page, "Review suggestions");
      await expect(page.getByText(fixture.approveSuggestionText)).toBeVisible();
      await expect(page.getByText(fixture.rejectSuggestionText)).toBeVisible();

      await page.getByRole("button", { name: "Memory options" }).click();
      await page.getByLabel(/automatic memory/i).selectOption("suggest_only");
      await expect(page.getByLabel(/automatic memory/i)).toHaveValue("suggest_only", { timeout: 60_000 });
      await openMemoryPanel(page, "suggest_only");
      monitor.clear();

      await openMemoryView(page, "Review suggestions");
      await page.locator("form", { hasText: fixture.approveSuggestionText }).getByRole("button", { name: /Save to Memory/i }).click();
      await openMemoryView(page, "Memory summary");
      await expect(page.locator("section", { hasText: "User profile" }).filter({ hasText: fixture.approveSuggestionText })).toBeVisible({ timeout: 60_000 });

      await openMemoryView(page, "Review suggestions");
      await page.locator("form", { hasText: fixture.rejectSuggestionText }).getByRole("button", { name: /Dismiss/i }).click();
      await expect(page.getByText(fixture.rejectSuggestionText)).toHaveCount(0, { timeout: 60_000 });
      await openMemoryView(page, "Archived");
      await expect(page.getByText(fixture.rejectSuggestionText)).toBeVisible({ timeout: 60_000 });

      await openMemoryView(page, "Memory summary");
      const preferenceCard = page.locator(".om-memory-entry", { hasText: fixture.activePreferenceText });
      await preferenceCard.getByRole("button", { name: /Edit/i }).click();
      const preferenceForm = page.locator("form.om-memory-entry", { hasText: fixture.activePreferenceText });
      await preferenceForm.getByRole("textbox").fill(fixture.movedPreferenceText);
      await preferenceForm.getByRole("combobox").selectOption("durable_memory");
      await preferenceForm.getByRole("button", { name: /Save/i }).click();
      await expect(page.locator("section", { hasText: "Important context" }).filter({ hasText: fixture.movedPreferenceText })).toBeVisible({ timeout: 60_000 });

      const movedCard = page.locator(".om-memory-entry", { hasText: fixture.movedPreferenceText });
      await movedCard.getByRole("button", { name: /Archive/i }).click();
      await expect(page.getByText(fixture.movedPreferenceText)).toHaveCount(0, { timeout: 60_000 });
      await openMemoryView(page, "Archived");
      await expect(page.getByText(fixture.movedPreferenceText)).toBeVisible({ timeout: 60_000 });

      expect(monitor.failedApiResponses).toEqual([]);
      expect(monitor.consoleErrors).toEqual([]);
    } finally {
      await deleteFixtureUser(fixture);
    }
  });

  test("runtime memory capture reaches the Memory panel when enabled", async ({ page }) => {
    test.skip(
      getEnv("ALBARQUE_E2E_RUNTIME_MEMORY") !== "1" || !getEnv("OPENCLAW_GATEWAY_URL"),
      "Set ALBARQUE_E2E_RUNTIME_MEMORY=1 and OPENCLAW_GATEWAY_URL to run runtime memory capture smoke."
    );
    test.setTimeout(120_000);

    const fixture = await createMemoryFixture({ seedPanelData: false });
    const exactMemoryPhrase = `E2E runtime memory capture prefers Tuesday reviews ${Date.now()}`;

    try {
      const signInResult = await signIn(page, fixture.email, fixture.password);
      test.skip(
        signInResult === "blocked",
        "OpenChamber password gate is blocking the Playwright target before Albarque loads."
      );
      if (signInResult === "blocked") return;
      await page.goto("/chat");
      await expect(page.getByRole("heading", { name: /Talk to/i })).toBeVisible({ timeout: 60_000 });

      const agentResponse = page.waitForResponse((response) =>
        response.url().includes("/api/agent") && response.request().method() === "POST"
      );
      await page.getByLabel(/message your manager/i).fill(
        `Please remember this durable low-risk preference exactly: ${exactMemoryPhrase}. Return it as a concise memory write.`
      );
      await page.getByRole("button", { name: /Send message/i }).click();

      const response = await agentResponse;
      expect(response.ok(), `Agent route failed with ${response.status()}`).toBe(true);
      const payload = (await response.json()) as { reply?: string; setupRequired?: boolean; error?: string };
      expect(payload.setupRequired, payload.error).not.toBe(true);
      expect(payload.reply ?? "").not.toMatch(/runtime is required|could not respond/i);

      await expect.poll(async () => {
        const memoryResponse = await page.request.get("/api/memory");
        if (!memoryResponse.ok()) return "api-failed";
        const memoryPayload = (await memoryResponse.json()) as {
          dashboard?: {
            sections?: Array<{ entries?: Array<{ bodyMd?: string }> }>;
            suggestions?: Array<{ bodyMd?: string }>;
            workingNotes?: unknown[];
          };
        };
        const entries = [
          ...(memoryPayload.dashboard?.sections ?? []).flatMap((section) => section.entries ?? []),
          ...(memoryPayload.dashboard?.suggestions ?? [])
        ];
        const foundPhrase = entries.some((entry) => (entry.bodyMd ?? "").includes(exactMemoryPhrase));
        const hasWorkingLog = Boolean(memoryPayload.dashboard?.workingNotes?.length);
        return `${foundPhrase}:${hasWorkingLog}`;
      }, {
        message: "Expected runtime memoryWrites to produce a canonical entry or suggestion plus a working log.",
        timeout: 30_000
      }).toBe("true:true");
    } finally {
      await deleteFixtureUser(fixture);
    }
  });
});

async function createMemoryFixture({ seedPanelData }: { seedPanelData: boolean }): Promise<MemoryFixture> {
  const admin = createSupabaseAdminForE2E();
  await assertAutoMemorySchema(admin);

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `e2e-memory-${runId}@albarque.com`;
  const { data, error } = await withSupabaseRetry("create E2E memory user", () =>
    admin.auth.admin.createUser({
      email,
      password: testPassword,
      email_confirm: true
    })
  );
  if (error || !data.user) {
    throw new Error(`Could not create E2E memory user: ${error?.message ?? "missing user"}`);
  }

  const userId = data.user.id;
  const activePreferenceText = `Prefers concise memory reviews in one panel (${runId}).`;
  const movedPreferenceText = `Manager should keep memory review wording concise (${runId}).`;
  const approveSuggestionText = `User works with Japanese literature students (${runId}).`;
  const rejectSuggestionText = `Maybe the user wants weekly social media reminders (${runId}).`;

  try {
    await checked(() => admin.from("profiles").upsert({ user_id: userId, display_name: email }));
    await checked(() => admin.from("workspace_settings").upsert({
      user_id: userId,
      onboarding_complete: true,
      bootstrap_step: "personalization",
      bootstrap_answers: {
        agentName: "Mina",
        voicePreset: "calm_operator",
        creatorProfile: {
          creatorType: "educator",
          channels: ["email"],
          contentOrOffer: "study sessions",
          audience: "students",
          goals: ["organize_memory"]
        }
      },
      onboarding_todos: [],
      chat_messages: [],
      memory_auto_mode: "safe"
    }));
    await checked(() => admin.from("notes").insert({
      user_id: userId,
      folder_path: "OpenClaw",
      title: "AGENTS.md",
      note_type: "skill",
      body_md: [
        "# AGENTS.md",
        "",
        "## Manager identity",
        "- Name: Mina",
        "",
        "## Communication style",
        "- Keep memory review wording concise.",
        "",
        "## Durable memory",
        "- Seeded AGENTS.md for Auto Memory E2E."
      ].join("\n"),
      frontmatter_json: {},
      trust_state: "approved",
      tags: ["openclaw", "agents"],
      created_by: "agent"
    }));
    await checked(() => admin.from("agent_sessions").insert({
      user_id: userId,
      kind: "continuous_chat",
      title: "Continuous conversation",
      description: "Lossless, ongoing chat with your manager.",
      status: "monitoring",
      last_rotated_at: null,
      message_count: 0,
      doctor_warnings: []
    }));

    if (seedPanelData) {
      await seedMemoryPanelData(admin, {
        userId,
        activePreferenceText,
        approveSuggestionText,
        rejectSuggestionText
      });
    }
  } catch (seedError) {
    await deleteAuthUser(admin, userId);
    throw seedError;
  }

  return {
    admin,
    email,
    password: testPassword,
    userId,
    activePreferenceText,
    movedPreferenceText,
    approveSuggestionText,
    rejectSuggestionText
  };
}

async function seedMemoryPanelData(
  admin: SupabaseClient,
  seed: {
    userId: string;
    activePreferenceText: string;
    approveSuggestionText: string;
    rejectSuggestionText: string;
  }
) {
  const entries = await checked<Array<{ id: string }>>(() =>
    admin
      .from("canonical_memory_entries")
      .insert([
        memoryEntry(seed.userId, "preferences", seed.activePreferenceText, "active", "high"),
        memoryEntry(seed.userId, "user_profile", seed.approveSuggestionText, "suggested", "medium"),
        memoryEntry(seed.userId, "durable_memory", seed.rejectSuggestionText, "suggested", "low")
      ])
      .select("id")
  );
  if (!entries?.length) {
    throw new Error("Could not seed canonical memory entries: missing inserted entries");
  }

  await checked(() => admin.from("notes").insert({
    user_id: seed.userId,
    folder_path: "Memory/Daily/2026/06",
    title: "2026-06-20.md",
    note_type: "memory",
    body_md: "## Captured observation\nSeeded working memory log for E2E.",
    frontmatter_json: {},
    trust_state: "working",
    tags: [],
    created_by: "agent"
  }));

  await checked(() => admin.from("canonical_memory_entry_events").insert({
    user_id: seed.userId,
    entry_id: entries[0].id,
    event_type: "seeded",
    reason: "Seeded audit event for Auto Memory E2E.",
    source: "playwright"
  }));
}

function memoryEntry(
  userId: string,
  section: string,
  bodyMd: string,
  status: "active" | "suggested",
  confidence: "high" | "medium" | "low"
) {
  return {
    user_id: userId,
    section,
    body_md: bodyMd,
    normalized_key: `${section}:${bodyMd.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}`,
    status,
    confidence,
    sensitivity: "normal",
    source_type: "manual",
    source_label: "Playwright E2E seed",
    reason: "Seeded for Auto Memory E2E.",
    created_by: "user"
  };
}

async function signIn(page: Page, email: string, password: string): Promise<"signed-in" | "blocked"> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.goto("/", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
    const state = await Promise.race([
      page.getByRole("heading", { name: "Unlock OpenChamber" }).waitFor({ state: "visible", timeout: 15_000 }).then(() => "blocked" as const).catch(() => null),
      page.getByRole("heading", { name: /Sign in/i }).waitFor({ state: "visible", timeout: 15_000 }).then(() => "login" as const).catch(() => null)
    ]);

    if (state === "blocked") {
      return "blocked";
    }
    if (state === "login") {
      await page.getByLabel(/email/i).fill(email);
      await page.getByLabel(/password/i).fill(password);
      await page.getByRole("button", { name: /^Sign in$/i }).click();
    }

    try {
      await expect(page.getByRole("heading", { name: /Talk to/i })).toBeVisible({ timeout: 60_000 });
      return "signed-in";
    } catch (error) {
      if (attempt === 3) throw error;
      await page.waitForTimeout(attempt * 1000);
    }
  }
}

async function openMemoryPanel(page: Page, expectedMode: "safe" | "suggest_only" | "off") {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.goto("/knowledge?view=memory");

    try {
      await waitForMemoryPanel(page, expectedMode);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await page.waitForTimeout(attempt * 1000);
    }
  }
}

async function waitForMemoryPanel(page: Page, expectedMode: "safe" | "suggest_only" | "off") {
  await expect(page.getByLabel("Memory")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Memory options" }).click();
  await expect(page.getByLabel(/automatic memory/i)).toHaveValue(expectedMode, { timeout: 60_000 });
  await page.getByRole("button", { name: "Memory options" }).click();
}

async function openMemoryView(page: Page, label: "Memory summary" | "Review suggestions" | "Archived") {
  await page.getByRole("button", { name: "Memory options" }).click();
  await page.getByRole("button", { name: label, exact: false }).click();
}

function monitorMemoryFlow(page: Page) {
  const failedApiResponses: string[] = [];
  const consoleErrors: string[] = [];

  page.on("response", (response) => {
    const url = response.url();
    if ((url.includes("/api/memory") || url.includes("/api/workspace")) && response.status() >= 400) {
      failedApiResponses.push(`${response.status()} ${url}`);
    }
  });

  page.on("console", (message) => {
    if (message.type() === "error") {
      const location = message.location();
      const locationLabel = location.url
        ? ` (${location.url}:${location.lineNumber}:${location.columnNumber})`
        : "";
      consoleErrors.push(`${message.text()}${locationLabel}`);
    }
  });

  return {
    failedApiResponses,
    consoleErrors,
    clear() {
      failedApiResponses.length = 0;
      consoleErrors.length = 0;
    }
  };
}

async function assertAutoMemorySchema(admin: SupabaseClient) {
  const checks = [
    () => admin.from("workspace_settings").select("memory_auto_mode").limit(1),
    () => admin.from("canonical_memory_entries").select("id").limit(1),
    () => admin.from("canonical_memory_entry_events").select("id").limit(1)
  ];
  const results = await Promise.all(checks.map((check) => withSupabaseRetry("check Auto Memory schema", check)));
  const error = results.find((result) => result.error)?.error;
  if (error) {
    if (isRetryableSupabaseMessage(error.message)) {
      throw new Error(
        `Could not reach the Supabase E2E database after retries. Check network access and Supabase env before running this E2E test. Original error: ${error.message}`
      );
    }
    throw new Error(
      `Auto Memory schema is missing or inaccessible. Create the database from db/migrations before running this E2E test. Original error: ${error.message}`
    );
  }
}

function createSupabaseAdminForE2E() {
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error("Supabase admin env is required for memory E2E fixtures.");
  }
  return createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  });
}

type SupabaseResult<T = unknown> = {
  error?: { message?: string } | null;
  data?: T | null;
};

async function checked<T>(query: () => PromiseLike<SupabaseResult<T>>) {
  const result = await withSupabaseRetry("run Supabase E2E fixture query", query);
  if (result.error) {
    throw new Error(result.error.message);
  }
  return result.data;
}

async function deleteFixtureUser(fixture: MemoryFixture) {
  await deleteAuthUser(fixture.userId);
}

async function deleteAuthUser(userId: string) {
  try {
    const { error } = await deleteAuthUserViaRest(userId);
    if (error) {
      console.warn(`Could not delete E2E memory user ${userId}: ${error.message}`);
    }
  } catch (error) {
    console.warn(`Could not delete E2E memory user ${userId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function deleteAuthUserViaRest(userId: string): Promise<SupabaseResult> {
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { error: { message: "Supabase admin env is required for memory E2E cleanup." } };
  }
  const response = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/admin/users/${userId}`, {
    method: "DELETE",
    headers: {
      apikey: supabaseServiceRoleKey,
      Authorization: `Bearer ${supabaseServiceRoleKey}`
    },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    return { error: { message: `Supabase auth cleanup failed: ${response.status} ${await response.text()}` } };
  }
  return { data: null, error: null };
}

async function withSupabaseRetry<T extends SupabaseResult>(
  label: string,
  run: () => PromiseLike<T>,
  attempts = 3
): Promise<T> {
  let lastResult: T | undefined;
  let lastThrown: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await run();
      lastResult = result;
      if (!isRetryableSupabaseMessage(result.error?.message)) {
        return result;
      }
      lastThrown = new Error(result.error?.message ?? `${label} failed`);
    } catch (error) {
      lastThrown = error;
      if (!isRetryableSupabaseMessage(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
    }

    if (attempt < attempts) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, attempt * 1000));
    }
  }

  if (lastResult) return lastResult;
  throw lastThrown instanceof Error ? lastThrown : new Error(`${label} failed`);
}

function isRetryableSupabaseMessage(message: string | undefined) {
  return Boolean(message && /fetch failed|connect timeout|und_err_connect_timeout|network/i.test(message));
}

function getEnv(name: string) {
  return process.env[name] ?? localEnv[name];
}

function readLocalEnvFiles() {
  return [".env", ".env.local"].reduce<Record<string, string>>((env, fileName) => {
    const envPath = resolve(process.cwd(), fileName);
    if (!existsSync(envPath)) return env;

    for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      env[match[1]] = stripEnvValue(match[2].trim());
    }

    return env;
  }, {});
}

function stripEnvValue(value: string) {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
