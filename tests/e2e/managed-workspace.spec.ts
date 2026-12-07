import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { randomBytes } from "crypto";
import { existsSync, readFileSync } from "fs";
import path from "path";

loadLocalEnv();

const TEST_EMAIL = process.env.ALBARQUE_E2E_MANAGED_EMAIL ?? "e2e_managed_workspace@albarque.com";
const TEST_PASSWORD = process.env.ALBARQUE_E2E_MANAGED_PASSWORD ?? randomBytes(32).toString("base64url");
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const missingEnv = [
  !SUPABASE_URL ? "NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL" : "",
  !SUPABASE_ANON_KEY ? "NEXT_PUBLIC_SUPABASE_ANON_KEY" : "",
  !SUPABASE_SERVICE_ROLE_KEY ? "SUPABASE_SERVICE_ROLE_KEY" : ""
].filter(Boolean);

test.skip(missingEnv.length > 0, `Managed workspace E2E requires ${missingEnv.join(", ")}.`);

type FixtureIds = {
  batchTitle: string;
  emailSubject: string;
  opportunityTitle: string;
};

test.describe("Managed workspace email-to-work flow", () => {
  test("opens Settings on the first click after client-side Inbox navigation", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop", "This navigation regression is desktop-specific.");
    test.setTimeout(180_000);

    const admin = createAdminClient();
    const user = await ensureConfirmedUser(admin, TEST_EMAIL, TEST_PASSWORD);

    try {
      await cleanupDedicatedUserRows(admin, user.id);
      const signInResult = await signIn(page, TEST_EMAIL, TEST_PASSWORD);
      test.skip(
        signInResult === "blocked",
        "OpenChamber password gate is blocking the Playwright target before Albarque loads."
      );
      if (signInResult === "blocked") return;
      await resetWorkspaceThroughApp(page);
      await markWorkspaceReady(admin, user.id);

      await page.goto("/manager");
      await page.getByRole("button", { name: "Inbox", exact: true }).click();
      await expect(page.locator(".om-main-header-eyebrow", { hasText: "Inbox" })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(page).toHaveURL(/\/settings\/account$/);
      await expect(page.locator(".om-main-header-title", { hasText: "Settings" })).toBeVisible({ timeout: 60_000 });
    } finally {
      await cleanupDedicatedUserRows(admin, user.id);
    }
  });

  test("adds a routed email to Work and preserves an existing review packet", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const admin = createAdminClient();
    const user = await ensureConfirmedUser(admin, TEST_EMAIL, TEST_PASSWORD);
    const observed = observeSmoothManagedWorkspaceFlow(page);

    try {
      await cleanupDedicatedUserRows(admin, user.id);
      const signInResult = await signIn(page, TEST_EMAIL, TEST_PASSWORD);
      test.skip(
        signInResult === "blocked",
        "OpenChamber password gate is blocking the Playwright target before Albarque loads."
      );
      if (signInResult === "blocked") return;
      await resetWorkspaceThroughApp(page);
      await markWorkspaceReady(admin, user.id);
      const fixture = await seedManagedWorkspaceEmail(admin, user.id);

      await page.goto("/inbox");
      await expect(page.locator(".om-main-header-eyebrow", { hasText: "Inbox" })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(fixture.emailSubject)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole("searchbox", { name: "Search mail" })).toBeVisible();
      await expect(page.getByText("Adjust triage")).toHaveCount(0);
      await expect(page.getByText("Manage this")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add to Work" })).toBeVisible();
      await expect(page.getByText("Disposition")).toHaveCount(0);
      await page.getByText("More").first().click();
      await page.getByRole("menuitem", { name: "Triage details" }).click();
      const organization = page.getByRole("dialog", { name: "Mail status and categories" });
      await expect(organization.getByRole("combobox", { name: "Mail status" })).toBeVisible();
      await expect(organization.getByRole("combobox", { name: "Add category" })).toBeVisible();
      await organization.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Add to Work" }).click();
      await expect(page.getByText("Added to the Work queue.")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("Work draft in Review")).toBeVisible();

      await page.goto("/review");
      await expect(page.getByRole("button", { name: fixture.emailSubject })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: fixture.emailSubject }).click();
      await expect(page.getByRole("dialog", { name: fixture.emailSubject })).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve selected" })).toBeEnabled();
      await page.getByRole("button", { name: "Approve selected" }).click();
      await expect(page.getByRole("heading", { name: /0 items ready for review/i })).toBeVisible({ timeout: 30_000 });

      await page.goto("/relationships");
      await expect(page.getByText("Aki Studio").first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(/1 source link/).first()).toBeVisible();

      await page.goto("/opportunities");
      await expect(page.getByText(fixture.opportunityTitle).first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText("Send media kit and rates").first()).toBeVisible();
      await expect(page.getByText(/1 source link/).first()).toBeVisible();
      await page.getByRole("button", { name: "Create project" }).click();
      await expect(page.getByText(`Review packet ready: Create project from ${fixture.opportunityTitle}`)).toBeVisible({ timeout: 20_000 });

      await page.goto("/review");
      await expect(page.getByRole("button", { name: `Create project from ${fixture.opportunityTitle}` })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: `Create project from ${fixture.opportunityTitle}` }).click();
      await page.getByRole("button", { name: "Approve selected" }).click();
      await expect(page.getByRole("heading", { name: /0 items ready for review/i })).toBeVisible({ timeout: 30_000 });

      await page.goto("/work?view=projects");
      await expect(page.getByText(fixture.opportunityTitle).first()).toBeVisible({ timeout: 60_000 });

      await page.goto("/inbox");
      await expect(page.getByText(fixture.emailSubject)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText("Linked to 3 records")).toBeVisible({ timeout: 20_000 });

      expect(observed.pageErrors, "No uncaught browser errors should occur").toEqual([]);
      expect(observed.consoleErrors, "No browser console errors should occur").toEqual([]);
      expect(observed.failedApiResponses, "Managed workspace API calls should not fail").toEqual([]);
    } finally {
      await cleanupDedicatedUserRows(admin, user.id);
    }
  });

  test("pins a category and fixes its matching on desktop and mobile", async ({ page }, testInfo) => {
    test.skip(!["chromium-desktop", "chromium-mobile"].includes(testInfo.project.name), "Focused category journey covers desktop and mobile.");
    test.setTimeout(180_000);

    const admin = createAdminClient();
    const user = await ensureConfirmedUser(admin, TEST_EMAIL, TEST_PASSWORD);
    const category = {
      id: "label-clients",
      slug: "clients",
      name: "Clients",
      kind: "custom",
      description: "Messages from current clients.",
      routingInstructions: "Messages from current clients.",
      counterexamples: "",
      applicationMode: "auto",
      status: "active",
      createdBy: "user",
      isPinned: false,
      isHidden: false
    };
    const proposal = {
      id: "proposal-e2e",
      labelId: category.id,
      clientRequestId: "e2e-request",
      instruction: "Emails from this sender belong here",
      plainLanguageChanges: ["Include email from this sender in Clients."],
      definitionPatch: {},
      ruleChanges: [{ action: "create", condition: { type: "exact_sender", value: "aki.e2e@example.com" }, summary: "Always include this sender." }],
      sourceMessageChange: { action: "add", reason: "This sender is a current client." },
      warnings: [],
      preview: { scanned: 1, boundedTo: { days: 30, messages: 100, sample: 20 }, changes: [] },
      baseLabelUpdatedAt: new Date().toISOString(),
      status: "pending"
    };

    try {
      await cleanupDedicatedUserRows(admin, user.id);
      const signInResult = await signIn(page, TEST_EMAIL, TEST_PASSWORD);
      test.skip(signInResult === "blocked", "OpenChamber password gate is blocking the Playwright target before Albarque loads.");
      if (signInResult === "blocked") return;
      await resetWorkspaceThroughApp(page);
      await markWorkspaceReady(admin, user.id);
      const fixture = await seedManagedWorkspaceEmail(admin, user.id);

      await page.route("**/api/email/labels/counts", async (route) => {
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ labels: [{ ...category, counts: { total: 1, applied: 0, suggested: 0, dismissed: 0, inbox: 1, done: 0, views: { suggestions: 0, important: 1, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 } } }] })
        });
      });
      await page.route("**/api/email/labels?managerCache=*", async (route) => {
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ labels: [category] }) });
      });
      await page.route("**/api/email/labels/label-clients", async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ label: { ...category, isPinned: true } }) });
      });
      await page.route("**/api/email/labels/label-clients/refinements**", async (route) => {
        const request = route.request();
        if (request.url().endsWith("/approve")) {
          await route.fulfill({ contentType: "application/json", body: JSON.stringify({ proposal: { ...proposal, status: "approved" } }) });
          return;
        }
        if (request.method() === "GET") {
          await route.fulfill({ contentType: "application/json", body: JSON.stringify({ proposals: [] }) });
          return;
        }
        if (request.method() === "POST") {
          await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ proposal }) });
          return;
        }
        await route.continue();
      });

      await page.goto("/inbox");
      await page.getByRole("button", { name: /Important\(1\)/ }).click();
      await expect(page.getByText(fixture.emailSubject).first()).toBeVisible({ timeout: 60_000 });
      page.setDefaultTimeout(10_000);
      const categoriesTrigger = page.locator("button:visible").filter({ hasText: /^Categories$/ }).first();
      if (!await categoriesTrigger.isVisible().catch(() => false)) {
        await page.locator("button:visible").filter({ hasText: /^Refine/ }).first().click();
      }
      await categoriesTrigger.click();
      await expect(page.getByRole("menu", { name: "Categories" }).getByRole("menuitem", { name: "Clients (1)" })).toBeVisible();
      await page.getByRole("button", { name: "Keep Clients in filter bar" }).click();
      await expect(page.getByLabel("My categories").getByRole("button", { name: "Clients(1)" })).toBeVisible();

      await page.goto("/settings/email/categories?manageCategory=" + category.id);
      await page.getByRole("button", { name: "Refine this category" }).click();
      await page.getByLabel("What should change?").fill("Emails from this sender belong here");
      await page.getByRole("button", { name: "Prepare refinement" }).click();
      await expect(page.getByText("Include email from this sender in Clients.")).toBeVisible();
      await page.getByRole("button", { name: "Approve and apply" }).click();
      await expect(page.getByText("Category updated.")).toBeVisible();
    } finally {
      await cleanupDedicatedUserRows(admin, user.id);
    }
  });
});

function createAdminClient() {
  return createClient(SUPABASE_URL ?? "", SUPABASE_SERVICE_ROLE_KEY ?? "", {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

async function ensureConfirmedUser(admin: SupabaseClient, email: string, password: string): Promise<User> {
  const existing = await findAuthUserByEmail(admin, email);
  if (existing) {
    const { data, error } = await admin.auth.admin.updateUserById(existing.id, { password });
    if (error || !data.user) {
      throw new Error(error?.message ?? "Could not update E2E user password.");
    }
    await checked(admin.from("profiles").upsert({ user_id: data.user.id, display_name: email }));
    return data.user;
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true
  });
  if (error || !data.user) {
    throw new Error(error?.message ?? "Could not create E2E user.");
  }
  await checked(admin.from("profiles").upsert({ user_id: data.user.id, display_name: email }));
  return data.user;
}

async function findAuthUserByEmail(admin: SupabaseClient, email: string): Promise<User | null> {
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) {
      throw new Error(error.message);
    }
    const match = data.users.find((user) => user.email?.toLowerCase() === email.toLowerCase());
    if (match) {
      return match;
    }
    if (data.users.length < 1000) {
      return null;
    }
  }
  return null;
}

async function signIn(page: Page, email: string, password: string): Promise<"signed-in" | "blocked"> {
  await page.goto("/", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
  const state = await Promise.race([
    page.getByRole("heading", { name: "Unlock OpenChamber" }).waitFor({ state: "visible", timeout: 30_000 }).then(() => "blocked" as const).catch(() => null),
    page.getByLabel(/email/i).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => "login" as const).catch(() => null)
  ]);
  if (state === "blocked") {
    return "blocked";
  }
  if (state !== "login") {
    throw new Error("Albarque sign-in form did not load.");
  }
  await page.getByLabel(/email/i).first().fill(email);
  await page.getByLabel(/password/i).first().fill(password);
  await page.getByRole("button", { name: /sign in/i }).first().click();
  await expect(
    page
      .getByRole("link", { name: "Albarque home" })
      .or(page.getByRole("heading", { name: /Teach your manager who you are\.|Finish setting up your manager\./ }))
  ).toBeVisible({ timeout: 60_000 });
  return "signed-in";
}

async function resetWorkspaceThroughApp(page: Page) {
  const result = await page.evaluate(async () => {
    const response = await fetch("/api/workspace/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" })
    });
    return {
      ok: response.ok,
      status: response.status,
      body: await response.text()
    };
  });
  expect(result.ok, `Workspace reset failed (${result.status}): ${result.body}`).toBe(true);
}

async function markWorkspaceReady(admin: SupabaseClient, userId: string) {
  await checked(
    admin
      .from("workspace_settings")
      .update({
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: {
          creatorProfile: {
            creatorType: "business_creator",
            channels: ["email"],
            contentOrOffer: "Partnership launches",
            audience: "Commercial partners",
            goals: ["manage_partnerships", "improve_inbox"],
            customGoal: "",
            revenueModels: ["partnerships"],
            importantRelationships: "Aki Studio",
            boundariesAndPreferences: "Keep inferred email work approval-first."
          },
          tone: "Direct and practical",
          workflowStyle: "Review packet first",
          folderPreference: "Default",
          agentName: "Mina",
          agentNameCustom: "",
          voicePreset: "calm_operator",
          voiceInstructions: ""
        },
        updated_at: new Date().toISOString()
      })
      .eq("user_id", userId)
  );
  await checked(
    admin.from("notes").insert({
      user_id: userId,
      folder_path: "OpenClaw",
      title: "AGENTS.md",
      note_type: "skill",
      body_md: "# AGENTS.md\n\nSeeded baseline Manager instructions for the managed-workspace E2E journey.",
      frontmatter_json: {},
      trust_state: "approved",
      tags: ["openclaw", "agents"],
      created_by: "agent"
    })
  );
}

async function seedManagedWorkspaceEmail(admin: SupabaseClient, userId: string): Promise<FixtureIds> {
  const runId = randomBytes(6).toString("hex");
  const routeKey = `rte_${randomBytes(12).toString("hex")}`;
  const now = new Date();
  const emailSubject = "Aki Studio July launch partnership";
  const batchTitle = "Manage Aki Studio partnership";
  const contactMutationId = `e2e-${runId}-contact`;
  const opportunityMutationId = `e2e-${runId}-opportunity`;
  const taskMutationId = `e2e-${runId}-task`;
  const evidence = [
    "Aki Studio asked for media kit, rates, and a July launch discussion.",
    "The message includes a next-step deadline for Friday."
  ];

  await checked(
    admin.from("email_routes").upsert({
      user_id: userId,
      route_key: routeKey,
      agent_email: `${routeKey}@albarque.com`,
      forwarding_verified: true,
      verification_token: `e2e-${runId}`,
      verified_at: now.toISOString(),
      updated_at: now.toISOString()
    })
  );

  const message = await checkedSingle<{ id: string }>(
    admin
      .from("email_messages")
      .insert({
        user_id: userId,
        route_key: routeKey,
        resend_email_id: `e2e-managed-${runId}`,
        provider: "gmail",
        sender: "Aki Studio <aki.e2e@example.com>",
        recipients: [TEST_EMAIL],
        subject: emailSubject,
        text_body: "Hi, can you send your media kit and rates for our July launch? If this fits, let's book a planning call next week.",
        html_body: null,
        message_id: `<e2e-managed-${runId}@albarque.com>`,
        references_header: [],
        attachment_summaries: [],
        triage_queue: "review",
        triage_disposition: "inbox",
        triage_priority: "high",
        triage_source: "fallback",
        triage_summary: "Potential partnership request from Aki Studio.",
        triage_suggested_action: "Review as a partnership opportunity and follow up with media kit and rates.",
        triage_confidence: 0.9,
        triage_reason: "Seeded E2E managed-work fixture.",
        triage_updated_at: now.toISOString(),
        triage_version: 2,
        card_preview: "Potential partnership request from Aki Studio for a July launch.",
        card_content_flags: [],
        card_updated_at: now.toISOString(),
        received_at: now.toISOString()
      })
      .select("id")
      .single()
  );

  const batch = await checkedSingle<{ id: string }>(
    admin
      .from("workspace_proposal_batches")
      .insert({
        user_id: userId,
        source_type: "email",
        source_id: message.id,
        source_message_id: message.id,
        title: batchTitle,
        summary: "Create relationship, opportunity, and task records from the Aki Studio email.",
        reason: "Seeded legacy packet verifies Review approval and source backlinks.",
        confidence: 0.95,
        dedupe_key: `email-work:v2:${message.id}`,
        status: "pending"
      })
      .select("id")
      .single()
  );

  const mutations = [
    {
      id: contactMutationId,
      user_id: userId,
      kind: "create_contact",
      payload: {
        id: contactMutationId,
        kind: "create_contact",
        proposalBatchId: batch.id,
        sequenceNo: 1,
        dedupeKey: `e2e:${runId}:relationship`,
        reason: "Track the sender as a relationship.",
        evidence,
        confidence: 0.95,
        selected: true,
        contact: {
          label: "Aki Studio",
          kind: "partner",
          email: "aki.e2e@example.com",
          organization: "Aki Studio",
          status: "lead",
          notes: "Partnership lead from routed E2E email.",
          entityType: "organization",
          relationshipSummary: "Potential launch partner requesting media kit and rates.",
          importance: "high",
          lastInteractionAt: now.toISOString()
        }
      },
      proposal_batch_id: batch.id,
      sequence_no: 1,
      dedupe_key: `e2e:${runId}:relationship`,
      reason: "Track the sender as a relationship.",
      evidence_json: evidence,
      confidence: 0.95,
      depends_on_mutation_ids: [],
      selected: true
    },
    {
      id: opportunityMutationId,
      user_id: userId,
      kind: "create_opportunity",
      payload: {
        id: opportunityMutationId,
        kind: "create_opportunity",
        proposalBatchId: batch.id,
        sequenceNo: 2,
        dedupeKey: `e2e:${runId}:opportunity`,
        reason: "Open a partnership opportunity from the email.",
        evidence,
        confidence: 0.93,
        selected: true,
        dependsOnMutationIds: [contactMutationId],
        opportunity: {
          title: emailSubject,
          kind: "partnership",
          contactId: `mutation:${contactMutationId}`,
          status: "open",
          stage: "qualifying",
          valueLabel: "Partnership launch",
          notes: "Aki Studio asked for media kit and rates for a July launch.",
          nextAction: "Send media kit and rates",
          nextActionDueAt: addDays(now, 3),
          decisionAt: addDays(now, 7),
          riskSummary: "Needs qualification before committing."
        }
      },
      proposal_batch_id: batch.id,
      sequence_no: 2,
      dedupe_key: `e2e:${runId}:opportunity`,
      reason: "Open a partnership opportunity from the email.",
      evidence_json: evidence,
      confidence: 0.93,
      depends_on_mutation_ids: [contactMutationId],
      selected: true
    },
    {
      id: taskMutationId,
      user_id: userId,
      kind: "create_task",
      payload: {
        id: taskMutationId,
        kind: "create_task",
        proposalBatchId: batch.id,
        sequenceNo: 3,
        dedupeKey: `e2e:${runId}:task`,
        reason: "Create the immediate follow-up task.",
        evidence,
        confidence: 0.92,
        selected: true,
        dependsOnMutationIds: [opportunityMutationId],
        task: {
          title: "Send media kit and rates to Aki Studio",
          status: "open",
          priority: "high",
          owner: "user",
          opportunityId: `mutation:${opportunityMutationId}`,
          dueAt: addDays(now, 3),
          sourceEmailMessageId: message.id,
          sourceProposalBatchId: batch.id
        }
      },
      proposal_batch_id: batch.id,
      sequence_no: 3,
      dedupe_key: `e2e:${runId}:task`,
      reason: "Create the immediate follow-up task.",
      evidence_json: evidence,
      confidence: 0.92,
      depends_on_mutation_ids: [opportunityMutationId],
      selected: true
    }
  ];

  await checked(admin.from("pending_workspace_mutations").insert(mutations));

  return {
    batchTitle,
    emailSubject,
    opportunityTitle: emailSubject
  };
}

function observeSmoothManagedWorkspaceFlow(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedApiResponses: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error" && !isBenignConsoleError(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("response", (response) => {
    const url = response.url();
    if (response.status() >= 400 && isManagedWorkspaceApiUrl(url)) {
      failedApiResponses.push(`${response.status()} ${url}`);
    }
  });

  return { consoleErrors, pageErrors, failedApiResponses };
}

function isManagedWorkspaceApiUrl(url: string) {
  return [
    "/api/workspace",
    "/api/email/messages",
    "/api/review",
    "/api/opportunities"
  ].some((pathPart) => url.includes(pathPart));
}

function isBenignConsoleError(text: string) {
  return /favicon|ResizeObserver loop|AbortError/i.test(text);
}

async function cleanupDedicatedUserRows(admin: SupabaseClient, userId: string) {
  for (const table of [
    "email_work_extraction_jobs",
    "workspace_mutation_audit_events",
    "pending_workspace_mutations",
    "workspace_object_source_refs",
    "workspace_project_milestones",
    "workspace_tasks",
    "workspace_calendar_items",
    "workspace_opportunities",
    "workspace_contacts",
    "workspace_plans",
    "workspace_proposal_batches",
    "email_drafts",
    "email_messages",
    "email_routes"
  ]) {
    await checked(admin.from(table).delete().eq("user_id", userId));
  }
}

async function checked<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) {
    throw new Error(error.message);
  }
  return data;
}

async function checkedSingle<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const data = await checked(query);
  if (!data) {
    throw new Error("Expected one row.");
  }
  return data;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next.toISOString();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadLocalEnv() {
  for (const file of [".env.local", ".env"]) {
    const envPath = path.join(process.cwd(), file);
    if (!existsSync(envPath)) {
      continue;
    }
    const body = readFileSync(envPath, "utf8");
    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match || process.env[match[1]]) {
        continue;
      }
      process.env[match[1]] = unquoteEnvValue(match[2].trim());
    }
  }
}

function unquoteEnvValue(value: string) {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
