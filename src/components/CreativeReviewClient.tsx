"use client";

import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clapperboard,
  Coins,
  Cpu,
  ExternalLink,
  Film,
  Globe,
  Layers,
  Lock,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
  XCircle,
} from "lucide-react";
import { resolveAdaptiveBrainStrategy } from "@/lib/brain/adaptive-strategy";
import { buildIntelligentDurationPlan } from "@/lib/brain/duration-planner";
import { resolvePermanentStyleLockForProject } from "@/lib/brain/permanent-style-lock";
import {
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
  resolveEffectiveCastSelection,
  type InformationalPresentationStyle,
} from "@/lib/creative/constants";
import {
  getInformationalCategoryLabel,
  getPresentationStyleLabel,
  hasOwnerOverriddenRecommendation,
  MAX_SUPPORTING_INFORMATIONAL_CATEGORIES,
  recommendInformationalSelection,
  resolveInformationalSelectionFromRecord,
  validateInformationalSelection,
  type InformationalCategory,
  type InformationalContentSelection,
  type InformationalSelectionMode,
} from "@/lib/creative/informational-selection";
import type { CreativeReviewSnapshot } from "@/lib/creative/types";
import type { UiLanguage } from "@/lib/i18n/types";
import type { AutonomousResearchOutput } from "@/lib/research/types";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  normalizeGenerationResolution,
  resolveVideoResolutionPlan,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { resolveVideoProviderLabels } from "@/lib/video/provider-labels";
import {
  classifyStudioError,
  parseApiResponseSafely,
  type ClassifiedStudioError,
} from "@/lib/studio/error-classification";
import {
  driveDurableJobToCompletion,
  type PublicAiBrainJob,
  type PublicAutonomousResearchJob,
} from "@/lib/studio/durable-job-client";

interface CreativeReviewClientProps {
  lang: UiLanguage;
  initialSnapshot: CreativeReviewSnapshot;
}

function formatUsd(n: number): string {
  return `$${n.toFixed(4)}`;
}

function formatIdr(n: number): string {
  return `Rp ${Math.round(n).toLocaleString("id-ID")}`;
}

function approvalBadgeClass(status: string | null | undefined): string {
  switch (status) {
    case "approved":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
    case "revision_requested":
      return "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40";
    case "rejected":
      return "bg-rose-500/15 text-rose-300 border-rose-500/40";
    default:
      return "bg-white/[0.05] text-gray-300 border-white/12";
  }
}

export function CreativeReviewClient({
  lang,
  initialSnapshot,
}: CreativeReviewClientProps) {
  const isId = lang === "id";
  const router = useRouter();
  const project = initialSnapshot.selectedProject;

  // Stage 2 generation controls (default to live DeepSeek SHAA AI Brain when configured;
  // explicit owner confirmation checkbox still prevents accidental paid calls)
  const [executionMode, setExecutionMode] = useState<"draft_template" | "live_deepseek">(
    initialSnapshot.deepseekConfigured ? "live_deepseek" : "draft_template"
  );
  const [confirmDeepSeekCall, setConfirmDeepSeekCall] = useState(false);
  const [enableAutonomousResearch, setEnableAutonomousResearch] = useState<boolean>(
    project?.contentType === "informational"
  );
  const [revisionFeedback, setRevisionFeedback] = useState("");
  const [generating, setGenerating] = useState(false);
  const [runningAutonomousResearch, setRunningAutonomousResearch] = useState(false);
  const generatingInFlightRef = useRef(false);
  const researchInFlightRef = useRef(false);
  const unmountAbortRef = useRef<AbortController | null>(null);
  const [activeAiBrainJob, setActiveAiBrainJob] = useState<PublicAiBrainJob | null>(null);
  const [activeResearchJob, setActiveResearchJob] =
    useState<PublicAutonomousResearchJob | null>(null);
  const [llmError, setLlmError] = useState<{
    source: "story_generation" | "autonomous_research";
    classified: ClassifiedStudioError;
  } | null>(null);
  const [latestAutonomousResearch, setLatestAutonomousResearch] =
    useState<AutonomousResearchOutput | null>(null);
  const [latestAiBrainReport, setLatestAiBrainReport] = useState<{
    brainMode: string;
    styleLock: {
      version: string;
      lockedProfile: string;
      referenceInspiration: string;
      passed: boolean;
      score: number;
      blockingCount: number;
      warningCount: number;
    };
    adaptiveStrategy: {
      domainMode: string;
      formatMode: string;
      strategyFingerprint: string;
    };
    scriptValidation: {
      passed: boolean;
      overallScore: number;
      totalWords: number;
      totalEstimatedSeconds: number;
      effectiveWordsPerMinute: number;
      fitStatus: string;
    } | null;
    brainTrace: {
      stagesExecutedCount: number;
      revisionPassesUsed: number;
      styleRepairPassesUsed: number;
      initialScriptScore: number;
      finalScriptScore: number;
    } | null;
  } | null>(null);

  const preflightBrainPlan = useMemo(() => {
    if (!project) return null;
    const styleLock = resolvePermanentStyleLockForProject(project);
    const adaptiveStrategy = resolveAdaptiveBrainStrategy(project);
    const durationPlan = buildIntelligentDurationPlan({
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      ideaPrompt: project.ideaPrompt,
    });
    return { styleLock, adaptiveStrategy, durationPlan };
  }, [project]);

  // Stage 3 Creative Review Approval controls
  const [approvalNotes, setApprovalNotes] = useState(
    initialSnapshot.creativeApproval?.feedbackNotes ?? ""
  );
  const [submittingApproval, setSubmittingApproval] = useState(false);

  // Stage 4 Character Approval controls
  const [charBusyId, setCharBusyId] = useState<string | null>(null);
  const [charFeedbackById, setCharFeedbackById] = useState<Record<string, string>>({});

  // Multi-Character Cast, Optional Multi-Presenter & Decoupled Resolution Editor
  const initialCast = project
    ? resolveEffectiveCastSelection({
        presenterSlug: project.presenterSlug,
        presenterSlugs: project.presenterSlugs,
        mainCastSlugs: project.mainCastSlugs,
      })
    : {
        presenterSlug: null as MascotSlug | null,
        presenterSlugs: [] as MascotSlug[],
        mainCastSlugs: ["neoz"],
      };
  const [editPresenters, setEditPresenters] = useState<MascotSlug[]>(
    initialCast.presenterSlugs
  );
  const editPresenter: MascotSlug | null = editPresenters[0] ?? null;
  const [editMainCast, setEditMainCast] = useState<string[]>(initialCast.mainCastSlugs);
  const [editGenRes, setEditGenRes] = useState<VideoGenerationResolution>(
    project
      ? normalizeGenerationResolution(
          project.generationResolution,
          project.targetResolution
        )
      : "768P"
  );
  const [editExportRes, setEditExportRes] = useState<"720p" | "1080p">(
    project?.targetResolution ?? "1080p"
  );
  const [savingCast, setSavingCast] = useState(false);

  // Informational Content Selection editor (for Informational projects — owner can override AI recommendations anytime!)
  const initialInfoSel = useMemo<InformationalContentSelection | null>(
    () =>
      project && project.contentType === "informational"
        ? project.informationalSelection ??
          resolveInformationalSelectionFromRecord({
            contentType: "informational",
            informationalCategory: project.informationalCategory ?? null,
            presentationStyle: project.presentationStyle ?? null,
            genres: project.genres,
          })
        : null,
    [project]
  );
  const [editInfoMode, setEditInfoMode] = useState<InformationalSelectionMode>(
    initialInfoSel?.selectionMode ?? "manual"
  );
  const [editInfoPrimaryCat, setEditInfoPrimaryCat] = useState<InformationalCategory>(
    initialInfoSel?.primaryCategory ?? "Education"
  );
  const [editInfoSupportingCats, setEditInfoSupportingCats] = useState<
    InformationalCategory[]
  >(initialInfoSel?.supportingCategories ?? []);
  const [editInfoPrimaryStyle, setEditInfoPrimaryStyle] =
    useState<InformationalPresentationStyle>(
      initialInfoSel?.primaryPresentationStyle ?? "explainer"
    );
  const [editInfoSupportingStyle, setEditInfoSupportingStyle] =
    useState<InformationalPresentationStyle | null>(
      initialInfoSel?.supportingPresentationStyle ?? null
    );
  const [editInfoAiRec, setEditInfoAiRec] = useState(
    initialInfoSel?.aiRecommendation ?? null
  );
  const [savingInfoSelection, setSavingInfoSelection] = useState(false);

  // Per-Scene Character Assignment Editor state
  const [sceneSlugsDraft, setSceneSlugsDraft] = useState<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    for (const s of initialSnapshot.scenes) {
      map[s.id] = s.characterSlugs && s.characterSlugs.length > 0
        ? [...s.characterSlugs]
        : [initialCast.mainCastSlugs[0] ?? "neoz"];
    }
    return map;
  });
  const [sceneAssignBusyId, setSceneAssignBusyId] = useState<string | null>(null);

  const providerLabels = useMemo(
    () =>
      resolveVideoProviderLabels(
        {
          activeProvider: initialSnapshot.activeVideoProvider ?? "kiosapi",
          status: initialSnapshot.activeVideoProviderStatus ?? "primary_active",
        },
        lang
      ),
    [initialSnapshot.activeVideoProvider, initialSnapshot.activeVideoProviderStatus, lang]
  );
  const activeResPlan = useMemo(
    () => resolveVideoResolutionPlan(editGenRes, editExportRes),
    [editGenRes, editExportRes]
  );

  const handleSaveProjectCast = async () => {
    if (!project || editMainCast.length === 0) return;
    setSavingCast(true);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          presenterSlug: editPresenter,
          presenterSlugs: editPresenters,
          mainCastSlugs: editMainCast,
          generationResolution: editGenRes,
          targetResolution: editExportRes,
        }),
      });
      const data = (await res.json()) as { saved?: boolean; error?: string };
      if (!res.ok || !data.saved) {
        setBanner({ tone: "err", text: data.error ?? "Failed to update project cast." });
        return;
      }
      const presenterLabel =
        editPresenters.length > 0
          ? editPresenters.join(" + ")
          : isId
            ? "Tanpa Presenter"
            : "None";
      setBanner({
        tone: "ok",
        text: isId
          ? `Main Cast (${editMainCast.join(", ")}), Presenter (${presenterLabel}), dan resolusi (${editGenRes} → ${editExportRes.toUpperCase()}) tersimpan ($0.00 / Rp 0).`
          : `Main Cast (${editMainCast.join(", ")}), Presenter (${presenterLabel}), and resolution (${editGenRes} → ${editExportRes.toUpperCase()}) saved ($0.00 / Rp 0).`,
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setSavingCast(false);
    }
  };

  const handleSaveInformationalSelection = async () => {
    if (!project || project.contentType !== "informational") return;
    const aiRec =
      editInfoMode === "auto"
        ? editInfoAiRec ??
          recommendInformationalSelection({
            title: project.title,
            ideaPrompt: project.ideaPrompt,
            language: lang,
          })
        : null;
    const candidate: InformationalContentSelection = {
      selectionMode: editInfoMode,
      primaryCategory: editInfoPrimaryCat,
      supportingCategories: editInfoSupportingCats,
      primaryPresentationStyle: editInfoPrimaryStyle,
      supportingPresentationStyle: editInfoSupportingStyle,
      aiRecommendation: aiRec,
      ownerOverridden:
        editInfoMode === "auto"
          ? hasOwnerOverriddenRecommendation(
              {
                primaryCategory: editInfoPrimaryCat,
                supportingCategories: editInfoSupportingCats,
                primaryPresentationStyle: editInfoPrimaryStyle,
                supportingPresentationStyle: editInfoSupportingStyle,
              },
              aiRec
            )
          : false,
    };
    const check = validateInformationalSelection(candidate);
    if (!check.valid) {
      setBanner({ tone: "err", text: check.issues.map((i) => i.message).join(" ") });
      return;
    }

    setSavingInfoSelection(true);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          presenterSlug: editPresenter,
          presenterSlugs: editPresenters,
          mainCastSlugs: editMainCast,
          generationResolution: editGenRes,
          targetResolution: editExportRes,
          informationalSelection: candidate,
        }),
      });
      const data = (await res.json()) as { saved?: boolean; error?: string };
      if (!res.ok || !data.saved) {
        setBanner({
          tone: "err",
          text: data.error ?? "Failed to save informational category & presentation style.",
        });
        return;
      }
      setBanner({
        tone: "ok",
        text: isId
          ? `Kategori Informasional (${candidate.primaryCategory}${
              candidate.supportingCategories.length > 0
                ? ` + ${candidate.supportingCategories.join(", ")}`
                : ""
            }) & Gaya (${getPresentationStyleLabel(
              candidate.primaryPresentationStyle,
              lang
            )}${
              candidate.supportingPresentationStyle
                ? ` + ${getPresentationStyleLabel(candidate.supportingPresentationStyle, lang)}`
                : ""
            }) tersimpan ($0.00).`
          : `Informational Category (${candidate.primaryCategory}${
              candidate.supportingCategories.length > 0
                ? ` + ${candidate.supportingCategories.join(", ")}`
                : ""
            }) & Style (${getPresentationStyleLabel(
              candidate.primaryPresentationStyle,
              lang
            )}${
              candidate.supportingPresentationStyle
                ? ` + ${getPresentationStyleLabel(candidate.supportingPresentationStyle, lang)}`
                : ""
            }) saved ($0.00).`,
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setSavingInfoSelection(false);
    }
  };

  const handleSaveSceneAssignment = async (sceneId: string, sceneNumber: number) => {
    if (!project) return;
    const chosen = sceneSlugsDraft[sceneId] ?? [];
    if (chosen.length === 0) {
      setBanner({
        tone: "warn",
        text: isId
          ? `Scene ${sceneNumber} wajib memiliki minimal 1 karakter.`
          : `Scene ${sceneNumber} requires at least 1 character.`,
      });
      return;
    }
    setSceneAssignBusyId(sceneId);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/scenes/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          sceneId,
          assignments: chosen.map((slug, idx) => ({
            characterSlug: slug,
            role: idx === 0 ? "lead" : "supporting",
            actingNotes: "",
            interactionNotes:
              chosen.length > 1 ? `Interacts with ${chosen.filter((o) => o !== slug).join(", ")}` : "Solo beat",
          })),
        }),
      });
      const data = (await res.json()) as { saved?: boolean; error?: string };
      if (!res.ok || !data.saved) {
        setBanner({ tone: "err", text: data.error ?? "Failed to save scene characters." });
        return;
      }
      setBanner({
        tone: "ok",
        text: isId
          ? `Karakter Scene ${sceneNumber} diperbarui: ${chosen.join(", ")} ($0.00).`
          : `Scene ${sceneNumber} characters updated: ${chosen.join(", ")} ($0.00).`,
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setSceneAssignBusyId(null);
    }
  };

  const handleLockCharacterBySlug = async (
    slug: string,
    name: string,
    characterId: string | null
  ) => {
    if (!project) return;
    setCharBusyId(slug);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/characters/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          ...(characterId ? { characterId } : {}),
          characterSlug: slug,
          decision: "approved",
          feedbackNotes: `Independent project identity lock for ${name}`,
        }),
      });
      const data = (await res.json()) as { saved?: boolean; error?: string };
      if (!res.ok || !data.saved) {
        setBanner({ tone: "err", text: data.error ?? "Failed to lock character identity." });
        return;
      }
      setBanner({
        tone: "ok",
        text: isId
          ? `Identitas "${name}" terkunci secara independen untuk proyek ini (karakter lain tidak otomatis terkunci).`
          : `"${name}" identity independently locked for this project (unselected characters stay untouched).`,
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setCharBusyId(null);
    }
  };

  // Shared feedback banner
  const [banner, setBanner] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  const applyCompletedAiBrainJob = (completedJob: PublicAiBrainJob) => {
    const data = completedJob.result;
    if (!data) return;
    const strippedNote =
      data.strippedOfficialSlugs && data.strippedOfficialSlugs.length > 0
        ? isId
          ? ` (Identitas resmi dilindungi & tidak ditimpa: ${data.strippedOfficialSlugs.join(", ")}.)`
          : ` (Official mascots protected & untouched: ${data.strippedOfficialSlugs.join(", ")}.)`
        : "";
    const sourceLabel = `SHAA AI Brain · DeepSeek (${formatUsd(data.billedCostUsd ?? 0)})`;
    if (data.aiBrain) {
      setLatestAiBrainReport(
        data.aiBrain as NonNullable<typeof latestAiBrainReport>
      );
    }
    const researchNote = data.autonomousResearch?.researchPerformed
      ? isId
        ? ` · Riset Otonom: ${data.autonomousResearch.queriesExecuted.length} pencarian, ${data.autonomousResearch.pagesReadOk} halaman dibaca, ${data.autonomousResearch.verifiedFactsCount} fakta terverifikasi`
        : ` · Autonomous Research: ${data.autonomousResearch.queriesExecuted.length} queries, ${data.autonomousResearch.pagesReadOk} pages read, ${data.autonomousResearch.verifiedFactsCount} verified facts`
      : "";
    setBanner({
      tone: "ok",
      text: isId
        ? `Script v${data.saved.scriptVersion} tersimpan via ${sourceLabel}: ${data.saved.scenesSaved} scene (4–12s), ${data.saved.storyboardsSaved} panel storyboard, ${data.saved.environmentsSaved} environment, ${data.saved.newCharactersSaved} karakter baru${researchNote}.${strippedNote}`
        : `Script v${data.saved.scriptVersion} saved via ${sourceLabel}: ${data.saved.scenesSaved} scenes (4–12s), ${data.saved.storyboardsSaved} storyboard panels, ${data.saved.environmentsSaved} environments, ${data.saved.newCharactersSaved} new characters${researchNote}.${strippedNote}`,
    });
    setRevisionFeedback("");
    setConfirmDeepSeekCall(false);
    startTransition(() => {
      router.refresh();
    });
  };

  const trackAiBrainDurableJob = async (
    projectId: string,
    initialJob: PublicAiBrainJob
  ) => {
    const controller = new AbortController();
    unmountAbortRef.current = controller;
    setActiveAiBrainJob(initialJob);
    const outcome = await driveDurableJobToCompletion<PublicAiBrainJob>({
      endpoint: "/api/creative/generate/jobs",
      projectId,
      initialJob,
      signal: controller.signal,
      onUpdate: (updated) => setActiveAiBrainJob(updated),
    });
    if (outcome.aborted) return;
    if (outcome.ok && outcome.job?.result) {
      applyCompletedAiBrainJob(outcome.job);
      return;
    }
    const errJob = outcome.job;
    const classified = classifyStudioError({
      error:
        outcome.errorMessage ??
        errJob?.error?.message ??
        (isId
          ? "Generasi SHAA AI Brain terhenti. Tahap yang sudah selesai tersimpan di checkpoint."
          : "SHAA AI Brain generation paused. Completed stages are preserved in checkpoint."),
      httpStatus: outcome.httpStatus ?? errJob?.error?.httpStatus ?? null,
      code: outcome.errorCode ?? errJob?.error?.code ?? null,
      errorCategory:
        outcome.errorCategory ?? errJob?.error?.errorCategory ?? null,
      provider: outcome.provider ?? errJob?.error?.provider ?? "sumopod",
      context: "deepseek_generation",
      lang,
    });
    setLlmError({ source: "story_generation", classified });
  };

  const trackResearchDurableJob = async (
    projectId: string,
    initialJob: PublicAutonomousResearchJob
  ) => {
    const controller = new AbortController();
    unmountAbortRef.current = controller;
    setActiveResearchJob(initialJob);
    const outcome = await driveDurableJobToCompletion<PublicAutonomousResearchJob>({
      endpoint: "/api/research/autonomous/jobs",
      projectId,
      initialJob,
      signal: controller.signal,
      onUpdate: (updated) => setActiveResearchJob(updated),
    });
    if (outcome.aborted) return;
    if (outcome.ok && outcome.job?.research) {
      const research = outcome.job.research;
      setLatestAutonomousResearch(research);
      const readOk = research.pagesRead.filter((p) => p.ok).length;
      setBanner({
        tone: "ok",
        text: isId
          ? `Riset Otonom DeepSeek selesai tanpa URL pengguna: ${research.queriesExecuted.length} pencarian mandiri, ${readOk} halaman dibuka & dibaca, ${research.verifiedFacts.length} fakta terverifikasi, ${research.sources.length} sumber nyata (${formatUsd(research.llmUsage.estimatedCostUsd)}).`
          : `Autonomous DeepSeek Research completed with zero user URLs: ${research.queriesExecuted.length} self-generated queries, ${readOk} webpages opened & read, ${research.verifiedFacts.length} verified facts, ${research.sources.length} real sources (${formatUsd(research.llmUsage.estimatedCostUsd)}).`,
      });
      startTransition(() => {
        router.refresh();
      });
      return;
    }
    const errJob = outcome.job;
    const classified = classifyStudioError({
      error:
        outcome.errorMessage ??
        errJob?.error?.message ??
        (isId
          ? "Riset internet otonom DeepSeek gagal diselesaikan."
          : "Autonomous DeepSeek internet research failed."),
      httpStatus: outcome.httpStatus ?? errJob?.error?.httpStatus ?? null,
      code: outcome.errorCode ?? errJob?.error?.code ?? null,
      errorCategory:
        outcome.errorCategory ?? errJob?.error?.errorCategory ?? null,
      provider: outcome.provider ?? errJob?.error?.provider ?? "sumopod",
      context: "autonomous_research",
      lang,
    });
    setLlmError({ source: "autonomous_research", classified });
  };

  // Auto-reconnect to any running or resumable durable background workflow on page reload
  useEffect(() => {
    if (!project?.id) return;
    let cancelled = false;
    const controller = new AbortController();

    const reconnect = async () => {
      try {
        const [brainRes, researchRes] = await Promise.all([
          fetch(
            `/api/creative/generate/jobs?projectId=${encodeURIComponent(project.id)}`,
            { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal }
          ),
          fetch(
            `/api/research/autonomous/jobs?projectId=${encodeURIComponent(project.id)}`,
            { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal }
          ),
        ]);
        if (cancelled) return;

        const brainParsed = await parseApiResponseSafely<{
          ok?: boolean;
          found?: boolean;
          job?: PublicAiBrainJob | null;
        }>(brainRes);
        const brainJob = brainParsed.data?.job ?? null;
        if (brainJob && !cancelled) {
          if (brainJob.status === "running" && !generatingInFlightRef.current) {
            generatingInFlightRef.current = true;
            setGenerating(true);
            setActiveAiBrainJob(brainJob);
            try {
              await trackAiBrainDurableJob(project.id, brainJob);
            } finally {
              generatingInFlightRef.current = false;
              if (!cancelled) setGenerating(false);
            }
          } else if (brainJob.status === "failed" && brainJob.hasResumableCheckpoint) {
            setActiveAiBrainJob(brainJob);
          }
        }

        const resParsed = await parseApiResponseSafely<{
          ok?: boolean;
          found?: boolean;
          job?: PublicAutonomousResearchJob | null;
        }>(researchRes);
        const resJob = resParsed.data?.job ?? null;
        if (resJob && !cancelled && resJob.status === "running" && !researchInFlightRef.current) {
          researchInFlightRef.current = true;
          setRunningAutonomousResearch(true);
          setActiveResearchJob(resJob);
          try {
            await trackResearchDurableJob(project.id, resJob);
          } finally {
            researchInFlightRef.current = false;
            if (!cancelled) setRunningAutonomousResearch(false);
          }
        }
      } catch {
        // Ignore transient reconnect errors on initial mount
      }
    };

    void reconnect();
    return () => {
      cancelled = true;
      controller.abort();
      unmountAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  const handleRunAutonomousResearch = async () => {
    if (!project || researchInFlightRef.current) return;
    researchInFlightRef.current = true;
    setRunningAutonomousResearch(true);
    setBanner(null);
    setLlmError(null);
    try {
      const startRes = await fetch("/api/research/autonomous/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "start",
          projectId: project.id,
          forceResearch: true,
        }),
      });
      const parsed = await parseApiResponseSafely<{
        ok?: boolean;
        job?: PublicAutonomousResearchJob;
        error?: string;
        code?: string;
        errorCategory?: string;
        provider?: string;
      }>(startRes);
      const data = parsed.data;
      if (!parsed.ok || !data?.ok || !data.job) {
        const classified = classifyStudioError({
          error:
            data?.error ??
            (parsed.rawText ||
              (isId
                ? `HTTP ${parsed.status} saat memulai riset internet otonom DeepSeek.`
                : `HTTP ${parsed.status} while starting autonomous DeepSeek internet research.`)),
          httpStatus: parsed.status,
          code: data?.code ?? null,
          errorCategory: data?.errorCategory ?? null,
          provider: data?.provider ?? "sumopod",
          context: "autonomous_research",
          lang,
        });
        setLlmError({ source: "autonomous_research", classified });
        return;
      }

      await trackResearchDurableJob(project.id, data.job);
    } catch (err) {
      const classified = classifyStudioError({
        error: err,
        provider: "sumopod",
        context: "autonomous_research",
        lang,
      });
      setLlmError({ source: "autonomous_research", classified });
    } finally {
      researchInFlightRef.current = false;
      setRunningAutonomousResearch(false);
    }
  };

  const handleResumeAiBrainJob = async (jobId?: string) => {
    if (!project || generatingInFlightRef.current) return;
    generatingInFlightRef.current = true;
    setGenerating(true);
    setBanner(null);
    setLlmError(null);
    try {
      const res = await fetch("/api/creative/generate/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "resume",
          projectId: project.id,
          ...(jobId ? { jobId } : {}),
        }),
      });
      const parsed = await parseApiResponseSafely<{
        ok?: boolean;
        job?: PublicAiBrainJob;
        error?: string;
        code?: string;
        errorCategory?: string;
        provider?: string;
      }>(res);
      if (!parsed.ok || !parsed.data?.ok || !parsed.data.job) {
        const classified = classifyStudioError({
          error:
            parsed.data?.error ??
            (parsed.rawText ||
              (isId
                ? "Gagal melanjutkan checkpoint SHAA AI Brain."
                : "Failed to resume SHAA AI Brain checkpoint.")),
          httpStatus: parsed.status,
          code: parsed.data?.code ?? null,
          errorCategory: parsed.data?.errorCategory ?? null,
          provider: parsed.data?.provider ?? "sumopod",
          context: "deepseek_generation",
          lang,
        });
        setLlmError({ source: "story_generation", classified });
        return;
      }
      await trackAiBrainDurableJob(project.id, parsed.data.job);
    } catch (err) {
      const classified = classifyStudioError({
        error: err,
        provider: "sumopod",
        context: "deepseek_generation",
        lang,
      });
      setLlmError({ source: "story_generation", classified });
    } finally {
      generatingInFlightRef.current = false;
      setGenerating(false);
    }
  };

  const handleGenerateStory = async () => {
    if (!project || generatingInFlightRef.current) return;
    if (executionMode === "live_deepseek" && !confirmDeepSeekCall) {
      setBanner({
        tone: "warn",
        text: isId
          ? "Centang konfirmasi eksplisit terlebih dahulu sebelum memanggil Sumopod DeepSeek V4.1 Flash."
          : "Check the explicit confirmation box before calling Sumopod DeepSeek V4.1 Flash.",
      });
      return;
    }

    generatingInFlightRef.current = true;
    setGenerating(true);
    setBanner(null);
    setLlmError(null);
    try {
      // Live DeepSeek SHAA AI Brain uses durable zero-timeout Workflow + Checkpointed Steps!
      if (executionMode === "live_deepseek") {
        const startRes = await fetch("/api/creative/generate/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            action: "start",
            projectId: project.id,
            confirmDeepSeekCall: true,
            enableAutonomousResearch,
            revisionFeedback: revisionFeedback.trim(),
          }),
        });
        const startParsed = await parseApiResponseSafely<{
          ok?: boolean;
          job?: PublicAiBrainJob;
          error?: string;
          code?: string;
          errorCategory?: string;
          provider?: string;
        }>(startRes);
        if (!startParsed.ok || !startParsed.data?.ok || !startParsed.data.job) {
          const classified = classifyStudioError({
            error:
              startParsed.data?.error ??
              (startParsed.rawText ||
                (isId
                  ? `HTTP ${startParsed.status} saat memulai durable workflow SHAA AI Brain.`
                  : `HTTP ${startParsed.status} while starting durable SHAA AI Brain workflow.`)),
            httpStatus: startParsed.status,
            code: startParsed.data?.code ?? null,
            errorCategory: startParsed.data?.errorCategory ?? null,
            provider: startParsed.data?.provider ?? "sumopod",
            context: "deepseek_generation",
            lang,
          });
          setLlmError({ source: "story_generation", classified });
          return;
        }
        await trackAiBrainDurableJob(project.id, startParsed.data.job);
        return;
      }

      // $0.00 deterministic draft_template preview remains instant synchronous
      const res = await fetch("/api/creative/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          executionMode: "draft_template",
          confirmDeepSeekCall: false,
          revisionFeedback: revisionFeedback.trim(),
          informationalSources: [],
        }),
      });

      const parsed = await parseApiResponseSafely<{
        generated?: boolean;
        generationSource?: "deepseek" | "draft_template";
        strippedOfficialSlugs?: string[];
        billedCostUsd?: number;
        autonomousResearch?: {
          researchPerformed: boolean;
          queriesExecuted: string[];
          pagesReadOk: number;
          verifiedFactsCount: number;
          sourcesCount: number;
        } | null;
        aiBrain?: {
          brainMode: string;
          styleLock: {
            version: string;
            lockedProfile: string;
            referenceInspiration: string;
            passed: boolean;
            score: number;
            blockingCount: number;
            warningCount: number;
          };
          adaptiveStrategy: {
            domainMode: string;
            formatMode: string;
            strategyFingerprint: string;
          };
          scriptValidation: {
            passed: boolean;
            overallScore: number;
            totalWords: number;
            totalEstimatedSeconds: number;
            effectiveWordsPerMinute: number;
            fitStatus: string;
          } | null;
          brainTrace: {
            stagesExecutedCount: number;
            revisionPassesUsed: number;
            styleRepairPassesUsed: number;
            initialScriptScore: number;
            finalScriptScore: number;
          } | null;
        } | null;
        saved?: {
          scriptVersion: number;
          scenesSaved: number;
          storyboardsSaved: number;
          environmentsSaved: number;
          newCharactersSaved: number;
        };
        error?: string;
        code?: string;
        errorCategory?: string;
        provider?: string;
      }>(res);
      const data = parsed.data;

      if (!parsed.ok || !data?.generated || !data.saved) {
        const classified = classifyStudioError({
          error:
            data?.error ??
            (parsed.rawText ||
              (isId
                ? `HTTP ${parsed.status} saat menghasilkan Draft Template.`
                : `HTTP ${parsed.status} while generating Draft Template.`)),
          httpStatus: parsed.status,
          code: data?.code ?? null,
          errorCategory: data?.errorCategory ?? null,
          provider: data?.provider ?? null,
          context: "deepseek_generation",
          lang,
        });
        setLlmError({ source: "story_generation", classified });
        return;
      }

      const strippedNote =
        data.strippedOfficialSlugs && data.strippedOfficialSlugs.length > 0
          ? isId
            ? ` (Identitas resmi dilindungi & tidak ditimpa: ${data.strippedOfficialSlugs.join(", ")}.)`
            : ` (Official mascots protected & untouched: ${data.strippedOfficialSlugs.join(", ")}.)`
          : "";

      const sourceLabel = "Draft Template Offline Preview ($0.00 / Rp 0)";

      if (data.aiBrain) {
        setLatestAiBrainReport(data.aiBrain);
      }

      setBanner({
        tone: "ok",
        text: isId
          ? `Script v${data.saved.scriptVersion} tersimpan via ${sourceLabel}: ${data.saved.scenesSaved} scene (4–12s), ${data.saved.storyboardsSaved} panel storyboard, ${data.saved.environmentsSaved} environment, ${data.saved.newCharactersSaved} karakter baru.${strippedNote}`
          : `Script v${data.saved.scriptVersion} saved via ${sourceLabel}: ${data.saved.scenesSaved} scenes (4–12s), ${data.saved.storyboardsSaved} storyboard panels, ${data.saved.environmentsSaved} environments, ${data.saved.newCharactersSaved} new characters.${strippedNote}`,
      });
      setRevisionFeedback("");
      setConfirmDeepSeekCall(false);
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      const classified = classifyStudioError({
        error: err,
        provider: executionMode === "live_deepseek" ? "sumopod" : null,
        context: "deepseek_generation",
        lang,
      });
      setLlmError({ source: "story_generation", classified });
    } finally {
      generatingInFlightRef.current = false;
      setGenerating(false);
    }
  };

  const handleCreativeDecision = async (
    decision: "approved" | "revision_requested" | "rejected"
  ) => {
    if (!project) return;
    setSubmittingApproval(true);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          decision,
          feedbackNotes: approvalNotes.trim(),
        }),
      });
      const data = (await res.json()) as { saved?: boolean; error?: string };
      if (!res.ok || !data.saved) {
        setBanner({
          tone: "err",
          text: data.error ?? "Failed to save Stage 3 creative approval.",
        });
        return;
      }

      setBanner({
        tone: decision === "approved" ? "ok" : "warn",
        text:
          decision === "approved"
            ? isId
              ? "Approval 1 (Stage 3 Creative Review) disetujui & disimpan persisten di Supabase."
              : "Approval 1 (Stage 3 Creative Review) approved & persisted in Supabase."
            : decision === "revision_requested"
              ? isId
                ? "Status diubah ke Revision Requested. Masukkan catatan revisi pada Stage 2 untuk generate versi berikutnya."
                : "Marked as Revision Requested. Enter targeted notes in Stage 2 to regenerate the next version."
              : isId
                ? "Draft cerita ditandai Rejected di Supabase."
                : "Story draft marked Rejected in Supabase.",
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setSubmittingApproval(false);
    }
  };

  const handleCharacterDecision = async (
    characterId: string,
    characterName: string,
    decision: "approved" | "revision_requested"
  ) => {
    if (!project) return;
    setCharBusyId(characterId);
    setBanner(null);
    try {
      const res = await fetch("/api/creative/characters/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          characterId,
          decision,
          feedbackNotes: (charFeedbackById[characterId] ?? "").trim(),
        }),
      });
      const data = (await res.json()) as {
        saved?: boolean;
        characterLocked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.saved) {
        setBanner({
          tone: "err",
          text: data.error ?? "Failed to save character approval.",
        });
        return;
      }
      setBanner({
        tone: decision === "approved" ? "ok" : "warn",
        text:
          decision === "approved"
            ? isId
              ? `Desain karakter "${characterName}" disetujui & Identity Lock diaktifkan (identity_locked = true).`
              : `Character "${characterName}" approved & Identity Lock enabled (identity_locked = true).`
            : isId
              ? `Permintaan revisi karakter "${characterName}" tersimpan.`
              : `Revision request recorded for "${characterName}".`,
      });
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setCharBusyId(null);
    }
  };

  const officialMascots = useMemo(
    () => initialSnapshot.characters.filter((c) => c.isOfficialMascot),
    [initialSnapshot.characters]
  );
  const seriesCharacters = useMemo(
    () => initialSnapshot.characters.filter((c) => !c.isOfficialMascot),
    [initialSnapshot.characters]
  );
  const castPoolSlugs = useMemo(
    () => [
      ...new Set([
        ...editMainCast,
        ...editPresenters,
        ...seriesCharacters.map((c) => c.slug.toLowerCase()),
        ...OFFICIAL_MASCOTS.map((m) => m.slug),
      ]),
    ],
    [editMainCast, editPresenters, seriesCharacters]
  );

  return (
    <div className="space-y-6">
      {/* Workflow Breadcrumb */}
      <nav
        aria-label="Creative workflow"
        className="flex flex-wrap items-center gap-2 text-[11px] font-semibold"
      >
        <Link
          href="/create"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          1. Create (/create)
        </Link>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F59E0B]/20 border border-[#F59E0B]/50 text-[#FBBF24]">
          <Clapperboard className="h-3 w-3" />
          2–4. Creative Review (/review)
        </span>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href={
            project
              ? `/production?project=${encodeURIComponent(project.id)}`
              : "/production"
          }
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          5–7. Production Room (/production)
        </Link>
      </nav>

      {/* Project Switcher Strip */}
      {initialSnapshot.projects.length > 0 && (
        <section className="studio-card rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-gray-200 flex items-center gap-2">
              <Film className="h-3.5 w-3.5 text-[#E11D48]" />
              {isId ? "Pilih Proyek Aktif:" : "Select Active Project:"}
            </span>
            <Link
              href="/create"
              className="text-[11px] font-semibold text-[#FBBF24] hover:underline"
            >
              + {isId ? "Proyek Baru" : "New Project"}
            </Link>
          </div>
          <div className="flex flex-wrap gap-2">
            {initialSnapshot.projects.map((p) => {
              const active = project?.id === p.id;
              return (
                <Link
                  key={p.id}
                  href={`/review?project=${encodeURIComponent(p.id)}`}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    active
                      ? "bg-[#E11D48] border-[#E11D48] text-white"
                      : "bg-[#090A0F] border-white/10 text-gray-300 hover:text-white hover:border-white/25"
                  }`}
                >
                  {p.title}
                  {p.episodeNumber
                    ? ` · EP ${String(p.episodeNumber).padStart(2, "0")}`
                    : ""}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* Structured DeepSeek / AI Brain Error Panel (Distinct from Studio Module Loading Errors) */}
      {llmError && (
        <div
          role="alert"
          data-error-category={llmError.classified.category}
          className="rounded-2xl bg-rose-500/10 border border-rose-500/40 p-4 space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
              <span className="font-bold text-white">{llmError.classified.title}</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-500/20 text-rose-200 border border-rose-500/40">
                {llmError.classified.badge}
              </span>
            </div>
            <span className="font-mono text-[10px] text-gray-300">
              Sumopod · deepseek-v4-flash
              {llmError.classified.httpStatus ? ` · HTTP ${llmError.classified.httpStatus}` : ""}
            </span>
          </div>
          <p className="text-rose-100/90 leading-relaxed">{llmError.classified.message}</p>
          <p className="text-[11px] text-gray-300 leading-relaxed">
            {llmError.classified.actionHint}
          </p>
          {llmError.classified.safeDetail && (
            <p className="rounded-lg bg-[#090A0F] border border-white/10 px-3 py-2 font-mono text-[10px] text-gray-300 break-words">
              {llmError.classified.safeDetail}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {llmError.classified.requiresReauth ? (
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] px-3 py-1.5 text-[11px] font-bold text-white"
              >
                {isId ? "Masuk Kembali (Login)" : "Sign In Again"}
              </Link>
            ) : llmError.classified.retryable ? (
              <button
                type="button"
                disabled={generating || runningAutonomousResearch}
                onClick={() =>
                  void (llmError.source === "autonomous_research"
                    ? handleRunAutonomousResearch()
                    : handleGenerateStory())
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-45 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{isId ? "Coba Lagi" : "Retry"}</span>
              </button>
            ) : null}
            <Link
              href="/settings"
              className="inline-flex items-center rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3 py-1.5 text-[11px] font-semibold text-gray-200"
            >
              {isId ? "Periksa Koneksi di Settings" : "Check Settings"}
            </Link>
            <button
              type="button"
              onClick={() => setLlmError(null)}
              className="ml-auto text-[11px] text-gray-400 hover:text-white cursor-pointer"
            >
              {isId ? "Tutup" : "Dismiss"}
            </button>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {banner && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2.5 border ${
            banner.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : banner.tone === "warn"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FBBF24]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {banner.tone === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : banner.tone === "warn" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Empty State */}
      {!project ? (
        <section className="studio-card rounded-2xl p-8 text-center space-y-4">
          <Sparkles className="h-8 w-8 text-[#E11D48] mx-auto" />
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-white">
              {isId
                ? "Belum Ada Proyek Anime untuk Direview"
                : "No Anime Project Available for Review"}
            </h2>
            <p className="text-xs sm:text-sm text-gray-400 max-w-xl mx-auto">
              {isId
                ? "Buat proyek anime terlebih dahulu di Stage 1 (/create) agar Anda dapat menjalankan Stage 2 Story Generation, Stage 3 Approval 1, dan Stage 4 Creative Bible."
                : "Create an anime project first in Stage 1 (/create) to run Stage 2 Story Generation, Stage 3 Approval 1, and Stage 4 Creative Bible."}
            </p>
          </div>
          <Link
            href="/create"
            className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-5 py-2.5 text-xs font-bold text-white transition-colors"
          >
            <Sparkles className="h-4 w-4" />
            <span>{isId ? "Buat Proyek di /create ($0.00)" : "Create Project ($0.00)"}</span>
          </Link>
        </section>
      ) : (
        <>
          {/* Selected Project Overview + Stage 2 Story Generation */}
          <section className="studio-card rounded-2xl p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
              <div className="space-y-1">
                <p className="text-[11px] uppercase tracking-wider font-semibold text-[#E11D48]">
                  Stage 2 · Story, Scenes & Storyboard Generation
                </p>
                <h2 className="text-xl font-extrabold text-white">
                  {project.title}
                  {project.episodeNumber
                    ? ` · EP ${String(project.episodeNumber).padStart(2, "0")}`
                    : ""}
                </h2>
                <p className="text-xs text-gray-300 max-w-3xl leading-relaxed">
                  {project.ideaPrompt}
                </p>
                <p className="text-[11px] font-mono text-gray-400 pt-1">
                  {project.contentType} · {project.genres.join(", ")} · {project.platform} ·{" "}
                  {project.aspectRatio} · Gen {editGenRes} → {editExportRes.toUpperCase()} ·{" "}
                  {project.targetDurationSeconds}s · lang:{" "}
                  {project.dialogueLanguage.toUpperCase()} · cast:{" "}
                  {editMainCast.join(", ")} · presenter:{" "}
                  {editPresenters.length > 0
                    ? editPresenters.join(" + ")
                    : isId
                      ? "Tanpa Presenter"
                      : "None"}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1.5 text-[10px]">
                  <span
                    className={`px-2 py-0.5 rounded-full font-semibold border ${
                      activeResPlan.isUpscaled
                        ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                        : "bg-white/[0.05] text-gray-300 border-white/12"
                    }`}
                  >
                    {activeResPlan.conversionLabel}
                  </span>
                  <span className="px-2 py-0.5 rounded-full font-semibold border bg-emerald-500/12 text-emerald-300 border-emerald-500/30">
                    {providerLabels.activeBadgeText}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <span className="px-2.5 py-1 rounded-full text-[11px] font-mono uppercase bg-white/[0.06] border border-white/12 text-gray-200">
                  stage: {project.stage}
                </span>
                {initialSnapshot.currentScript && (
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                      initialSnapshot.currentScript.generationSource === "deepseek"
                        ? "bg-sky-500/15 text-sky-300 border-sky-500/35"
                        : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                    }`}
                  >
                    {initialSnapshot.currentScript.generationSource === "deepseek"
                      ? `DeepSeek V4.1 Flash · v${initialSnapshot.currentScript.version}`
                      : `Draft Template ($0.00) · v${initialSnapshot.currentScript.version}`}
                  </span>
                )}
              </div>
            </div>

            {/* Informational Category & Presentation Style Override Panel (Informational projects only) */}
            {project.contentType === "informational" && (
              <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/30 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-white flex items-center gap-1.5">
                      <BookOpen className="h-3.5 w-3.5 text-[#FBBF24]" />
                      {isId
                        ? "Kategori & Gaya Penyajian Informasional (Dapat Diubah Sebelum Produksi)"
                        : "Informational Category & Presentation Style (Owner Editable Before Production)"}
                    </span>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      {editInfoMode === "auto"
                        ? hasOwnerOverriddenRecommendation(
                            {
                              primaryCategory: editInfoPrimaryCat,
                              supportingCategories: editInfoSupportingCats,
                              primaryPresentationStyle: editInfoPrimaryStyle,
                              supportingPresentationStyle: editInfoSupportingStyle,
                            },
                            editInfoAiRec
                          )
                          ? isId
                            ? "Mode: Auto AI (Disesuaikan Owner)"
                            : "Mode: Auto AI (Owner Overridden)"
                          : isId
                            ? "Mode: Auto — Direkomendasikan AI"
                            : "Mode: Auto — AI Recommended"
                        : isId
                          ? "Mode: Pemilihan Manual Owner"
                          : "Mode: Owner Manual Selection"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const fresh = recommendInformationalSelection({
                          title: project.title,
                          ideaPrompt: project.ideaPrompt,
                          language: lang,
                        });
                        setEditInfoMode("auto");
                        setEditInfoAiRec(fresh);
                        setEditInfoPrimaryCat(fresh.primaryCategory);
                        setEditInfoSupportingCats([...fresh.supportingCategories]);
                        setEditInfoPrimaryStyle(fresh.primaryPresentationStyle);
                        setEditInfoSupportingStyle(fresh.supportingPresentationStyle);
                      }}
                      className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-2.5 py-1.5 text-[11px] font-semibold text-[#FBBF24] cursor-pointer"
                    >
                      {isId ? "Analisis Ulang AI ($0.00)" : "Re-run AI Recommend ($0.00)"}
                    </button>
                    <button
                      type="button"
                      disabled={savingInfoSelection}
                      onClick={() => void handleSaveInformationalSelection()}
                      className="rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                    >
                      {savingInfoSelection
                        ? "..."
                        : isId
                          ? "Simpan Kategori & Gaya ($0.00)"
                          : "Save Category & Style ($0.00)"}
                    </button>
                  </div>
                </div>

                {editInfoAiRec && (
                  <p className="text-[11px] text-gray-300 rounded-lg bg-[#14161D] border border-white/8 px-3 py-2">
                    <strong className="text-[#FBBF24]">
                      {isId ? "Alasan Rekomendasi AI:" : "AI Rationale:"}
                    </strong>{" "}
                    {editInfoAiRec.rationale[lang]}
                  </p>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                      {isId ? "Kategori Utama (Wajib)" : "Primary Category (Required)"}
                    </span>
                    <select
                      value={editInfoPrimaryCat}
                      onChange={(e) => {
                        const next = e.target.value as InformationalCategory;
                        setEditInfoPrimaryCat(next);
                        setEditInfoSupportingCats((prev) => prev.filter((c) => c !== next));
                      }}
                      className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white"
                    >
                      {INFORMATIONAL_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {getInformationalCategoryLabel(cat, lang)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                      {isId ? "Gaya Penyajian Utama (Wajib)" : "Primary Style (Required)"}
                    </span>
                    <select
                      value={editInfoPrimaryStyle}
                      onChange={(e) => {
                        const next = e.target.value as InformationalPresentationStyle;
                        setEditInfoPrimaryStyle(next);
                        setEditInfoSupportingStyle((prev) => (prev === next ? null : prev));
                      }}
                      className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white"
                    >
                      {INFORMATIONAL_PRESENTATION_STYLES.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.label[lang]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                      {isId ? "Gaya Pendukung (Maks 1)" : "Supporting Style (Max 1)"}
                    </span>
                    <select
                      value={editInfoSupportingStyle ?? ""}
                      onChange={(e) =>
                        setEditInfoSupportingStyle(
                          e.target.value
                            ? (e.target.value as InformationalPresentationStyle)
                            : null
                        )
                      }
                      className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white"
                    >
                      <option value="">{isId ? "Tidak ada" : "None"}</option>
                      {INFORMATIONAL_PRESENTATION_STYLES.filter(
                        (st) => st.id !== editInfoPrimaryStyle
                      ).map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.label[lang]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                    <span>
                      {isId
                        ? "Kategori Pendukung (Opsional · Maksimal 2)"
                        : "Supporting Categories (Optional · Max 2)"}
                    </span>
                    <span className="font-mono text-[#FBBF24]">
                      {editInfoSupportingCats.length}/{MAX_SUPPORTING_INFORMATIONAL_CATEGORIES}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {INFORMATIONAL_CATEGORIES.map((cat) => {
                      const isPrimary = cat === editInfoPrimaryCat;
                      const isSupp = editInfoSupportingCats.includes(cat);
                      const disabled =
                        isPrimary ||
                        (!isSupp &&
                          editInfoSupportingCats.length >=
                            MAX_SUPPORTING_INFORMATIONAL_CATEGORIES);
                      return (
                        <button
                          key={cat}
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            if (isSupp) {
                              setEditInfoSupportingCats((prev) =>
                                prev.filter((c) => c !== cat)
                              );
                            } else if (
                              editInfoSupportingCats.length <
                              MAX_SUPPORTING_INFORMATIONAL_CATEGORIES
                            ) {
                              setEditInfoSupportingCats((prev) => [...prev, cat]);
                            }
                          }}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                            isPrimary
                              ? "bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24] opacity-70 cursor-not-allowed"
                              : isSupp
                                ? "bg-[#E11D48] border-[#E11D48] text-white cursor-pointer"
                                : disabled
                                  ? "bg-[#14161D] border-white/5 text-gray-600 cursor-not-allowed"
                                  : "bg-[#14161D] border-white/12 text-gray-300 hover:text-white cursor-pointer"
                          }`}
                        >
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Main Cast, Optional Presenter & Decoupled Resolution Controls */}
            <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-white">
                  {isId
                    ? `Main Cast (${editMainCast.length}), Presenter Opsional & Resolusi`
                    : `Main Cast (${editMainCast.length}), Optional Presenter & Resolutions`}
                </span>
                <button
                  type="button"
                  disabled={savingCast}
                  onClick={() => void handleSaveProjectCast()}
                  className="rounded-lg bg-white/[0.08] hover:bg-[#E11D48] disabled:opacity-50 px-3 py-1.5 text-[11px] font-bold text-white transition-colors cursor-pointer"
                >
                  {savingCast
                    ? "..."
                    : isId
                      ? "Simpan Cast & Resolusi ($0.00)"
                      : "Save Cast & Resolution ($0.00)"}
                </button>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                    Main Cast (Multi-select)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {castPoolSlugs.map((slug) => {
                      const active = editMainCast.includes(slug);
                      return (
                        <button
                          key={slug}
                          type="button"
                          onClick={() =>
                            setEditMainCast((prev) =>
                              prev.includes(slug)
                                ? prev.length > 1
                                  ? prev.filter((s) => s !== slug)
                                  : prev
                                : [...prev, slug]
                            )
                          }
                          className={`px-2.5 py-1 rounded-md font-mono text-[11px] border cursor-pointer ${
                            active
                              ? "bg-[#E11D48] border-[#E11D48] text-white font-bold"
                              : "bg-[#14161D] border-white/10 text-gray-400 hover:text-white"
                          }`}
                        >
                          {slug}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                    {isId ? "Presenter (Multi-Select 0–3)" : "Presenters (Multi-Select 0–3)"}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditPresenters([])}
                      className={`px-2 py-1 rounded-md text-[11px] border cursor-pointer ${
                        editPresenters.length === 0
                          ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24] font-bold"
                          : "bg-[#14161D] border-white/10 text-gray-400 hover:text-white"
                      }`}
                    >
                      {isId ? "Tanpa" : "None"}
                    </button>
                    {OFFICIAL_MASCOTS.map((m) => {
                      const active = editPresenters.includes(m.slug);
                      return (
                        <button
                          key={`pres-${m.slug}`}
                          type="button"
                          onClick={() =>
                            setEditPresenters((prev) =>
                              prev.includes(m.slug)
                                ? prev.filter((s) => s !== m.slug)
                                : [...prev, m.slug]
                            )
                          }
                          className={`px-2 py-1 rounded-md font-mono text-[11px] border cursor-pointer ${
                            active
                              ? "bg-[#E11D48] border-[#E11D48] text-white font-bold"
                              : "bg-[#14161D] border-white/10 text-gray-400 hover:text-white"
                          }`}
                        >
                          {active ? "✓ " : ""}
                          {m.name}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setEditPresenters(["neoz", "vara", "yuji"])}
                      className={`px-2 py-1 rounded-md text-[11px] border cursor-pointer ${
                        editPresenters.length === 3
                          ? "bg-emerald-500/20 border-emerald-400 text-emerald-200 font-bold"
                          : "bg-[#14161D] border-white/10 text-gray-400 hover:text-white"
                      }`}
                    >
                      Trio
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                      Gen Res
                    </span>
                    <select
                      value={editGenRes}
                      onChange={(e) =>
                        setEditGenRes(e.target.value === "768P" ? "768P" : "2K")
                      }
                      className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2 py-1.5 text-white font-mono text-[11px]"
                    >
                      <option value="768P">768P</option>
                      <option value="2K">2K</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                      Export Res
                    </span>
                    <select
                      value={editExportRes}
                      onChange={(e) =>
                        setEditExportRes(e.target.value === "720p" ? "720p" : "1080p")
                      }
                      className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2 py-1.5 text-white font-mono text-[11px]"
                    >
                      <option value="720p">720P</option>
                      <option value="1080p">1080P</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            {/* Permanent Anime Style Lock + Adaptive Strategy + Pre-Production Duration Intelligence */}
            {preflightBrainPlan && (
              <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-white inline-flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-[#FBBF24]" />
                    {isId
                      ? "Permanent Anime Style Lock & Duration Intelligence"
                      : "Permanent Anime Style Lock & Duration Intelligence"}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/12 font-mono text-[10px] text-gray-200">
                    {preflightBrainPlan.styleLock.referenceInspiration}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                  <div className="rounded-lg bg-[#14161D] border border-white/8 px-3 py-2">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 block">
                      {isId ? "Strategi Adaptif AI Brain" : "Adaptive Brain Strategy"}
                    </span>
                    <span className="font-semibold text-sky-200">
                      {preflightBrainPlan.adaptiveStrategy.domainDirective.label[lang]} ·{" "}
                      {preflightBrainPlan.adaptiveStrategy.formatDirective.label[lang]}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#14161D] border border-white/8 px-3 py-2">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 block">
                      {isId ? "Anggaran Durasi Natural" : "Natural Duration Budget"}
                    </span>
                    <span className="font-mono text-emerald-300">
                      {preflightBrainPlan.durationPlan.targetDurationSeconds}s ·{" "}
                      {preflightBrainPlan.durationPlan.sceneCount} scene ·{" "}
                      {preflightBrainPlan.durationPlan.totalTargetWordRange[0]}–
                      {preflightBrainPlan.durationPlan.totalTargetWordRange[1]}{" "}
                      {isId ? "kata" : "words"}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#14161D] border border-white/8 px-3 py-2">
                    <span className="text-[10px] uppercase tracking-wider text-gray-400 block">
                      {isId ? "Struktur Waktu (Hook / Inti / Tutup)" : "Time Allocation (Hook / Body / Close)"}
                    </span>
                    <span className="font-mono text-gray-200">
                      {preflightBrainPlan.durationPlan.sections.hook.allocatedSeconds}s /{" "}
                      {preflightBrainPlan.durationPlan.sections.mainBody.allocatedSeconds}s /{" "}
                      {preflightBrainPlan.durationPlan.sections.closing.allocatedSeconds}s
                    </span>
                  </div>
                </div>
                {preflightBrainPlan.durationPlan.realism.requiresOwnerDecisionWarning && (
                  <div className="rounded-lg bg-[#F59E0B]/12 border border-[#F59E0B]/45 px-3 py-2.5 text-[11px] text-[#FBBF24] space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {isId
                          ? "Peringatan Realisme Durasi Sebelum Produksi"
                          : "Pre-Production Duration Realism Warning"}
                      </span>
                    </div>
                    <p className="text-amber-100/90">
                      {preflightBrainPlan.durationPlan.realism.explanation[lang]}
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5 text-amber-200/90">
                      {preflightBrainPlan.durationPlan.realism.recommendations[lang].map(
                        (rec, i) => (
                          <li key={`dur-rec-${i}`}>{rec}</li>
                        )
                      )}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Execution Mode Toggle */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <button
                type="button"
                disabled={!initialSnapshot.deepseekConfigured}
                onClick={() => setExecutionMode("live_deepseek")}
                className={`text-left rounded-xl p-4 border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed space-y-1 ${
                  executionMode === "live_deepseek"
                    ? "bg-sky-500/12 border-sky-500/55 text-white"
                    : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold">SHAA AI Brain · DeepSeek (8-Stage)</span>
                  <span className="font-mono text-[11px] text-sky-300">
                    {initialSnapshot.deepseekConfigured ? "Production · USD" : "Key Missing"}
                  </span>
                </div>
                <p className="text-[11px] text-gray-400 leading-relaxed">
                  {isId
                    ? "Jalur produksi utama: Understand → Research → Reason → Plan → Write → Critique → Revise → Pre-Storyboard Gate → Direct + Permanent Anime Style Lock. Membutuhkan konfirmasi eksplisit owner."
                    : "Primary production path: Understand → Research → Reason → Plan → Write → Critique → Revise → Pre-Storyboard Gate → Direct + Permanent Anime Style Lock. Requires explicit owner confirmation."}
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setExecutionMode("draft_template");
                  setConfirmDeepSeekCall(false);
                }}
                className={`text-left rounded-xl p-4 border transition-colors cursor-pointer space-y-1 ${
                  executionMode === "draft_template"
                    ? "bg-emerald-500/12 border-emerald-500/50 text-white"
                    : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold">
                    {isId
                      ? "Draft Template (Preview Offline Saja)"
                      : "Draft Template (Offline Preview Only)"}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300">
                    $0.00 / Rp 0
                  </span>
                </div>
                <p className="text-[11px] text-gray-400 leading-relaxed">
                  {isId
                    ? "Khusus pratinjau struktur gratis tanpa AI (bukan untuk produksi video anime normal). Untuk produksi sungguhan gunakan SHAA AI Brain · DeepSeek."
                    : "Zero-cost structural preview only (not for normal anime production). Use SHAA AI Brain · DeepSeek for real production."}
                </p>
              </button>
            </div>

            {executionMode === "live_deepseek" && (
              <div className="space-y-2.5">
                <label className="flex items-start gap-2.5 rounded-xl bg-[#090A0F] border border-sky-500/35 px-4 py-3 text-xs text-sky-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableAutonomousResearch}
                    onChange={(e) => setEnableAutonomousResearch(e.target.checked)}
                    className="mt-0.5 accent-sky-400"
                  />
                  <span>
                    <strong className="text-white">
                      {isId
                        ? "Riset Internet Otonom DeepSeek (Tanpa URL Pengguna)"
                        : "Autonomous DeepSeek Internet Research (Zero User URLs)"}
                    </strong>{" "}
                    —{" "}
                    {project.contentType === "informational"
                      ? isId
                        ? "Aktif otomatis untuk konten Informational: DeepSeek menyusun kueri sendiri, mencari ke web (SearXNG / sumber terbuka), membuka & membaca halaman, memverifikasi fakta lintas sumber, lalu menulis naskah anime berbasis bukti."
                        : "Auto-enabled for Informational content: DeepSeek formulates its own queries, searches the web, opens & reads pages, cross-checks facts, and grounds the anime script in real evidence."
                      : isId
                        ? "Opsional untuk Entertainment (nonaktif default agar bebas berkreasi penuh tanpa pencarian wajib; aktifkan jika cerita memerlukan riset faktual)."
                        : "Optional for Entertainment (off by default to keep pure creative freedom; enable only if your story needs factual research)."}
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl bg-[#090A0F] border border-[#F59E0B]/40 px-4 py-3 text-xs text-[#FBBF24] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmDeepSeekCall}
                    onChange={(e) => setConfirmDeepSeekCall(e.target.checked)}
                    className="mt-0.5 accent-[#E11D48]"
                  />
                  <span>
                    {isId
                      ? "Saya menyetujui panggilan live Sumopod DeepSeek V4.1 Flash (biaya token USD aktual akan dicatat ke tabel cost_records). Pembuatan video & suara hanya berjalan di Production Room."
                      : "I explicitly authorize live Sumopod DeepSeek V4.1 Flash calls (actual USD token cost will be recorded in cost_records). Video & voice synthesis run only from Production Room."}
                  </span>
                </label>
              </div>
            )}

            <div className="space-y-1.5 text-xs">
              <label
                htmlFor="revision-feedback"
                className="font-semibold text-gray-200 block"
              >
                {isId
                  ? "Catatan Revisi / Arahan Khusus (opsional)"
                  : "Targeted Revision Notes / Direction (optional)"}
              </label>
              <textarea
                id="revision-feedback"
                rows={2}
                maxLength={1500}
                value={revisionFeedback}
                onChange={(e) => setRevisionFeedback(e.target.value)}
                placeholder={
                  isId
                    ? "Contoh: Perkuat hook 4 detik pertama, tambah kekacauan lucu Yuji yang bikin Neoz kesal, percepat klimaks..."
                    : "Example: Strengthen first 4s hook, add playful Yuji chaos that annoys Neoz, tighten climax pacing..."
                }
                className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2 text-white placeholder:text-gray-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={
                  generating ||
                  (executionMode === "live_deepseek" &&
                    (!initialSnapshot.deepseekConfigured || !confirmDeepSeekCall))
                }
                onClick={() => void handleGenerateStory()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-45 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${generating ? "animate-spin" : ""}`} />
                <span>
                  {generating
                    ? isId
                      ? "Menyusun Cerita & Storyboard..."
                      : "Generating Story & Storyboard..."
                    : initialSnapshot.currentScript
                      ? executionMode === "live_deepseek"
                        ? isId
                          ? "Regenerate via DeepSeek V4.1 Flash (USD)"
                          : "Regenerate via DeepSeek V4.1 Flash (USD)"
                        : isId
                          ? "Regenerate Draft Template ($0.00)"
                          : "Regenerate Draft Template ($0.00)"
                      : executionMode === "live_deepseek"
                        ? isId
                          ? "Generate via DeepSeek V4.1 Flash (USD)"
                          : "Generate via DeepSeek V4.1 Flash (USD)"
                        : isId
                          ? "Generate Draft Template ($0.00)"
                          : "Generate Draft Template ($0.00)"}
                </span>
              </button>
              <button
                type="button"
                disabled={runningAutonomousResearch || !initialSnapshot.deepseekConfigured}
                onClick={() => void handleRunAutonomousResearch()}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-600/20 hover:bg-sky-600/35 border border-sky-500/45 disabled:opacity-45 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-sky-200 transition-colors cursor-pointer"
              >
                <Globe
                  className={`h-3.5 w-3.5 ${runningAutonomousResearch ? "animate-spin" : ""}`}
                />
                <span>
                  {runningAutonomousResearch
                    ? isId
                      ? "DeepSeek Sedang Riset Internet..."
                      : "DeepSeek Researching the Web..."
                    : isId
                      ? "Riset Internet Otonom DeepSeek (Tanpa URL)"
                      : "Run Autonomous DeepSeek Research (No URL)"}
                </span>
              </button>
              <span className="text-[11px] font-mono text-gray-500">
                {initialSnapshot.scriptVersionsCount}{" "}
                {isId ? "versi script tersimpan" : "saved script version(s)"}
              </span>
            </div>

            {/* Live Durable AI Brain / Research Progress & Checkpoint Resume Tracker */}
            {activeAiBrainJob &&
              (activeAiBrainJob.status === "running" ||
                (activeAiBrainJob.status === "failed" &&
                  activeAiBrainJob.hasResumableCheckpoint)) && (
                <div className="rounded-xl bg-[#090A0F] border border-sky-500/35 p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-sky-300 inline-flex items-center gap-1.5">
                      <Cpu
                        className={`h-3.5 w-3.5 ${
                          activeAiBrainJob.status === "running" ? "animate-pulse" : ""
                        }`}
                      />
                      {activeAiBrainJob.status === "running"
                        ? isId
                          ? `SHAA AI Brain Berjalan (Bebas Timeout): ${activeAiBrainJob.stageLabelId}`
                          : `SHAA AI Brain Running (Zero-Timeout): ${activeAiBrainJob.stageLabelEn}`
                        : isId
                          ? "Checkpoint SHAA AI Brain Tersimpan — Siap Dilanjutkan"
                          : "SHAA AI Brain Checkpoint Saved — Ready to Resume"}
                    </span>
                    <span className="font-mono text-[10px] text-gray-300">
                      {activeAiBrainJob.executionEngine === "vercel_workflow"
                        ? "Vercel Durable Workflow"
                        : "Checkpointed Step Engine"}{" "}
                      · {activeAiBrainJob.progressPercent}% ·{" "}
                      {formatUsd(activeAiBrainJob.accumulatedCostUsd)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-500 ${
                        activeAiBrainJob.status === "failed"
                          ? "bg-amber-400"
                          : "bg-gradient-to-r from-sky-400 to-emerald-400"
                      }`}
                      style={{ width: `${Math.max(6, activeAiBrainJob.progressPercent)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
                    <span>
                      {isId ? "Tahap selesai:" : "Completed stages:"}{" "}
                      <strong className="text-gray-200 font-mono">
                        {activeAiBrainJob.completedStages.length > 0
                          ? activeAiBrainJob.completedStages.join(" → ")
                          : isId
                            ? "Memulai tahap pertama..."
                            : "Starting first stage..."}
                      </strong>
                    </span>
                    {activeAiBrainJob.status === "running" ? (
                      <span className="text-emerald-300/90">
                        {isId
                          ? "Aman walau halaman di-refresh · checkpoint tersimpan per tahap"
                          : "Safe across page reloads · checkpoint saved after every stage"}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={generating}
                        onClick={() => void handleResumeAiBrainJob(activeAiBrainJob.jobId)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>
                          {isId
                            ? "Lanjutkan dari Tahap Terakhir (Hemat Saldo)"
                            : "Resume from Last Checkpoint (Zero Re-Billing)"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}

            {activeResearchJob && activeResearchJob.status === "running" && (
              <div className="rounded-xl bg-[#090A0F] border border-sky-500/35 p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-sky-300 inline-flex items-center gap-1.5">
                    <Globe className="h-3.5 w-3.5 animate-spin" />
                    {isId ? activeResearchJob.stageLabelId : activeResearchJob.stageLabelEn}
                  </span>
                  <span className="font-mono text-[10px] text-gray-300">
                    {activeResearchJob.executionEngine === "vercel_workflow"
                      ? "Vercel Durable Workflow"
                      : "Fluid Compute 300s"}{" "}
                    · {activeResearchJob.progressPercent}%
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-sky-400 transition-all duration-500"
                    style={{ width: `${Math.max(12, activeResearchJob.progressPercent)}%` }}
                  />
                </div>
              </div>
            )}

            {latestAiBrainReport && (
              <div className="rounded-xl bg-[#090A0F] border border-emerald-500/35 p-4 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-emerald-300 inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {isId
                      ? "Laporan Kualitas SHAA AI Brain & Style Lock"
                      : "SHAA AI Brain & Permanent Style Lock Report"}
                  </span>
                  <span className="font-mono text-[10px] text-gray-300">
                    {latestAiBrainReport.styleLock.referenceInspiration} · Style{" "}
                    {latestAiBrainReport.styleLock.score}/100
                  </span>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] font-mono text-gray-200">
                  <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10">
                    Strategy: {latestAiBrainReport.adaptiveStrategy.strategyFingerprint}
                  </span>
                  {latestAiBrainReport.scriptValidation && (
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">
                      Script Gate: {latestAiBrainReport.scriptValidation.overallScore}/100 ·{" "}
                      {latestAiBrainReport.scriptValidation.totalWords}w ·{" "}
                      {latestAiBrainReport.scriptValidation.totalEstimatedSeconds}s (
                      {latestAiBrainReport.scriptValidation.effectiveWordsPerMinute} WPM)
                    </span>
                  )}
                  {latestAiBrainReport.brainTrace && (
                    <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-200">
                      Stages: {latestAiBrainReport.brainTrace.stagesExecutedCount} · Revisions:{" "}
                      {latestAiBrainReport.brainTrace.revisionPassesUsed} · Style Repairs:{" "}
                      {latestAiBrainReport.brainTrace.styleRepairPassesUsed}
                    </span>
                  )}
                </div>
              </div>
            )}

            {latestAutonomousResearch && latestAutonomousResearch.researchPerformed && (
              <div className="rounded-xl bg-[#090A0F] border border-sky-500/35 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-sky-300 inline-flex items-center gap-1.5">
                    <Search className="h-3.5 w-3.5" />
                    {isId
                      ? "Hasil Riset Internet Otonom DeepSeek (Live)"
                      : "Autonomous DeepSeek Internet Research Results (Live)"}
                  </span>
                  <span className="font-mono text-[10px] text-gray-400">
                    {latestAutonomousResearch.queriesExecuted.length}{" "}
                    {isId ? "kueri" : "queries"} ·{" "}
                    {latestAutonomousResearch.pagesRead.filter((p) => p.ok).length}{" "}
                    {isId ? "halaman dibaca" : "pages read"} · [
                    {latestAutonomousResearch.searchBackendUsed.join(", ") || "open"}] ·{" "}
                    {formatUsd(latestAutonomousResearch.llmUsage.estimatedCostUsd)}
                  </span>
                </div>
                <p className="text-gray-200 leading-relaxed">
                  {latestAutonomousResearch.executiveSummary}
                </p>
                {latestAutonomousResearch.queriesExecuted.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {latestAutonomousResearch.queriesExecuted.map((q, i) => (
                      <span
                        key={`q-${i}`}
                        className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/30 font-mono text-[10px] text-sky-200"
                      >
                        Q{i + 1}: {q}
                      </span>
                    ))}
                  </div>
                )}
                {latestAutonomousResearch.pagesRead.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      {isId ? "Halaman Dibuka & Dibaca Otomatis" : "Pages Opened & Read Autonomously"}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                      {latestAutonomousResearch.pagesRead.map((p, idx) => (
                        <div
                          key={`page-${idx}`}
                          className="rounded-lg bg-[#14161D] border border-white/8 px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2"
                        >
                          <a
                            href={p.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sky-200 hover:text-[#FBBF24] truncate inline-flex items-center gap-1"
                          >
                            <span className="truncate">{p.title || p.domain}</span>
                            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                          </a>
                          <span
                            className={`font-mono text-[10px] shrink-0 ${
                              p.ok ? "text-emerald-300" : "text-amber-300"
                            }`}
                          >
                            {p.ok ? `${p.wordCount}w` : "skipped"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* STAGE 3 — CREATIVE REVIEW & APPROVAL 1 */}
          <section className="studio-card rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#E11D48]" />
                <h2 className="text-base font-bold text-white">
                  {isId
                    ? "Stage 3 · Creative Review & Approval 1 (Cerita, Scene & Storyboard)"
                    : "Stage 3 · Creative Review & Approval 1 (Story, Scenes & Storyboard)"}
                </h2>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border uppercase ${approvalBadgeClass(
                  initialSnapshot.creativeApproval?.status
                )}`}
              >
                {initialSnapshot.creativeApproval?.status ?? "pending"}
              </span>
            </div>

            {!initialSnapshot.currentScript ? (
              <p className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-4 text-xs text-gray-400">
                {isId
                  ? "Belum ada script untuk proyek ini. Jalankan Stage 2 di atas (gunakan Draft Template $0.00 atau DeepSeek V4.1 Flash) untuk menampilkan struktur cerita, dialog, dan panel storyboard."
                  : "No script generated yet for this project. Run Stage 2 above ($0.00 Draft Template or DeepSeek V4.1 Flash) to view story structure, dialogue, and storyboard panels."}
              </p>
            ) : (
              <div className="space-y-5">
                {/* Story Arc Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  {[
                    { label: "Hook", value: initialSnapshot.currentScript.hook },
                    {
                      label: isId ? "Alur Cerita (Outline)" : "Story Outline",
                      value: initialSnapshot.currentScript.storyOutline,
                    },
                    { label: isId ? "Konflik" : "Conflict", value: initialSnapshot.currentScript.conflict },
                    { label: "Plot Twist", value: initialSnapshot.currentScript.plotTwist },
                    { label: isId ? "Klimaks" : "Climax", value: initialSnapshot.currentScript.climax },
                    { label: "Ending", value: initialSnapshot.currentScript.ending },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-1.5"
                    >
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#FBBF24]">
                        {item.label}
                      </p>
                      <p className="text-gray-200 leading-relaxed whitespace-pre-wrap">
                        {item.value || "—"}
                      </p>
                    </div>
                  ))}
                </div>

                {/* Isolated Research Record & Sources */}
                {(initialSnapshot.researchSources.length > 0 || project.researchRecord) && (
                  <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/25 p-4 space-y-3 text-xs">
                    <div className="flex items-center gap-2 font-bold text-[#FBBF24]">
                      <BookOpen className="h-4 w-4" />
                      <span>
                        {isId
                          ? `Catatan & Sumber Riset Terisolasi Proyek (${initialSnapshot.researchSources.length} sumber)`
                          : `Project-Isolated Research Record & Sources (${initialSnapshot.researchSources.length} sources)`}
                      </span>
                    </div>

                    {project.researchRecord && (
                      <div className="rounded-lg bg-[#14161D] border border-white/8 p-3 space-y-2 text-[11px]">
                        {project.researchRecord.researchTopic && (
                          <p className="text-white font-semibold">
                            {isId ? "Topik Riset: " : "Research Topic: "}
                            <span className="font-normal text-gray-200">
                              {project.researchRecord.researchTopic}
                            </span>
                          </p>
                        )}
                        {(project.researchRecord.mainFindings ?? []).length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                              {isId ? "Temuan Utama" : "Main Findings"}
                            </p>
                            <ul className="list-disc pl-4 text-gray-300 space-y-0.5">
                              {(project.researchRecord.mainFindings ?? []).map((finding, idx) => (
                                <li key={`finding-${idx}`}>{finding}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {(project.researchRecord.importantClaims ?? []).length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                              {isId
                                ? `Klaim Didukung Sumber (${(project.researchRecord.importantClaims ?? []).length})`
                                : `Supported Claims (${(project.researchRecord.importantClaims ?? []).length})`}
                            </p>
                            <div className="space-y-1">
                              {(project.researchRecord.importantClaims ?? []).map((cl, idx) => (
                                <div
                                  key={`claim-${idx}`}
                                  className="rounded-md bg-[#090A0F] border border-white/6 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2"
                                >
                                  <span className="text-gray-200">{cl.claim}</span>
                                  <span className="font-mono text-[10px] text-[#FBBF24]">
                                    [{String(cl.verificationStatus ?? "verified").toUpperCase()}]
                                    {cl.sourceTitle ? ` · ${cl.sourceTitle}` : ""}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {project.researchRecord.uncertaintyNotes && (
                          <p className="text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-md px-2.5 py-1.5">
                            <strong>
                              {isId ? "Catatan Ketidakpastian: " : "Uncertainty Notes: "}
                            </strong>
                            {project.researchRecord.uncertaintyNotes}
                          </p>
                        )}
                      </div>
                    )}

                    {initialSnapshot.researchSources.length > 0 && (
                      <div className="space-y-2.5">
                        {initialSnapshot.researchSources.map((src) => (
                          <div
                            key={src.id}
                            className="rounded-lg bg-[#14161D] border border-white/8 p-3 space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <a
                                href={src.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-bold text-white hover:text-[#FBBF24] inline-flex items-center gap-1"
                              >
                                <span>{src.title}</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                              <span className="text-[10px] font-mono text-emerald-300">
                                {src.verified ? "VERIFIED" : "UNVERIFIED"}
                                {src.publisher ? ` · ${src.publisher}` : ""}
                              </span>
                            </div>
                            {(src.publishedDate || src.accessedDate || src.reliabilityNotes) && (
                              <p className="text-[10px] font-mono text-gray-400">
                                {[
                                  src.publishedDate
                                    ? `${isId ? "Terbit" : "Published"}: ${src.publishedDate}`
                                    : "",
                                  src.accessedDate
                                    ? `${isId ? "Diakses" : "Accessed"}: ${src.accessedDate}`
                                    : "",
                                  src.reliabilityNotes
                                    ? `${isId ? "Kredibilitas" : "Reliability"}: ${src.reliabilityNotes}`
                                    : "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            )}
                            {src.summary && (
                              <p className="text-[11px] text-gray-400">{src.summary}</p>
                            )}
                            {src.keyFacts.length > 0 && (
                              <ul className="list-disc pl-4 text-[11px] text-gray-300 space-y-0.5">
                                {src.keyFacts.map((fact) => (
                                  <li key={fact}>{fact}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Ordered Scenes + Dialogue + Storyboard Panels */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <h3 className="font-bold text-white flex items-center gap-2">
                      <Layers className="h-4 w-4 text-[#E11D48]" />
                      <span>
                        {isId
                          ? `Breakdown Scene 4–12 Detik & Storyboard (${initialSnapshot.scenes.length} Scene · ${initialSnapshot.currentScript.estimatedDurationSeconds}s)`
                          : `4–12s Scene & Storyboard Breakdown (${initialSnapshot.scenes.length} Scenes · ${initialSnapshot.currentScript.estimatedDurationSeconds}s)`}
                      </span>
                    </h3>
                  </div>

                  <div className="space-y-3 text-xs">
                    {initialSnapshot.scenes.map((scene) => {
                      const actingDir = scene.actingDirection ?? {};
                      const audioDir = scene.audioDirection ?? {};
                      const expr = String(actingDir.expression ?? "");
                      const posture = String(actingDir.posture ?? "");
                      const pacing = String(actingDir.pacing ?? "");
                      const mood = String(audioDir.mood ?? "cinematic");
                      const bgm = String(audioDir.bgmCue ?? "");
                      const ambient = String(audioDir.ambientCue ?? "");
                      const sfxList = Array.isArray(audioDir.sfxCues)
                        ? audioDir.sfxCues.map(String)
                        : [];

                      return (
                        <div
                          key={scene.id}
                          className="studio-list-item rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-extrabold text-white text-sm">
                                Scene {scene.sceneNumber}: {scene.title}
                              </span>
                              {scene.environmentName && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.06] text-[10px] text-gray-300">
                                  <MapPin className="h-2.5 w-2.5 text-[#F59E0B]" />
                                  {scene.environmentName}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-[11px] font-bold text-[#FBBF24]">
                              {scene.durationSeconds}s · {scene.inputMode} ·{" "}
                              {scene.storyboards.length} panel
                            </span>
                          </div>

                          <p className="text-gray-200 leading-relaxed">
                            {scene.promptVisual}
                          </p>

                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
                            <div className="rounded-lg bg-[#14161D] border border-white/8 p-2.5 space-y-0.5">
                              <span className="text-gray-500 font-semibold block">
                                Camera Direction
                              </span>
                              <span className="text-gray-300">
                                {scene.cameraDirection || "—"}
                              </span>
                            </div>
                            <div className="rounded-lg bg-[#14161D] border border-white/8 p-2.5 space-y-0.5">
                              <span className="text-gray-500 font-semibold block">
                                Acting Direction
                              </span>
                              <span className="text-gray-300">
                                {[expr, posture, pacing].filter(Boolean).join(" · ") ||
                                  "—"}
                              </span>
                            </div>
                            <div className="rounded-lg bg-[#14161D] border border-white/8 p-2.5 space-y-0.5">
                              <span className="text-gray-500 font-semibold block">
                                Audio Direction (-14 LUFS)
                              </span>
                              <span className="text-gray-300">
                                {[
                                  `mood: ${mood}`,
                                  bgm ? `BGM: ${bgm}` : "",
                                  sfxList.length ? `SFX: ${sfxList.join(", ")}` : "",
                                  ambient ? `AMB: ${ambient}` : "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </div>
                          </div>

                          {/* Per-Scene Character Assignment Editor (1..N characters) */}
                          <div className="rounded-lg bg-[#14161D] border border-white/8 p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold mr-1">
                                {isId ? "Cast Adegan:" : "Scene Cast:"}
                              </span>
                              {castPoolSlugs.map((slug) => {
                                const assigned = (
                                  sceneSlugsDraft[scene.id] ?? scene.characterSlugs ?? []
                                ).includes(slug);
                                return (
                                  <button
                                    key={slug}
                                    type="button"
                                    onClick={() =>
                                      setSceneSlugsDraft((prev) => {
                                        const cur =
                                          prev[scene.id] ?? scene.characterSlugs ?? [];
                                        const next = cur.includes(slug)
                                          ? cur.length > 1
                                            ? cur.filter((x) => x !== slug)
                                            : cur
                                          : [...cur, slug];
                                        return { ...prev, [scene.id]: next };
                                      })
                                    }
                                    className={`px-2 py-0.5 rounded font-mono text-[10px] border cursor-pointer ${
                                      assigned
                                        ? "bg-[#F59E0B]/20 border-[#F59E0B]/50 text-[#FBBF24] font-bold"
                                        : "bg-[#090A0F] border-white/10 text-gray-500 hover:text-gray-200"
                                    }`}
                                  >
                                    {slug}
                                  </button>
                                );
                              })}
                            </div>
                            <button
                              type="button"
                              disabled={sceneAssignBusyId === scene.id}
                              onClick={() =>
                                void handleSaveSceneAssignment(scene.id, scene.sceneNumber)
                              }
                              className="px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-emerald-600 text-[10px] font-semibold text-white cursor-pointer disabled:opacity-45"
                            >
                              {sceneAssignBusyId === scene.id
                                ? "..."
                                : isId
                                  ? "Simpan Cast Scene"
                                  : "Save Scene Cast"}
                            </button>
                          </div>

                          {/* Dialogue lines */}
                          {scene.dialogueLines.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                                Dialogue ({project.dialogueLanguage.toUpperCase()})
                              </p>
                              <div className="space-y-1">
                                {scene.dialogueLines.map((line) => (
                                  <div
                                    key={line.id}
                                    className="rounded-lg bg-[#14161D] border border-white/6 px-3 py-1.5 flex flex-wrap items-baseline justify-between gap-2 text-[11px]"
                                  >
                                    <div>
                                      <span className="font-bold text-[#FBBF24]">
                                        {line.speakerName}
                                      </span>
                                      {line.emotion && (
                                        <span className="text-gray-500 ml-1">
                                          ({line.emotion})
                                        </span>
                                      )}
                                      <span className="text-gray-200 ml-2">
                                        “{line.text}”
                                      </span>
                                    </div>
                                    <span className="font-mono text-[10px] text-gray-500">
                                      {Number(line.startSec ?? 0).toFixed(1)}s–
                                      {Number(line.endSec ?? 0).toFixed(1)}s
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Storyboard Panels */}
                          {scene.storyboards.length > 0 && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                              {scene.storyboards.map((panel) => (
                                <div
                                  key={panel.id}
                                  className="rounded-lg bg-[#12131A] border border-white/8 p-2.5 space-y-1 text-[11px]"
                                >
                                  <div className="flex items-center justify-between font-mono text-[10px]">
                                    <span className="text-[#E11D48] font-bold">
                                      PANEL #{panel.panelOrder}
                                    </span>
                                    <span className="text-gray-400">{panel.shotType}</span>
                                  </div>
                                  <p className="text-gray-200">{panel.actionDescription}</p>
                                  <p className="text-gray-500 text-[10px]">
                                    {panel.framingNotes}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Stage 3 Approval Controls */}
                <div className="pt-4 border-t border-white/10 space-y-3 text-xs">
                  <label
                    htmlFor="stage3-notes"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId
                      ? "Catatan Keputusan Approval 1 (opsional)"
                      : "Approval 1 Decision Notes (optional)"}
                  </label>
                  <textarea
                    id="stage3-notes"
                    rows={2}
                    maxLength={1500}
                    value={approvalNotes}
                    onChange={(e) => setApprovalNotes(e.target.value)}
                    placeholder={
                      isId
                        ? "Tulis alasan persetujuan atau detail revisi..."
                        : "Write approval comments or revision feedback..."
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2 text-white placeholder:text-gray-500"
                  />
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={submittingApproval}
                      onClick={() => void handleCreativeDecision("approved")}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {isId
                          ? "Approve Story & Storyboard ($0.00)"
                          : "Approve Story & Storyboard ($0.00)"}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={submittingApproval}
                      onClick={() => void handleCreativeDecision("revision_requested")}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#F59E0B]/20 hover:bg-[#F59E0B]/30 border border-[#F59E0B]/40 disabled:opacity-45 px-4 py-2.5 text-xs font-bold text-[#FBBF24] cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{isId ? "Minta Revisi" : "Request Revision"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={submittingApproval}
                      onClick={() => void handleCreativeDecision("rejected")}
                      className="inline-flex items-center gap-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 disabled:opacity-45 px-4 py-2.5 text-xs font-semibold text-rose-200 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>{isId ? "Tolak Draft" : "Reject Draft"}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* STAGE 4 — CREATIVE BIBLE, ENVIRONMENT CONTINUITY & CHARACTER DESIGN APPROVAL GATE */}
          <section className="studio-card rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-[#F59E0B]" />
                <h2 className="text-base font-bold text-white">
                  {isId
                    ? "Stage 4 · Creative Bible & Character Design Approval Gate"
                    : "Stage 4 · Creative Bible & Character Design Approval Gate"}
                </h2>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  initialSnapshot.allCharactersApproved
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                }`}
              >
                {initialSnapshot.allCharactersApproved
                  ? isId
                    ? "Semua Karakter Disetujui & Terkunci"
                    : "All Characters Approved & Locked"
                  : isId
                    ? "Menunggu Approval Karakter Baru"
                    : "New Character Approval Pending"}
              </span>
            </div>

            {/* Official Mascots (Immutable Canonical Spec + Independent Project Lock) */}
            <div className="space-y-2.5">
              <p className="text-xs font-bold text-gray-200 flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-emerald-400" />
                {isId
                  ? "Maskot Resmi SHAA Productions (Identitas Permanen & Independent Per-Character Project Lock)"
                  : "Official SHAA Productions Mascots (Protected Identities & Independent Per-Character Lock)"}
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
                {(initialSnapshot.castMembers?.filter((c) => c.isOfficialMascot) ?? []).length > 0
                  ? (initialSnapshot.castMembers ?? [])
                      .filter((c) => c.isOfficialMascot)
                      .map((m) => (
                        <div
                          key={m.slug}
                          className={`rounded-xl bg-[#090A0F] border p-4 space-y-2.5 ${
                            m.selectedInMainCast
                              ? "border-[#E11D48]/50"
                              : "border-white/8 opacity-75"
                          }`}
                        >
                          <div className="aspect-[16/9] w-full rounded-lg bg-[#14161D] border border-white/8 overflow-hidden flex items-center justify-center">
                            {m.referenceSignedUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={m.referenceSignedUrl}
                                alt={`${m.name} reference`}
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span
                                className="h-10 w-10 rounded-lg flex items-center justify-center font-black text-white text-xs"
                                style={{ backgroundColor: `${m.accentColor}33` }}
                              >
                                {m.name.slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-extrabold text-sm text-white flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 rounded-full inline-block"
                                style={{ backgroundColor: m.accentColor }}
                              />
                              {m.name}
                            </span>
                            <span
                              className={`text-[10px] font-mono ${
                                m.selectedInMainCast ? "text-[#FBBF24]" : "text-gray-500"
                              }`}
                            >
                              {m.selectedInMainCast
                                ? m.isPresenter
                                  ? "CAST + PRESENTER"
                                  : "IN MAIN CAST"
                                : "TIDAK DIPILIH"}
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-300">{m.personalitySummary}</p>
                          <p className="text-[10px] text-gray-500">{m.visualSummary}</p>
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/8 text-[10px]">
                            <span
                              className={`font-mono ${
                                m.voiceApproved ? "text-emerald-300" : "text-[#FBBF24]"
                              }`}
                            >
                              {m.voiceApproved ? "Voice Locked" : "Voice Pending"}
                            </span>
                            {m.projectIdentityLocked ? (
                              <span className="text-emerald-300 font-mono font-bold">
                                PROJECT LOCKED
                              </span>
                            ) : m.selectedInMainCast ? (
                              <button
                                type="button"
                                disabled={charBusyId === m.slug}
                                onClick={() =>
                                  void handleLockCharacterBySlug(
                                    m.slug,
                                    m.name,
                                    m.characterId
                                  )
                                }
                                className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-45"
                              >
                                {charBusyId === m.slug ? "..." : "Lock Identitas"}
                              </button>
                            ) : (
                              <span className="text-gray-500 font-mono">Not auto-locked</span>
                            )}
                          </div>
                        </div>
                      ))
                  : officialMascots.map((m) => (
                      <div
                        key={m.id}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-sm text-white flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full inline-block"
                              style={{ backgroundColor: m.accentColor }}
                            />
                            {m.name}
                          </span>
                          <span className="text-[10px] font-mono text-emerald-300">
                            OFFICIAL · CANONICAL
                          </span>
                        </div>
                        <p className="text-[11px] text-gray-300">{m.personalitySpec}</p>
                        <p className="text-[11px] text-gray-500">
                          {m.hairSpec} · {m.eyeSpec} · {m.outfitSpec}
                        </p>
                      </div>
                    ))}
              </div>
            </div>

            {/* Series-Scoped New Characters requiring approval */}
            <div className="space-y-2.5">
              <p className="text-xs font-bold text-gray-200">
                {isId
                  ? `Karakter Baru Khusus Serial (${seriesCharacters.length})`
                  : `Series-Scoped New Characters (${seriesCharacters.length})`}
              </p>
              {seriesCharacters.length === 0 ? (
                <p className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs text-gray-400">
                  {isId
                    ? "Belum ada karakter tambahan selain Neoz, Vara, dan Yuji. Identitas karakter resmi sudah terkunci."
                    : "No additional characters beyond Neoz, Vara, and Yuji. Official mascot identities are already locked."}
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  {seriesCharacters.map((ch) => {
                    const busy = charBusyId === ch.id;
                    const locked = ch.designStatus === "approved" && ch.identityLocked;
                    return (
                      <div
                        key={ch.id}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-sm text-white flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full inline-block"
                              style={{ backgroundColor: ch.accentColor }}
                            />
                            {ch.name}
                            <span className="text-[10px] font-mono uppercase text-gray-400">
                              ({ch.role})
                            </span>
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border ${approvalBadgeClass(
                              ch.designStatus
                            )}`}
                          >
                            {locked ? "LOCKED" : ch.designStatus}
                          </span>
                        </div>
                        <p className="text-gray-300">{ch.description}</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-gray-400">
                          <p>
                            <strong className="text-gray-300">Face:</strong> {ch.faceSpec}
                          </p>
                          <p>
                            <strong className="text-gray-300">Hair:</strong> {ch.hairSpec}
                          </p>
                          <p>
                            <strong className="text-gray-300">Eyes:</strong> {ch.eyeSpec}
                          </p>
                          <p>
                            <strong className="text-gray-300">Outfit:</strong>{" "}
                            {ch.outfitSpec}
                          </p>
                          <p>
                            <strong className="text-gray-300">Proportions:</strong>{" "}
                            {ch.bodyProportions}
                          </p>
                          <p>
                            <strong className="text-gray-300">Personality:</strong>{" "}
                            {ch.personalitySpec}
                          </p>
                        </div>
                        <input
                          type="text"
                          value={charFeedbackById[ch.id] ?? ""}
                          onChange={(e) =>
                            setCharFeedbackById((prev) => ({
                              ...prev,
                              [ch.id]: e.target.value,
                            }))
                          }
                          placeholder={
                            isId
                              ? "Catatan desain karakter (opsional)..."
                              : "Character design notes (optional)..."
                          }
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-1.5 text-[11px] text-white placeholder:text-gray-500"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleCharacterDecision(ch.id, ch.name, "approved")
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                          >
                            <Lock className="h-3 w-3" />
                            <span>
                              {isId ? "Approve & Lock Design" : "Approve & Lock Design"}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleCharacterDecision(
                                ch.id,
                                ch.name,
                                "revision_requested"
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#F59E0B]/20 hover:bg-[#F59E0B]/30 border border-[#F59E0B]/40 disabled:opacity-45 px-3 py-1.5 text-[11px] font-semibold text-[#FBBF24] cursor-pointer"
                          >
                            <span>{isId ? "Revisi Desain" : "Request Revision"}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Environment Continuity Bible */}
            {initialSnapshot.environments.length > 0 && (
              <div className="space-y-2.5 pt-2 border-t border-white/8">
                <p className="text-xs font-bold text-gray-200 flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-[#F59E0B]" />
                  {isId
                    ? `Environment Continuity Bible (${initialSnapshot.environments.length})`
                    : `Environment Continuity Bible (${initialSnapshot.environments.length})`}
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {initialSnapshot.environments.map((env) => (
                    <div
                      key={env.id}
                      className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-1.5 text-[11px]"
                    >
                      <p className="font-bold text-sm text-white">{env.name}</p>
                      <p className="text-gray-300">
                        <strong className="text-gray-400">Architecture:</strong>{" "}
                        {env.architectureSpec}
                      </p>
                      <p className="text-gray-300">
                        <strong className="text-gray-400">Layout:</strong>{" "}
                        {env.layoutSpec}
                      </p>
                      <p className="text-gray-400">
                        <strong>Lighting & Palette:</strong> {env.lightingSpec} ·{" "}
                        {env.colorPalette}
                      </p>
                      <p className="text-gray-500 font-mono text-[10px]">
                        Camera rule: {env.cameraOrientationRules}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Separated USD/IDR Cost Estimate & CTA to Stage 5 Production Room */}
            <div className="pt-4 border-t border-white/10 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              {initialSnapshot.costEstimate ? (
                <div className="space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-4 font-mono">
                    <span className="inline-flex items-center gap-1.5 text-gray-300">
                      <Coins className="h-4 w-4 text-[#F59E0B]" />
                      {providerLabels.primaryRoleLabel} (USD):{" "}
                      <strong className="text-white">
                        {formatUsd(initialSnapshot.costEstimate.usd.subtotalUsd)}
                      </strong>
                    </span>
                    <span className="text-gray-300">
                      {providerLabels.secondaryRoleLabel} (IDR):{" "}
                      <strong className="text-[#FBBF24]">
                        {formatIdr(
                          initialSnapshot.costEstimate.idr.subtotalWhenFallbackActiveIdr
                        )}
                      </strong>
                    </span>
                    <span className="text-gray-400">
                      ({initialSnapshot.costEstimate.clipCount} clips ·{" "}
                      {initialSnapshot.costEstimate.totalDurationSeconds}s ·{" "}
                      {initialSnapshot.costEstimate.conversionLabel})
                    </span>
                  </div>
                  <p className="text-[10px] text-[#FBBF24]">
                    {providerLabels.costSeparationExplanation}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-gray-400">
                  {isId
                    ? "Generate cerita di Stage 2 untuk menghitung estimasi klip & biaya terpisah USD/IDR."
                    : "Generate story in Stage 2 to calculate clip breakdown & separated USD/IDR cost estimate."}
                </p>
              )}

              <Link
                href={`/production?project=${encodeURIComponent(project.id)}`}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-5 py-2.5 text-xs font-extrabold text-white transition-colors shrink-0"
              >
                <Cpu className="h-4 w-4" />
                <span>
                  {isId
                    ? "Lanjut ke Stage 5 Production Room"
                    : "Continue to Stage 5 Production Room"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
