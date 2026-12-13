import { cache } from "react";
import {
  SpendingControlsService,
  UNLIMITED_OWNER_SPENDING_CONTROLS,
  type SaveSpendingControlsResult,
  type SpendingControlConfig,
  type SpendingControlsStore,
  type SpendingControlUpdateInput,
  type UserSettingsSpendingRow,
} from "./spending-controls";

/**
 * Non-enforcing store retained for module/type compatibility.
 * Owner spending is unlimited (zero per-job or monthly caps enforced);
 * existing `public.user_settings` columns and `public.cost_records` remain untouched.
 */
export class SupabaseSpendingControlsStore implements SpendingControlsStore {
  async loadForOwner(ownerId: string): Promise<{
    schemaReady: boolean;
    available: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }> {
    void ownerId;
    return {
      schemaReady: true,
      available: true,
      row: null,
    };
  }

  async saveForOwner(
    ownerId: string,
    config: SpendingControlConfig
  ): Promise<{
    persisted: boolean;
    schemaReady: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }> {
    void ownerId;
    void config;
    return {
      persisted: true,
      schemaReady: true,
      row: null,
    };
  }
}

export function createServerSpendingControlsService(
  envSource?: Record<string, string | undefined>
): SpendingControlsService {
  return new SpendingControlsService({
    store: new SupabaseSpendingControlsStore(),
    envSource,
  });
}

export const loadOwnerSpendingControls = cache(
  async (ownerId: string): Promise<SpendingControlConfig> => {
    void ownerId;
    return { ...UNLIMITED_OWNER_SPENDING_CONTROLS };
  }
);

export async function saveOwnerSpendingControls(
  ownerId: string,
  input?: SpendingControlUpdateInput
): Promise<SaveSpendingControlsResult> {
  const service = createServerSpendingControlsService();
  return service.save(ownerId, input);
}
