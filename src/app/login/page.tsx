import { getSupabasePublicConfig } from "@/lib/env";
import { getServerI18n } from "@/lib/i18n/server";
import { LoginForm } from "@/components/LoginForm";

interface LoginPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const { lang, t } = await getServerI18n();
  const supabaseConfigured = Boolean(getSupabasePublicConfig());

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-12">
      <LoginForm
        dict={t}
        lang={lang}
        supabaseConfigured={supabaseConfigured}
        nextPath={params.next}
        initialError={params.error}
      />
    </main>
  );
}
