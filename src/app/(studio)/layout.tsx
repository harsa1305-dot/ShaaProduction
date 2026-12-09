import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { StudioShell } from "@/components/StudioShell";
import { detectRuntimeEnvironment } from "@/lib/env";
import { getServerI18n } from "@/lib/i18n/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
  verifyRegisteredOwnerOrBootstrap,
} from "@/lib/supabase/studio-service";

export default async function StudioProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  const owner = await requireOwnerSession();
  const [bootstrap, settings] = await Promise.all([
    verifyRegisteredOwnerOrBootstrap(owner),
    getOwnerStudioSettings(owner.id),
  ]);

  if (!bootstrap.ownerAllowed) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    const errParam =
      bootstrap.errorCode === "owner_conflict" ? "owner_mismatch" : "bootstrap_failed";
    redirect(`/login?error=${errParam}`);
  }

  const { lang, t } = await getServerI18n(
    bootstrap.migrated ? settings.uiLanguage : undefined
  );

  const runtimeEnvironment = detectRuntimeEnvironment();

  return (
    <StudioShell
      ownerEmail={owner.email}
      ownerDisplayName={owner.displayName}
      lang={lang}
      runtimeEnvironment={runtimeEnvironment}
      brand={t.brand}
      nav={t.nav}
    >
      {children}
    </StudioShell>
  );
}
