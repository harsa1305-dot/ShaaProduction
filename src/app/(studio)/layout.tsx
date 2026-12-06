import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { StudioShell } from "@/components/StudioShell";
import { getServerI18n } from "@/lib/i18n/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  bootstrapOwnerStudioData,
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export default async function StudioProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  const owner = await requireOwnerSession();
  const bootstrap = await bootstrapOwnerStudioData(owner);

  if (!bootstrap.ownerAllowed) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    const errParam =
      bootstrap.errorCode === "owner_conflict" ? "owner_mismatch" : "bootstrap_failed";
    redirect(`/login?error=${errParam}`);
  }

  const settings = await getOwnerStudioSettings(owner.id);
  const { lang, t } = await getServerI18n(
    bootstrap.migrated ? settings.uiLanguage : undefined
  );

  return (
    <StudioShell
      ownerEmail={owner.email}
      ownerDisplayName={owner.displayName}
      lang={lang}
      dict={t}
    >
      {children}
    </StudioShell>
  );
}
