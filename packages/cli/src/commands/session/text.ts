import { getGlobalLocale } from "../../tui/i18n/tui-namespace.js";

export function sessionText(english: string, chinese: string): string {
  return getGlobalLocale().startsWith("zh") ? chinese : english;
}
