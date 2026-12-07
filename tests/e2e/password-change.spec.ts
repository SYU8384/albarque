import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const localEnv = readLocalEnvFiles();
const supabaseUrl = getEnv("SUPABASE_URL") ?? getEnv("NEXT_PUBLIC_SUPABASE_URL");
const supabaseAnonKey = getEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
const supabaseServiceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
const hasSupabaseE2EEnv = Boolean(supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey);

type PasswordFixture = {
  admin: SupabaseClient;
  email: string;
  initialPassword: string;
  newPassword: string;
  userId: string;
};

test.describe("Account password change", () => {
  test.skip(!hasSupabaseE2EEnv, "Supabase E2E env is required for password-change browser tests.");

  test("enforces the current password and accepts only the new password at sign-in", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop", "Run the mutating Auth journey once; responsive coverage handles other viewports.");
    test.setTimeout(240_000);
    const fixture = await createPasswordFixture();

    try {
      await assertCurrentPasswordEnforcement(fixture);
      await signInThroughUi(page, fixture.email, fixture.initialPassword);
      await page.goto("/settings/account");
      await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole("region", { name: "Password" })).toBeVisible();

      await page.getByLabel("Current password").fill("definitely-not-the-current-password");
      await page.getByLabel("New password", { exact: true }).fill(fixture.newPassword);
      await page.getByLabel("Confirm new password").fill(fixture.newPassword);
      await page.getByRole("button", { name: "Update password" }).click();
      await expect(page.getByRole("alert")).toHaveText("Current password is incorrect. Try again.");

      await page.getByLabel("Current password").fill(fixture.initialPassword);
      await page.getByRole("button", { name: "Update password" }).click();
      await expect(page.getByRole("status")).toContainText("Password updated.");
      await expect(page.getByLabel("Current password")).toHaveValue("");
      await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Confirm new password")).toHaveValue("");

      await page.reload();
      await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible({ timeout: 60_000 });

      await page.getByLabel("Email").fill(fixture.email);
      await page.getByLabel("Password", { exact: true }).fill(fixture.initialPassword);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.locator(".agent-status")).toContainText(/invalid|incorrect|failed|credentials/i, { timeout: 30_000 });

      await page.getByLabel("Password", { exact: true }).fill(fixture.newPassword);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible({ timeout: 60_000 });
    } finally {
      await deleteFixtureUser(fixture);
    }
  });
});

async function assertCurrentPasswordEnforcement(fixture: PasswordFixture) {
  if (!supabaseUrl || !supabaseAnonKey) throw new Error("Public Supabase env is required.");
  const probe = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { error: signInError } = await probe.auth.signInWithPassword({
    email: fixture.email,
    password: fixture.initialPassword
  });
  if (signInError) throw signInError;

  const missingCurrent = await probe.auth.updateUser({ password: fixture.newPassword });
  expect(missingCurrent.error?.code, "Supabase Auth must require current_password outside the product UI.").toBe("current_password_required");

  const wrongCurrent = await probe.auth.updateUser({
    password: fixture.newPassword,
    current_password: "definitely-not-the-current-password"
  });
  expect(wrongCurrent.error?.code, "Supabase Auth must reject an incorrect current password.").toBe("current_password_invalid");
  await probe.auth.signOut({ scope: "local" });
}

async function createPasswordFixture(): Promise<PasswordFixture> {
  if (!supabaseUrl || !supabaseServiceRoleKey) throw new Error("Supabase admin env is required for password fixtures.");
  const admin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const runId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const email = `e2e-password-${runId}@albarque.com`;
  const initialPassword = `OM-start-${randomBytes(18).toString("base64url")}!9`;
  const newPassword = `OM-next-${randomBytes(18).toString("base64url")}!9`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: initialPassword, email_confirm: true });
  if (error || !data.user) throw new Error(`Could not create password E2E user: ${error?.message ?? "missing user"}`);

  const userId = data.user.id;
  try {
    await checked(admin.from("profiles").upsert({ user_id: userId, display_name: email }));
    await checked(admin.from("workspace_settings").upsert({
      user_id: userId,
      onboarding_complete: true,
      bootstrap_step: "personalization",
      bootstrap_answers: {
        agentName: "Mina",
        voicePreset: "calm_operator",
        creatorProfile: {
          creatorType: "educator",
          channels: ["email"],
          contentOrOffer: "account settings",
          audience: "workspace users",
          goals: ["organize_memory"]
        }
      },
      onboarding_todos: [],
      chat_messages: [],
      memory_auto_mode: "safe"
    }));
    await checked(admin.from("notes").insert({
      user_id: userId,
      folder_path: "OpenClaw",
      title: "AGENTS.md",
      note_type: "skill",
      body_md: "# AGENTS.md\n\n## Manager identity\n- Name: Mina\n",
      frontmatter_json: {},
      trust_state: "approved",
      tags: ["openclaw", "agents"],
      created_by: "user"
    }));
    await checked(admin.from("agent_sessions").insert({
      user_id: userId,
      kind: "continuous_chat",
      title: "Continuous conversation",
      description: "Password-change E2E fixture.",
      status: "monitoring",
      last_rotated_at: null,
      message_count: 0,
      doctor_warnings: []
    }));
  } catch (error) {
    await admin.auth.admin.deleteUser(userId).catch(() => undefined);
    throw error;
  }

  return { admin, email, initialPassword, newPassword, userId };
}

async function signInThroughUi(page: Page, email: string, password: string) {
  await page.goto("/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("link", { name: "Albarque home" })).toBeVisible({ timeout: 60_000 });
}

async function checked(query: PromiseLike<{ error: { message: string } | null }>) {
  const result = await query;
  if (result.error) throw new Error(result.error.message);
}

async function deleteFixtureUser(fixture: PasswordFixture) {
  const { error } = await fixture.admin.auth.admin.deleteUser(fixture.userId);
  if (error) console.warn(`Could not delete password E2E user ${fixture.userId}: ${error.message}`);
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
