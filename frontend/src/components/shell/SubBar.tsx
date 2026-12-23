import type { ReactNode } from "react";

type Props = {
  children?: ReactNode;
  right?: ReactNode;
};

/** Sub-toolbar row. It wraps onto a second line instead of scrolling: a
 *  horizontal scrollbar under the toolbar is unusable on a touchpad and hides
 *  options that users expect to see. Only the outer edge gets a border, so a
 *  wrapped second row has no divider line through the middle. */
export function SubBar({ children, right }: Props) {
  return (
    <div
      style={{
        minHeight: 38,
        borderBottom: "1px solid var(--l2)",
        background: "var(--card)",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        alignContent: "center",
        padding: "2px 8px",
        gap: 4,
        flex: "0 0 auto"
      }}
    >
      {children}
      {right && (
        <div style={{ flex: "0 0 auto", display: "flex", flexWrap: "wrap", alignItems: "center", marginLeft: "auto" }}>
          {right}
        </div>
      )}
    </div>
  );
}

export function ToolDivider() {
  return <div style={{ width: 1, height: 18, background: "var(--l2)", margin: "0 4px" }} />;
}
