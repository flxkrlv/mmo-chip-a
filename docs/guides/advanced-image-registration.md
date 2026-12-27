# Advanced Image Registration (Workspace → Align)

This guide explains what the advanced image registration workbench does and how
to use it. It covers the **Align** tab in **Workspace**: registering a moving
microscope image to a reference image with native-pixel landmarks, fitting and
applying a registration model, checking the result in comparison views and
exporting a registered PNG without modifying the originals.

For the underlying math, coordinate contract and session schema, see the
[design contract](../design/ADVANCED_IMAGE_REGISTRATION.md). For measured
accuracy and E2E evidence, see the
[final report](../reports/advanced-image-registration-report.md) and
[benchmarks](../reports/advanced-image-registration-benchmarks.md). The same
workflow is also part of the main [user guide](../user-guide.md#align) and the
[Russian user guide](../user-guide.ru.md#align).

## What it does

- **Non-destructive registration.** Originals and project library assets never
  change. Registration results are saved as a new registered PNG copy with
  provenance, and can optionally be added to **Die Viewer** as an overlay
  source.
- **Two interaction modes.** **Auto** is the split/compare workbench described
  here and is the default for new sessions. **Manual** restores the classic
  single-canvas registration UI. Older schema v1 sessions open in Manual mode.
- **Native landmark coordinates.** Every control point is stored in native
  source-image pixels (`(i + 0.5, j + 0.5)` pixel centres). Zooming and panning
  never change stored coordinates.
- **Model lifecycle.** A selected model spec, a fitted draft and an applied
  model are tracked separately. Preview and diagnostics use a non-stale draft,
  otherwise the applied model, otherwise the legacy base similarity. Export
  uses only the applied model (or the legacy base similarity when no model is
  applied) and never a draft.

## Quick start

1. Open **Workspace** (`Shift+7`), choose a project and pick **Align**.
2. Add a reference image and a moving image from the project or global image
   library. The first added source becomes the reference and the second becomes
   the moving image.
3. In **Auto** mode, the centre opens in **Split** view: **Reference** on the
   left and **Moving** on the right. Each pane has fit, `1:1`, wheel zoom at the
   cursor and pan (drag, or `Space` + drag).
4. Click **Add pair**, then click a feature on one image and the same feature on
   the other image. Placement stays active for continuous pairs from either
   side. Completing a pair fits the panes to the images; placing only the first
   (pending) half keeps your current pan/zoom.
5. In **Control points**, give reliable landmarks the **Fit** role and keep
   validation landmarks as **Check**. **Disabled** points are ignored.
6. In **Model & Fit**, choose a model and run **Fit / Calculate**. Review the
   draft diagnostics, then click **Apply** to commit it as the **Applied
   model**.
7. Check the result in **Split** or **Compare** and in **Diagnostics**.
8. In **Output**, choose the frame, interpolation, background and size limit,
   then click **Save registered copy**. On the result banner, optionally click
   **Add to Die Viewer** to import the registered PNG as a new overlay source.

## Modes and split navigation

The Align toolbar has a **Manual / Auto** switch. Switching modes keeps control
points, display/export settings and the selected model, and the same session
can contain work saved from either mode.

In **Auto** mode, the **Split navigation** selector controls how the two panes
move:

- **Linked (full sync)** — scale and X/Y offsets are synchronized; pan, wheel,
  fit and `1:1` copy the active pane to the other pane.
- **Independent** — each pane navigates on its own.
- **Overlay check** — switches to **Compare** with the **Overlay** comparison
  mode active, so the blend slider works as a transparent overlay check.

The cursor chip shows native coordinates. Enable **Loupe magnifier** to inspect
pixels under the cursor.

## Control points

- **Place pairs.** Click **Add pair**, then click one side and the opposite
  side. You can start from either pane. `Esc` first cancels a pending half,
  then stops placing, then clears the selection.
- **Edit values.** In the **Control points** table, edit reference and moving
  X/Y coordinates directly.
- **Roles.** **Fit** points solve the model, **Check** points are held out for
  validation, and **Disabled** points are ignored.
- **Find and organize.** Search, filter by role, sort, and show or hide markers.
- **Move and fix.** Select markers on the canvas or in the table, drag them, or
  nudge the selected point on the **Ref** or **Move** side (arrow keys move
  1 px, `Shift` + arrows move 10 px). Delete selected points from the table or
  the selected-point panel.
- **Import/export.** Import and export control points as CSV or JSON
  (`mmo-chip-control-points`). The storage limit is 512 pairs; imports can be
  merged and report invalid or overflowing rows.
- **Undo/redo.** `Ctrl+Z` / `Ctrl+Shift+Z` (and `Ctrl+Y` for redo) cover point
  edits, fit application, reset and revert. Shortcuts are ignored while typing
  in fields or dialogs.

## Models, fit and apply

Supported models in **Model & Fit**:

- **Global:** Translation, Similarity, Affine, Homography.
- **Nonlinear:** Polynomial 2, Polynomial 3, Thin-plate spline (TPS),
  Piecewise affine (Delaunay).

Model-specific options include **Allow reflection** for similarity, **TPS
smoothing** for thin-plate splines and **Clamp outside control hull** for
piecewise affine.

The fit lifecycle is explicit:

- **Fit / Calculate** fits the selected model on **Fit**-role points and
  creates a **Draft (not applied)** showing fit and check RMS.
- **Apply** commits the draft as the **Applied model**.
- **Discard** drops a draft.
- **Reset correction** removes the applied model; **Revert to base** clears it
  and returns the selector to similarity.
- If fit-role points change after fitting or applying, a stale warning appears.
  A stale draft is never previewed; a stale applied model is still previewed
  and exported with a warning until you refit or reset.

## Diagnostics and comparison

- **Diagnostics** reports residual RMSE, mean, median, max and P95 in reference
  pixels, with separate **Fit RMS** and **Check RMS** plus fit/check/disabled
  counts. Without pixel calibration distances stay in reference pixels; µm
  appears only when calibrated.
- Enable **Leave-one-out cross-validation** for LOO RMS. The panel also shows
  local-scale range, extrapolated/foldover sample counts, reflection reporting
  and warnings such as missing check points, local scale distortion or high
  residual.
- **Compare models** fits all built-in models on the current fit points and
  lists Fit RMS, Check RMS and RMSE. **Use** only patches the selected model.
- **Deformation grid** and **Residual vectors** overlay diagnostics on the
  preview (the grid is reference-pane-only in split view).

**Compare** view supports seven comparison modes: **Overlay** (adjustable
**Blend**), **Difference**, **Side by side**, **Checkerboard** (adjustable
**Checker cell**), **Swipe** (drag the divider or set position), **Blink**
(interval; hold `B` on the focused preview to freeze the after frame) and
**Before / after**. **Grayscale** and **Invert** are display-only filters.
Side-by-side ignores pan/zoom. These settings are saved in the session.

## Base transform and NCC

**Base transform** remains available in Auto mode: numeric `dx`, `dy`,
rotation, scale, pivot, **Flip X** / **Flip Y**, **Reset**, **Inverse**,
**Fit to ref**, nudge arrows and the drag/scale/rotate gizmo. The formula is
`T(p) = pivot + scale * R(rot) * (p - pivot) + (dx, dy)`.

**Auto-align (NCC)** reports `dx`, `dy`, rotation, scale, score, elapsed time
and confidence; review it and click **Apply to transform**. NCC updates only
the legacy base similarity transform: it never deletes landmarks and preserves
the selected/applied registration model.

## Output and limits

- **Frame.** **Reference frame (1:1)** is the default for new sessions and
  produces reference-sized pixels with transparency outside the moving image.
  **Moving bounds (legacy)** is retained for older sessions.
- **Rendering.** Choose interpolation (**Nearest**, **Bilinear** or
  **Bicubic**), **Band rows**, **Tile size** and background (**Transparent**,
  black, white or custom). The panel shows the output size and the effective
  **Export model** (never a draft).
- **Save registered copy.** The full-resolution moving image is rendered
  server-side in bands through the applied model and archived in the project
  library as `*.registered.png` with provenance (session, source assets,
  model/parameters, frame, interpolation, dimensions, renderer version), plus a
  download.
- **Limits.** Registered output is limited to **32,768 px per side and 160 MP**,
  matching the Photo Stitch ceiling; source images are limited to 16,384 px per
  side. Limits are enforced by the backend before allocation.
- **Add to Die Viewer.** On the result banner, **Add to Die Viewer** inserts the
  archived registered PNG as a new overlay source in Die Viewer. This is
  non-destructive: the base image, originals and project library asset stay
  untouched.

## Manual mode

Click **Manual** in the Align toolbar to restore the classic single-canvas
surface: a single canvas with **Overlay**, **Side-by-side** and **Difference**
previews, a moving-opacity blend slider, fit view / zoom, and a transform gizmo
for moving, scaling, rotating and moving the pivot. The right sidebar shows:

- **Transform (moving to reference)** with numeric fields, flips and reset;
- **Control points** with a numeric list (`Add pair`, edit moving/reference
  X/Y, delete) and **Fit transform from points** (fits all listed pairs and
  shows method and RMS);
- **Automatic alignment (NCC)** with **Apply to transform**;
- **Output** with **Save registered copy**.

Canvas drag gestures commit one undo step, and `Ctrl+Z` / `Ctrl+Shift+Z` share
the workspace history. Manual mode previews and exports the legacy base
transform (no landmark model is applied); switching to **Auto** carries the
control points into the workbench.

## Sessions

Sessions saved from the workspace toolbar record `schemaVersion: 2`,
`alignmentMode` (`auto` or `manual`; new sessions default to `auto`),
control-point roles, selected and applied models, display/compare settings
(including `splitNavigation` and the legacy `linkedNavigation` flag) and export
configuration. Older schema v1 sessions load safely in Manual mode with the
legacy similarity transform, moving-bounds export and all points as Fit; the
manifest stays backward compatible.
