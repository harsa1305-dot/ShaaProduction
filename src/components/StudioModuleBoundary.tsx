"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
  triggerSafeHardReload,
  type ClassifiedStudioError,
} from "@/lib/studio/error-classification";

export interface StudioModuleBoundaryProps {
  moduleName: string;
  lang?: UiLanguage;
  children?: ReactNode;
  onReset?: () => void;
}

interface StudioModuleBoundaryState {
  hasError: boolean;
  classified: ClassifiedStudioError | null;
  retryEpoch: number;
}

/**
 * Local Error Boundary isolating individual lazy/dynamic Studio modules (such as
 * VoiceAuditionStudio, ProductionVoiceTtsPanel, TimelineEditor, or BalanceMonitor).
 *
 * Guarantees that a chunk load failure or client runtime error in ONE auxiliary panel
 * NEVER crashes the entire Studio route or blocks the DeepSeek script creation workflow.
 * Retry resets strictly the isolated module at $0.00 without duplicating jobs or API calls.
 */
export class StudioModuleBoundary extends Component<
  StudioModuleBoundaryProps,
  StudioModuleBoundaryState
> {
  constructor(props: StudioModuleBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      classified: null,
      retryEpoch: 0,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<StudioModuleBoundaryState> {
    return {
      hasError: true,
      classified: classifyStudioError({
        error,
        context: "studio_module",
        lang: "id",
      }),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const safeMsg = sanitizeStudioErrorText(error.message || error.name);
    const componentHint = sanitizeStudioErrorText(
      (info.componentStack ?? "").split("\n").slice(0, 3).join(" ")
    );
    console.error(
      `[SHAA Studio Module Boundary:${this.props.moduleName}]`,
      error.name,
      safeMsg,
      componentHint
    );
  }

  private handleSoftRetry = () => {
    this.props.onReset?.();
    this.setState((prev) => ({
      hasError: false,
      classified: null,
      retryEpoch: prev.retryEpoch + 1,
    }));
  };

  private handleHardReload = () => {
    const reloaded = triggerSafeHardReload();
    if (!reloaded) {
      this.handleSoftRetry();
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return <div key={`module-epoch-${this.state.retryEpoch}`}>{this.props.children}</div>;
    }

    const lang = this.props.lang ?? "id";
    const isId = lang === "id";
    const classified =
      this.state.classified
        ? classifyStudioError({
            error: new Error(this.state.classified.safeDetail ?? this.state.classified.title),
            errorCategory: this.state.classified.category,
            context: "studio_module",
            lang,
          })
        : classifyStudioError({
            error: new Error("Module initialization failed"),
            context: "studio_module",
            lang,
          });

    return (
      <section
        role="alert"
        aria-label={`${this.props.moduleName} recovery panel`}
        className="studio-card rounded-2xl border border-[#E11D48]/40 p-5 sm:p-6 space-y-3.5 text-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle className="h-4 w-4 text-[#E11D48]" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#F59E0B] font-semibold">
                  {this.props.moduleName}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-200 border border-rose-500/35">
                  {classified.badge}
                </span>
              </div>
              <h3 className="text-sm font-bold text-white">{classified.title}</h3>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-full text-[10px] font-mono bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
            {isId ? "Terisolasi · $0.00 API Berbayar" : "Isolated · $0.00 Paid API"}
          </span>
        </div>

        <p className="text-gray-300 leading-relaxed">{classified.message}</p>
        <p className="text-[11px] text-gray-400 leading-relaxed">{classified.actionHint}</p>

        {classified.safeDetail && (
          <p className="rounded-lg bg-[#090A0F] border border-white/10 px-3 py-2 font-mono text-[10px] text-gray-400 break-words">
            {isId ? "Diagnostik aman:" : "Safe diagnostic:"} {classified.safeDetail}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {classified.requiresHardReload ? (
            <>
              <button
                type="button"
                onClick={this.handleHardReload}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{isId ? "Muat Ulang Halaman Penuh" : "Full Page Reload"}</span>
              </button>
              <button
                type="button"
                onClick={this.handleSoftRetry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3.5 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{isId ? "Coba Muat Modul Lagi" : "Retry Module"}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={this.handleSoftRetry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{isId ? "Coba Muat Modul Lagi" : "Retry Module"}</span>
              </button>
              <button
                type="button"
                onClick={this.handleHardReload}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3.5 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{isId ? "Refresh Halaman" : "Refresh Page"}</span>
              </button>
            </>
          )}
          <Link
            href="/settings"
            className="inline-flex items-center rounded-xl bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 px-3.5 py-2 text-xs font-semibold text-gray-300"
          >
            {isId ? "Periksa Settings" : "Open Settings"}
          </Link>
        </div>
      </section>
    );
  }
}
