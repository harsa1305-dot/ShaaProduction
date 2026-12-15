import { getKiosApiIdConfig, getMiniMaxConfig } from "@/lib/env";
import {
  CENTRALIZED_VIDEO_PRICING,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  KIOSAPI_ID_VIDEO_IDR_PER_SECOND,
} from "./cost-calculator";
import { ProviderError } from "./errors";

export type UnifiedProviderId = "kiosapi" | "kiosapi_id" | "sumopod";
export type MediaProviderId = "kiosapi" | "kiosapi_id";

export type CapabilitySlot =
  | "video"
  | "tts"
  | "voice_cloning"
  | "image"
  | "llm";

/**
 * Explicit model capability verification states (Master Prompt 3.2 & Consolidated Section 4).
 * Unverified models MUST NEVER be treated as executable for paid production.
 */
export type ModelVerificationStatus =
  | "verified"
  | "partially_verified"
  | "documentation_pending"
  | "credentials_required"
  | "temporarily_unavailable"
  | "unsupported";

/**
 * Explicit data freshness classification (Master Prompt Section 3).
 * Cached or unverified data MUST NEVER be displayed as live data.
 */
export type DataFreshnessKind =
  | "live"
  | "synced"
  | "cached"
  | "unavailable"
  | "not_verified";

export interface ProviderModelIdentity {
  provider: UnifiedProviderId;
  modelId: string;
}

export interface RegisteredModelCapability {
  compositeId: string;
  provider: UnifiedProviderId;
  providerDisplayName: string;
  modelId: string;
  capability: CapabilitySlot;
  currency: "USD" | "IDR";
  verificationStatus: ModelVerificationStatus;
  executableForPaidProduction: boolean;
  legacy: boolean;
  requiredTokenGroup: string | null;
  endpoint: string | null;
  inputFormats: readonly string[];
  outputFormats: readonly string[];
  supportedParameters: readonly string[];
  pricingSummary: string;
  pricingVerified: boolean;
  verificationNotes: string;
}

export function formatCompositeModelId(
  provider: UnifiedProviderId,
  modelId: string
): string {
  return `${provider}:${modelId.trim()}`;
}

export function hasKiosApiComAudioCredentials(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.KIOSAPI_AUDIO_API_KEY?.trim());
}

/**
 * Checks whether a model ID syntactically belongs to the specified provider's namespace.
 * - Kiosapi.id models ALWAYS use `vendor/model` namespace (e.g. `xai/grok-tts`, `minimax/h3`, `minimax/speech-2.8-hd`).
 * - KiosAPI.com models use flat IDs without `/` (e.g. `MiniMax-H3`, `grok-tts`, `minimax-speech-2.8-hd-tts`, `voice-clone-tts`).
 * This guarantees similarly named models across providers are NEVER conflated.
 */
export function isModelNamespaceValidForProvider(
  provider: UnifiedProviderId,
  modelId: string
): boolean {
  if (typeof modelId !== "string" || modelId.length === 0) return false;
  if (modelId !== modelId.trim()) return false;
  if (provider === "kiosapi") {
    return !modelId.includes("/");
  }
  if (provider === "kiosapi_id") {
    const slashIdx = modelId.indexOf("/");
    return (
      slashIdx > 0 &&
      slashIdx < modelId.length - 1 &&
      !modelId.endsWith("/") &&
      !modelId.includes("//")
    );
  }
  return true;
}

export interface CatalogRowForValidation {
  provider: UnifiedProviderId;
  modelId: string;
  capabilityCategory: CapabilitySlot | "audio_other";
  verificationStatus: ModelVerificationStatus;
  isExecutable: boolean;
}

/**
 * Authoritative baseline Capability Registry covering all verified integrations
 * and owner-requested KiosAPI.com & Kiosapi.id catalog models.
 */
export function getBaselineCapabilityRegistry(
  env: Record<string, string | undefined> = process.env
): RegisteredModelCapability[] {
  const hasKiosApiVideoKey = Boolean(getMiniMaxConfig()?.apiKey || env.MINIMAX_API_KEY?.trim());
  const hasKiosApiAudioKey = hasKiosApiComAudioCredentials(env);
  const hasKiosApiIdKey = Boolean(getKiosApiIdConfig()?.apiKey || env.KIOS_ID_API_KEY?.trim());

  const r768Usd = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"];
  const r2kUsd = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"];
  const r768Idr = KIOSAPI_ID_VIDEO_IDR_PER_SECOND["768p"];
  const r2kIdr = KIOSAPI_ID_VIDEO_IDR_PER_SECOND["2k"];

  // KiosAPI.com Audio/TTS models require BOTH official endpoint/schema docs AND an Audio-group API key.
  // Primary blocker today is `documentation_pending` (no /v1/audio/speech or /v1/voice_clone page on docs.kiosapi.com),
  // plus `KIOSAPI_AUDIO_API_KEY` when not configured.
  const kiosApiAudioStatus: ModelVerificationStatus = "documentation_pending";
  const kiosApiAudioKeyHint = hasKiosApiAudioKey
    ? "KIOSAPI_AUDIO_API_KEY terdeteksi, namun dokumentasi resmi endpoint & request/response schema di docs.kiosapi.com belum tersedia."
    : "Dokumentasi resmi endpoint & schema Audio belum tersedia di docs.kiosapi.com, dan token grup `Audio` (`KIOSAPI_AUDIO_API_KEY`) belum dikonfigurasi (key saat ini hanya mencakup grup `Video`).";

  return [
    // ================= KIOSAPI.COM — VIDEO =================
    {
      compositeId: "kiosapi:MiniMax-H3",
      provider: "kiosapi",
      providerDisplayName: "KiosAPI.com",
      modelId: "MiniMax-H3",
      capability: "video",
      currency: "USD",
      verificationStatus: hasKiosApiVideoKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiVideoKey,
      legacy: false,
      requiredTokenGroup: "Video",
      endpoint: "POST https://kiosapi.com/v1/videos",
      inputFormats: ["text/prompt", "image_url (input_reference)", "image_urls[] (max 9)"],
      outputFormats: ["video/mp4"],
      supportedParameters: [
        "model",
        "prompt",
        "seconds (4..15)",
        "resolution (480P|768P|2K)",
        "aspect_ratio",
        "generate_audio",
        "input_reference | images",
      ],
      pricingSummary: `Verified: $${r768Usd}/s (768P) · $${r2kUsd}/s (2K) · USD`,
      pricingVerified: true,
      verificationNotes:
        "Verified via official docs.kiosapi.com/api-reference/videos/* and authenticated GET /v1/models.",
    },

    // ================= KIOSAPI.COM — AUDIO / TTS =================
    {
      compositeId: "kiosapi:grok-tts",
      provider: "kiosapi",
      providerDisplayName: "KiosAPI.com",
      modelId: "grok-tts",
      capability: "tts",
      currency: "USD",
      verificationStatus: kiosApiAudioStatus,
      executableForPaidProduction: false,
      legacy: false,
      requiredTokenGroup: "Audio",
      endpoint: null,
      inputFormats: ["not_verified"],
      outputFormats: ["not_verified"],
      supportedParameters: [],
      pricingSummary:
        'Catalog expr: tier("base", p * 15.75 + c * 0) · group_ratio=0.5 (unit not documented)',
      pricingVerified: false,
      verificationNotes: `Terdaftar di GET https://kiosapi.com/api/pricing (grup Audio). Berbeda identitas dari kiosapi_id:xai/grok-tts. ${kiosApiAudioKeyHint}`,
    },
    {
      compositeId: "kiosapi:minimax-speech-2.8-hd-tts",
      provider: "kiosapi",
      providerDisplayName: "KiosAPI.com",
      modelId: "minimax-speech-2.8-hd-tts",
      capability: "tts",
      currency: "USD",
      verificationStatus: kiosApiAudioStatus,
      executableForPaidProduction: false,
      legacy: false,
      requiredTokenGroup: "Audio",
      endpoint: null,
      inputFormats: ["not_verified"],
      outputFormats: ["not_verified"],
      supportedParameters: [],
      pricingSummary:
        'Catalog expr: tier("base", p * 0.5) · group_ratio=0.5 (unit not documented)',
      pricingVerified: false,
      verificationNotes: `Terdaftar di GET https://kiosapi.com/api/pricing (grup Audio). Berbeda identitas & billing dari kiosapi_id:minimax/speech-2.8-hd. ${kiosApiAudioKeyHint}`,
    },
    {
      compositeId: "kiosapi:elevenlabs-v4-tts",
      provider: "kiosapi",
      providerDisplayName: "KiosAPI.com",
      modelId: "elevenlabs-v4-tts",
      capability: "tts",
      currency: "USD",
      verificationStatus: kiosApiAudioStatus,
      executableForPaidProduction: false,
      legacy: false,
      requiredTokenGroup: "Audio",
      endpoint: null,
      inputFormats: ["not_verified"],
      outputFormats: ["not_verified"],
      supportedParameters: [],
      pricingSummary:
        'Catalog expr: tier("base", p * 0.5) · group_ratio=0.5 (unit not documented)',
      pricingVerified: false,
      verificationNotes: `Terdaftar di GET https://kiosapi.com/api/pricing (grup Audio). ${kiosApiAudioKeyHint}`,
    },

    // ================= KIOSAPI.COM — VOICE CLONING =================
    {
      compositeId: "kiosapi:voice-clone-tts",
      provider: "kiosapi",
      providerDisplayName: "KiosAPI.com",
      modelId: "voice-clone-tts",
      capability: "voice_cloning",
      currency: "USD",
      verificationStatus: "documentation_pending",
      executableForPaidProduction: false,
      legacy: false,
      requiredTokenGroup: "Audio",
      endpoint: null,
      inputFormats: ["not_verified"],
      outputFormats: ["not_verified"],
      supportedParameters: [],
      pricingSummary:
        'Catalog expr: tier("base", p * 1) · group_ratio=0.5 (cloning fee, synthesis unit & persistent Voice ID not documented)',
      pricingVerified: false,
      verificationNotes: `Fail-closed: model tercantum pada katalog publik KiosAPI.com grup Audio, namun endpoint cloning, format upload sampel, persistent Voice ID, dan satuan harga belum terdokumentasi di docs.kiosapi.com. ${kiosApiAudioKeyHint}`,
    },

    // ================= KIOSAPI.ID — AUDIO / TTS =================
    {
      compositeId: "kiosapi_id:xai/grok-tts",
      provider: "kiosapi_id",
      providerDisplayName: "Kiosapi.id",
      modelId: "xai/grok-tts",
      capability: "tts",
      currency: "IDR",
      verificationStatus: hasKiosApiIdKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiIdKey,
      legacy: false,
      requiredTokenGroup: null,
      endpoint: "POST https://api.kiosapi.id/v1/audio/speech",
      inputFormats: ["application/json (text 1..8000 chars)"],
      outputFormats: ["audio/mpeg (mp3)", "wav", "opus", "aac", "flac"],
      supportedParameters: [
        "model",
        "input",
        "voice (leo|ara|rex|eve|sal)",
        "language (id|en)",
        "option (standard)",
        "response_format",
        "speed (0.25..4.0)",
      ],
      pricingSummary: `Verified: Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["xai/grok-tts"].toLocaleString("id-ID")} / 1.000 chars · IDR (X-Kiosapi-Cost-IDR)`,
      pricingVerified: true,
      verificationNotes:
        "Verified via api.kiosapi.id/openapi.json SpeechRequest and 3 live Indonesian MP3 auditions (leo, ara, rex).",
    },
    {
      compositeId: "kiosapi_id:minimax/speech-2.8-turbo",
      provider: "kiosapi_id",
      providerDisplayName: "Kiosapi.id",
      modelId: "minimax/speech-2.8-turbo",
      capability: "tts",
      currency: "IDR",
      verificationStatus: hasKiosApiIdKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiIdKey,
      legacy: true,
      requiredTokenGroup: null,
      endpoint: "POST https://api.kiosapi.id/v1/audio/speech",
      inputFormats: ["application/json (text 1..8000 chars)"],
      outputFormats: ["audio/mpeg (mp3)"],
      supportedParameters: [
        "model",
        "input",
        "voice (9 native Indonesian presets)",
        "option (standard)",
        "response_format (mp3)",
        "speed (0.25..4.0)",
      ],
      pricingSummary: `Verified (Legacy): Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-turbo"].toLocaleString("id-ID")} / 1.000 chars · IDR`,
      pricingVerified: true,
      verificationNotes:
        "Legacy Kiosapi.id TTS option; never used as automatic fallback.",
    },
    {
      compositeId: "kiosapi_id:minimax/speech-2.8-hd",
      provider: "kiosapi_id",
      providerDisplayName: "Kiosapi.id",
      modelId: "minimax/speech-2.8-hd",
      capability: "tts",
      currency: "IDR",
      verificationStatus: hasKiosApiIdKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiIdKey,
      legacy: true,
      requiredTokenGroup: null,
      endpoint: "POST https://api.kiosapi.id/v1/audio/speech",
      inputFormats: ["application/json (text 1..8000 chars)"],
      outputFormats: ["audio/mpeg (mp3)"],
      supportedParameters: [
        "model",
        "input",
        "voice (9 native Indonesian presets)",
        "option (standard)",
        "response_format (mp3)",
        "speed (0.25..4.0)",
      ],
      pricingSummary: `Verified (Legacy): Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-hd"].toLocaleString("id-ID")} / 1.000 chars · IDR`,
      pricingVerified: true,
      verificationNotes:
        "Legacy Kiosapi.id HD TTS option; distinct from KiosAPI.com minimax-speech-2.8-hd-tts.",
    },

    // ================= KIOSAPI.ID — VIDEO =================
    {
      compositeId: "kiosapi_id:minimax/h3",
      provider: "kiosapi_id",
      providerDisplayName: "Kiosapi.id",
      modelId: "minimax/h3",
      capability: "video",
      currency: "IDR",
      verificationStatus: hasKiosApiIdKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiIdKey,
      legacy: false,
      requiredTokenGroup: null,
      endpoint: "POST https://api.kiosapi.id/v1/videos/generations",
      inputFormats: ["application/json (text prompt)"],
      outputFormats: ["video/mp4 (via GET /v1/jobs/{id}/video)"],
      supportedParameters: [
        "model",
        "prompt",
        "option (768p|2k)",
        "duration (4..12s)",
        "aspect_ratio (16:9|9:16|1:1|4:3|3:4)",
      ],
      pricingSummary: `Verified: Rp ${r768Idr.toLocaleString("id-ID")}/s (768p) · Rp ${r2kIdr.toLocaleString("id-ID")}/s (2k) · IDR`,
      pricingVerified: true,
      verificationNotes:
        "Verified via api.kiosapi.id/openapi.json VideoGenerationRequest (Text-to-Video).",
    },
    {
      compositeId: "kiosapi_id:minimax/h3-i2v",
      provider: "kiosapi_id",
      providerDisplayName: "Kiosapi.id",
      modelId: "minimax/h3-i2v",
      capability: "video",
      currency: "IDR",
      verificationStatus: hasKiosApiIdKey ? "verified" : "credentials_required",
      executableForPaidProduction: hasKiosApiIdKey,
      legacy: false,
      requiredTokenGroup: null,
      endpoint: "POST https://api.kiosapi.id/v1/videos/generations",
      inputFormats: ["application/json (text prompt + base64 image + image_mime)"],
      outputFormats: ["video/mp4 (via GET /v1/jobs/{id}/video)"],
      supportedParameters: [
        "model",
        "prompt",
        "option (768p|2k)",
        "duration (4..12s)",
        "aspect_ratio (16:9|9:16|1:1|4:3|3:4)",
        "image_base64",
        "image_mime",
      ],
      pricingSummary: `Verified: Rp ${r768Idr.toLocaleString("id-ID")}/s (768p) · Rp ${r2kIdr.toLocaleString("id-ID")}/s (2k) · IDR`,
      pricingVerified: true,
      verificationNotes:
        "Verified via api.kiosapi.id/openapi.json VideoGenerationRequest (Image-to-Video).",
    },

    // ================= SUMOPOD — LLM (DEEPSEEK) =================
    {
      compositeId: "sumopod:deepseek-flash",
      provider: "sumopod",
      providerDisplayName: "Sumopod",
      modelId: "deepseek-flash",
      capability: "llm",
      currency: "USD",
      verificationStatus: env.DEEPSEEK_API_KEY?.trim() ? "verified" : "credentials_required",
      executableForPaidProduction: Boolean(env.DEEPSEEK_API_KEY?.trim()),
      legacy: false,
      requiredTokenGroup: null,
      endpoint: "POST https://ai.sumopod.com/v1/chat/completions",
      inputFormats: ["application/json (messages)"],
      outputFormats: ["application/json (chat completion)"],
      supportedParameters: ["model", "messages", "temperature", "tools"],
      pricingSummary: "Production DeepSeek LLM via Sumopod · USD",
      pricingVerified: true,
      verificationNotes: "Verified Production Sumopod DeepSeek model.",
    },
    {
      compositeId: "sumopod:deepseek-v4-flash",
      provider: "sumopod",
      providerDisplayName: "Sumopod",
      modelId: "deepseek-v4-flash",
      capability: "llm",
      currency: "USD",
      verificationStatus: env.DEEPSEEK_API_KEY?.trim() ? "verified" : "credentials_required",
      executableForPaidProduction: Boolean(env.DEEPSEEK_API_KEY?.trim()),
      legacy: false,
      requiredTokenGroup: null,
      endpoint: "POST https://ai.sumopod.com/v1/chat/completions",
      inputFormats: ["application/json (messages)"],
      outputFormats: ["application/json (chat completion)"],
      supportedParameters: ["model", "messages", "temperature", "tools"],
      pricingSummary: "Preview DeepSeek LLM via Sumopod · USD",
      pricingVerified: true,
      verificationNotes: "Verified Preview Sumopod DeepSeek model.",
    },
  ];
}

export function lookupModelCapability(
  provider: UnifiedProviderId,
  modelId: string,
  env: Record<string, string | undefined> = process.env
): RegisteredModelCapability | null {
  const target = formatCompositeModelId(provider, modelId);
  return (
    getBaselineCapabilityRegistry(env).find((entry) => entry.compositeId === target) ??
    null
  );
}

/**
 * Validates that a `(provider, modelId)` pair belongs to the expected capability & namespace.
 * Allows selecting known catalog candidates (e.g. `kiosapi:grok-tts` or `kiosapi:voice-clone-tts`)
 * in persistent owner/project configuration while reporting their exact `verificationStatus`.
 * Rejects cross-provider namespace mixups (e.g. pairing `kiosapi` with `xai/grok-tts` or
 * `kiosapi_id` with `MiniMax-H3`).
 */
export function validateCapabilitySelectionIdentity(params: {
  capability: CapabilitySlot;
  provider: UnifiedProviderId;
  modelId: string;
  env?: Record<string, string | undefined>;
  catalogEntries?: ReadonlyArray<CatalogRowForValidation>;
  requireRegisteredOrCatalogMatch?: boolean;
}): {
  compositeId: string;
  verificationStatus: ModelVerificationStatus;
  executableForPaidProduction: boolean;
  notes: string;
} {
  const rawModelId = params.modelId;
  if (typeof rawModelId !== "string" || rawModelId.trim().length === 0) {
    throw new ProviderError({
      provider: params.provider === "sumopod" ? "sumopod" : params.provider,
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: `Model ID is required for capability '${params.capability}'.`,
    });
  }
  if (rawModelId !== rawModelId.trim()) {
    throw new ProviderError({
      provider: params.provider === "sumopod" ? "sumopod" : params.provider,
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: `Model ID '${rawModelId}' must not contain leading or trailing whitespace.`,
    });
  }
  const modelId = rawModelId;

  if (!isModelNamespaceValidForProvider(params.provider, modelId)) {
    throw new ProviderError({
      provider: params.provider === "sumopod" ? "sumopod" : params.provider,
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: `Provider/model identity mismatch: model '${modelId}' does not match provider '${params.provider}' namespace rules. Never mix KiosAPI.com and Kiosapi.id model IDs.`,
    });
  }

  if (params.capability === "tts" && modelId === "voice-clone-tts") {
    throw new ProviderError({
      provider: "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message:
        "Model 'voice-clone-tts' belongs to the 'voice_cloning' capability slot, not standard 'tts'. Configure it under Voice Cloning.",
    });
  }

  const compositeId = formatCompositeModelId(params.provider, modelId);
  const registered = lookupModelCapability(params.provider, modelId, params.env);

  // If authoritative catalog entries from `public.provider_model_catalog` are provided,
  // enforce strict existence, capability match, and non-unsupported status against the catalog!
  if (params.catalogEntries) {
    const catalogRow = params.catalogEntries.find(
      (row) => row.provider === params.provider && row.modelId === modelId
    );
    if (!catalogRow) {
      throw new ProviderError({
        provider: params.provider === "sumopod" ? "sumopod" : params.provider,
        code: "VALIDATION_ERROR",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: `Model '${compositeId}' does not exist in provider_model_catalog for capability '${params.capability}'. Sync the dynamic catalog or select a verified catalog model.`,
      });
    }
    if (catalogRow.capabilityCategory !== params.capability) {
      throw new ProviderError({
        provider: params.provider === "sumopod" ? "sumopod" : params.provider,
        code: "VALIDATION_ERROR",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: `Capability mismatch: '${compositeId}' supports '${catalogRow.capabilityCategory}' in provider_model_catalog, not '${params.capability}'.`,
      });
    }
    if (catalogRow.verificationStatus === "unsupported") {
      throw new ProviderError({
        provider: params.provider === "sumopod" ? "sumopod" : params.provider,
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: `Model '${compositeId}' is marked 'unsupported' in provider_model_catalog and cannot be selected.`,
      });
    }

    // Fail-closed invariant: KiosAPI.com voice-clone-tts is NEVER executable, even if a DB row were tampered.
    const isBlockedVoiceClone =
      params.provider === "kiosapi" &&
      (params.capability === "voice_cloning" || modelId === "voice-clone-tts");

    // Never treat a catalog entry as executable merely because its name matches:
    // requires BOTH catalog `verified` + `isExecutable` AND verified SHAA adapter registry!
    const executableForPaidProduction =
      !isBlockedVoiceClone &&
      catalogRow.verificationStatus === "verified" &&
      catalogRow.isExecutable === true &&
      Boolean(registered?.executableForPaidProduction && registered.capability === params.capability);

    const effectiveStatus: ModelVerificationStatus = isBlockedVoiceClone
      ? "documentation_pending"
      : catalogRow.verificationStatus;

    return {
      compositeId,
      verificationStatus: effectiveStatus,
      executableForPaidProduction,
      notes:
        registered?.verificationNotes ??
        `Catalog status '${effectiveStatus}' (executable=${executableForPaidProduction}).`,
    };
  }

  if (registered) {
    if (registered.capability !== params.capability) {
      throw new ProviderError({
        provider: params.provider === "sumopod" ? "sumopod" : params.provider,
        code: "VALIDATION_ERROR",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: `Model '${registered.compositeId}' is registered for '${registered.capability}', not '${params.capability}'. Do not send ${params.capability} requests to a ${registered.capability} model.`,
      });
    }
    return {
      compositeId: registered.compositeId,
      verificationStatus: registered.verificationStatus,
      executableForPaidProduction: registered.executableForPaidProduction,
      notes: registered.verificationNotes,
    };
  }

  if (params.capability === "llm" && params.provider === "sumopod") {
    return {
      compositeId,
      verificationStatus: "verified",
      executableForPaidProduction: true,
      notes: "Configured Sumopod DeepSeek LLM model.",
    };
  }

  if (params.requireRegisteredOrCatalogMatch) {
    throw new ProviderError({
      provider: params.provider === "sumopod" ? "sumopod" : params.provider,
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: `Model '${compositeId}' is not registered in the verified capability registry or provider_model_catalog for capability '${params.capability}'.`,
    });
  }

  return {
    compositeId,
    verificationStatus: "documentation_pending",
    executableForPaidProduction: false,
    notes:
      "Catalog-discovered model has not completed official schema & pricing verification yet; blocked from paid execution.",
  };
}

/**
 * Enforces strict two-valued nullable pair validation matching PostgreSQL CHECK semantics:
 *   - BOTH provider and model are null/undefined -> valid (`null`).
 *   - ONE is null/undefined while the other is populated -> rejected (`VALIDATION_ERROR`).
 *   - BOTH are populated -> validated against namespace, capability, and catalog.
 */
export function validateOptionalProviderModelPair(params: {
  capability: "voice_cloning" | "image";
  provider: MediaProviderId | null | undefined;
  modelId: string | null | undefined;
  env?: Record<string, string | undefined>;
  catalogEntries?: ReadonlyArray<CatalogRowForValidation>;
  requireRegisteredOrCatalogMatch?: boolean;
}): ReturnType<typeof validateCapabilitySelectionIdentity> | null {
  const hasProvider = params.provider !== null && params.provider !== undefined;
  const hasModel = params.modelId !== null && params.modelId !== undefined;

  if (!hasProvider && !hasModel) {
    return null;
  }

  if (!hasProvider || !hasModel) {
    throw new ProviderError({
      provider: params.provider ?? "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: `Incomplete ${params.capability} provider/model pair: both provider and model must be NULL together or both non-NULL and valid.`,
    });
  }

  return validateCapabilitySelectionIdentity({
    capability: params.capability,
    provider: params.provider!,
    modelId: params.modelId!,
    env: params.env,
    catalogEntries: params.catalogEntries,
    requireRegisteredOrCatalogMatch: params.requireRegisteredOrCatalogMatch,
  });
}

/**
 * Hard runtime execution gate called immediately before any paid provider request.
 * Blocks `documentation_pending`, `credentials_required`, `partially_verified`,
 * `temporarily_unavailable`, and `unsupported` models with an explicit explanation
 * and ZERO automatic provider fallback.
 */
export function assertCapabilityVerifiedForPaidExecution(params: {
  capability: CapabilitySlot;
  provider: UnifiedProviderId;
  modelId: string;
  env?: Record<string, string | undefined>;
  catalogEntries?: ReadonlyArray<CatalogRowForValidation>;
}): RegisteredModelCapability {
  const check = validateCapabilitySelectionIdentity({
    ...params,
    requireRegisteredOrCatalogMatch: true,
  });
  const registered = lookupModelCapability(params.provider, params.modelId, params.env);

  if (!registered || !check.executableForPaidProduction || check.verificationStatus !== "verified") {
    throw new ProviderError({
      provider: params.provider === "sumopod" ? "sumopod" : params.provider,
      code:
        check.verificationStatus === "credentials_required"
          ? "CONFIG_ERROR"
          : "UNSUPPORTED_CAPABILITY",
      retryable: false,
      modelId: params.modelId,
      responseOrigin: "shaa_validation",
      message: `Execution blocked (fail-closed, no automatic fallback): '${check.compositeId}' has verification status '${check.verificationStatus}'. ${check.notes}`,
    });
  }

  return registered;
}
