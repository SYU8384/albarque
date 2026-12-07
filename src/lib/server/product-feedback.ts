import { randomUUID } from "crypto";
import { createSupabaseAdmin } from "./supabase-admin";
import {
  PRODUCT_FEEDBACK_MAX_IMAGES,
  PRODUCT_FEEDBACK_MAX_MESSAGE_LENGTH,
  isAcceptedProductFeedbackImage,
  isProductFeedbackCategory,
  productFeedbackImageError,
  type ProductFeedbackCategory,
  type ProductFeedbackAction,
  type ProductFeedbackView,
} from "@/lib/product-feedback";
import { runProductFeedbackAnalysis } from "./product-feedback-runtime";

const FEEDBACK_BUCKET = "product-feedback";
const PAGE_SIZE_DEFAULT = 25;
const PAGE_SIZE_MAX = 100;
const ANALYSIS_BATCH_SIZE = 12;

type Db = ReturnType<typeof createSupabaseAdmin>;

type StoredAttachment = {
  id: string;
  feedback_id: string;
  storage_path: string;
  filename: string;
  content_type: string;
  byte_size: number;
};

type StoredFeedback = {
  id: string;
  user_id: string;
  category: ProductFeedbackCategory;
  message: string;
  client_context: Record<string, unknown> | null;
  starred: boolean;
  archived: boolean;
  created_at: string;
  product_feedback_attachments?: StoredAttachment[];
};

type StoredAnalysis = {
  id: string;
  category: ProductFeedbackCategory | null;
  feedback_ids: string[];
  feedback_count: number;
  model: string;
  result: ProductFeedbackAnalysis;
  created_at: string;
};

export type ProductFeedbackAttachmentInput = {
  filename: string;
  contentType: string;
  bytes: Buffer;
};

export type ProductFeedbackAnalysis = {
  executiveSummary: string;
  themes: Array<{
    title: string;
    summary: string;
    feedbackIds: string[];
    reportCount: number;
    distinctUserCount: number;
    repeatSubmitterCount: number;
    repeatReportCount: number;
  }>;
  recommendations: Array<{
    title: string;
    rationale: string;
    priority: "high" | "medium" | "low";
    feedbackIds: string[];
  }>;
};

class ProductFeedbackError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ProductFeedbackError";
  }
}

export function productFeedbackErrorStatus(error: unknown) {
  return error instanceof ProductFeedbackError ? error.status : undefined;
}

export async function createProductFeedback(
  userId: string,
  input: {
    category: unknown;
    message: unknown;
    attachments: ProductFeedbackAttachmentInput[];
    clientContext?: Record<string, unknown>;
  },
  db: Db = createSupabaseAdmin(),
) {
  if (!isProductFeedbackCategory(input.category)) {
    throw new ProductFeedbackError("Choose suggestion, bug, or other.");
  }
  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (!message) throw new ProductFeedbackError("Describe your feedback before sending it.");
  if (message.length > PRODUCT_FEEDBACK_MAX_MESSAGE_LENGTH) {
    throw new ProductFeedbackError(`Feedback must be ${PRODUCT_FEEDBACK_MAX_MESSAGE_LENGTH.toLocaleString()} characters or fewer.`);
  }
  if (input.attachments.length > PRODUCT_FEEDBACK_MAX_IMAGES) {
    throw new ProductFeedbackError(`Attach up to ${PRODUCT_FEEDBACK_MAX_IMAGES} images.`);
  }
  input.attachments.forEach((attachment) => {
    const imageError = productFeedbackImageError({
      name: attachment.filename,
      type: attachment.contentType,
      size: attachment.bytes.length,
    });
    if (imageError || !isAcceptedProductFeedbackImage({ type: attachment.contentType, size: attachment.bytes.length })) {
      throw new ProductFeedbackError(imageError ?? "One of the images is not supported.");
    }
  });

  const feedbackId = randomUUID();
  const context = sanitizeClientContext(input.clientContext);
  const { error: insertError } = await db.from("product_feedback").insert({
    id: feedbackId,
    user_id: userId,
    category: input.category,
    message,
    client_context: context,
  });
  if (insertError) throw new ProductFeedbackError(`Could not save feedback: ${insertError.message}`, 500);

  const uploadedPaths: string[] = [];
  try {
    const attachmentRows: Array<Record<string, unknown>> = [];
    for (const attachment of input.attachments) {
      const attachmentId = randomUUID();
      const extension = extensionForContentType(attachment.contentType);
      const storagePath = `${userId}/${feedbackId}/${attachmentId}.${extension}`;
      const { error: uploadError } = await db.storage.from(FEEDBACK_BUCKET).upload(storagePath, attachment.bytes, {
        contentType: attachment.contentType,
        upsert: false,
      });
      if (uploadError) throw new Error(uploadError.message);
      uploadedPaths.push(storagePath);
      attachmentRows.push({
        id: attachmentId,
        feedback_id: feedbackId,
        storage_bucket: FEEDBACK_BUCKET,
        storage_path: storagePath,
        filename: sanitizeFilename(attachment.filename),
        content_type: attachment.contentType,
        byte_size: attachment.bytes.length,
      });
    }
    if (attachmentRows.length) {
      const { error: attachmentError } = await db.from("product_feedback_attachments").insert(attachmentRows);
      if (attachmentError) throw new Error(attachmentError.message);
    }
  } catch (error) {
    if (uploadedPaths.length) await db.storage.from(FEEDBACK_BUCKET).remove(uploadedPaths).catch(() => undefined);
    try {
      await db.from("product_feedback").delete().eq("id", feedbackId);
    } catch {}
    throw new ProductFeedbackError("Could not upload screenshots. Nothing was submitted; try again.", 500);
  }

  return { id: feedbackId };
}

export async function listAdminProductFeedback(
  input: { category?: ProductFeedbackCategory; sort?: "newest" | "oldest"; page?: number; limit?: number; view?: ProductFeedbackView },
  db: Db = createSupabaseAdmin(),
) {
  const page = validPage(input.page);
  const limit = validLimit(input.limit);
  const sort = input.sort === "oldest" ? "oldest" : "newest";
  let feedbackQuery = db
    .from("product_feedback")
    .select("id,user_id,category,message,client_context,created_at,starred,archived,product_feedback_attachments(id,feedback_id,storage_path,filename,content_type,byte_size)", { count: "exact" })
    .eq("deleted", input.view === "trash")
    .order("created_at", { ascending: sort === "oldest" })
    .order("id", { ascending: sort === "oldest" })
    .range((page - 1) * limit, page * limit - 1);
  if (input.view !== "trash") feedbackQuery = feedbackQuery.eq("archived", input.view === "archive");
  if (input.view === "starred") feedbackQuery = feedbackQuery.eq("starred", true);
  if (input.category) feedbackQuery = feedbackQuery.eq("category", input.category);
  const { data, error, count } = await feedbackQuery;
  if (error) throw new ProductFeedbackError(`Could not load feedback: ${error.message}`, 500);

  const rows = (data ?? []) as StoredFeedback[];
  const authorIds = Array.from(new Set(rows.map((row) => row.user_id)));
  const profiles = authorIds.length
    ? await db.from("profiles").select("user_id,display_name").in("user_id", authorIds)
    : { data: [], error: null };
  if (profiles.error) throw new ProductFeedbackError(`Could not load feedback authors: ${profiles.error.message}`, 500);
  const authorNames = new Map((profiles.data ?? []).map((profile) => [profile.user_id, profile.display_name || "Unnamed user"]));

  let analysisQuery = db
    .from("product_feedback_analysis_runs")
    .select("id,category,feedback_ids,feedback_count,model,result,created_at")
    .order("created_at", { ascending: false })
    .limit(8);
  analysisQuery = input.category ? analysisQuery.eq("category", input.category) : analysisQuery.is("category", null);
  const { data: analyses, error: analysesError } = await analysisQuery;
  if (analysesError) throw new ProductFeedbackError(`Could not load analysis history: ${analysesError.message}`, 500);

  return {
    feedback: rows.map((row) => ({
      id: row.id,
      category: row.category,
      message: row.message,
      clientContext: row.client_context ?? {},
      createdAt: row.created_at,
      starred: row.starred,
      archived: row.archived,
      author: { id: row.user_id, displayName: authorNames.get(row.user_id) ?? "Unnamed user" },
      attachments: (row.product_feedback_attachments ?? []).map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        contentType: attachment.content_type,
        byteSize: attachment.byte_size,
        url: `/api/admin/feedback/attachments/${attachment.id}`,
      })),
    })),
    page,
    limit,
    total: count ?? 0,
    totalPages: Math.max(1, Math.ceil((count ?? 0) / limit)),
    analyses: (analyses ?? []) as StoredAnalysis[],
  };
}

const feedbackActionChanges = {
  star: { starred: true },
  unstar: { starred: false },
  archive: { archived: true },
  unarchive: { archived: false },
  delete: { deleted: true },
  restore: { deleted: false },
} satisfies Record<ProductFeedbackAction, Record<string, boolean>>;

export async function updateAdminProductFeedback(
  id: string,
  action: ProductFeedbackAction,
  db: Db = createSupabaseAdmin(),
) {
  let query = db.from("product_feedback").update(feedbackActionChanges[action]).eq("id", id);
  if (action !== "delete" && action !== "restore") query = query.eq("deleted", false);
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new ProductFeedbackError("Could not update the report.", 500);
  if (!data) throw new ProductFeedbackError("This report is no longer available in this view.", 404);
  return { id: data.id };
}

export async function downloadAdminProductFeedbackAttachment(attachmentId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db
    .from("product_feedback_attachments")
    .select("id,storage_bucket,storage_path,filename,content_type")
    .eq("id", attachmentId)
    .maybeSingle();
  if (error) throw new ProductFeedbackError(`Could not load screenshot: ${error.message}`, 500);
  if (!data) throw new ProductFeedbackError("Screenshot not found.", 404);
  const { data: blob, error: downloadError } = await db.storage.from(data.storage_bucket).download(data.storage_path);
  if (downloadError || !blob) throw new ProductFeedbackError("Could not load screenshot.", 502);
  return { blob, filename: data.filename, contentType: data.content_type };
}

export async function analyzeProductFeedback(
  adminUserId: string,
  category: ProductFeedbackCategory | undefined,
  db: Db = createSupabaseAdmin(),
) {
  let query = db
    .from("product_feedback")
    .select("id,user_id,category,message,created_at,product_feedback_attachments(id,storage_path,content_type)")
    .eq("archived", false)
    .eq("deleted", false)
    .order("created_at", { ascending: false });
  if (category) query = query.eq("category", category);
  const { data, error } = await query;
  if (error) throw new ProductFeedbackError(`Could not load feedback for analysis: ${error.message}`, 500);
  const rows = (data ?? []) as Array<StoredFeedback & { product_feedback_attachments?: Array<Pick<StoredAttachment, "id" | "storage_path" | "content_type">> }>;
  if (!rows.length) throw new ProductFeedbackError("There is no feedback in this scope to analyze.", 409);

  const aliases = aliasesFor(rows);
  const batches = chunk(rows, ANALYSIS_BATCH_SIZE);
  const batchResults: unknown[] = [];
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const imageUrls = await imageUrlsFor(batch, db);
    const response = await runProductFeedbackAnalysis({
      prompt: batchPrompt(batch, aliases),
      validate: value => validateBatchResult(value, new Set(batch.map(row => row.id))),
      imageUrls,
      idempotencyKey: `product-feedback:${category ?? "all"}:${index}:${feedbackFingerprint(batch)}`,
    });
    batchResults.push(validateBatchResult(response, new Set(batch.map((row) => row.id))));
  }

  const finalResponse = await runProductFeedbackAnalysis({
    prompt: finalPrompt(rows, aliases, batchResults),
    validate: value => validateFinalResult(value, new Set(rows.map(row => row.id))),
    imageUrls: [],
    idempotencyKey: `product-feedback:${category ?? "all"}:final:${feedbackFingerprint(rows)}`,
  });
  const result = enrichProductFeedbackAnalysis(validateFinalResult(finalResponse, new Set(rows.map((row) => row.id))), rows);
  const { data: saved, error: saveError } = await db
    .from("product_feedback_analysis_runs")
    .insert({
      created_by: adminUserId,
      category: category ?? null,
      feedback_ids: rows.map((row) => row.id),
      feedback_count: rows.length,
      model: finalResponse.runtimeMetadata?.model ?? "unknown",
      result,
    })
    .select("id,category,feedback_ids,feedback_count,model,result,created_at")
    .single();
  if (saveError || !saved) throw new ProductFeedbackError(`Could not save analysis: ${saveError?.message ?? "unknown error"}`, 500);
  return saved as StoredAnalysis;
}

function sanitizeClientContext(value: Record<string, unknown> | undefined) {
  if (!value || typeof value !== "object") return {};
  const pick = (key: string, max: number) => typeof value[key] === "string" ? value[key].slice(0, max) : undefined;
  return {
    ...(pick("path", 240) ? { path: pick("path", 240) } : {}),
    ...(pick("viewport", 60) ? { viewport: pick("viewport", 60) } : {}),
    ...(pick("userAgent", 500) ? { userAgent: pick("userAgent", 500) } : {}),
  };
}

function extensionForContentType(contentType: string) {
  return contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
}

function sanitizeFilename(value: string) {
  const basename = value.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f]/g, "").trim();
  return (basename || "screenshot").slice(0, 180);
}

function validPage(value: number | undefined) {
  const page = value ?? 1;
  if (!Number.isInteger(page) || page < 1) throw new ProductFeedbackError("Invalid page. Use a positive integer.");
  return page;
}

function validLimit(value: number | undefined) {
  const limit = value ?? PAGE_SIZE_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE_MAX) {
    throw new ProductFeedbackError(`Invalid limit. Use an integer from 1 to ${PAGE_SIZE_MAX}.`);
  }
  return limit;
}

function aliasesFor(rows: StoredFeedback[]) {
  const aliases = new Map<string, string>();
  rows.forEach((row) => {
    if (!aliases.has(row.user_id)) aliases.set(row.user_id, `User ${String.fromCharCode(65 + aliases.size)}`);
  });
  return aliases;
}

async function imageUrlsFor(rows: Array<StoredFeedback & { product_feedback_attachments?: Array<Pick<StoredAttachment, "id" | "storage_path" | "content_type">> }>, db: Db) {
  const paths = rows.flatMap((row) => row.product_feedback_attachments ?? []).map((attachment) => attachment.storage_path);
  if (!paths.length) return [];
  const { data, error } = await db.storage.from(FEEDBACK_BUCKET).createSignedUrls(paths, 15 * 60);
  if (error || !data) throw new ProductFeedbackError("Could not prepare screenshots for analysis.", 502);
  return data.flatMap((item) => item.signedUrl ? [item.signedUrl] : []);
}

function batchPrompt(rows: StoredFeedback[], aliases: Map<string, string>) {
  return [
    "You are analyzing a bounded batch of signed-in product feedback for an administrator. Screenshots attached to this request are evidence for the listed reports; use them when useful.",
    "Return JSON only: {\"themes\":[{\"title\":string,\"summary\":string,\"feedbackIds\":[string]}]}. Include every source report only when it supports the theme. Do not invent IDs, users, or facts.",
    "Reports:",
    ...rows.map((row) => `[${row.id}] author=${aliases.get(row.user_id)} category=${row.category} date=${row.created_at}\n${row.message}`),
  ].join("\n\n");
}

function finalPrompt(rows: StoredFeedback[], aliases: Map<string, string>, batchResults: unknown[]) {
  const catalog = rows.map((row) => ({ id: row.id, author: aliases.get(row.user_id), category: row.category, date: row.created_at }));
  return [
    "Synthesize product feedback findings from the batch analyses below. Return JSON only with this exact shape:",
    "{\"executiveSummary\":string,\"themes\":[{\"title\":string,\"summary\":string,\"feedbackIds\":[string]}],\"recommendations\":[{\"title\":string,\"rationale\":string,\"priority\":\"high\"|\"medium\"|\"low\",\"feedbackIds\":[string]}]}",
    "Use only feedback IDs in the catalog. Merge related batch findings where justified. Do not treat repeat reports from one author as consensus; server-side reporting calculates the actual counts.",
    `Catalog: ${JSON.stringify(catalog)}`,
    `Batch analyses: ${JSON.stringify(batchResults)}`,
  ].join("\n\n");
}

function validateBatchResult(value: unknown, allowedIds: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProductFeedbackError("AI returned an invalid batch analysis. Retry the analysis.", 502);
  const themes = (value as { themes?: unknown }).themes;
  if (!Array.isArray(themes)) throw new ProductFeedbackError("AI returned an invalid batch analysis. Retry the analysis.", 502);
  return { themes: themes.slice(0, 12).map((theme) => normalizeTheme(theme, allowedIds)) };
}

function validateFinalResult(value: unknown, allowedIds: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProductFeedbackError("AI returned an invalid analysis. Retry the analysis.", 502);
  const candidate = value as Record<string, unknown>;
  const executiveSummary = text(candidate.executiveSummary, 2000);
  if (!executiveSummary || !Array.isArray(candidate.themes) || !Array.isArray(candidate.recommendations)) {
    throw new ProductFeedbackError("AI returned an invalid analysis. Retry the analysis.", 502);
  }
  return {
    executiveSummary,
    themes: candidate.themes.slice(0, 12).map((theme) => normalizeTheme(theme, allowedIds)),
    recommendations: candidate.recommendations.slice(0, 8).map((recommendation) => normalizeRecommendation(recommendation, allowedIds)),
  };
}

function normalizeTheme(value: unknown, allowedIds: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProductFeedbackError("AI returned an invalid theme. Retry the analysis.", 502);
  const candidate = value as Record<string, unknown>;
  const title = text(candidate.title, 180);
  const summary = text(candidate.summary, 1200);
  const feedbackIds = sourceIds(candidate.feedbackIds, allowedIds);
  if (!title || !summary || !feedbackIds.length) throw new ProductFeedbackError("AI returned an invalid theme. Retry the analysis.", 502);
  return { title, summary, feedbackIds };
}

function normalizeRecommendation(value: unknown, allowedIds: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProductFeedbackError("AI returned an invalid recommendation. Retry the analysis.", 502);
  const candidate = value as Record<string, unknown>;
  const title = text(candidate.title, 180);
  const rationale = text(candidate.rationale, 1000);
  const feedbackIds = sourceIds(candidate.feedbackIds, allowedIds);
  const priority: "high" | "medium" | "low" | undefined = candidate.priority === "high" || candidate.priority === "medium" || candidate.priority === "low" ? candidate.priority : undefined;
  if (!title || !rationale || !priority || !feedbackIds.length) throw new ProductFeedbackError("AI returned an invalid recommendation. Retry the analysis.", 502);
  return { title, rationale, priority, feedbackIds };
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function sourceIds(value: unknown, allowedIds: Set<string>) {
  if (!Array.isArray(value)) return [];
  const ids = Array.from(new Set(value.filter((id): id is string => typeof id === "string")));
  if (!ids.every((id) => allowedIds.has(id))) throw new ProductFeedbackError("AI cited an unknown feedback report. Retry the analysis.", 502);
  return ids.slice(0, 200);
}

export function enrichProductFeedbackAnalysis(
  result: ReturnType<typeof validateFinalResult>,
  rows: StoredFeedback[],
): ProductFeedbackAnalysis {
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  return {
    executiveSummary: result.executiveSummary,
    themes: result.themes.map((theme) => {
      const reports = theme.feedbackIds.map((id) => rowsById.get(id)).filter((row): row is StoredFeedback => Boolean(row));
      const perUser = new Map<string, number>();
      reports.forEach((report) => perUser.set(report.user_id, (perUser.get(report.user_id) ?? 0) + 1));
      const repeated = Array.from(perUser.values()).filter((count) => count > 1);
      return {
        ...theme,
        reportCount: reports.length,
        distinctUserCount: perUser.size,
        repeatSubmitterCount: repeated.length,
        repeatReportCount: repeated.reduce((total, count) => total + count, 0),
      };
    }),
    recommendations: result.recommendations,
  };
}

function feedbackFingerprint(rows: StoredFeedback[]) {
  return rows.map((row) => `${row.id}:${row.created_at}`).join("|").slice(0, 900);
}

function chunk<T>(values: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}
