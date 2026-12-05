import { cookies } from "next/headers";
import { getDictionary } from "./dictionaries";
import { normalizeUiLanguage, UI_LANG_COOKIE, type UiLanguage } from "./types";

export async function getServerUiLanguage(dbOverride?: string | null): Promise<UiLanguage> {
  if (dbOverride === "id" || dbOverride === "en") {
    return dbOverride;
  }
  const cookieStore = await cookies();
  const fromCookie = cookieStore.get(UI_LANG_COOKIE)?.value;
  return normalizeUiLanguage(fromCookie);
}

export async function getServerI18n(dbOverride?: string | null) {
  const lang = await getServerUiLanguage(dbOverride);
  return {
    lang,
    t: getDictionary(lang),
  };
}
