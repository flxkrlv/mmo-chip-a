import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { ImagesWorkspaceTabs } from "./ImagesWorkspaceTabs";

function render(active: "library" | "workspace", entry: string): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [entry] },
      createElement(ImagesWorkspaceTabs, { active, dieId: "die-1" })
    )
  );
}

describe("ImagesWorkspaceTabs", () => {
  it("renders the two grouped tabs and marks the active route", () => {
    const library = render("library", "/images?die=die-1");
    expect(library.match(/role="tab"/g)).toHaveLength(2);
    expect(library.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(library).toContain('aria-selected="true"');

    const workspace = render("workspace", "/workspace?die=die-1");
    expect(workspace.match(/role="tab"/g)).toHaveLength(2);
    expect(workspace.match(/aria-selected="true"/g)).toHaveLength(1);
  });
});
