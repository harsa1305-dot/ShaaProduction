import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { cache } from "react";
import { getSupabaseAdminConfig, getSupabasePublicConfig } from "@/lib/env";

/**
 * Server-side Supabase client bound to the authenticated owner's cookies.
 * Deduplicated per SSR request via `React.cache()` so multiple repository calls
 * share a single cookie-bound client (zero cross-request sharing).
 * Uses SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY (respecting RLS!).
 * Never requires NEXT_PUBLIC_* environment variables.
 */
export const createSupabaseServerClient = cache(
  async (): Promise<SupabaseClient | null> => {
    const config = getSupabasePublicConfig();
    if (!config) return null;

    const cookieStore = await cookies();

    return createServerClient(config.url, config.publishableKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // Called inside a Server Component where setting cookies is disallowed.
            // proxy.ts refreshes cookies on every request.
          }
        },
      },
    });
  }
);

let cachedAdminKey: string | null = null;
let cachedAdminClient: SupabaseClient | null = null;

/**
 * Server-ONLY admin client using SUPABASE_SECRET_KEY.
 * Stateless (`persistSession: false`), safely reused across calls with identical
 * `url + secretKey` to avoid repeated client instantiation overhead.
 * STRICTLY NEVER import or pass this to any Client Component.
 * Used only for owner-verification diagnostics, storage bucket verification,
 * and server-side administrative maintenance.
 */
export function createSupabaseAdminClient(): SupabaseClient | null {
  const config = getSupabaseAdminConfig();
  if (!config) return null;

  const cacheKey = `${config.url}::${config.secretKey}`;
  if (cachedAdminClient && cachedAdminKey === cacheKey) {
    return cachedAdminClient;
  }

  const client = createClient(config.url, config.secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedAdminKey = cacheKey;
  cachedAdminClient = client;
  return client;
}
