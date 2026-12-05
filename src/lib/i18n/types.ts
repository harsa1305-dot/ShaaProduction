export type UiLanguage = "id" | "en";

export const UI_LANG_COOKIE = "shaa_ui_lang";

export function normalizeUiLanguage(value: string | null | undefined): UiLanguage {
  return value === "en" ? "en" : "id";
}
