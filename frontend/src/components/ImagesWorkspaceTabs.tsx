import { useNavigate } from "react-router-dom";
import { useI18n } from "../i18n/useI18n";

type Props = {
  active: "library" | "workspace";
  dieId: string | null;
};

/**
 * Shared sub-navigation for the single Images top-level tab. The two routes
 * stay addressable (`/images` and `/workspace`) while the TopBar shows one
 * context; switching preserves the active project in `?die=`.
 */
export function ImagesWorkspaceTabs({ active, dieId }: Props) {
  const navigate = useNavigate();
  const { t } = useI18n();

  const go = (target: "library" | "workspace") => {
    if (target === active) return;
    const path = target === "library" ? "/images" : "/workspace";
    navigate(dieId ? `${path}?die=${encodeURIComponent(dieId)}` : path);
  };

  return (
    <div
      className="row"
      role="tablist"
      aria-label={t("shell:tabs.images")}
      style={{
        gap: 0,
        padding: "6px 12px",
        borderBottom: "1px solid var(--l1)",
        background: "var(--panel)",
        flex: "0 0 auto"
      }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active === "library"}
        className={"btn sm" + (active === "library" ? " on" : "")}
        onClick={() => go("library")}
      >
        {t("shell:tabs.images")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={active === "workspace"}
        className={"btn sm" + (active === "workspace" ? " on" : "")}
        onClick={() => go("workspace")}
      >
        {t("shell:tabs.workspace")}
      </button>
    </div>
  );
}
