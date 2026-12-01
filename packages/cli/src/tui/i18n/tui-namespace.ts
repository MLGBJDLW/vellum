/**
 * TUI i18n Namespace Hook
 *
 * Provides internationalization support for TUI components.
 * Wraps the translation system with the 'tui' namespace for type-safe access.
 *
 * @module tui/i18n/tui-namespace
 */

import { useCallback, useMemo, useSyncExternalStore } from "react";
import EN_TRANSLATIONS from "./locales/en/tui.json" with { type: "json" };
import ZH_TRANSLATIONS from "./locales/zh/tui.json" with { type: "json" };
import type { TranslationFunction, UseTUITranslationReturn } from "./types.js";

/**
 * Available locales and their translations.
 */
const TRANSLATIONS: Record<string, Record<string, unknown>> = {
  en: EN_TRANSLATIONS,
  zh: ZH_TRANSLATIONS,
};

/**
 * List of available locale codes.
 */
const AVAILABLE_LOCALES = Object.keys(TRANSLATIONS) as readonly string[];

/**
 * Default locale when none is specified.
 */
const DEFAULT_LOCALE = "en";

/**
 * Global locale state for the application.
 * In a full implementation, this would be managed by a context provider.
 */
let globalLocale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();
function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Get a nested value from an object using dot notation.
 *
 * @param obj - The object to traverse
 * @param path - Dot-notation path (e.g., "status.model")
 * @returns The value at the path, or undefined if not found
 */
function getNestedValue(obj: Record<string, unknown>, path: string): string | undefined {
  const keys = path.split(".");
  let current: unknown = obj;

  for (const key of keys) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }

  return typeof current === "string" ? current : undefined;
}

/**
 * Interpolate variables in a translation string.
 *
 * @param template - The translation template with {{variable}} placeholders
 * @param values - Object containing variable values
 * @returns Interpolated string
 *
 * @example
 * interpolate("Mode: {{mode}}", { mode: "NORMAL" }) // → "Mode: NORMAL"
 */
function interpolate(template: string, values?: Record<string, string | number>): string {
  if (!values) return template;

  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    return value !== undefined ? String(value) : `{{${key}}}`;
  });
}

/**
 * Create a translation function for a specific locale.
 *
 * @param locale - The locale to use
 * @returns Translation function
 */
function createTranslationFunction(locale: string): TranslationFunction {
  const translations = TRANSLATIONS[locale] ?? TRANSLATIONS[DEFAULT_LOCALE];
  const fallback = TRANSLATIONS[DEFAULT_LOCALE];

  return (key: string, options?: Record<string, string | number>): string => {
    // Try current locale first
    let value = translations ? getNestedValue(translations, key) : undefined;

    // Fall back to default locale if not found
    if (value === undefined && fallback) {
      value = getNestedValue(fallback, key);
    }

    // Return key if no translation found
    if (value === undefined) {
      return key;
    }

    // Interpolate any variables
    return interpolate(value, options);
  };
}

/**
 * Hook for accessing TUI translations.
 *
 * Provides a type-safe translation function scoped to the 'tui' namespace.
 * Includes locale management and fallback support.
 *
 * @returns Translation utilities for TUI components
 *
 * @example
 * ```tsx
 * function StatusBar() {
 *   const { t } = useTUITranslation();
 *
 *   return (
 *     <Box>
 *       <Text>{t('status.model')}: GPT-4</Text>
 *       <Text>{t('vim.modeIndicator', { mode: 'NORMAL' })}</Text>
 *     </Box>
 *   );
 * }
 * ```
 *
 * @example
 * ```tsx
 * function LanguageSwitcher() {
 *   const { locale, changeLocale, availableLocales } = useTUITranslation();
 *
 *   return (
 *     <Select
 *       value={locale}
 *       onChange={(value) => changeLocale(value)}
 *       options={availableLocales.map(l => ({ label: l, value: l }))}
 *     />
 *   );
 * }
 * ```
 */
export function useTUITranslation(): UseTUITranslationReturn {
  // Local state to trigger re-renders on locale change
  const locale = useSyncExternalStore(subscribeLocale, getGlobalLocale, getGlobalLocale);

  // Create memoized translation function
  const t = useMemo(() => createTranslationFunction(locale), [locale]);

  // Check if locale is available
  const isLocaleAvailable = useCallback((checkLocale: string) => {
    return AVAILABLE_LOCALES.includes(checkLocale);
  }, []);

  return {
    t,
    locale,
    changeLocale: setGlobalLocale,
    isLocaleAvailable,
    availableLocales: AVAILABLE_LOCALES,
  };
}

/**
 * Set the global locale without using the hook.
 * Useful for initialization before React renders.
 *
 * @param locale - The locale to set
 */
export function setGlobalLocale(locale: string): void {
  if (locale !== globalLocale && AVAILABLE_LOCALES.includes(locale)) {
    globalLocale = locale;
    for (const listener of listeners) listener();
  }
}

/**
 * Get the current global locale.
 *
 * @returns Current locale code
 */
export function getGlobalLocale(): string {
  return globalLocale;
}

/**
 * Get a translation directly without using the hook.
 * Useful for non-React code or server-side rendering.
 *
 * @param key - Translation key
 * @param options - Interpolation values
 * @returns Translated string
 */
export function translate(key: string, options?: Record<string, string | number>): string {
  const t = createTranslationFunction(globalLocale);
  return t(key, options);
}

/** Preserve supplied descriptions for extensions and untranslated commands. */
export function commandDescription(
  command: { name: string; kind: string; description: string },
  locale = globalLocale
): string {
  const dict = TRANSLATIONS[locale];
  return command.kind === "builtin" && dict
    ? (getNestedValue(dict, `commands.descriptions.${command.name}`) ?? command.description)
    : command.description;
}

/** Preserve contributed lesson and tip text when the current locale has no translation. */
export function guideText(
  id: string,
  field: "title" | "content" | "description" | "hint",
  fallback: string
): string {
  const key = `guide.${id}.${field}`;
  const value = translate(key);
  return value === key ? fallback : value;
}
