import { sanitizeSecrets } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ProviderName } from "./errors";

export interface ProviderLogInput {
  userId: string;
  projectId?: string | null;
  productionJobId?: string | null;
  provider: ProviderName;
  endpoint: string;
  httpMethod: "GET" | "POST" | "PUT" | "DELETE";
  httpStatus?: number | null;
  modelId?: string | null;
  durationMs: number;
  success: boolean;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

export type CostCategory =
  | "llm_brain"
  | "video_generation"
  | "image_generation"
  | "voice_generation"
  | "music"
  | "sfx"
  | "processing";

export interface CostRecordInput {
  userId: string;
  projectId?: string | null;
  episodeId?: string | null;
  productionJobId?: string | null;
  category: CostCategory;
  recordType: "estimate" | "actual" | "refund";
  provider: string;
  modelId: string;
  units: number;
  unitType: string;
  unitPriceUsd?: number;
  totalCostUsd?: number;
  /** Optional multi-currency fields (supports IDR billing from Kiosapi.id without inventing exchange rates). */
  currency?: "USD" | "IDR";
  unitPrice?: number;
  totalCost?: number;
  inputChars?: number | null;
  metadata?: Record<string, unknown>;
}

function sanitizeMetadata(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!meta) return {};
  try {
    const cleaned = sanitizeSecrets(JSON.stringify(meta));
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Safely persists credential-sanitized provider diagnostics to `public.provider_logs`.
 * Non-throwing so logging failures never break core execution or leak secrets.
 */
export async function recordProviderLog(entry: ProviderLogInput): Promise<void> {
  try {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return;

    await supabase.from("provider_logs").insert({
      user_id: entry.userId,
      project_id: entry.projectId ?? null,
      production_job_id: entry.productionJobId ?? null,
      provider: entry.provider,
      endpoint: entry.endpoint,
      http_method: entry.httpMethod,
      http_status: entry.httpStatus ?? null,
      model_id: entry.modelId ?? null,
      duration_ms: Math.max(0, Math.round(entry.durationMs)),
      success: entry.success,
      error_message: entry.errorMessage ? sanitizeSecrets(entry.errorMessage) : null,
      sanitized_metadata: sanitizeMetadata(entry.metadata),
    });
  } catch {
    // Best-effort diagnostics; avoid crashing caller if schema isn't migrated yet
  }
}

/**
 * Records an estimate, actual charge, or provider refund to `public.cost_records`.
 */
export async function recordCostEntry(entry: CostRecordInput): Promise<void> {
  try {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return;

    const currency = entry.currency ?? "USD";
    const unitPrice = entry.unitPrice ?? entry.unitPriceUsd ?? 0;
    const totalCost = entry.totalCost ?? entry.totalCostUsd ?? 0;

    const payload: Record<string, unknown> = {
      user_id: entry.userId,
      project_id: entry.projectId ?? null,
      episode_id: entry.episodeId ?? null,
      production_job_id: entry.productionJobId ?? null,
      category: entry.category,
      record_type: entry.recordType,
      provider: entry.provider,
      model_id: entry.modelId,
      units: entry.units,
      unit_type: entry.unitType,
      unit_price_usd: currency === "USD" ? unitPrice : 0,
      total_cost_usd: currency === "USD" ? totalCost : 0,
      currency,
      metadata: sanitizeMetadata(entry.metadata),
    };

    if (currency === "IDR" || entry.inputChars !== undefined) {
      payload.unit_price_idr = currency === "IDR" ? unitPrice : 0;
      payload.total_cost_idr = currency === "IDR" ? totalCost : 0;
      if (entry.inputChars !== undefined) {
        payload.input_chars = entry.inputChars;
      }
    }

    await supabase.from("cost_records").insert(payload);
  } catch {
    // Non-fatal if DB migration hasn't been executed yet
  }
}
