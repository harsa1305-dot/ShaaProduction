import { getDeepSeekConfig, sanitizeSecrets } from "@/lib/env";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
} from "@/lib/production/clip-planner";
import type { CreativeSceneInput } from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import type { DeepSeekCompletionResult } from "@/lib/providers/sumopod-deepseek";
import type {
  CharacterBibleRecord,
  CreateProjectInput,
  CreativeReviewSnapshot,
  EnvironmentRecord,
  ProjectSummaryRecord,
  ResearchSourceRecord,
  SceneWithStoryboardsRecord,
  ScriptRecord,
  SeriesSummaryRecord,
  StageApprovalSummary,
  StructuredStoryOutput,
} from "./types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingGenerationSourceColumnError(
  err: { code?: unknown; message?: unknown } | null
): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return (
    (code === "42703" || code === "PGRST204") &&
    /generation_source/i.test(msg)
  );
}

function toNum(v: unknown, fb = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fb;
}

function asMascot(v: unknown): MascotSlug {
  if (v === "vara" || v === "yuji") return v;
  return "neoz";
}

function mapSeriesRow(r: Record<string, unknown>): SeriesSummaryRecord {
  return {
    id: String(r.id ?? ""),
    title: String(r.title ?? ""),
    contentType: r.content_type === "informational" ? "informational" : "entertainment",
    platform:
      r.platform === "tiktok" || r.platform === "short" ? r.platform : "youtube",
    genres: Array.isArray(r.genres) ? r.genres.map(String) : [],
    targetEpisodes: Math.max(1, Math.round(toNum(r.target_episodes, 1))),
    completedEpisodes: Math.max(0, Math.round(toNum(r.completed_episodes, 0))),
    status:
      r.status === "active" || r.status === "completed" || r.status === "archived"
        ? r.status
        : "draft",
    presenterSlug: asMascot(r.presenter_slug),
    dialogueLanguage: r.dialogue_language === "en" ? "en" : "id",
    aspectRatio: r.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: r.target_resolution === "720p" ? "720p" : "1080p",
    endingType: r.ending_type === "open" ? "open" : "complete",
  };
}

function mapProjectRow(
  r: Record<string, unknown>,
  seriesTitleMap?: Map<string, string>,
  episodeByProjectMap?: Map<
    string,
    { id: string; episodeNumber: number; title: string }
  >
): ProjectSummaryRecord {
  const id = String(r.id ?? "");
  const seriesId = typeof r.series_id === "string" ? r.series_id : null;
  const ep = episodeByProjectMap?.get(id);
  const nowIso = new Date().toISOString();
  return {
    id,
    seriesId,
    seriesTitle: seriesId ? (seriesTitleMap?.get(seriesId) ?? null) : null,
    episodeId: ep?.id ?? null,
    episodeNumber: ep?.episodeNumber ?? null,
    episodeTitle: ep?.title ?? null,
    title: String(r.title ?? ""),
    ideaPrompt: String(r.idea_prompt ?? ""),
    contentType: r.content_type === "informational" ? "informational" : "entertainment",
    genres: Array.isArray(r.genres) ? r.genres.map(String) : [],
    platform:
      r.platform === "tiktok" ||
      r.platform === "short" ||
      r.platform === "youtube_teaser"
        ? r.platform
        : "youtube",
    presenterSlug: asMascot(r.presenter_slug),
    dialogueLanguage: r.dialogue_language === "en" ? "en" : "id",
    aspectRatio: r.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: r.target_resolution === "720p" ? "720p" : "1080p",
    targetDurationSeconds: Math.max(4, Math.round(toNum(r.target_duration_seconds, 24))),
    endingType: r.ending_type === "open" ? "open" : "complete",
    stage: String(r.stage ?? "create"),
    createdAt: typeof r.created_at === "string" ? r.created_at : nowIso,
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : nowIso,
  };
}

/**
 * Decoupled persistence port for Stage 1–4 Creative Flow so integration tests
 * can exercise full persistence flows with zero live DB writes.
 */
export interface CreativeStore {
  createProjectWithSeriesAndEpisode(
    ownerId: string,
    input: CreateProjectInput
  ): Promise<{ project: ProjectSummaryRecord; seriesId: string; episodeId: string }>;
  getProjectById(ownerId: string, projectId: string): Promise<ProjectSummaryRecord | null>;
  persistGeneratedStoryBundle(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    story: StructuredStoryOutput;
    generationSource: "deepseek" | "draft_template";
    deepseekMeta: DeepSeekCompletionResult | null;
    isMockTest?: boolean;
  }): Promise<{
    scriptId: string;
    scriptVersion: number;
    scenesSaved: number;
    storyboardsSaved: number;
    researchSourcesSaved: number;
    environmentsSaved: number;
    newCharactersSaved: number;
  }>;
  recordCreativeApproval(params: {
    ownerId: string;
    projectId: string;
    decision: "approved" | "revision_requested" | "rejected";
    feedbackNotes: string;
  }): Promise<StageApprovalSummary>;
  recordCharacterDesignApproval(params: {
    ownerId: string;
    projectId: string;
    characterId: string;
    decision: "approved" | "revision_requested";
    feedbackNotes: string;
  }): Promise<{ approval: StageApprovalSummary; characterLocked: boolean }>;
}

/**
 * Server-only Supabase Creative Flow store using `service_role` strictly after
 * route-level `requireVerifiedOwnerApi()` validation.
 */
export class SupabaseCreativeStore implements CreativeStore {
  private requireAdmin() {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured.",
      });
    }
    return admin;
  }

  async createProjectWithSeriesAndEpisode(
    ownerId: string,
    input: CreateProjectInput
  ): Promise<{ project: ProjectSummaryRecord; seriesId: string; episodeId: string }> {
    const admin = this.requireAdmin();

    // 1. Resolve or create series (honors `idx_series_one_active_per_user`)
    let seriesId = input.existingSeriesId ?? null;
    let seriesTitle = input.seriesTitle?.trim() || input.title.trim();

    if (seriesId) {
      const { data: existingSeries, error: sErr } = await admin
        .from("series")
        .select("id, title, platform, target_episodes")
        .eq("user_id", ownerId)
        .eq("id", seriesId)
        .maybeSingle();
      if (sErr || !existingSeries) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Existing series not found for verified studio owner.",
        });
      }
      seriesTitle = String(existingSeries.title);
    } else {
      const { data: activeRows } = await admin
        .from("series")
        .select("id")
        .eq("user_id", ownerId)
        .eq("status", "active")
        .limit(1);

      const hasActiveSeries = Array.isArray(activeRows) && activeRows.length > 0;
      const seriesPlatform =
        input.platform === "tiktok"
          ? "tiktok"
          : input.platform === "short"
            ? "short"
            : "youtube";

      const { data: insertedSeries, error: insSeriesErr } = await admin
        .from("series")
        .insert({
          user_id: ownerId,
          title: seriesTitle,
          content_type: input.contentType,
          platform: seriesPlatform,
          genres: input.genres,
          target_episodes:
            seriesPlatform === "tiktok"
              ? Math.min(5, input.targetEpisodes)
              : input.targetEpisodes,
          ending_type: input.endingType,
          presenter_slug: input.presenterSlug,
          dialogue_language: input.dialogueLanguage,
          aspect_ratio: input.aspectRatio,
          target_resolution: input.targetResolution,
          status: hasActiveSeries ? "draft" : "active",
        })
        .select("id, title")
        .single();

      if (insSeriesErr || !insertedSeries) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to create series: ${sanitizeSecrets(insSeriesErr?.message ?? "No row")}`,
        });
      }
      seriesId = String(insertedSeries.id);
      seriesTitle = String(insertedSeries.title);
    }

    // 2. Create project row
    const { data: projRow, error: projErr } = await admin
      .from("projects")
      .insert({
        user_id: ownerId,
        series_id: seriesId,
        title: input.title.trim(),
        idea_prompt: input.ideaPrompt.trim(),
        content_type: input.contentType,
        genres: input.genres,
        platform: input.platform,
        presenter_slug: input.presenterSlug,
        dialogue_language: input.dialogueLanguage,
        aspect_ratio: input.aspectRatio,
        target_resolution: input.targetResolution,
        target_duration_seconds: input.targetDurationSeconds,
        ending_type: input.endingType,
        stage: "create",
      })
      .select("*")
      .single();

    if (projErr || !projRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create project: ${sanitizeSecrets(projErr?.message ?? "No row")}`,
      });
    }

    const projectId = String(projRow.id);

    // 3. Create episode row linked to series & project
    const epTitle = input.episodeTitle?.trim() || `Episode ${input.episodeNumber}: ${input.title.trim()}`;
    const { data: epRow, error: epErr } = await admin
      .from("episodes")
      .insert({
        user_id: ownerId,
        series_id: seriesId,
        project_id: projectId,
        episode_number: input.episodeNumber,
        title: epTitle,
        synopsis: input.ideaPrompt.trim().slice(0, 600),
        target_duration_seconds: input.targetDurationSeconds,
        status: "planned",
      })
      .select("id, episode_number, title")
      .single();

    if (epErr || !epRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create episode #${input.episodeNumber}: ${sanitizeSecrets(epErr?.message ?? "Duplicate episode number or DB error")}`,
      });
    }

    // 4. Persist any owner-supplied verified informational sources (isolated per project_id)
    if (input.informationalSources && input.informationalSources.length > 0) {
      const { error: researchErr } = await admin.from("research_sources").insert(
        input.informationalSources.map((src) => ({
          user_id: ownerId,
          project_id: projectId,
          title: src.title,
          source_url: src.sourceUrl,
          publisher: src.publisher ?? "",
          summary: src.summary ?? "",
          key_facts: src.keyFacts ?? [],
          verified: src.verified ?? true,
        }))
      );
      if (researchErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to persist isolated research sources: ${sanitizeSecrets(researchErr.message)}`,
        });
      }
    }

    const seriesMap = new Map([[seriesId, seriesTitle]]);
    const epMap = new Map([
      [
        projectId,
        {
          id: String(epRow.id),
          episodeNumber: Number(epRow.episode_number),
          title: String(epRow.title),
        },
      ],
    ]);

    return {
      project: mapProjectRow(projRow as Record<string, unknown>, seriesMap, epMap),
      seriesId,
      episodeId: String(epRow.id),
    };
  }

  async getProjectById(
    ownerId: string,
    projectId: string
  ): Promise<ProjectSummaryRecord | null> {
    const admin = this.requireAdmin();
    const { data: row, error } = await admin
      .from("projects")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", projectId)
      .maybeSingle();

    if (error || !row) return null;
    const seriesId = typeof row.series_id === "string" ? row.series_id : null;
    const [seriesRes, epRes] = await Promise.all([
      seriesId
        ? admin.from("series").select("id, title").eq("id", seriesId).maybeSingle()
        : Promise.resolve({ data: null }),
      admin
        .from("episodes")
        .select("id, episode_number, title")
        .eq("user_id", ownerId)
        .eq("project_id", projectId)
        .order("episode_number", { ascending: true })
        .limit(1)
        .maybeSingle(),
    ]);

    const sMap = new Map<string, string>();
    if (seriesRes.data) sMap.set(String(seriesRes.data.id), String(seriesRes.data.title));
    const eMap = new Map<string, { id: string; episodeNumber: number; title: string }>();
    if (epRes.data) {
      eMap.set(projectId, {
        id: String(epRes.data.id),
        episodeNumber: Number(epRes.data.episode_number),
        title: String(epRes.data.title),
      });
    }

    return mapProjectRow(row as Record<string, unknown>, sMap, eMap);
  }

  async persistGeneratedStoryBundle(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    story: StructuredStoryOutput;
    generationSource: "deepseek" | "draft_template";
    deepseekMeta: DeepSeekCompletionResult | null;
    isMockTest?: boolean;
  }) {
    const admin = this.requireAdmin();
    const { ownerId, project, story, generationSource, deepseekMeta } = params;

    // 1. Version & save script
    const { data: latestScripts } = await admin
      .from("scripts")
      .select("version")
      .eq("user_id", ownerId)
      .eq("project_id", project.id)
      .order("version", { ascending: false })
      .limit(1);
    const nextVersion =
      latestScripts && latestScripts[0] ? Number(latestScripts[0].version) + 1 : 1;

    const { error: resetErr } = await admin
      .from("scripts")
      .update({ is_current: false })
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    if (resetErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to mark prior script versions non-current: ${sanitizeSecrets(resetErr.message)}`,
      });
    }

    const totalSec = story.scenes.reduce((acc, s) => acc + s.durationSeconds, 0);
    const dialogueSummary = story.scenes.flatMap((s) =>
      s.dialogueLines.map((l) => ({
        sceneNumber: s.sceneNumber,
        ...l,
        generationSource,
      }))
    );

    const baseScriptPayload = {
      user_id: ownerId,
      project_id: project.id,
      episode_id: project.episodeId,
      version: nextVersion,
      title: story.title,
      hook: story.hook,
      story_outline: story.storyOutline,
      conflict: story.conflict,
      plot_twist: story.plotTwist,
      climax: story.climax,
      ending: story.ending,
      dialogue_json: dialogueSummary,
      estimated_duration_seconds: totalSec,
      is_current: true,
    };

    // Persist explicit `generation_source` column when Phase 4 migration 000006 is applied;
    // retry without the column ONLY on missing-column error (42703 / PGRST204) pre-migration.
    let { data: scriptRow, error: scriptErr } = await admin
      .from("scripts")
      .insert({ ...baseScriptPayload, generation_source: generationSource })
      .select("id")
      .single();

    if (scriptErr && isMissingGenerationSourceColumnError(scriptErr)) {
      const retry = await admin
        .from("scripts")
        .insert(baseScriptPayload)
        .select("id")
        .single();
      scriptRow = retry.data;
      scriptErr = retry.error;
    }

    if (scriptErr || !scriptRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save script: ${sanitizeSecrets(scriptErr?.message ?? "No row")}`,
      });
    }

    // 2. Replace & persist environments for this project
    const envIdByName = new Map<string, string>();
    await admin
      .from("environments")
      .delete()
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    for (const env of story.environments) {
      const { data: envRow } = await admin
        .from("environments")
        .insert({
          user_id: ownerId,
          series_id: project.seriesId,
          project_id: project.id,
          name: env.name,
          architecture_spec: env.architectureSpec,
          layout_spec: env.layoutSpec,
          props_spec: env.propsSpec,
          lighting_spec: env.lightingSpec,
          color_palette: env.colorPalette,
          camera_orientation_rules: env.cameraOrientationRules,
        })
        .select("id, name")
        .single();
      if (envRow) {
        envIdByName.set(String(envRow.name).toLowerCase(), String(envRow.id));
      }
    }

    // 3. Persist isolated research sources (Informational content)
    let researchSourcesSaved = 0;
    if (story.researchSources.length > 0) {
      const { data: existingSrc } = await admin
        .from("research_sources")
        .select("source_url")
        .eq("user_id", ownerId)
        .eq("project_id", project.id);
      const existingUrls = new Set(
        (existingSrc ?? []).map((r) => String(r.source_url).toLowerCase())
      );
      const toInsert = story.researchSources.filter(
        (s) => !existingUrls.has(s.sourceUrl.toLowerCase())
      );
      if (toInsert.length > 0) {
        const { error: rErr } = await admin.from("research_sources").insert(
          toInsert.map((src) => ({
            user_id: ownerId,
            project_id: project.id,
            title: src.title,
            source_url: src.sourceUrl,
            publisher: src.publisher,
            summary: src.summary,
            key_facts: src.keyFacts,
            verified: src.verified,
          }))
        );
        if (rErr) {
          throw new ProviderError({
            provider: "supabase",
            code: "UNKNOWN_ERROR",
            retryable: false,
            message: `Failed to save research sources: ${sanitizeSecrets(rErr.message)}`,
          });
        }
        researchSourcesSaved = toInsert.length;
      }
    }

    // 4. Persist NEW series-scoped characters (NEVER touches official neoz/vara/yuji!)
    let newCharactersSaved = 0;
    if (project.seriesId && story.newCharacters.length > 0) {
      const { data: existingChars } = await admin
        .from("characters")
        .select("slug")
        .eq("user_id", ownerId)
        .eq("series_id", project.seriesId);
      const existingSlugs = new Set(
        (existingChars ?? []).map((c) => String(c.slug).toLowerCase())
      );

      for (const ch of story.newCharacters) {
        const slug = ch.slug.toLowerCase();
        if (slug === "neoz" || slug === "vara" || slug === "yuji") continue;
        if (existingSlugs.has(slug)) continue;
        const { error: chErr } = await admin.from("characters").insert({
          user_id: ownerId,
          series_id: project.seriesId,
          slug,
          name: ch.name,
          is_official_mascot: false,
          role: ch.role,
          description: ch.description,
          face_spec: ch.faceSpec,
          hair_spec: ch.hairSpec,
          eye_spec: ch.eyeSpec,
          body_proportions: ch.bodyProportions,
          outfit_spec: ch.outfitSpec,
          accessories_spec: ch.accessoriesSpec,
          personality_spec: ch.personalitySpec,
          accent_color: ch.accentColor,
          design_status: "pending_approval",
          identity_locked: false,
        });
        if (chErr) {
          throw new ProviderError({
            provider: "supabase",
            code: "UNKNOWN_ERROR",
            retryable: false,
            message: `Failed to save series character '${slug}': ${sanitizeSecrets(chErr.message)}`,
          });
        }
        newCharactersSaved += 1;
      }
    }

    // 5. Persist scenes & storyboards (clean regeneration on project)
    await admin
      .from("scenes")
      .delete()
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    let scenesSaved = 0;
    let storyboardsSaved = 0;

    for (const scene of story.scenes) {
      const envId = envIdByName.get(scene.environmentName.toLowerCase()) ?? null;
      const { data: sceneRow, error: sceneErr } = await admin
        .from("scenes")
        .insert({
          user_id: ownerId,
          project_id: project.id,
          episode_id: project.episodeId,
          environment_id: envId,
          scene_number: scene.sceneNumber,
          title: scene.title,
          duration_seconds: scene.durationSeconds,
          prompt_visual: scene.promptVisual,
          camera_direction: scene.cameraDirection,
          acting_direction: {
            ...scene.actingDirection,
            subtitleDirection: scene.subtitleDirection,
            characterSlugs: scene.characterSlugs,
            environmentName: scene.environmentName,
          },
          dialogue_lines: scene.dialogueLines,
          audio_direction: scene.audioDirection,
          continuity_notes: scene.continuityNotes,
          input_mode: scene.inputMode,
          status: "planned",
        })
        .select("id")
        .single();

      if (sceneErr || !sceneRow) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to save scene #${scene.sceneNumber}: ${sanitizeSecrets(sceneErr?.message ?? "No row")}`,
        });
      }
      scenesSaved += 1;

      if (scene.storyboards.length > 0) {
        const { error: sbErr } = await admin.from("storyboards").insert(
          scene.storyboards.map((panel) => ({
            user_id: ownerId,
            project_id: project.id,
            scene_id: String(sceneRow.id),
            panel_order: panel.panelOrder,
            shot_type: panel.shotType,
            framing_notes: panel.framingNotes,
            action_description: panel.actionDescription,
          }))
        );
        if (!sbErr) storyboardsSaved += scene.storyboards.length;
      }
    }

    // 6. Update project stage & episode synopsis + generationSource badge inside packaging JSON
    await Promise.all([
      admin
        .from("projects")
        .update({
          stage: "approval_1",
          packaging: {
            lastScriptVersion: nextVersion,
            lastGenerationSource: generationSource,
            synopsis: story.synopsis,
          },
        })
        .eq("user_id", ownerId)
        .eq("id", project.id),
      project.episodeId
        ? admin
            .from("episodes")
            .update({
              title: story.title,
              synopsis: story.synopsis,
              status: "scripting",
            })
            .eq("user_id", ownerId)
            .eq("id", project.episodeId)
        : Promise.resolve(),
    ]);

    // 7. Record USD cost & provider log ONLY for genuine live Sumopod DeepSeek calls (NEVER mock/draft!)
    if (generationSource === "deepseek" && deepseekMeta && !params.isMockTest) {
      await admin.from("provider_logs").insert({
        user_id: ownerId,
        project_id: project.id,
        provider: "sumopod",
        endpoint: "https://ai.sumopod.com/v1/chat/completions",
        http_method: "POST",
        http_status: 200,
        model_id: deepseekMeta.model,
        duration_ms: Math.max(0, Math.round(deepseekMeta.durationMs)),
        success: true,
        sanitized_metadata: {
          scriptVersion: nextVersion,
          totalTokens: deepseekMeta.usage.totalTokens,
          cachedPromptTokens: deepseekMeta.usage.cachedPromptTokens,
        },
      });

      const { error: costErr } = await admin.from("cost_records").insert({
        user_id: ownerId,
        project_id: project.id,
        episode_id: project.episodeId,
        category: "llm_brain",
        record_type: "actual",
        provider: "sumopod",
        model_id: deepseekMeta.model,
        units: deepseekMeta.usage.totalTokens,
        unit_type: "tokens",
        currency: "USD",
        unit_price_usd:
          deepseekMeta.usage.totalTokens > 0
            ? Math.round(
                (deepseekMeta.usage.estimatedCostUsd / deepseekMeta.usage.totalTokens) *
                  1_000_000
              ) / 1_000_000
            : 0,
        total_cost_usd: deepseekMeta.usage.estimatedCostUsd,
        unit_price_idr: 0,
        total_cost_idr: 0,
        metadata: {
          scriptVersion: nextVersion,
          promptTokens: deepseekMeta.usage.promptTokens,
          cachedPromptTokens: deepseekMeta.usage.cachedPromptTokens,
          completionTokens: deepseekMeta.usage.completionTokens,
        },
      });

      if (costErr) {
        console.error(
          `[SHAA Billing] Failed to record DeepSeek LLM cost: ${sanitizeSecrets(costErr.message)}`
        );
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Story saved, but failed to record DeepSeek cost: ${sanitizeSecrets(costErr.message)}`,
        });
      }
    }

    return {
      scriptId: String(scriptRow.id),
      scriptVersion: nextVersion,
      scenesSaved,
      storyboardsSaved,
      researchSourcesSaved,
      environmentsSaved: envIdByName.size,
      newCharactersSaved,
    };
  }

  async recordCreativeApproval(params: {
    ownerId: string;
    projectId: string;
    decision: "approved" | "revision_requested" | "rejected";
    feedbackNotes: string;
  }): Promise<StageApprovalSummary> {
    const admin = this.requireAdmin();
    const nowIso = new Date().toISOString();

    const { data, error } = await admin
      .from("approvals")
      .insert({
        user_id: params.ownerId,
        project_id: params.projectId,
        approval_type: "stage3_creative",
        status: params.decision,
        feedback_notes: params.feedbackNotes,
        decided_at: nowIso,
      })
      .select("id, approval_type, character_id, status, feedback_notes, decided_at")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save Stage 3 Creative Approval: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }

    const nextStage =
      params.decision === "approved" ? "production_plan" : "creative_dev";
    const { error: stageErr } = await admin
      .from("projects")
      .update({ stage: nextStage })
      .eq("user_id", params.ownerId)
      .eq("id", params.projectId);

    if (stageErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Approval saved, but failed to update project stage: ${sanitizeSecrets(stageErr.message)}`,
      });
    }

    return {
      id: String(data.id),
      approvalType: "stage3_creative",
      characterId: null,
      status: params.decision,
      feedbackNotes: String(data.feedback_notes ?? ""),
      decidedAt: typeof data.decided_at === "string" ? data.decided_at : nowIso,
    };
  }

  async recordCharacterDesignApproval(params: {
    ownerId: string;
    projectId: string;
    characterId: string;
    decision: "approved" | "revision_requested";
    feedbackNotes: string;
  }): Promise<{ approval: StageApprovalSummary; characterLocked: boolean }> {
    const admin = this.requireAdmin();
    const nowIso = new Date().toISOString();

    const { data: projRow, error: projErr } = await admin
      .from("projects")
      .select("id, series_id")
      .eq("user_id", params.ownerId)
      .eq("id", params.projectId)
      .maybeSingle();

    if (projErr || !projRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Project not found for verified studio owner.",
      });
    }

    const { data: charRow, error: charErr } = await admin
      .from("characters")
      .select("id, series_id, is_official_mascot, slug")
      .eq("user_id", params.ownerId)
      .eq("id", params.characterId)
      .maybeSingle();

    if (charErr || !charRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Character not found for verified studio owner.",
      });
    }

    const isOfficial = Boolean(charRow.is_official_mascot);
    if (isOfficial && params.decision === "revision_requested") {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Official mascot '${String(charRow.slug)}' has an immutable canonical identity and cannot be set to revision_requested.`,
      });
    }

    if (!isOfficial) {
      const projSeriesId = typeof projRow.series_id === "string" ? projRow.series_id : null;
      const charSeriesId = typeof charRow.series_id === "string" ? charRow.series_id : null;
      if (!projSeriesId || !charSeriesId || projSeriesId !== charSeriesId) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Character does not belong to the selected project's series.",
        });
      }
    }

    const lockNow = params.decision === "approved" || isOfficial;
    const { error: charUpdateErr } = await admin
      .from("characters")
      .update({
        design_status: isOfficial ? "approved" : params.decision,
        identity_locked: lockNow,
        locked_at: lockNow ? nowIso : null,
      })
      .eq("user_id", params.ownerId)
      .eq("id", params.characterId);

    if (charUpdateErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update character approval lock: ${sanitizeSecrets(charUpdateErr.message)}`,
      });
    }

    const { data: appRow, error: appErr } = await admin
      .from("approvals")
      .insert({
        user_id: params.ownerId,
        project_id: params.projectId,
        character_id: params.characterId,
        approval_type: "stage4_character_design",
        status: params.decision,
        feedback_notes: params.feedbackNotes,
        decided_at: nowIso,
      })
      .select("id, status, feedback_notes, decided_at")
      .single();

    if (appErr || !appRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist Character Design approval: ${sanitizeSecrets(appErr?.message ?? "No row")}`,
      });
    }

    return {
      approval: {
        id: String(appRow.id),
        approvalType: "stage4_character_design",
        characterId: params.characterId,
        status: params.decision,
        feedbackNotes: String(appRow.feedback_notes ?? ""),
        decidedAt: typeof appRow.decided_at === "string" ? appRow.decided_at : nowIso,
      },
      characterLocked: lockNow,
    };
  }
}

export async function loadCreatePageSnapshot(ownerId: string): Promise<{
  series: SeriesSummaryRecord[];
  projects: ProjectSummaryRecord[];
}> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { series: [], projects: [] };

  const [seriesRes, projectsRes, episodesRes] = await Promise.all([
    supabase
      .from("series")
      .select("*")
      .eq("user_id", ownerId)
      .order("updated_at", { ascending: false })
      .limit(20),
    supabase
      .from("projects")
      .select("*")
      .eq("user_id", ownerId)
      .order("updated_at", { ascending: false })
      .limit(25),
    supabase
      .from("episodes")
      .select("id, project_id, episode_number, title")
      .eq("user_id", ownerId)
      .limit(50),
  ]);

  const series =
    !seriesRes.error && Array.isArray(seriesRes.data)
      ? seriesRes.data.map((r) => mapSeriesRow(r as Record<string, unknown>))
      : [];
  const sMap = new Map(series.map((s) => [s.id, s.title]));
  const eMap = new Map<string, { id: string; episodeNumber: number; title: string }>();
  if (!episodesRes.error && Array.isArray(episodesRes.data)) {
    for (const ep of episodesRes.data) {
      if (typeof ep.project_id === "string") {
        eMap.set(ep.project_id, {
          id: String(ep.id),
          episodeNumber: Number(ep.episode_number),
          title: String(ep.title),
        });
      }
    }
  }

  const projects =
    !projectsRes.error && Array.isArray(projectsRes.data)
      ? projectsRes.data.map((r) =>
          mapProjectRow(r as Record<string, unknown>, sMap, eMap)
        )
      : [];

  return { series, projects };
}

export async function loadCreativeReviewSnapshot(
  ownerId: string,
  requestedProjectId?: string | null
): Promise<CreativeReviewSnapshot> {
  const deepseekConfigured = Boolean(getDeepSeekConfig()?.apiKey);
  const { projects } = await loadCreatePageSnapshot(ownerId);

  const selectedProject =
    (requestedProjectId
      ? projects.find((p) => p.id === requestedProjectId)
      : null) ??
    projects[0] ??
    null;

  if (!selectedProject) {
    return {
      projects,
      selectedProject: null,
      currentScript: null,
      scriptVersionsCount: 0,
      researchSources: [],
      environments: [],
      characters: [],
      scenes: [],
      creativeApproval: null,
      characterApprovals: [],
      allCharactersApproved: true,
      costEstimate: null,
      deepseekConfigured,
    };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      projects,
      selectedProject,
      currentScript: null,
      scriptVersionsCount: 0,
      researchSources: [],
      environments: [],
      characters: [],
      scenes: [],
      creativeApproval: null,
      characterApprovals: [],
      allCharactersApproved: true,
      costEstimate: null,
      deepseekConfigured,
    };
  }

  const [scriptsRes, researchRes, envRes, charsRes, scenesRes, sbRes, appRes] =
    await Promise.all([
      supabase
        .from("scripts")
        .select("*")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("version", { ascending: false })
        .limit(10),
      supabase
        .from("research_sources")
        .select("*")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("environments")
        .select("*")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("created_at", { ascending: true }),
      selectedProject.seriesId && UUID_PATTERN.test(selectedProject.seriesId)
        ? supabase
            .from("characters")
            .select("*")
            .eq("user_id", ownerId)
            .or(`is_official_mascot.eq.true,series_id.eq.${selectedProject.seriesId}`)
            .order("is_official_mascot", { ascending: false })
        : supabase
            .from("characters")
            .select("*")
            .eq("user_id", ownerId)
            .eq("is_official_mascot", true),
      supabase
        .from("scenes")
        .select("*")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("scene_number", { ascending: true }),
      supabase
        .from("storyboards")
        .select("*")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("panel_order", { ascending: true }),
      supabase
        .from("approvals")
        .select("id, approval_type, character_id, status, feedback_notes, decided_at")
        .eq("user_id", ownerId)
        .eq("project_id", selectedProject.id)
        .order("created_at", { ascending: false }),
    ]);

  const scriptsList = !scriptsRes.error && Array.isArray(scriptsRes.data) ? scriptsRes.data : [];
  const rawScript = (scriptsList.find((s) => s.is_current) ?? scriptsList[0]) as
    | Record<string, unknown>
    | undefined;

  let currentScript: ScriptRecord | null = null;
  if (rawScript) {
    const firstDialogue =
      Array.isArray(rawScript.dialogue_json) &&
      rawScript.dialogue_json[0] &&
      typeof rawScript.dialogue_json[0] === "object"
        ? (rawScript.dialogue_json[0] as Record<string, unknown>)
        : null;
    const srcVal =
      rawScript.generation_source === "deepseek" ||
      rawScript.generation_source === "draft_template"
        ? rawScript.generation_source
        : (firstDialogue?.generationSource ?? rawScript.generation_source);
    const generationSource: ScriptRecord["generationSource"] =
      srcVal === "deepseek"
        ? "deepseek"
        : srcVal === "draft_template"
          ? "draft_template"
          : "manual";

    currentScript = {
      id: String(rawScript.id),
      projectId: selectedProject.id,
      version: Math.max(1, Math.round(toNum(rawScript.version, 1))),
      title: String(rawScript.title ?? selectedProject.title),
      hook: String(rawScript.hook ?? ""),
      storyOutline: String(rawScript.story_outline ?? ""),
      conflict: String(rawScript.conflict ?? ""),
      plotTwist: String(rawScript.plot_twist ?? ""),
      climax: String(rawScript.climax ?? ""),
      ending: String(rawScript.ending ?? ""),
      estimatedDurationSeconds: Math.round(
        toNum(rawScript.estimated_duration_seconds, selectedProject.targetDurationSeconds)
      ),
      isCurrent: Boolean(rawScript.is_current),
      generationSource,
      createdAt: String(rawScript.created_at ?? ""),
    };
  }

  const researchSources: ResearchSourceRecord[] =
    !researchRes.error && Array.isArray(researchRes.data)
      ? researchRes.data.map((r) => ({
          id: String(r.id),
          projectId: selectedProject.id,
          title: String(r.title ?? ""),
          sourceUrl: String(r.source_url ?? ""),
          publisher: String(r.publisher ?? ""),
          summary: String(r.summary ?? ""),
          keyFacts: Array.isArray(r.key_facts) ? r.key_facts.map(String) : [],
          verified: Boolean(r.verified),
        }))
      : [];

  const environments: EnvironmentRecord[] =
    !envRes.error && Array.isArray(envRes.data)
      ? envRes.data.map((e) => ({
          id: String(e.id),
          name: String(e.name ?? ""),
          architectureSpec: String(e.architecture_spec ?? ""),
          layoutSpec: String(e.layout_spec ?? ""),
          propsSpec: String(e.props_spec ?? ""),
          lightingSpec: String(e.lighting_spec ?? ""),
          colorPalette: String(e.color_palette ?? ""),
          cameraOrientationRules: String(e.camera_orientation_rules ?? ""),
        }))
      : [];

  const envNameById = new Map(environments.map((e) => [e.id, e.name]));

  const characters: CharacterBibleRecord[] =
    !charsRes.error && Array.isArray(charsRes.data)
      ? charsRes.data.map((c) => ({
          id: String(c.id),
          seriesId: typeof c.series_id === "string" ? c.series_id : null,
          slug: String(c.slug ?? ""),
          name: String(c.name ?? ""),
          isOfficialMascot: Boolean(c.is_official_mascot),
          role: String(c.role ?? "supporting"),
          description: String(c.description ?? ""),
          faceSpec: String(c.face_spec ?? ""),
          hairSpec: String(c.hair_spec ?? ""),
          eyeSpec: String(c.eye_spec ?? ""),
          bodyProportions: String(c.body_proportions ?? ""),
          outfitSpec: String(c.outfit_spec ?? ""),
          accessoriesSpec: String(c.accessories_spec ?? ""),
          personalitySpec: String(c.personality_spec ?? ""),
          accentColor: String(c.accent_color ?? "#E11D48"),
          designStatus:
            c.design_status === "approved" ||
            c.design_status === "pending_approval" ||
            c.design_status === "revision_requested"
              ? c.design_status
              : "draft",
          identityLocked: Boolean(c.identity_locked),
          lockedAt: typeof c.locked_at === "string" ? c.locked_at : null,
        }))
      : [];

  const sbByScene = new Map<
    string,
    SceneWithStoryboardsRecord["storyboards"]
  >();
  if (!sbRes.error && Array.isArray(sbRes.data)) {
    for (const p of sbRes.data) {
      const sid = String(p.scene_id);
      const list = sbByScene.get(sid) ?? [];
      list.push({
        id: String(p.id),
        panelOrder: Math.max(1, Math.round(toNum(p.panel_order, 1))),
        shotType: String(p.shot_type ?? ""),
        framingNotes: String(p.framing_notes ?? ""),
        actionDescription: String(p.action_description ?? ""),
      });
      sbByScene.set(sid, list);
    }
  }

  const scenes: SceneWithStoryboardsRecord[] =
    !scenesRes.error && Array.isArray(scenesRes.data)
      ? scenesRes.data.map((s) => {
          const id = String(s.id);
          const acting =
            s.acting_direction && typeof s.acting_direction === "object"
              ? (s.acting_direction as Record<string, unknown>)
              : {};
          const envId = typeof s.environment_id === "string" ? s.environment_id : null;
          return {
            id,
            sceneNumber: Math.max(1, Math.round(toNum(s.scene_number, 1))),
            title: String(s.title ?? ""),
            durationSeconds: Math.max(4, Math.min(15, Math.round(toNum(s.duration_seconds, 6)))),
            environmentName:
              (envId ? envNameById.get(envId) : null) ??
              (typeof acting.environmentName === "string" ? acting.environmentName : null),
            promptVisual: String(s.prompt_visual ?? ""),
            cameraDirection: String(s.camera_direction ?? ""),
            actingDirection: acting,
            dialogueLines: Array.isArray(s.dialogue_lines)
              ? (s.dialogue_lines as SceneWithStoryboardsRecord["dialogueLines"])
              : [],
            audioDirection:
              s.audio_direction && typeof s.audio_direction === "object"
                ? (s.audio_direction as Record<string, unknown>)
                : {},
            continuityNotes: String(s.continuity_notes ?? ""),
            inputMode: String(s.input_mode ?? "images"),
            status: String(s.status ?? "planned"),
            storyboards: sbByScene.get(id) ?? [],
          };
        })
      : [];

  const allApprovals: StageApprovalSummary[] =
    !appRes.error && Array.isArray(appRes.data)
      ? appRes.data
          .filter(
            (a) =>
              a.approval_type === "stage3_creative" ||
              a.approval_type === "stage4_character_design" ||
              a.approval_type === "stage5_production_start"
          )
          .map((a) => ({
            id: String(a.id),
            approvalType: a.approval_type as StageApprovalSummary["approvalType"],
            characterId: typeof a.character_id === "string" ? a.character_id : null,
            status:
              a.status === "approved" ||
              a.status === "revision_requested" ||
              a.status === "rejected"
                ? a.status
                : "pending",
            feedbackNotes: String(a.feedback_notes ?? ""),
            decidedAt: typeof a.decided_at === "string" ? a.decided_at : null,
          }))
      : [];

  const creativeApproval =
    allApprovals.find((a) => a.approvalType === "stage3_creative") ?? null;
  const characterApprovals = allApprovals.filter(
    (a) => a.approvalType === "stage4_character_design"
  );

  const nonMascotChars = characters.filter((c) => !c.isOfficialMascot);
  const allCharactersApproved = nonMascotChars.every(
    (c) => c.designStatus === "approved" && c.identityLocked
  );

  let costEstimate: CreativeReviewSnapshot["costEstimate"] = null;
  if (scenes.length > 0) {
    const mappedForPlan: CreativeSceneInput[] = scenes.map((s) => ({
      sceneId: s.id,
      sceneNumber: s.sceneNumber,
      title: s.title,
      durationSeconds: s.durationSeconds,
      promptVisual: s.promptVisual,
      cameraDirection: s.cameraDirection,
      environmentLock: s.environmentName ?? "",
      continuityNotes: s.continuityNotes,
      characterSlugs: [selectedProject.presenterSlug],
      dialogueCues: s.dialogueLines.map((d) => ({
        id: d.id,
        speakerSlug: d.speakerSlug,
        speakerName: d.speakerName,
        text: d.text,
        language: selectedProject.dialogueLanguage,
        startSec: d.startSec,
        endSec: d.endSec,
      })),
      audioDirection: {
        mood: String(s.audioDirection.mood ?? "cinematic"),
        bgmCue: String(s.audioDirection.bgmCue ?? ""),
        sfxCues: [],
        ambientCue: "",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        enabled: true,
        language: selectedProject.dialogueLanguage,
        position: "bottom_safe",
        speakerStyled: true,
        notes: "",
      },
    }));

    const planned = planEpisodeClips({
      runKey: selectedProject.id,
      targetDurationSeconds: selectedProject.targetDurationSeconds,
      exportResolution: selectedProject.targetResolution,
      scenes: mappedForPlan,
    });
    costEstimate = estimatePhase4ProductionCosts({
      clips: planned.clips,
      exportResolution: selectedProject.targetResolution,
      audioMode: "voice_bible_tts_mix",
    });
  }

  return {
    projects,
    selectedProject,
    currentScript,
    scriptVersionsCount: scriptsList.length,
    researchSources,
    environments,
    characters,
    scenes,
    creativeApproval,
    characterApprovals,
    allCharactersApproved,
    costEstimate,
    deepseekConfigured,
  };
}
