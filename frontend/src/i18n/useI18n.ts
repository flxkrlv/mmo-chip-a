import { useCallback, useEffect, useMemo } from "react";
import { usePreferences } from "../state/preferences";
import {
  applyLanguageToDocument,
  getLanguages,
  translate,
  type TranslationKey,
  type TranslationParams
} from "./index";

export type TFunction = (
  key: TranslationKey | string,
  params?: TranslationParams
) => string;

export function useI18n() {
  const language = usePreferences((state) => state.language);
  const setLanguage = usePreferences((state) => state.setLanguage);

  useEffect(() => {
    applyLanguageToDocument(language);
  }, [language]);

  const t = useCallback(
    (key: TranslationKey | string, params?: TranslationParams) =>
      translate(language, key, params),
    [language]
  );

  const languages = useMemo(() => getLanguages(), [language]);

  return { language, setLanguage, t, languages };
}
