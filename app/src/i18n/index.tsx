// Translations: lang_CH_TW.ts (source) and lang_EN.ts. Use `t("key", { n: 3 })`
// anywhere; components that must redraw when the language changes call `useLang()`.
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { lang_CH_TW, type Key } from "./lang_CH_TW";
import { lang_EN } from "./lang_EN";

export type Lang = "zh_TW" | "en";
export type { Key };

const DICTS: Record<Lang, Record<Key, string>> = { zh_TW: lang_CH_TW, en: lang_EN };
const LOCALES: Record<Lang, string> = { zh_TW: "zh-TW", en: "en-US" };

/** The system language: Chinese gets 繁體中文, anything else English. */
const detect = (): Lang => (navigator.language.toLowerCase().startsWith("zh") ? "zh_TW" : "en");

/** The saved setting ("" or unknown = follow the system). */
export const resolveLang = (saved: string | null | undefined): Lang =>
  saved === "zh_TW" || saved === "en" ? saved : detect();

let current: Lang = detect();

export function t(key: Key, params?: Record<string, string | number>): string {
  const text = DICTS[current][key];
  return params ? text.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m)) : text;
}

/** BCP 47 tag of the current language, for Intl / toLocale*String. */
export const locale = () => LOCALES[current];

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: current, setLang: () => {} });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, set] = useState<Lang>(current);
  const setLang = useCallback((l: Lang) => {
    current = l; // before the re-render, so t() already answers in the new language
    set(l);
  }, []);
  return <Ctx.Provider value={{ lang, setLang }}>{children}</Ctx.Provider>;
}

export const useLang = () => useContext(Ctx);
