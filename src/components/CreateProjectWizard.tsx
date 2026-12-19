"use client";

import { memo, startTransition, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Coins,
  Film,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  ENTERTAINMENT_GENRES,
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
  RECOMMENDED_DEFAULT_DURATIONS,
  type InformationalPresentationStyle,
  type ProductionWorkflowMode,
  type ShortFormTargetPlatform,
} from "@/lib/creative/constants";
import {
  getInformationalCategoryLabel,
  getPresentationStyleLabel,
  hasOwnerOverriddenRecommendation,
  INFORMATIONAL_CATEGORY_METADATA,
  MAX_SUPPORTING_INFORMATIONAL_CATEGORIES,
  PRESENTATION_STYLE_METADATA,
  recommendInformationalSelection,
  validateInformationalSelection,
  type InformationalCategory,
  type InformationalContentSelection,
  type InformationalSelectionMode,
} from "@/lib/creative/informational-selection";
import type {
  ProjectSummaryRecord,
  SelectableCharacterCardData,
  SeriesSummaryRecord,
} from "@/lib/creative/types";
import type { UiLanguage } from "@/lib/i18n/types";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import type { AnimeMotionMode } from "@/lib/production/anime-motion";
import {
  ENTERTAINMENT_INTENSITY_IDS,
  ENTERTAINMENT_PALETTES,
  INFORMATIONAL_INTENSITY_IDS,
  VISUAL_PROFILE_PRESETS,
  resolveProjectVisualProfileConfig,
  type CompositingEffectFlags,
  type EntertainmentPaletteId,
  type VisualIntensityId,
} from "@/lib/production/visual-profiles";
import {
  calculateAlternativeVideoScenarioCosts,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import {
  getDefaultVideoModelDescriptor,
  type ConfiguredVideoProviderOption,
} from "@/lib/video/manual-selection";
import type { MediaProviderStatus, VideoProviderId } from "@/lib/video/types";
import {
  getDefaultVoiceModelDescriptor,
  type ConfiguredVoiceProviderOption,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";
import { ManualVideoProviderSelector } from "./ManualVideoProviderSelector";
import { ManualVoiceProviderSelector } from "./ManualVoiceProviderSelector";

interface CreateProjectWizardProps {
  lang: UiLanguage;
  initialSeries: SeriesSummaryRecord[];
  initialProjects: ProjectSummaryRecord[];
  selectableCharacters?: SelectableCharacterCardData[];
  activeVideoProvider?: VideoProviderId;
  activeVideoProviderStatus?: MediaProviderStatus;
  defaultVideoModel?: string;
  configuredVideoProviders?: ConfiguredVideoProviderOption[];
  activeVoiceProvider?: VoiceProviderId;
  defaultVoiceModel?: string;
  configuredVoiceProviders?: ConfiguredVoiceProviderOption[];
}

interface SourceDraft {
  id: string;
  title: string;
  sourceUrl: string;
  publisher: string;
  publishedDate: string;
  accessedDate: string;
  reliabilityNotes: string;
  summary: string;
  keyFactsText: string;
}

interface ClaimDraft {
  id: string;
  claim: string;
  sourceTitle: string;
  verificationStatus: "verified" | "interpretation" | "uncertain";
}

const DURATION_PRESETS = [18, 24, 30, 60, 180, 300, 600] as const;

export function CreateProjectWizard({
  lang,
  initialSeries,
  initialProjects,
  selectableCharacters,
  activeVideoProvider = "kiosapi",
  defaultVideoModel,
  configuredVideoProviders = [],
  activeVoiceProvider = "kiosapi_id",
  defaultVoiceModel,
  configuredVoiceProviders = [],
}: CreateProjectWizardProps) {
  const isId = lang === "id";
  const router = useRouter();
  const [videoProviders, setVideoProviders] = useState<ConfiguredVideoProviderOption[]>(
    configuredVideoProviders
  );
  const [verifyingVideoProviders, setVerifyingVideoProviders] = useState(false);
  const initialSelectedProvider: VideoProviderId =
    configuredVideoProviders.find((p) => p.id === activeVideoProvider)?.id ??
    configuredVideoProviders[0]?.id ??
    activeVideoProvider;
  const initialSelectedProviderObj = configuredVideoProviders.find(
    (p) => p.id === initialSelectedProvider
  );
  const initialSelectedModel: string =
    (defaultVideoModel &&
    initialSelectedProviderObj?.models.some((m) => m.modelId === defaultVideoModel)
      ? defaultVideoModel
      : initialSelectedProviderObj?.models[0]?.modelId) ??
    getDefaultVideoModelDescriptor(initialSelectedProvider).modelId;
  const [selectedVideoProvider, setSelectedVideoProvider] =
    useState<VideoProviderId>(initialSelectedProvider);
  const [selectedVideoModel, setSelectedVideoModel] =
    useState<string>(initialSelectedModel);

  const handleVerifyVideoProviders = async () => {
    setVerifyingVideoProviders(true);
    try {
      const res = await fetch("/api/video/providers?verify=1", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        providers?: ConfiguredVideoProviderOption[];
      };
      if (Array.isArray(data.providers)) {
        setVideoProviders(data.providers);
      }
    } catch {
      // Non-fatal connection verification error
    } finally {
      setVerifyingVideoProviders(false);
    }
  };

  // Independent Manual AI Voice Provider & Model Selection state (never coupled to video provider!)
  const [voiceProviders, setVoiceProviders] = useState<ConfiguredVoiceProviderOption[]>(
    configuredVoiceProviders
  );
  const [verifyingVoiceProviders, setVerifyingVoiceProviders] = useState(false);
  const initialSelectedVoiceProvider: VoiceProviderId =
    configuredVoiceProviders.find((p) => p.id === activeVoiceProvider)?.id ??
    configuredVoiceProviders[0]?.id ??
    activeVoiceProvider;
  const initialVoiceProviderObj = configuredVoiceProviders.find(
    (p) => p.id === initialSelectedVoiceProvider
  );
  const initialSelectedVoiceModel: string =
    (defaultVoiceModel &&
    initialVoiceProviderObj?.models.some(
      (m) => m.modelId === defaultVoiceModel && m.executable
    )
      ? defaultVoiceModel
      : initialVoiceProviderObj?.models.find((m) => m.executable)?.modelId) ??
    getDefaultVoiceModelDescriptor(initialSelectedVoiceProvider).modelId;
  const [selectedVoiceProvider, setSelectedVoiceProvider] =
    useState<VoiceProviderId>(initialSelectedVoiceProvider);
  const [selectedVoiceModel, setSelectedVoiceModel] = useState<string>(
    initialSelectedVoiceModel
  );

  const handleVerifyVoiceProviders = async () => {
    setVerifyingVoiceProviders(true);
    try {
      const res = await fetch("/api/voice/providers?verify=1", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        providers?: ConfiguredVoiceProviderOption[];
      };
      if (Array.isArray(data.providers)) {
        setVoiceProviders(data.providers);
      }
    } catch {
      // Non-fatal connection verification error
    } finally {
      setVerifyingVoiceProviders(false);
    }
  };

  const mascotCards = useMemo<SelectableCharacterCardData[]>(
    () =>
      selectableCharacters && selectableCharacters.length > 0
        ? selectableCharacters
        : OFFICIAL_MASCOTS.map((m) => ({
            slug: m.slug,
            characterId: null,
            name: m.name,
            isOfficialMascot: true,
            role: "protagonist",
            personalitySummary: m.personality[lang].join(", "),
            visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
            accentColor: m.accentHex,
            referenceStoragePath: null,
            referenceSignedUrl: null,
            voiceApproved: false,
            voiceStatusLabel: isId ? "Belum Disetujui (Voice Bible)" : "Voice Approval Pending",
            voiceProfileId: null,
            providerVoiceId: null,
            identityLocked: false,
            lockedAt: null,
            designStatus: "approved",
          })),
    [isId, lang, selectableCharacters]
  );

  const [contentType, setContentType] = useState<"entertainment" | "informational">(
    "entertainment"
  );
  const [workflowMode, setWorkflowMode] =
    useState<ProductionWorkflowMode>("post_youtube");
  const [shortFormPlatforms, setShortFormPlatforms] = useState<ShortFormTargetPlatform[]>([
    "tiktok",
    "youtube_shorts",
  ]);
  const [informationalSelectionMode, setInformationalSelectionMode] =
    useState<InformationalSelectionMode>("auto");
  const [informationalPrimaryCategory, setInformationalPrimaryCategory] =
    useState<InformationalCategory>("Science");
  const [informationalSupportingCategories, setInformationalSupportingCategories] = useState<
    InformationalCategory[]
  >([]);
  const [informationalPrimaryStyle, setInformationalPrimaryStyle] =
    useState<InformationalPresentationStyle>("explainer");
  const [informationalSupportingStyle, setInformationalSupportingStyle] =
    useState<InformationalPresentationStyle | null>(null);
  const [informationalAutoOverridden, setInformationalAutoOverridden] = useState(false);
  const [showAutoOverrideEditor, setShowAutoOverrideEditor] = useState(false);
  const [title, setTitle] = useState("");
  const [ideaPrompt, setIdeaPrompt] = useState("");
  const [genres, setGenres] = useState<string[]>(["Action", "Fantasy"]);
  const [platform, setPlatform] = useState<
    "youtube" | "tiktok" | "short" | "youtube_teaser"
  >("youtube");
  const [seriesMode, setSeriesMode] = useState<"new" | "existing">("new");
  const [existingSeriesId, setExistingSeriesId] = useState<string>(
    initialSeries[0]?.id ?? ""
  );
  const [seriesTitle, setSeriesTitle] = useState("");
  const [targetEpisodes, setTargetEpisodes] = useState(1);
  const [episodeNumber, setEpisodeNumber] = useState(1);
  const [episodeTitle, setEpisodeTitle] = useState("");
  /** Optional visual presenter(s) (`[]` = tanpa presenter, 1..3 = solo, pair, or full trio). */
  const [presenterSlugs, setPresenterSlugs] = useState<MascotSlug[]>(["neoz"]);
  const presenterSlug: MascotSlug | null = presenterSlugs[0] ?? null;
  /** Separate owner-controlled Narrator Voice (`null` = follow cast, or explicit Neoz/Vara/Yuji). */
  const [narratorSlug, setNarratorSlug] = useState<MascotSlug | null>(null);
  /** Multi-character Main Cast selection (1..12 characters). */
  const [mainCastSlugs, setMainCastSlugs] = useState<string[]>(["neoz"]);
  /** Independent per-character identity locks (unselected characters are NEVER auto-locked). */
  const [lockedCharacterSlugs, setLockedCharacterSlugs] = useState<string[]>([]);
  const [customCastInput, setCustomCastInput] = useState("");
  const [dialogueLanguage, setDialogueLanguage] = useState<"id" | "en">("id");
  const [aspectRatio, setAspectRatio] = useState<"16:9" | "9:16">("16:9");
  /** Decoupled AI generation resolution (`768P` | `2K`). */
  const [generationResolution, setGenerationResolution] =
    useState<VideoGenerationResolution>("768P");
  /** Final FFmpeg export resolution (`720p` | `1080p`). NEVER alters generation cost. */
  const [targetResolution, setTargetResolution] = useState<"1080p" | "720p">("1080p");
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(30);
  const [endingType, setEndingType] = useState<"complete" | "open">("complete");
  /** Category-aware Visual Profile & Compositing overrides (null = AI auto recommendation). */
  const [overrideIntensity, setOverrideIntensity] = useState<VisualIntensityId | null>(
    null
  );
  const [overridePalette, setOverridePalette] = useState<EntertainmentPaletteId | null>(
    null
  );
  const [overrideFlags, setOverrideFlags] = useState<Partial<CompositingEffectFlags>>({});
  const [motionMode, setMotionMode] = useState<AnimeMotionMode>("smooth_24fps");
  /** Structured Informational Research Record (facts vs uncertainty). */
  const [researchTopic, setResearchTopic] = useState("");
  const [mainFindingsText, setMainFindingsText] = useState("");
  const [importantClaims, setImportantClaims] = useState<ClaimDraft[]>([]);
  const [uncertaintyNotes, setUncertaintyNotes] = useState("");
  const [sources, setSources] = useState<SourceDraft[]>([]);

  const liveAiInformationalRecommendation = useMemo(
    () =>
      recommendInformationalSelection({
        title,
        ideaPrompt,
        language: lang,
      }),
    [ideaPrompt, lang, title]
  );

  const effectiveInformationalSelection = useMemo<InformationalContentSelection | null>(() => {
    if (contentType !== "informational") return null;
    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      return {
        selectionMode: "auto",
        primaryCategory: liveAiInformationalRecommendation.primaryCategory,
        supportingCategories: [...liveAiInformationalRecommendation.supportingCategories],
        primaryPresentationStyle: liveAiInformationalRecommendation.primaryPresentationStyle,
        supportingPresentationStyle:
          liveAiInformationalRecommendation.supportingPresentationStyle,
        aiRecommendation: liveAiInformationalRecommendation,
        ownerOverridden: false,
      };
    }
    const aiRec =
      informationalSelectionMode === "auto" ? liveAiInformationalRecommendation : null;
    return {
      selectionMode: informationalSelectionMode,
      primaryCategory: informationalPrimaryCategory,
      supportingCategories: informationalSupportingCategories,
      primaryPresentationStyle: informationalPrimaryStyle,
      supportingPresentationStyle: informationalSupportingStyle,
      aiRecommendation: aiRec,
      ownerOverridden:
        informationalSelectionMode === "auto"
          ? hasOwnerOverriddenRecommendation(
              {
                primaryCategory: informationalPrimaryCategory,
                supportingCategories: informationalSupportingCategories,
                primaryPresentationStyle: informationalPrimaryStyle,
                supportingPresentationStyle: informationalSupportingStyle,
              },
              aiRec
            )
          : false,
    };
  }, [
    contentType,
    informationalAutoOverridden,
    informationalPrimaryCategory,
    informationalPrimaryStyle,
    informationalSelectionMode,
    informationalSupportingCategories,
    informationalSupportingStyle,
    liveAiInformationalRecommendation,
  ]);

  const effectiveSubmissionGenres = useMemo(
    () =>
      contentType === "informational" && effectiveInformationalSelection
        ? [
            effectiveInformationalSelection.primaryCategory,
            ...effectiveInformationalSelection.supportingCategories,
          ]
        : genres,
    [contentType, effectiveInformationalSelection, genres]
  );

  const resolvedVisual = useMemo(
    () =>
      resolveProjectVisualProfileConfig({
        contentType,
        genres: effectiveSubmissionGenres,
        informationalCategory: effectiveInformationalSelection?.primaryCategory ?? null,
        presentationStyle: effectiveInformationalSelection?.primaryPresentationStyle ?? null,
        informationalSelection: effectiveInformationalSelection,
        ideaPrompt,
        overrideIntensity,
        overridePalette,
        overrideFlags: Object.keys(overrideFlags).length > 0 ? overrideFlags : null,
        aspectRatio,
      }),
    [
      aspectRatio,
      contentType,
      effectiveInformationalSelection,
      effectiveSubmissionGenres,
      ideaPrompt,
      overrideFlags,
      overrideIntensity,
      overridePalette,
    ]
  );

  const applyAiRecommendationToManualState = () => {
    setInformationalPrimaryCategory(liveAiInformationalRecommendation.primaryCategory);
    setInformationalSupportingCategories([
      ...liveAiInformationalRecommendation.supportingCategories,
    ]);
    setInformationalPrimaryStyle(liveAiInformationalRecommendation.primaryPresentationStyle);
    setInformationalSupportingStyle(
      liveAiInformationalRecommendation.supportingPresentationStyle
    );
  };

  const handleSelectInformationalMode = (nextMode: InformationalSelectionMode) => {
    setInformationalSelectionMode(nextMode);
    if (nextMode === "auto") {
      setInformationalAutoOverridden(false);
      setShowAutoOverrideEditor(false);
    } else {
      if (!informationalAutoOverridden) {
        applyAiRecommendationToManualState();
      }
      setInformationalAutoOverridden(false);
      setShowAutoOverrideEditor(false);
    }
  };

  const beginOverrideFromAuto = () => {
    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      applyAiRecommendationToManualState();
      setInformationalAutoOverridden(true);
    }
    setShowAutoOverrideEditor(true);
  };

  const handleInformationalPrimaryCategoryChange = (nextCat: InformationalCategory) => {
    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      applyAiRecommendationToManualState();
      setInformationalAutoOverridden(true);
    }
    setInformationalPrimaryCategory(nextCat);
    setInformationalSupportingCategories((prev) => prev.filter((c) => c !== nextCat));
  };

  const toggleInformationalSupportingCategory = (cat: InformationalCategory) => {
    const activePrimary =
      informationalSelectionMode === "auto" && !informationalAutoOverridden
        ? liveAiInformationalRecommendation.primaryCategory
        : informationalPrimaryCategory;
    if (cat === activePrimary) return;

    const baseSupporting =
      informationalSelectionMode === "auto" && !informationalAutoOverridden
        ? [...liveAiInformationalRecommendation.supportingCategories]
        : informationalSupportingCategories;

    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      setInformationalPrimaryCategory(liveAiInformationalRecommendation.primaryCategory);
      setInformationalPrimaryStyle(liveAiInformationalRecommendation.primaryPresentationStyle);
      setInformationalSupportingStyle(
        liveAiInformationalRecommendation.supportingPresentationStyle
      );
      setInformationalAutoOverridden(true);
    }

    if (baseSupporting.includes(cat)) {
      setInformationalSupportingCategories(baseSupporting.filter((c) => c !== cat));
    } else if (baseSupporting.length < MAX_SUPPORTING_INFORMATIONAL_CATEGORIES) {
      setInformationalSupportingCategories([...baseSupporting, cat]);
    }
  };

  const handleInformationalPrimaryStyleChange = (
    nextStyle: InformationalPresentationStyle
  ) => {
    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      applyAiRecommendationToManualState();
      setInformationalAutoOverridden(true);
    }
    setInformationalPrimaryStyle(nextStyle);
    setInformationalSupportingStyle((prev) => (prev === nextStyle ? null : prev));
  };

  const handleInformationalSupportingStyleChange = (
    nextStyle: InformationalPresentationStyle | null
  ) => {
    const activePrimary =
      informationalSelectionMode === "auto" && !informationalAutoOverridden
        ? liveAiInformationalRecommendation.primaryPresentationStyle
        : informationalPrimaryStyle;
    if (nextStyle && nextStyle === activePrimary) return;
    if (informationalSelectionMode === "auto" && !informationalAutoOverridden) {
      applyAiRecommendationToManualState();
      setInformationalAutoOverridden(true);
    }
    setInformationalSupportingStyle(nextStyle);
  };

  const handleContentTypeChange = (nextType: "entertainment" | "informational") => {
    setContentType(nextType);
    setOverrideIntensity(null);
    setOverridePalette(null);
    setOverrideFlags({});
    if (nextType === "informational") {
      setGenres([
        liveAiInformationalRecommendation.primaryCategory,
        ...liveAiInformationalRecommendation.supportingCategories,
      ]);
    } else {
      setGenres(["Fantasy", "Adventure"]);
    }
  };

  const handleWorkflowModeChange = (nextMode: ProductionWorkflowMode) => {
    setWorkflowMode(nextMode);
    if (nextMode === "post_youtube") {
      setPlatform("youtube");
      setAspectRatio("16:9");
    } else {
      const includesTikTok = shortFormPlatforms.includes("tiktok");
      setPlatform(includesTikTok ? "tiktok" : "short");
      setAspectRatio("9:16");
      setTargetDurationSeconds((prev) => (prev > 60 ? 30 : prev));
      if (includesTikTok) {
        setTargetEpisodes((prev) => Math.min(5, Math.max(1, prev)));
        setEpisodeNumber((prev) => Math.min(5, Math.max(1, prev)));
      }
    }
  };

  const toggleShortPlatform = (target: ShortFormTargetPlatform) => {
    setShortFormPlatforms((prev) => {
      const next = prev.includes(target)
        ? prev.length > 1
          ? prev.filter((p) => p !== target)
          : prev
        : [...prev, target];
      const hasTikTok = next.includes("tiktok");
      setPlatform(hasTikTok ? "tiktok" : "short");
      if (hasTikTok) {
        setTargetEpisodes((ep) => Math.min(5, Math.max(1, ep)));
        setEpisodeNumber((ep) => Math.min(5, Math.max(1, ep)));
      }
      return next;
    });
  };

  const toggleVisualFlag = (key: keyof CompositingEffectFlags) => {
    setOverrideFlags((prev) => ({
      ...prev,
      [key]: !(prev[key] ?? resolvedVisual.flags[key]),
    }));
  };

  const togglePresenter = (slug: MascotSlug) => {
    setPresenterSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]
    );
  };

  const addClaimRow = () => {
    if (importantClaims.length >= 20) return;
    setImportantClaims((prev) => [
      ...prev,
      {
        id: `claim-${Date.now()}-${prev.length}`,
        claim: "",
        sourceTitle: sources[0]?.title ?? "",
        verificationStatus: "verified",
      },
    ]);
  };

  const updateClaimRow = (
    id: string,
    field: keyof Omit<ClaimDraft, "id">,
    value: string
  ) => {
    setImportantClaims((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row))
    );
  };

  const removeClaimRow = (id: string) => {
    setImportantClaims((prev) => prev.filter((row) => row.id !== id));
  };

  const toggleMainCast = (slug: string) => {
    const norm = slug.trim().toLowerCase();
    setMainCastSlugs((prev) => {
      if (prev.includes(norm)) {
        if (prev.length <= 1) return prev; // enforce >= 1 main cast member
        setLockedCharacterSlugs((locks) => locks.filter((l) => l !== norm));
        return prev.filter((s) => s !== norm);
      }
      if (prev.length >= 12) return prev;
      return [...prev, norm];
    });
  };

  const toggleCharacterLock = (slug: string) => {
    const norm = slug.trim().toLowerCase();
    if (!mainCastSlugs.includes(norm)) return;
    setLockedCharacterSlugs((prev) =>
      prev.includes(norm) ? prev.filter((s) => s !== norm) : [...prev, norm]
    );
  };

  const addCustomCastMember = () => {
    const slug = customCastInput
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 50);
    if (slug.length < 2) return;
    setMainCastSlugs((prev) =>
      prev.includes(slug) || prev.length >= 12 ? prev : [...prev, slug]
    );
    setCustomCastInput("");
  };

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const toggleGenre = (genre: string) => {
    setGenres((prev) => {
      if (prev.includes(genre)) {
        return prev.length > 1 ? prev.filter((g) => g !== genre) : prev;
      }
      if (prev.length >= 4) return prev;
      return [...prev, genre];
    });
  };

  const handlePlatformChange = (
    next: "youtube" | "tiktok" | "short" | "youtube_teaser"
  ) => {
    setPlatform(next);
    if (next === "tiktok") {
      setWorkflowMode("post_short");
      setShortFormPlatforms((prev) =>
        prev.includes("tiktok") ? prev : ["tiktok", ...prev]
      );
      setTargetEpisodes((prev) => Math.min(5, Math.max(1, prev)));
      setEpisodeNumber((prev) => Math.min(5, Math.max(1, prev)));
      setAspectRatio("9:16");
    } else if (next === "short" || next === "youtube_teaser") {
      setWorkflowMode("post_short");
      setAspectRatio("9:16");
      setTargetDurationSeconds((prev) => (prev > 60 ? 30 : prev));
    } else {
      setWorkflowMode("post_youtube");
      setAspectRatio("16:9");
    }
  };

  const addSourceRow = () => {
    if (sources.length >= 15) return;
    setSources((prev) => [
      ...prev,
      {
        id: `src-${Date.now()}-${prev.length}`,
        title: "",
        sourceUrl: "",
        publisher: "",
        publishedDate: "",
        accessedDate: new Date().toISOString().slice(0, 10),
        reliabilityNotes: "",
        summary: "",
        keyFactsText: "",
      },
    ]);
  };

  const updateSourceRow = (
    id: string,
    field: keyof Omit<SourceDraft, "id">,
    value: string
  ) => {
    setSources((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row))
    );
  };

  const removeSourceRow = (id: string) => {
    setSources((prev) => prev.filter((row) => row.id !== id));
  };

  // Single centralized pricing calculator — strictly uses `generationResolution` (NEVER altered by export!)
  const safeDuration = Math.max(12, Math.min(900, Math.round(targetDurationSeconds || 30)));
  const scenarioCost = useMemo(
    () =>
      calculateAlternativeVideoScenarioCosts({
        durationSeconds: safeDuration,
        generationResolution,
        exportResolution: targetResolution,
        preferredClipSeconds: 6,
      }),
    [safeDuration, generationResolution, targetResolution]
  );
  const resPlan = scenarioCost.resolutionPlan;
  const estClips = scenarioCost.minClipCount;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (title.trim().length < 3) {
      setErrorMsg(
        isId
          ? "Judul proyek minimal 3 karakter."
          : "Project title must be at least 3 characters."
      );
      return;
    }
    if (ideaPrompt.trim().length < 10) {
      setErrorMsg(
        isId
          ? "Ide cerita minimal 10 karakter."
          : "Story idea must be at least 10 characters."
      );
      return;
    }
    if (contentType === "entertainment" && genres.length === 0) {
      setErrorMsg(isId ? "Pilih minimal 1 genre." : "Select at least 1 genre.");
      return;
    }
    if (contentType === "informational") {
      const infoValidation = validateInformationalSelection(
        effectiveInformationalSelection ?? {}
      );
      if (!infoValidation.valid) {
        setErrorMsg(infoValidation.issues.map((i) => i.message).join(" "));
        return;
      }
    }

    const cleanedSources =
      contentType === "informational"
        ? sources
            .filter((s) => s.title.trim().length > 0 || s.sourceUrl.trim().length > 0)
            .map((s) => ({
              title: s.title.trim(),
              sourceUrl: s.sourceUrl.trim(),
              publisher: s.publisher.trim(),
              publishedDate: s.publishedDate.trim(),
              accessedDate: s.accessedDate.trim(),
              reliabilityNotes: s.reliabilityNotes.trim(),
              summary: s.summary.trim(),
              keyFacts: s.keyFactsText
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line.length >= 2)
                .slice(0, 12),
              verified: true,
            }))
        : [];

    const mainFindings = mainFindingsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length >= 2)
      .slice(0, 15);
    const cleanedClaims = importantClaims
      .map((c) => ({
        claim: c.claim.trim(),
        sourceTitle: c.sourceTitle.trim(),
        verificationStatus: c.verificationStatus,
      }))
      .filter((c) => c.claim.length >= 2)
      .slice(0, 20);
    const hasResearchRecord =
      contentType === "informational" &&
      (researchTopic.trim().length > 0 ||
        mainFindings.length > 0 ||
        cleanedClaims.length > 0 ||
        uncertaintyNotes.trim().length > 0);
    const targetsTikTok =
      platform === "tiktok" ||
      (workflowMode === "post_short" && shortFormPlatforms.includes("tiktok"));

    setSubmitting(true);
    try {
      const payload = {
        title: title.trim(),
        ideaPrompt: ideaPrompt.trim(),
        contentType,
        genres: effectiveSubmissionGenres,
        platform,
        workflowMode,
        ...(workflowMode === "post_short" ? { shortFormPlatforms } : {}),
        ...(contentType === "informational" && effectiveInformationalSelection
          ? {
              informationalCategory: effectiveInformationalSelection.primaryCategory,
              presentationStyle: effectiveInformationalSelection.primaryPresentationStyle,
              informationalSelection: effectiveInformationalSelection,
            }
          : {}),
        existingSeriesId:
          seriesMode === "existing" && existingSeriesId ? existingSeriesId : null,
        seriesTitle:
          seriesMode === "new" && seriesTitle.trim().length >= 2
            ? seriesTitle.trim()
            : undefined,
        targetEpisodes: targetsTikTok
          ? Math.min(5, Math.max(1, targetEpisodes))
          : Math.max(1, targetEpisodes),
        episodeNumber: Math.max(1, episodeNumber),
        episodeTitle:
          episodeTitle.trim().length >= 2 ? episodeTitle.trim() : undefined,
        presenterSlug,
        presenterSlugs,
        narratorSlug,
        mainCastSlugs,
        lockedCharacterSlugs,
        dialogueLanguage,
        aspectRatio,
        generationResolution,
        targetResolution,
        targetDurationSeconds: safeDuration,
        endingType,
        visualProfile: resolvedVisual.profile,
        visualIntensity: resolvedVisual.intensity,
        entertainmentPalette: resolvedVisual.entertainmentPalette,
        visualEffectFlags: resolvedVisual.flags,
        motionMode,
        ...(videoProviders.length > 0
          ? {
              videoProvider: selectedVideoProvider,
              videoModel: selectedVideoModel,
            }
          : {}),
        ...(voiceProviders.length > 0
          ? {
              voiceProvider: selectedVoiceProvider,
              voiceModel: selectedVoiceModel,
            }
          : {}),
        ...(hasResearchRecord
          ? {
              researchRecord: {
                researchTopic: researchTopic.trim(),
                mainFindings,
                importantClaims: cleanedClaims,
                uncertaintyNotes: uncertaintyNotes.trim(),
              },
            }
          : {}),
        informationalSources: cleanedSources,
      };

      const res = await fetch("/api/creative/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        created?: boolean;
        nextUrl?: string;
        project?: ProjectSummaryRecord;
        error?: string;
      };

      if (!res.ok || !data.created || !data.nextUrl) {
        setErrorMsg(
          data.error ??
            (isId ? "Gagal menyimpan proyek ke Supabase." : "Failed to save project.")
        );
        return;
      }

      setSuccessMsg(
        isId
          ? `Proyek "${data.project?.title ?? title}" tersimpan ($0.00 / Rp 0). Membuka Stage 2–4 Creative Review...`
          : `Project "${data.project?.title ?? title}" saved ($0.00 / Rp 0). Redirecting to Stage 2–4 Creative Review...`
      );
      router.push(data.nextUrl);
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isId
            ? "Terjadi kesalahan jaringan saat membuat proyek."
            : "Network error while creating project."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Workflow Breadcrumb */}
      <nav
        aria-label="Creative workflow"
        className="flex flex-wrap items-center gap-2 text-[11px] font-semibold"
      >
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E11D48]/20 border border-[#E11D48]/50 text-white">
          <Sparkles className="h-3 w-3 text-[#E11D48]" />
          1. Create (/create)
        </span>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href="/review"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          2–4. Creative Review (/review)
        </Link>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href="/production"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          5–7. Production Room (/production)
        </Link>
        <span className="ml-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          Stage 1 Save: $0.00 / Rp 0
        </span>
      </nav>

      {/* Alerts */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
      {successMsg && (
        <div
          role="status"
          className="rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-start gap-2.5"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Stage 1 Creation Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Left 2 Columns — Core Creative Inputs */}
          <div className="xl:col-span-2 space-y-6">
            {/* Content Type & Story Idea */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-white">
                  {isId ? "1. Tipe Konten & Ide Cerita" : "1. Content Type & Story Idea"}
                </h2>
                <span className="text-[11px] font-mono text-gray-400">
                  Zod Strict · Supabase Persisted
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(
                  [
                    {
                      id: "entertainment",
                      title: isId
                        ? "Entertainment Anime (Profile B · Cinematic Painterly)"
                        : "Entertainment Anime (Profile B · Cinematic Painterly)",
                      desc: isId
                        ? "Anime 2D sinematik berlatar painterly (karakter tajam & latar cat air kaya cahaya): Fantasi, Komedi, Misteri, Petualangan, Slice of Life, Drama, Aksi, Supranatural."
                        : "Cinematic painterly 2D anime (clean characters & atmospheric watercolor-like backgrounds): Fantasy, Comedy, Mystery, Adventure, Slice of Life, Drama, Action, Supernatural.",
                    },
                    {
                      id: "informational",
                      title: isId
                        ? "Informational / Edukasi (Profile A · Tajam)"
                        : "Informational / Educational (Profile A · Sharp)",
                      desc: isId
                        ? "Sejarah, Sains, Teknologi, Biografi, Geografi, Ekonomi, Psikologi, Edukasi dengan catatan riset terisolasi."
                        : "History, Science, Technology, Biography, Geography, Economics, Psychology, Education with isolated research records.",
                    },
                  ] as const
                ).map((item) => {
                  const active = contentType === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleContentTypeChange(item.id)}
                      className={`text-left rounded-xl p-4 border transition-colors cursor-pointer ${
                        active
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      <p className="text-sm font-bold">{item.title}</p>
                      <p className="text-[11px] text-gray-400 mt-1 leading-relaxed">
                        {item.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {contentType === "informational" && effectiveInformationalSelection && (
                <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-white">
                        {isId
                          ? "Pemilihan Kategori & Gaya Penyajian Informasional"
                          : "Informational Category & Presentation Style Selection"}
                      </p>
                      <p className="text-[11px] text-gray-400">
                        {isId
                          ? "Kategori utama menentukan fokus riset; pendukung (maks 2) memperkaya konteks. Gaya utama menentukan struktur narasi; gaya pendukung (maks 1) memperkaya penyampaian."
                          : "Primary category anchors research focus; supporting categories (max 2) enrich context. Primary style defines narrative structure; supporting style (max 1) enriches delivery."}
                      </p>
                    </div>
                    <div className="inline-flex rounded-lg bg-[#14161D] border border-white/10 p-0.5">
                      <button
                        type="button"
                        onClick={() => handleSelectInformationalMode("auto")}
                        className={`px-3 py-1.5 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                          informationalSelectionMode === "auto"
                            ? "bg-[#E11D48] text-white"
                            : "text-gray-300 hover:text-white"
                        }`}
                      >
                        {isId ? "Auto — Direkomendasikan AI" : "Auto — AI Recommended"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectInformationalMode("manual")}
                        className={`px-3 py-1.5 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                          informationalSelectionMode === "manual"
                            ? "bg-[#F59E0B] text-black"
                            : "text-gray-300 hover:text-white"
                        }`}
                      >
                        {isId ? "Pilih Manual" : "Manual"}
                      </button>
                    </div>
                  </div>

                  {/* AI Auto Recommendation Card */}
                  {informationalSelectionMode === "auto" && (
                    <div className="rounded-xl bg-[#14161D] border border-[#F59E0B]/35 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-bold text-[#FBBF24]">
                          <Sparkles className="h-3.5 w-3.5" />
                          {effectiveInformationalSelection.ownerOverridden
                            ? isId
                              ? "Rekomendasi AI (Disesuaikan Owner)"
                              : "AI Recommendation (Owner Overridden)"
                            : isId
                              ? "Auto — Direkomendasikan AI ($0.00 Analisis Topik)"
                              : "Auto — AI Recommended ($0.00 Topic Analysis)"}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {effectiveInformationalSelection.ownerOverridden ? (
                            <button
                              type="button"
                              onClick={() => {
                                setInformationalAutoOverridden(false);
                                setShowAutoOverrideEditor(false);
                              }}
                              className="px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-[11px] font-semibold text-gray-200 cursor-pointer"
                            >
                              {isId ? "Reset ke Rekomendasi AI" : "Reset to AI Recommendation"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={beginOverrideFromAuto}
                              className="px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-[#E11D48] border border-white/15 text-[11px] font-semibold text-white transition-colors cursor-pointer"
                            >
                              {isId ? "Ubah Rekomendasi" : "Override Recommendation"}
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                        <div className="rounded-lg bg-[#090A0F] border border-white/8 p-2.5 space-y-1">
                          <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                            {isId ? "Kategori Aktif (Fokus Riset)" : "Active Categories (Research Focus)"}
                          </span>
                          <p className="text-white font-bold">
                            {isId ? "Utama:" : "Primary:"}{" "}
                            <span className="text-[#FBBF24]">
                              {getInformationalCategoryLabel(
                                effectiveInformationalSelection.primaryCategory,
                                lang
                              )}
                            </span>
                          </p>
                          <p className="text-gray-300">
                            {isId ? "Pendukung (maks 2):" : "Supporting (max 2):"}{" "}
                            {effectiveInformationalSelection.supportingCategories.length > 0
                              ? effectiveInformationalSelection.supportingCategories.join(", ")
                              : isId
                                ? "Tidak ada"
                                : "None"}
                          </p>
                        </div>
                        <div className="rounded-lg bg-[#090A0F] border border-white/8 p-2.5 space-y-1">
                          <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold block">
                            {isId ? "Gaya Penyajian Aktif (Struktur Narasi)" : "Active Presentation Style"}
                          </span>
                          <p className="text-white font-bold">
                            {isId ? "Utama:" : "Primary:"}{" "}
                            <span className="text-sky-300">
                              {getPresentationStyleLabel(
                                effectiveInformationalSelection.primaryPresentationStyle,
                                lang
                              )}
                            </span>
                          </p>
                          <p className="text-gray-300">
                            {isId ? "Pendukung (maks 1):" : "Supporting (max 1):"}{" "}
                            {effectiveInformationalSelection.supportingPresentationStyle
                              ? getPresentationStyleLabel(
                                  effectiveInformationalSelection.supportingPresentationStyle,
                                  lang
                                )
                              : isId
                                ? "Tidak ada"
                                : "None"}
                          </p>
                        </div>
                      </div>

                      <p className="text-[11px] text-gray-300 leading-relaxed">
                        <strong className="text-white">
                          {isId ? "Alasan AI:" : "AI Rationale:"}
                        </strong>{" "}
                        {liveAiInformationalRecommendation.rationale[lang]}
                      </p>
                    </div>
                  )}

                  {/* Manual & Auto-Override Controls */}
                  {(informationalSelectionMode === "manual" ||
                    showAutoOverrideEditor ||
                    informationalAutoOverridden) && (
                    <div className="space-y-3.5 pt-1">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="informational-category"
                            className="font-semibold text-gray-200 block"
                          >
                            {isId
                              ? "Kategori Utama (1 Wajib · Fokus Riset) *"
                              : "Primary Category (1 Required · Research Focus) *"}
                          </label>
                          <select
                            id="informational-category"
                            value={effectiveInformationalSelection.primaryCategory}
                            onChange={(e) =>
                              handleInformationalPrimaryCategoryChange(
                                e.target.value as InformationalCategory
                              )
                            }
                            className="w-full rounded-lg bg-[#14161D] border border-white/12 px-3 py-2 text-white"
                          >
                            {INFORMATIONAL_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                {getInformationalCategoryLabel(cat, lang)}
                              </option>
                            ))}
                          </select>
                          <p className="text-[10px] text-gray-400">
                            {
                              INFORMATIONAL_CATEGORY_METADATA[
                                effectiveInformationalSelection.primaryCategory
                              ].researchFocus[lang]
                            }
                          </p>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="presentation-style"
                            className="font-semibold text-gray-200 block"
                          >
                            {isId
                              ? "Gaya Penyajian Utama (1 Wajib · Struktur Narasi) *"
                              : "Primary Presentation Style (1 Required · Narrative) *"}
                          </label>
                          <select
                            id="presentation-style"
                            value={effectiveInformationalSelection.primaryPresentationStyle}
                            onChange={(e) =>
                              handleInformationalPrimaryStyleChange(
                                e.target.value as InformationalPresentationStyle
                              )
                            }
                            className="w-full rounded-lg bg-[#14161D] border border-white/12 px-3 py-2 text-white"
                          >
                            {INFORMATIONAL_PRESENTATION_STYLES.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.label[lang]}
                              </option>
                            ))}
                          </select>
                          <p className="text-[10px] text-gray-400">
                            {
                              PRESENTATION_STYLE_METADATA[
                                effectiveInformationalSelection.primaryPresentationStyle
                              ].narrativeStructure[lang]
                            }
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-gray-200">
                            {isId
                              ? "Kategori Pendukung (Opsional · Maksimal 2 · Memperkaya Konteks)"
                              : "Supporting Categories (Optional · Max 2 · Enriches Context)"}
                          </span>
                          <span className="font-mono text-[#FBBF24]">
                            {effectiveInformationalSelection.supportingCategories.length}/
                            {MAX_SUPPORTING_INFORMATIONAL_CATEGORIES}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {INFORMATIONAL_CATEGORIES.map((cat) => {
                            const isPrimary =
                              cat === effectiveInformationalSelection.primaryCategory;
                            const isSupporting =
                              effectiveInformationalSelection.supportingCategories.includes(cat);
                            const disabled =
                              isPrimary ||
                              (!isSupporting &&
                                effectiveInformationalSelection.supportingCategories.length >=
                                  MAX_SUPPORTING_INFORMATIONAL_CATEGORIES);
                            return (
                              <button
                                key={cat}
                                type="button"
                                disabled={disabled}
                                onClick={() => toggleInformationalSupportingCategory(cat)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                                  isPrimary
                                    ? "bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FBBF24] opacity-70 cursor-not-allowed"
                                    : isSupporting
                                      ? "bg-[#E11D48] border-[#E11D48] text-white cursor-pointer"
                                      : disabled
                                        ? "bg-[#14161D] border-white/5 text-gray-600 cursor-not-allowed"
                                        : "bg-[#14161D] border-white/12 text-gray-300 hover:border-white/30 hover:text-white cursor-pointer"
                                }`}
                              >
                                {cat}
                                {isPrimary ? (isId ? " (Utama)" : " (Primary)") : ""}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="supporting-presentation-style"
                          className="font-semibold text-gray-200 block"
                        >
                          {isId
                            ? "Gaya Penyajian Pendukung (Opsional · Maksimal 1 · Memperkaya Penyampaian)"
                            : "Supporting Presentation Style (Optional · Max 1 · Delivery Enrichment)"}
                        </label>
                        <select
                          id="supporting-presentation-style"
                          value={
                            effectiveInformationalSelection.supportingPresentationStyle ?? ""
                          }
                          onChange={(e) =>
                            handleInformationalSupportingStyleChange(
                              e.target.value
                                ? (e.target.value as InformationalPresentationStyle)
                                : null
                            )
                          }
                          className="w-full sm:max-w-md rounded-lg bg-[#14161D] border border-white/12 px-3 py-2 text-white"
                        >
                          <option value="">
                            {isId
                              ? "Tidak ada (Fokus 1 Gaya Utama)"
                              : "None (Pure Primary Style)"}
                          </option>
                          {INFORMATIONAL_PRESENTATION_STYLES.filter(
                            (st) =>
                              st.id !==
                              effectiveInformationalSelection.primaryPresentationStyle
                          ).map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label[lang]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="project-title"
                  className="text-xs font-semibold text-gray-200 block"
                >
                  {isId ? "Judul Proyek Anime *" : "Anime Project Title *"}
                </label>
                <input
                  id="project-title"
                  type="text"
                  required
                  minLength={3}
                  maxLength={140}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={
                    isId
                      ? "Contoh: Gerbang Cahaya Neo-Jakarta"
                      : "Example: Gates of Neo-Jakarta"
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 focus:border-[#E11D48] focus:outline-none px-4 py-2.5 text-sm text-white placeholder:text-gray-500"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="idea-prompt"
                  className="text-xs font-semibold text-gray-200 block"
                >
                  {isId ? "Ide Cerita / Premis Utama *" : "Core Story Idea / Premise *"}
                </label>
                <textarea
                  id="idea-prompt"
                  required
                  minLength={10}
                  maxLength={4000}
                  rows={4}
                  value={ideaPrompt}
                  onChange={(e) => setIdeaPrompt(e.target.value)}
                  placeholder={
                    isId
                      ? "Jelaskan premis cerita, konflik utama, nuansa visual, atau topik fakta yang ingin dibawakan Neoz, Vara, dan Yuji..."
                      : "Describe the story premise, main conflict, visual mood, or factual topic presented by Neoz, Vara, and Yuji..."
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 focus:border-[#E11D48] focus:outline-none px-4 py-3 text-xs sm:text-sm text-white placeholder:text-gray-500 leading-relaxed"
                />
                <p className="text-[11px] text-gray-500 flex justify-between">
                  <span>
                    {isId ? "Minimal 10 karakter." : "Minimum 10 characters."}
                  </span>
                  <span className="font-mono">{ideaPrompt.length} / 4000</span>
                </p>
              </div>

              {/* Genres (1..4) */}
              {contentType === "entertainment" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-gray-200">
                      {isId
                        ? "Genre Entertainment (Pilih 1–4) *"
                        : "Entertainment Genres (Select 1–4) *"}
                    </span>
                    <span className="font-mono text-[#FBBF24]">{genres.length}/4</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ENTERTAINMENT_GENRES.map((genre) => {
                      const selected = genres.includes(genre);
                      return (
                        <button
                          key={genre}
                          type="button"
                          onClick={() => toggleGenre(genre)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            selected
                              ? "bg-[#E11D48] border-[#E11D48] text-white"
                              : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25 hover:text-white"
                          }`}
                        >
                          {genre}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Informational Sources (shown when contentType === "informational") */}
            {contentType === "informational" && (
              <section className="studio-card rounded-2xl p-6 space-y-4 border border-[#F59E0B]/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[#F59E0B]" />
                    <h2 className="text-base font-bold text-white">
                      {isId
                        ? "Sumber Riset Terverifikasi (Terisolasi per Proyek)"
                        : "Verified Research Sources (Project-Isolated)"}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={addSourceRow}
                    disabled={sources.length >= 15}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{isId ? "Tambah Sumber" : "Add Source"}</span>
                  </button>
                </div>
                <p className="text-xs text-gray-400">
                  {isId
                    ? "Pisahkan fakta terverifikasi dari interpretasi & ketidakpastian. AI dilarang mengarang statistik, tanggal, kutipan, atau sumber palsu."
                    : "Separate verified facts from interpretation and uncertainty. AI is strictly forbidden from fabricating stats, dates, quotes, or citations."}
                </p>
                <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 px-3.5 py-2.5 text-[11px] text-sky-200 leading-relaxed">
                  <strong>
                    {isId
                      ? "Riset Internet Otonom DeepSeek Aktif (URL Tidak Wajib): "
                      : "Autonomous DeepSeek Internet Research Active (No URL Required): "}
                  </strong>
                  {isId
                    ? "Anda cukup menuliskan topik/ide cerita di atas. Saat generate dengan DeepSeek di Creative Review, AI akan menyusun kata kunci sendiri, mencari ke internet secara otomatis, membuka & membaca halaman sumber, membandingkan fakta, dan melampirkan sitasi nyata. Sumber manual di bawah bersifat opsional."
                    : "Just enter your topic/idea above. When generating with DeepSeek in Creative Review, the AI autonomously formulates search queries, searches the web, opens & reads pages, cross-checks facts, and attaches real citations. Manual sources below are completely optional."}
                </div>

                {/* Structured Research Record (Addendum #4) */}
                <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5 text-xs">
                  <p className="font-bold text-white">
                    {isId
                      ? "Catatan Riset Terstruktur (Research Record)"
                      : "Structured Research Record"}
                  </p>
                  <input
                    type="text"
                    maxLength={240}
                    value={researchTopic}
                    onChange={(e) => setResearchTopic(e.target.value)}
                    placeholder={
                      isId
                        ? "Ruang lingkup topik riset (opsional, mis. Sejarah jalur rempah Nusantara abad 16)"
                        : "Research scope/topic (optional)"
                    }
                    className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                  />
                  <textarea
                    rows={2}
                    value={mainFindingsText}
                    onChange={(e) => setMainFindingsText(e.target.value)}
                    placeholder={
                      isId
                        ? "Temuan utama terverifikasi (satu poin per baris)..."
                        : "Verified main findings (one point per line)..."
                    }
                    className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                  />
                  <textarea
                    rows={2}
                    value={uncertaintyNotes}
                    onChange={(e) => setUncertaintyNotes(e.target.value)}
                    placeholder={
                      isId
                        ? "Catatan ketidakpastian / perdebatan / batasan data (agar narasi tetap jujur)..."
                        : "Uncertainty, open debates, or data limitation notes..."
                    }
                    className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                  />
                  {/* Supported Claims (claim + sourceTitle + verificationStatus) */}
                  <div className="pt-2 border-t border-white/8 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-gray-200">
                        {isId
                          ? `Klaim Didukung Sumber (${importantClaims.length})`
                          : `Source-Backed Claims (${importantClaims.length})`}
                      </span>
                      <button
                        type="button"
                        onClick={addClaimRow}
                        disabled={importantClaims.length >= 20}
                        className="inline-flex items-center gap-1 rounded-md bg-white/[0.08] hover:bg-white/[0.14] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{isId ? "Tambah Klaim" : "Add Claim"}</span>
                      </button>
                    </div>
                    {importantClaims.map((cl) => (
                      <div
                        key={cl.id}
                        className="rounded-lg bg-[#14161D] border border-white/8 p-2.5 space-y-2"
                      >
                        <input
                          type="text"
                          maxLength={400}
                          value={cl.claim}
                          onChange={(e) => updateClaimRow(cl.id, "claim", e.target.value)}
                          placeholder={
                            isId
                              ? "Klaim penting yang didukung sumber..."
                              : "Important claim backed by a source..."
                          }
                          className="w-full rounded-md bg-[#090A0F] border border-white/10 px-2.5 py-1.5 text-white placeholder:text-gray-500"
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            type="text"
                            maxLength={200}
                            value={cl.sourceTitle}
                            onChange={(e) =>
                              updateClaimRow(cl.id, "sourceTitle", e.target.value)
                            }
                            placeholder={
                              isId ? "Judul sumber pendukung" : "Supporting source title"
                            }
                            className="sm:col-span-2 rounded-md bg-[#090A0F] border border-white/10 px-2.5 py-1.5 text-white placeholder:text-gray-500"
                          />
                          <div className="flex items-center gap-1.5">
                            <select
                              value={cl.verificationStatus}
                              onChange={(e) =>
                                updateClaimRow(
                                  cl.id,
                                  "verificationStatus",
                                  e.target.value as ClaimDraft["verificationStatus"]
                                )
                              }
                              className="flex-1 rounded-md bg-[#090A0F] border border-white/10 px-2 py-1.5 text-white text-[11px]"
                            >
                              <option value="verified">
                                {isId ? "Terverifikasi" : "Verified"}
                              </option>
                              <option value="interpretation">
                                {isId ? "Interpretasi" : "Interpretation"}
                              </option>
                              <option value="uncertain">
                                {isId ? "Belum Pasti" : "Uncertain"}
                              </option>
                            </select>
                            <button
                              type="button"
                              onClick={() => removeClaimRow(cl.id)}
                              className="p-1.5 rounded-md text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                              aria-label={isId ? "Hapus klaim" : "Remove claim"}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {sources.length === 0 ? (
                  <p className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs text-gray-500">
                    {isId
                      ? "Belum ada sumber ditambahkan. Klik \"Tambah Sumber\" untuk menyertakan referensi URL resmi."
                      : "No sources added yet. Click \"Add Source\" to include verified reference URLs."}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {sources.map((src, idx) => (
                      <div
                        key={src.id}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#FBBF24]">
                            {isId ? `Sumber #${idx + 1}` : `Source #${idx + 1}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSourceRow(src.id)}
                            className="inline-flex items-center gap-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{isId ? "Hapus" : "Remove"}</span>
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            required
                            value={src.title}
                            onChange={(e) =>
                              updateSourceRow(src.id, "title", e.target.value)
                            }
                            placeholder={isId ? "Judul artikel / jurnal *" : "Article / paper title *"}
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                          <input
                            type="url"
                            required
                            value={src.sourceUrl}
                            onChange={(e) =>
                              updateSourceRow(src.id, "sourceUrl", e.target.value)
                            }
                            placeholder="https://example.org/source *"
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <input
                            type="text"
                            value={src.publisher}
                            onChange={(e) =>
                              updateSourceRow(src.id, "publisher", e.target.value)
                            }
                            placeholder={isId ? "Penerbit / institusi" : "Publisher / institution"}
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                          <input
                            type="text"
                            value={src.publishedDate}
                            onChange={(e) =>
                              updateSourceRow(src.id, "publishedDate", e.target.value)
                            }
                            placeholder={isId ? "Tgl terbit (YYYY-MM-DD)" : "Published date"}
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                          <input
                            type="text"
                            value={src.accessedDate}
                            onChange={(e) =>
                              updateSourceRow(src.id, "accessedDate", e.target.value)
                            }
                            placeholder={isId ? "Tgl akses (YYYY-MM-DD)" : "Accessed date"}
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                        </div>
                        <input
                          type="text"
                          value={src.reliabilityNotes}
                          onChange={(e) =>
                            updateSourceRow(src.id, "reliabilityNotes", e.target.value)
                          }
                          placeholder={
                            isId
                              ? "Catatan kredibilitas sumber (jurnal peer-reviewed, arsip resmi, dll.)"
                              : "Reliability notes (peer-reviewed journal, official archive, etc.)"
                          }
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                        <textarea
                          rows={2}
                          value={src.summary}
                          onChange={(e) =>
                            updateSourceRow(src.id, "summary", e.target.value)
                          }
                          placeholder={isId ? "Ringkasan singkat sumber..." : "Brief source summary..."}
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                        <textarea
                          rows={2}
                          value={src.keyFactsText}
                          onChange={(e) =>
                            updateSourceRow(src.id, "keyFactsText", e.target.value)
                          }
                          placeholder={
                            isId
                              ? "Fakta kunci (satu fakta per baris)..."
                              : "Key facts (one fact per line)..."
                          }
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Platform, Workflow Mode, Series & Episode */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <h2 className="text-base font-bold text-white">
                {isId
                  ? "2. Mode Produksi (Post YouTube / Post Short), Serial & Episode"
                  : "2. Production Mode (Post YouTube / Post Short), Series & Episode"}
              </h2>

              {/* Two Primary Owner Workflow Modes (Addendum #2) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => handleWorkflowModeChange("post_youtube")}
                  className={`rounded-xl p-4 border text-left transition-colors cursor-pointer ${
                    workflowMode === "post_youtube"
                      ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                      : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-sm">Option A · Post YouTube</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      16:9 + Teaser 30s
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-400 mt-1.5 leading-relaxed">
                    {isId
                      ? `Video penuh YouTube 16:9 (rekomendasi ${
                          contentType === "informational"
                            ? `${RECOMMENDED_DEFAULT_DURATIONS.informationalYoutubeSeconds / 60} menit`
                            : `${RECOMMENDED_DEFAULT_DURATIONS.entertainmentYoutubeSeconds / 60} menit`
                        }) + rencana otomatis teaser promosi TikTok 9:16 ~30 detik terpisah.`
                      : `Full-length 16:9 YouTube episode + automatic separate ~30s 9:16 TikTok promotional teaser.`}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => handleWorkflowModeChange("post_short")}
                  className={`rounded-xl p-4 border text-left transition-colors cursor-pointer ${
                    workflowMode === "post_short"
                      ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                      : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-sm">Option B · Post Short</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/30">
                      9:16 · TikTok &amp; Shorts
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-400 mt-1.5 leading-relaxed">
                    {isId
                      ? "Format vertikal 9:16 untuk TikTok &/atau YouTube Shorts (cerita lepas atau serial maks 5 episode TikTok)."
                      : "Vertical 9:16 format for TikTok and/or YouTube Shorts (standalone or up to 5-episode TikTok series)."}
                  </p>
                </button>
              </div>

              {workflowMode === "post_short" && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[#090A0F] border border-white/10 p-3 text-xs">
                  <span className="font-semibold text-gray-300">
                    {isId ? "Target Platform Short:" : "Short Target Platforms:"}
                  </span>
                  {(
                    [
                      { id: "tiktok", label: "TikTok (9:16 · max 5 ep)" },
                      { id: "youtube_shorts", label: "YouTube Shorts (9:16)" },
                    ] as const
                  ).map((sp) => {
                    const checked = shortFormPlatforms.includes(sp.id);
                    return (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => toggleShortPlatform(sp.id)}
                        className={`px-3 py-1 rounded-lg border font-semibold cursor-pointer ${
                          checked
                            ? "bg-[#E11D48]/20 border-[#E11D48] text-white"
                            : "bg-[#14161D] border-white/10 text-gray-400"
                        }`}
                      >
                        {checked ? "✓ " : ""}
                        {sp.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                {(
                  [
                    { id: "youtube", label: "YouTube", hint: "16:9 · 1–100 eps" },
                    { id: "tiktok", label: "TikTok Series", hint: "9:16 · max 5 eps" },
                    { id: "short", label: "YouTube Shorts", hint: "9:16 · <= 60s" },
                    { id: "youtube_teaser", label: "Teaser 30s", hint: "9:16 · promo" },
                  ] as const
                ).map((p) => {
                  const active = platform === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handlePlatformChange(p.id)}
                      className={`rounded-xl p-3 border text-left transition-colors cursor-pointer ${
                        active
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      <span className="font-bold block">{p.label}</span>
                      <span className="text-[10px] text-gray-400 font-mono">{p.hint}</span>
                    </button>
                  );
                })}
              </div>

              {initialSeries.length > 0 && (
                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSeriesMode("new")}
                    className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                      seriesMode === "new"
                        ? "bg-white/[0.12] border-white/30 text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-400"
                    }`}
                  >
                    {isId ? "Buat Serial Baru" : "Create New Series"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSeriesMode("existing")}
                    className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                      seriesMode === "existing"
                        ? "bg-white/[0.12] border-white/30 text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-400"
                    }`}
                  >
                    {isId
                      ? `Lanjutkan Serial (${initialSeries.length})`
                      : `Attach to Existing Series (${initialSeries.length})`}
                  </button>
                </div>
              )}

              {seriesMode === "existing" && initialSeries.length > 0 ? (
                <div className="space-y-1.5 text-xs">
                  <label
                    htmlFor="existing-series"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Pilih Serial" : "Select Series"}
                  </label>
                  <select
                    id="existing-series"
                    value={existingSeriesId}
                    onChange={(e) => setExistingSeriesId(e.target.value)}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white"
                  >
                    {initialSeries.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({s.platform} · {s.status} · target {s.targetEpisodes} ep)
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="sm:col-span-2 space-y-1.5">
                    <label
                      htmlFor="series-title"
                      className="font-semibold text-gray-200 block"
                    >
                      {isId ? "Nama Serial (opsional)" : "Series Title (optional)"}
                    </label>
                    <input
                      id="series-title"
                      type="text"
                      maxLength={140}
                      value={seriesTitle}
                      onChange={(e) => setSeriesTitle(e.target.value)}
                      placeholder={
                        isId
                          ? "Kosongkan untuk samakan dengan judul proyek"
                          : "Leave blank to match project title"
                      }
                      className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white placeholder:text-gray-500"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="target-episodes"
                      className="font-semibold text-gray-200 block"
                    >
                      {isId
                        ? `Target Episode${platform === "tiktok" ? " (Max 5)" : ""}`
                        : `Target Episodes${platform === "tiktok" ? " (Max 5)" : ""}`}
                    </label>
                    <input
                      id="target-episodes"
                      type="number"
                      min={1}
                      max={platform === "tiktok" ? 5 : 100}
                      value={targetEpisodes}
                      onChange={(e) => {
                        const raw = Number(e.target.value) || 1;
                        const capped =
                          platform === "tiktok"
                            ? Math.min(5, Math.max(1, raw))
                            : Math.min(100, Math.max(1, raw));
                        setTargetEpisodes(capped);
                        if (episodeNumber > capped) setEpisodeNumber(capped);
                      }}
                      className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1.5">
                  <label
                    htmlFor="episode-number"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Nomor Episode" : "Episode Number"}
                  </label>
                  <input
                    id="episode-number"
                    type="number"
                    min={1}
                    max={seriesMode === "new" ? targetEpisodes : 100}
                    value={episodeNumber}
                    onChange={(e) =>
                      setEpisodeNumber(Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white font-mono"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="episode-title"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Judul Episode (opsional)" : "Episode Title (optional)"}
                  </label>
                  <input
                    id="episode-title"
                    type="text"
                    maxLength={140}
                    value={episodeTitle}
                    onChange={(e) => setEpisodeTitle(e.target.value)}
                    placeholder={
                      isId
                        ? `Default: Episode ${episodeNumber}: ${title || "Judul Proyek"}`
                        : `Default: Episode ${episodeNumber}: ${title || "Project Title"}`
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white placeholder:text-gray-500"
                  />
                </div>
              </div>
            </section>

            {/* 3. Multi-Character Main Cast + Optional Presenter + Independent Identity Lock */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#F59E0B]" />
                  <div>
                    <h2 className="text-base font-bold text-white">
                      {isId
                        ? "3. Main Cast (Multi-Karakter) & Presenter Opsional"
                        : "3. Main Cast (Multi-Character) & Optional Presenter"}
                    </h2>
                    <p className="text-[11px] text-gray-400">
                      {isId
                        ? "Pilih 1 atau lebih karakter utama. Identitas Neoz, Vara, dan Yuji dilindungi; kunci identitas dapat diaktifkan terpisah per karakter terpilih."
                        : "Select 1 or more main cast characters. Neoz, Vara, and Yuji canonical identities stay protected; identity lock is independent per selected character."}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-[#E11D48]/15 text-white border border-[#E11D48]/40">
                  {isId ? `Dipilih: ${mainCastSlugs.length}` : `Selected: ${mainCastSlugs.length}`}
                </span>
              </div>

              {/* Selectable Official Mascot Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
                {mascotCards.map((card) => {
                  const selected = mainCastSlugs.includes(card.slug);
                  const projectLocked = lockedCharacterSlugs.includes(card.slug);
                  const isPres = presenterSlugs.includes(card.slug as MascotSlug);
                  return (
                    <div
                      key={card.slug}
                      className={`rounded-xl p-3.5 border flex flex-col justify-between gap-3 transition-colors ${
                        selected
                          ? "bg-white/[0.07] border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleMainCast(card.slug)}
                        className="text-left space-y-2.5 cursor-pointer"
                      >
                        {/* Reference Image Thumbnail */}
                        <div className="aspect-[16/10] w-full rounded-lg bg-[#14161D] border border-white/8 overflow-hidden flex items-center justify-center relative">
                          {card.referenceSignedUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={card.referenceSignedUrl}
                              alt={`${card.name} reference`}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div
                              className="h-10 w-10 rounded-lg flex items-center justify-center font-black text-xs text-white border border-white/15"
                              style={{ backgroundColor: `${card.accentColor}33` }}
                            >
                              {card.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <span
                            className={`absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
                              selected
                                ? "bg-[#E11D48] border-[#E11D48] text-white"
                                : "bg-[#090A0F]/90 border-white/15 text-gray-400"
                            }`}
                          >
                            {selected ? (isId ? "DIPILIH" : "SELECTED") : isId ? "TIDAK DIPILIH" : "UNSELECTED"}
                          </span>
                          {isPres && (
                            <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#F59E0B] text-[#090A0F]">
                              PRESENTER
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1">
                          <span className="font-extrabold text-sm flex items-center gap-1.5 text-white">
                            <span
                              className="h-2.5 w-2.5 rounded-full inline-block shrink-0"
                              style={{ backgroundColor: card.accentColor }}
                            />
                            {card.name}
                          </span>
                          <span
                            className={`text-[10px] font-mono ${
                              card.voiceApproved ? "text-emerald-300" : "text-[#FBBF24]"
                            }`}
                          >
                            {card.voiceApproved ? "Voice OK" : "Voice Pending"}
                          </span>
                        </div>

                        <p className="text-[11px] text-gray-300 line-clamp-2 leading-snug">
                          {card.personalitySummary}
                        </p>
                        <p className="text-[10px] text-gray-500 line-clamp-2">
                          {card.visualSummary}
                        </p>
                      </button>

                      {/* Independent Per-Character Identity Lock (never auto-locks unselected!) */}
                      <div className="pt-2 border-t border-white/8 flex items-center justify-between gap-2 text-[10px]">
                        <span
                          className={`font-mono ${
                            projectLocked
                              ? "text-emerald-300"
                              : card.identityLocked
                                ? "text-sky-300"
                                : "text-gray-500"
                          }`}
                        >
                          {projectLocked
                            ? "Project Lock: ON"
                            : card.identityLocked
                              ? "Ref Lock: Ready"
                              : "Unlocked"}
                        </span>
                        <button
                          type="button"
                          disabled={!selected}
                          onClick={() => toggleCharacterLock(card.slug)}
                          className={`px-2 py-1 rounded-md font-semibold border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                            projectLocked
                              ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-200"
                              : "bg-white/[0.05] border-white/12 text-gray-200 hover:border-white/30"
                          }`}
                        >
                          {projectLocked
                            ? isId
                              ? "Terkunci"
                              : "Locked"
                            : isId
                              ? "Kunci Cast"
                              : "Lock Cast"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Optional Custom Original / NPC Cast Member */}
              <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 space-y-2.5 text-xs">
                <p className="font-semibold text-gray-200">
                  {isId
                    ? "Tambah Karakter Original / NPC ke Main Cast (opsional)"
                    : "Add Original / NPC Character to Main Cast (optional)"}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    maxLength={50}
                    value={customCastInput}
                    onChange={(e) => setCustomCastInput(e.target.value)}
                    placeholder={
                      isId
                        ? "Contoh: kairo_detektif atau sora_mentor"
                        : "Example: kairo_detective or sora_mentor"
                    }
                    className="flex-1 min-w-[180px] rounded-lg bg-[#14161D] border border-white/12 px-3 py-1.5 text-white placeholder:text-gray-500 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={addCustomCastMember}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{isId ? "Tambah" : "Add"}</span>
                  </button>
                </div>
                {mainCastSlugs.some((s) => !["neoz", "vara", "yuji"].includes(s)) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {mainCastSlugs
                      .filter((s) => !["neoz", "vara", "yuji"].includes(s))
                      .map((slug) => (
                        <span
                          key={slug}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-200 font-mono text-[11px]"
                        >
                          {slug}
                          <button
                            type="button"
                            onClick={() => toggleMainCast(slug)}
                            className="text-rose-300 hover:text-white cursor-pointer"
                            aria-label={`Remove ${slug}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {/* Separate Optional Multi-Presenter Selector (0, 1, 2, or all 3 mascots) */}
              <div className="space-y-2 text-xs pt-2 border-t border-white/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-gray-200">
                    {isId
                      ? "Visual Presenter di Layar (Multi-Select: 0, 1, 2, atau 3 Maskot sekaligus)"
                      : "On-Screen Visual Presenters (Multi-Select: 0, 1, 2, or all 3 Mascots)"}
                  </span>
                  <span className="text-[10px] font-mono text-[#FBBF24]">
                    {presenterSlugs.length === 0
                      ? isId
                        ? "Aktif: Tanpa Presenter"
                        : "Active: No Presenter"
                      : `Aktif (${presenterSlugs.length}): ${presenterSlugs.join(" + ")}`}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <button
                    type="button"
                    onClick={() => setPresenterSlugs([])}
                    className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                      presenterSlugs.length === 0
                        ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                        : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                    }`}
                  >
                    {isId ? "Tanpa Presenter" : "No Presenter"}
                  </button>
                  {OFFICIAL_MASCOTS.map((m) => {
                    const active = presenterSlugs.includes(m.slug);
                    return (
                      <button
                        key={m.slug}
                        type="button"
                        onClick={() => togglePresenter(m.slug)}
                        className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                          active
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                        }`}
                      >
                        {active ? "✓ " : ""}
                        {m.name}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setPresenterSlugs(["neoz", "vara", "yuji"])}
                    className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                      presenterSlugs.length === 3
                        ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                        : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                    }`}
                  >
                    {isId ? "Trio (Semua 3)" : "All 3 (Trio)"}
                  </button>
                </div>
              </div>

              {/* Separate Owner-Controlled Narrator Voice Selector (Addendum #3) */}
              <div className="space-y-2 text-xs pt-2 border-t border-white/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-gray-200">
                    {isId
                      ? "Suara Narator (Kendali Penuh Owner — Terpisah dari Presenter Visual)"
                      : "Narrator Voice (Owner-Controlled — Separate from Visual Presenter)"}
                  </span>
                  <span className="text-[10px] font-mono text-emerald-300">
                    {isId
                      ? "AI tidak akan mengganti pilihan owner secara diam-diam"
                      : "AI never silently overrides owner choice"}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => setNarratorSlug(null)}
                    className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                      narratorSlug === null
                        ? "bg-white/[0.12] border-white/30 text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                    }`}
                  >
                    {isId ? "Ikuti Cast" : "Follow Cast"}
                  </button>
                  {OFFICIAL_MASCOTS.map((m) => (
                    <button
                      key={`narrator-${m.slug}`}
                      type="button"
                      onClick={() => setNarratorSlug(m.slug)}
                      className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                        narratorSlug === m.slug
                          ? "bg-[#F59E0B] border-[#F59E0B] text-[#090A0F]"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      {isId ? `Narator: ${m.name}` : `Narrator: ${m.name}`}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* 3B. Category-Aware Anime Visual Profile, Compositing & Motion Engine (Phase 1–3) */}
            <section className="studio-card rounded-2xl p-6 space-y-4 text-xs border border-sky-500/25">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    {isId
                      ? "3B. Profil Visual Anime, Compositing FFmpeg & Motion Engine"
                      : "3B. Anime Visual Profile, FFmpeg Compositing & Motion Engine"}
                  </h2>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    {resolvedVisual.recommendationReason}
                  </p>
                </div>
                {resolvedVisual.ownerOverridden && (
                  <button
                    type="button"
                    onClick={() => {
                      setOverrideIntensity(null);
                      setOverridePalette(null);
                      setOverrideFlags({});
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[11px] font-semibold text-[#FBBF24] cursor-pointer"
                  >
                    {isId ? "Reset ke Rekomendasi" : "Reset to Recommended"}
                  </button>
                )}
              </div>

              {/* Intensity Levels (Profile A or Profile B, manual override allowed) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(resolvedVisual.profile === "informational_anime"
                  ? INFORMATIONAL_INTENSITY_IDS
                  : ENTERTAINMENT_INTENSITY_IDS
                ).map((id) => {
                  const spec = VISUAL_PROFILE_PRESETS[id];
                  const active = resolvedVisual.intensity === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setOverrideIntensity(id);
                        setOverrideFlags({});
                      }}
                      className={`rounded-xl p-3 border text-left transition-colors cursor-pointer ${
                        active
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      <span className="font-bold block text-[11px]">{spec.label[lang]}</span>
                      <span className="text-[10px] text-gray-400 block mt-1 leading-snug">
                        {spec.summary[lang]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Profile B Refined Cinematic Painterly Palette selector (8 options) */}
              {resolvedVisual.profile === "entertainment_anime" && (
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">
                    {isId
                      ? "Palet Warna Painterly Sinematik (Profile B — 8 Opsi Pencahayaan)"
                      : "Cinematic Painterly Palette (Profile B — 8 Lighting Options)"}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {(Object.keys(ENTERTAINMENT_PALETTES) as EntertainmentPaletteId[]).map(
                      (palId) => {
                        const pal = ENTERTAINMENT_PALETTES[palId];
                        const active = resolvedVisual.entertainmentPalette === palId;
                        return (
                          <button
                            key={palId}
                            type="button"
                            onClick={() => setOverridePalette(palId)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                              active
                                ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                                : "bg-[#090A0F] border-white/10 text-gray-300 hover:text-white"
                            }`}
                          >
                            {pal.label[lang]}
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>
              )}

              {/* Independent Compositing Effect Flags */}
              <div className="space-y-1.5">
                <span className="font-semibold text-gray-200 block">
                  {isId
                    ? "Kontrol Efek Compositing Independen (FFmpeg Lokal $0.00)"
                    : "Independent Compositing Controls (Local FFmpeg $0.00)"}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: "enabled", label: "Compositing Master" },
                      { key: "colorGrading", label: "Color Grading" },
                      ...(resolvedVisual.profile === "informational_anime"
                        ? ([
                            { key: "edgeEnhancement", label: "Sobel Lineart" },
                            { key: "bloomRimLight", label: "Bloom Rim-Light" },
                            { key: "vignette", label: "Vignette" },
                            { key: "filmGrain", label: "Fine Grain" },
                          ] as const)
                        : ([
                            { key: "bloomRimLight", label: "Bloom Highlights" },
                            { key: "softDiffusion", label: "Orton Diffusion" },
                            { key: "vignette", label: "Vignette" },
                            { key: "filmGrain", label: "Fine Grain" },
                            { key: "paperTexture", label: "Paper Texture (Opt)" },
                            { key: "liftedBlacks", label: "Lifted Blacks (Opt)" },
                            { key: "coloredLineart", label: "Warm Lineart (Opt)" },
                          ] as const)),
                    ] as Array<{ key: keyof CompositingEffectFlags; label: string }>
                  ).map((item) => {
                    const isOn = resolvedVisual.flags[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => toggleVisualFlag(item.key)}
                        className={`px-2.5 py-1 rounded-lg border font-mono text-[10px] font-semibold cursor-pointer ${
                          isOn
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-200"
                            : "bg-[#090A0F] border-white/10 text-gray-500"
                        }`}
                      >
                        {isOn ? "ON · " : "OFF · "}
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Anime Motion Engine Selector (Phase 3) */}
              <div className="space-y-1.5 pt-2 border-t border-white/8">
                <span className="font-semibold text-gray-200 block">
                  {isId
                    ? "Anime Motion Engine (Output Tetap 24 FPS)"
                    : "Anime Motion Engine (24 FPS Container)"}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: "smooth_24fps",
                        label: isId
                          ? "Smooth 24 FPS (Direkomendasikan)"
                          : "Smooth 24 FPS (Recommended)",
                        hint: isId
                          ? "24 FPS penuh tanpa frame-hold — mencegah gerakan patah/slideshow"
                          : "Continuous 24 FPS across all clips — prevents frame-hold stutter",
                      },
                      {
                        id: "auto_smart",
                        label: "Auto Smart 12-in-24 (Opsional)",
                        hint: isId
                          ? "Akting karakter 12 FPS, pan kamera & lip-sync tetap 24 FPS"
                          : "12 FPS character acting, 24 FPS pans & lip-sync",
                      },
                      {
                        id: "animate_on_twos_12_in_24",
                        label: "Animate on Twos (Opsional)",
                        hint: isId
                          ? "Gaya pose-to-pose anime klasik 12-in-24"
                          : "Classic 12-in-24 anime pose-to-pose timing",
                      },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setMotionMode(m.id)}
                      className={`rounded-lg p-2.5 border text-left cursor-pointer ${
                        motionMode === m.id
                          ? "bg-sky-500/15 border-sky-400 text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300"
                      }`}
                    >
                      <span className="font-bold block text-[11px]">{m.label}</span>
                      <span className="text-[10px] text-gray-400 block mt-0.5">{m.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Right Column — Technical Specs, Live USD/IDR Estimate & Submit */}
          <div className="space-y-6">
            <section className="studio-card rounded-2xl p-6 space-y-4 text-xs">
              <h2 className="text-base font-bold text-white">
                {isId ? "4. Spesifikasi Teknis" : "4. Technical Specifications"}
              </h2>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="dialogue-lang" className="font-semibold text-gray-200 block">
                    {isId ? "Bahasa Dialog *" : "Dialogue Lang *"}
                  </label>
                  <select
                    id="dialogue-lang"
                    value={dialogueLanguage}
                    onChange={(e) =>
                      setDialogueLanguage(e.target.value === "en" ? "en" : "id")
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white"
                  >
                    <option value="id">Indonesia (ID)</option>
                    <option value="en">English (EN)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="ending-type" className="font-semibold text-gray-200 block">
                    {isId ? "Tipe Ending" : "Ending Type"}
                  </label>
                  <select
                    id="ending-type"
                    value={endingType}
                    onChange={(e) =>
                      setEndingType(e.target.value === "open" ? "open" : "complete")
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white"
                  >
                    <option value="complete">
                      {isId ? "Tuntas (Complete)" : "Complete"}
                    </option>
                    <option value="open">
                      {isId ? "Terbuka (Cliffhanger)" : "Open / Cliffhanger"}
                    </option>
                  </select>
                </div>
              </div>
              <p className="text-[11px] text-gray-500">
                {isId
                  ? "Bahasa dialog & subtitle terpisah dari bahasa antarmuka dashboard."
                  : "Dialogue & subtitle language is decoupled from dashboard UI language."}
              </p>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">Aspect Ratio</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["16:9", "9:16"] as const).map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => setAspectRatio(ratio)}
                        className={`rounded-lg py-2 font-mono font-bold border cursor-pointer ${
                          aspectRatio === ratio
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Decoupled Generation Resolution (determines billing rate!) */}
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">
                    {isId
                      ? "Generation Resolution (Tarif AI)"
                      : "Generation Resolution (AI Rate)"}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "768P", sub: "$0.096/s · Rp2.500/s" },
                        { id: "2K", sub: "$0.156/s · Rp4.000/s" },
                      ] as const
                    ).map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGenerationResolution(g.id)}
                        className={`rounded-lg py-2 px-2 font-mono border cursor-pointer text-center ${
                          generationResolution === g.id
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        <span className="font-bold block">{g.id}</span>
                        <span className="text-[9px] opacity-85 block">{g.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Independent Final Export Resolution (NEVER alters AI rate!) */}
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">
                    {isId
                      ? "Final Export Resolution (FFmpeg — tidak ubah tarif)"
                      : "Final Export Resolution (FFmpeg — never alters rate)"}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "720p", label: "720P" },
                        { id: "1080p", label: "1080P" },
                      ] as const
                    ).map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => setTargetResolution(res.id)}
                        className={`rounded-lg py-2 font-mono font-bold border cursor-pointer ${
                          targetResolution === res.id
                            ? "bg-white/[0.15] border-[#F59E0B] text-[#FBBF24]"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        {res.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div
                className={`rounded-lg px-3 py-2 text-[11px] border ${
                  resPlan.isUpscaled
                    ? "bg-[#F59E0B]/12 border-[#F59E0B]/40 text-[#FBBF24]"
                    : "bg-[#090A0F] border-white/8 text-gray-300"
                }`}
              >
                <p className="font-bold">{resPlan.conversionLabel}</p>
                <p className="text-[10px] opacity-85 font-mono mt-0.5">
                  {generationResolution} → {resPlan.exportResolutionLabel} ({resPlan.conversionType} · Lanczos @ 24 FPS)
                </p>
              </div>

              {/* Duration */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="target-duration"
                    className="font-semibold text-gray-200"
                  >
                    {isId ? "Target Durasi (detik)" : "Target Duration (seconds)"}
                  </label>
                  <span className="font-mono text-[#FBBF24]">
                    ~{estClips} {isId ? "klip (4–12s)" : "clips (4–12s)"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {DURATION_PRESETS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setTargetDurationSeconds(sec)}
                      className={`px-2.5 py-1 rounded-md font-mono text-[11px] border cursor-pointer ${
                        safeDuration === sec
                          ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                          : "bg-[#090A0F] border-white/10 text-gray-400 hover:text-white"
                      }`}
                    >
                      {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                    </button>
                  ))}
                </div>
                <input
                  id="target-duration"
                  type="number"
                  min={12}
                  max={900}
                  value={targetDurationSeconds}
                  onChange={(e) =>
                    setTargetDurationSeconds(
                      Math.max(12, Math.min(900, Number(e.target.value) || 12))
                    )
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2 text-white font-mono"
                />
              </div>
            </section>

            {/* Manual AI Video Provider & Model Selection + Dynamic Cost Estimate */}
            <ManualVideoProviderSelector
              lang={lang}
              providers={videoProviders}
              selectedProvider={selectedVideoProvider}
              selectedModelId={selectedVideoModel}
              onChange={(prov, modelId) => {
                setSelectedVideoProvider(prov);
                setSelectedVideoModel(modelId);
              }}
              durationSeconds={safeDuration}
              clipCount={estClips}
              generationResolution={generationResolution}
              exportResolution={targetResolution}
              aspectRatio={aspectRatio}
              audioMode="voice_bible_tts_mix"
              onVerifyConnections={handleVerifyVideoProviders}
              verifyingConnections={verifyingVideoProviders}
              compact
            />

            {/* Independent Manual AI Voice Provider & Model Selection (TTS) */}
            <ManualVoiceProviderSelector
              lang={lang}
              providers={voiceProviders}
              selectedProvider={selectedVoiceProvider}
              selectedModelId={selectedVoiceModel}
              onChange={(prov, modelId) => {
                setSelectedVoiceProvider(prov);
                setSelectedVoiceModel(modelId);
              }}
              language={dialogueLanguage}
              totalChars={Math.max(120, Math.round(safeDuration * 12))}
              personas={mascotCards.map((m) => ({
                slug: m.slug,
                name: m.name,
                approvedStatus: m.voiceApproved ? "approved" : "draft",
                isLocked: m.voiceApproved,
                lockedVoiceId: m.providerVoiceId,
                lockedProvider: "kiosapi_id",
              }))}
              onVerifyConnections={handleVerifyVoiceProviders}
              verifyingConnections={verifyingVoiceProviders}
              compact
            />

            <section className="studio-card rounded-2xl p-5 space-y-3 text-xs border border-[#E11D48]/30">
              <div className="flex items-center gap-2 font-bold text-white text-sm">
                <Coins className="h-4 w-4 text-[#F59E0B]" />
                <span>
                  {isId ? "Simpan Proyek & Pengaturan Provider" : "Save Project & Provider Choice"}
                </span>
              </div>
              <p className="text-[11px] text-gray-400 leading-relaxed">
                {isId
                  ? `Pilihan provider video (${selectedVideoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} · ${selectedVideoModel}) disimpan ke proyek ini dan dapat diperiksa kembali sebelum generate di Stage 5. Pembuatan proyek bersifat gratis ($0.00).`
                  : `Selected video provider (${selectedVideoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} · ${selectedVideoModel}) is saved on this project and can be reviewed before paid generation at Stage 5. Saving a project costs $0.00.`}
              </p>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-3 text-xs font-extrabold text-white transition-colors cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {submitting
                    ? isId
                      ? "Menyimpan Proyek..."
                      : "Saving Project..."
                    : isId
                      ? "Simpan Proyek & Lanjut ke Stage 2 ($0.00)"
                      : "Save Project & Go to Stage 2 ($0.00)"}
                </span>
              </button>
            </section>
          </div>
        </div>
      </form>

      {/* Owner's Saved Projects List (memoized so typing in Stage 1 inputs skips list re-renders) */}
      <SavedProjectsSection
        isId={isId}
        projects={initialProjects}
        seriesCount={initialSeries.length}
      />
    </div>
  );
}

const SavedProjectsSection = memo(function SavedProjectsSection({
  isId,
  projects,
  seriesCount,
}: {
  isId: boolean;
  projects: ProjectSummaryRecord[];
  seriesCount: number;
}) {
  return (
    <section className="studio-card rounded-2xl p-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-[#E11D48]" />
          <h2 className="text-base font-bold text-white">
            {isId
              ? `Proyek Anime Tersimpan (${projects.length})`
              : `Saved Anime Projects (${projects.length})`}
          </h2>
        </div>
        <span className="text-[11px] font-mono text-gray-400">
          {seriesCount} {isId ? "serial" : "series"}
        </span>
      </div>

      {projects.length === 0 ? (
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-5 text-xs text-gray-400">
          {isId
            ? "Belum ada proyek anime tersimpan di Supabase. Isi form Stage 1 di atas untuk memulai episode pertama Anda."
            : "No anime projects stored in Supabase yet. Complete the Stage 1 form above to start your first episode."}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
          {projects.map((proj) => (
            <div
              key={proj.id}
              className="studio-list-item rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-bold text-sm text-white leading-snug">
                    {proj.title}
                    {proj.episodeNumber
                      ? ` · EP ${String(proj.episodeNumber).padStart(2, "0")}`
                      : ""}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase bg-white/[0.06] border border-white/12 text-[#FBBF24] shrink-0">
                    {proj.stage}
                  </span>
                </div>
                <p className="text-[11px] text-gray-400 line-clamp-2">
                  {proj.ideaPrompt}
                </p>
                <p className="text-[10px] font-mono text-gray-500">
                  {proj.contentType} · {proj.platform} · {proj.aspectRatio} · Gen{" "}
                  {proj.generationResolution ?? (proj.targetResolution === "720p" ? "768P" : "2K")}{" "}
                  → {proj.targetResolution.toUpperCase()} · {proj.targetDurationSeconds}s ·{" "}
                  {proj.dialogueLanguage.toUpperCase()} · cast:{" "}
                  {(proj.mainCastSlugs ?? [proj.presenterSlug ?? "neoz"]).join(", ")} ·
                  presenter: {proj.presenterSlug ?? "none"}
                  {proj.videoProvider
                    ? ` · video: ${proj.videoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"}${proj.videoModel ? ` (${proj.videoModel})` : ""}`
                    : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 pt-2 border-t border-white/8">
                <Link
                  href={`/review?project=${encodeURIComponent(proj.id)}`}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48]/18 hover:bg-[#E11D48]/30 border border-[#E11D48]/40 px-3 py-1.5 text-[11px] font-bold text-white transition-colors"
                >
                  <span>{isId ? "Buka Creative Review" : "Open Review"}</span>
                  <ArrowRight className="h-3 w-3" />
                </Link>
                <Link
                  href={`/production?project=${encodeURIComponent(proj.id)}`}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3 py-1.5 text-[11px] font-semibold text-gray-200 transition-colors"
                >
                  <span>{isId ? "Production Room" : "Production"}</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
