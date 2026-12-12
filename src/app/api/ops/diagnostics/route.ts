import { NextResponse } from "next/server";
import {
  getOwnerPaymentReadinessReport,
  loadOwnerSpendingControls,
} from "@/lib/billing";
import {
  getStudioConfigStatus,
  shouldPersistOperationalWrites,
} from "@/lib/env";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
} from "@/lib/production/types";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only READ-ONLY operational diagnostics endpoint ($0.00 / Rp 0).
 * - Makes ZERO external API calls and ZERO database writes.
 * - Never leaks API keys, tokens, or raw database errors.
 * - Summarizes runtime isolation, paid safety gates, spending controls,
 *   queue health (failed / stuck / reconciliation jobs), recent provider failures,
 *   and locked mascot voice count.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const envStatus = getStudioConfigStatus();
  const spendingControls = await loadOwnerSpendingControls(auth.ownerId);
  const paymentReadiness = getOwnerPaymentReadinessReport();

  const queueHealth = {
    supabaseReachable: false,
    queuedJobs: 0,
    processingJobs: 0,
    failedJobs: 0,
    needsReconciliationJobs: 0,
    recentProviderErrors24h: 0,
    lockedMascotVoices: 0,
  };

  const supabase = await createSupabaseServerClient();
  if (supabase) {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const [jobsRes, logsRes, voicesRes] = await Promise.all([
      supabase
        .from("production_jobs")
        .select("status")
        .eq("user_id", auth.ownerId)
        .in("status", ["queued", "processing", "failed", "needs_reconciliation"])
        .limit(500),
      supabase
        .from("provider_logs")
        .select("id", { count: "exact", head: true })
        .eq("user_id", auth.ownerId)
        .eq("success", false)
        .gte("created_at", since24h),
      supabase
        .from("voice_profiles")
        .select("id", { count: "exact", head: true })
        .eq("user_id", auth.ownerId)
        .eq("approval_status", "approved")
        .eq("is_locked", true)
        .in("character_slug", ["neoz", "vara", "yuji"]),
    ]);

    if (!jobsRes.error) {
      queueHealth.supabaseReachable = true;
      for (const row of (jobsRes.data ?? []) as Array<{ status?: string }>) {
        if (row.status === "queued") queueHealth.queuedJobs += 1;
        else if (row.status === "processing") queueHealth.processingJobs += 1;
        else if (row.status === "failed") queueHealth.failedJobs += 1;
        else if (row.status === "needs_reconciliation")
          queueHealth.needsReconciliationJobs += 1;
      }
    }
    if (!logsRes.error && typeof logsRes.count === "number") {
      queueHealth.recentProviderErrors24h = logsRes.count;
    }
    if (!voicesRes.error && typeof voicesRes.count === "number") {
      queueHealth.lockedMascotVoices = voicesRes.count;
    }
  }

  return NextResponse.json(
    {
      service: "SHAA Productions",
      timestamp: new Date().toISOString(),
      runtimeEnvironment: envStatus.runtimeEnvironment,
      operationalWritesAllowed: shouldPersistOperationalWrites(),
      paidGates: {
        paidVideoGenerationEnabled: PAID_VIDEO_GENERATION_ENABLED,
        paidVoiceGenerationEnabled: PAID_VOICE_GENERATION_ENABLED,
      },
      configReadiness: {
        allReady: envStatus.allReady,
        supabaseReady: envStatus.supabaseReady,
        deepseekReady: envStatus.deepseekReady,
        minimaxReady: envStatus.minimaxReady,
        kiosapiIdReady: envStatus.kiosapiIdReady,
      },
      spendingControls,
      paymentArchitecture: {
        model: paymentReadiness.architectureModel,
        multiUserSaasCheckoutEnabled: paymentReadiness.multiUserSaasCheckoutEnabled,
        automatedPaymentGatewayActive: paymentReadiness.automatedPaymentGatewayActive,
      },
      queueHealth,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
