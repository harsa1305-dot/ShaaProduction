"use client";

import dynamic from "next/dynamic";
import type { ProviderBalanceMonitorSnapshot } from "@/lib/billing/balance-monitor";
import type { UiLanguage } from "@/lib/i18n/types";
import { loadDynamicModuleWithRetry } from "@/lib/studio/error-classification";
import { StudioModuleBoundary } from "./StudioModuleBoundary";

const ProviderBalanceMonitorDynamic = dynamic(
  () =>
    loadDynamicModuleWithRetry(() =>
      import("./ProviderBalanceMonitorCard").then((mod) => {
        if (!mod?.ProviderBalanceMonitorCard) {
          const err = new Error("ProviderBalanceMonitorCard export missing from chunk.");
          err.name = "ChunkLoadError";
          throw err;
        }
        return mod.ProviderBalanceMonitorCard;
      })
    ),
  {
    ssr: false,
    loading: () => (
      <section
        aria-busy="true"
        className="studio-card rounded-2xl p-6 space-y-4 animate-pulse"
      >
        <div className="h-5 w-64 rounded bg-white/10" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-32 rounded-xl bg-white/5" />
          <div className="h-32 rounded-xl bg-white/5" />
          <div className="h-32 rounded-xl bg-white/5" />
        </div>
      </section>
    ),
  }
);

interface ProviderBalanceMonitorLazyProps {
  lang: UiLanguage;
  initialSnapshot: ProviderBalanceMonitorSnapshot;
}

/**
 * Splits the 39 KB ProviderBalanceMonitorCard chunk out of initial `/settings`
 * and `/usage` entry bundles while isolating chunk/runtime failures locally.
 */
export function ProviderBalanceMonitorLazy({
  lang,
  initialSnapshot,
}: ProviderBalanceMonitorLazyProps) {
  return (
    <StudioModuleBoundary moduleName="Provider Balance Monitor" lang={lang}>
      <ProviderBalanceMonitorDynamic
        lang={lang}
        initialSnapshot={initialSnapshot}
      />
    </StudioModuleBoundary>
  );
}
