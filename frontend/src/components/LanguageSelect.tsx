import { useI18n } from "../i18n/useI18n";

/**
 * Compact language picker bound to the persisted preference. Options come
 * from the i18n registry, so runtime-registered languages appear here too.
 */
export function LanguageSelect({ compact = false }: { compact?: boolean }) {
  const { language, setLanguage, languages, t } = useI18n();
  const label = t("common:language.label");
  return (
    <label
      title={label}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 11,
        color: "var(--ink2)"
      }}
    >
      {!compact && <span>{label}</span>}
      <select
        aria-label={label}
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
        className="input"
        style={{
          height: 22,
          padding: "0 4px",
          fontSize: 10.5,
          background: "var(--card)",
          color: "var(--ink)",
          border: "1px solid var(--l2)",
          borderRadius: 3,
          cursor: "pointer"
        }}
      >
        {languages.map((meta) => (
          <option key={meta.code} value={meta.code}>
            {meta.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
