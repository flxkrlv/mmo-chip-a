# Gate 2.4 — техническое предложение (утверждено с сокращением): F038 draft UX; F035–F037 Deferred

**Статус:** утверждено с уточнениями. Код G2.4 ещё не изменён.
**База:** `75e82f9` (`integration/analog-re-wip`).
**Связанный план:** `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md`, Gate 2, пакет 2.4.

## 1. Цель и границы

G2.4 закрывает только **F038 — точечный draft UX в Die Viewer**:

- `DraftReadout` — readout размеров/координат активного черновика (rect / ruler; при необходимости cell rect);
- настраиваемый `rulerColor` с **сохранённым текущим дефолтом `#ffd966`**;
- DPR-масштабирование `RulerOverlay`;
- обратно совместимые расширения `PolyDraftOverlay` **только если они реально используются** в G2.4;
- проверка согласованности цвета ruler между UI и annotated image export (**без изменения текущего визуального стиля**);
- **никаких** новых веток `note:` / `analog:` в `useSelectionDelete`.

### F035–F037 — Deferred

Перенос `analogConductors.ts`, `analogShapeIds.ts`, `analogShapeActions.ts` и активация `analogRect`/`analogPoly` **не выполняются**. Причина: соответствующего UI/selection в Die Viewer нет, а свободное рисование техслоёв и электрические изменения не утверждены. В плане F035–F037 помечаются Deferred с этой причиной; библиотеки и тесты «на будущее» не добавляются.

Если для Circle/Text понадобится чистая геометрическая функция — она извлекается узко, под конкретное использование, отдельно от `analogShapeIds`/`analogShapeActions`.

Жёсткие ограничения:

- `analogRect` / `analogPoly`, `useAnalogDrawTool`, `activeAnalogLayer`, UI `analogLayers` остаются дормантными; никаких новых кнопок/оверлеев/selection/drag/edit для `analogLayers`.
- Не менять электрическую модель: extraction, netlist, ERC, N2N, connectivity, автослияние сетей, GDSII Export.
- Не переносить `mergeNetsTouchingConductors` и не добавлять автоматическое объединение сетей.
- Не менять `DieAnnotations` / `CellType` / `LayerShape`; новых полей и миграций нет.
- Не менять поведение существующих инструментов Die Viewer, кроме точечного F038 UX.
- F039/карандашные заметки не трогать: `noteText:`/`notePencil:`/`note:` не добавляются.

## 2. Текущее состояние (проверено по `75e82f9`)

- `frontend/src/components/dieViewer/DieViewerUI.tsx`: `DraftReadout` отсутствует; есть `CursorReadout`, `HoverReadout`, `ZoomReadout`.
- `DieViewerPage.tsx`: есть `shapeRectLive`, `cellRectLive`, `rulerDraftLive`, `rulerPendingLive`; `RectDraftOverlay` и `PolyDraftOverlay` уже рендерятся.
- `RulerOverlay.tsx`: цвета захардкожены (`#ffd966` обычный, `#ffffff` выбранный), prop `color` отсутствует, canvas не масштабируется по DPR.
- `PolyDraftOverlay.tsx`: только `points`, `previewStore`, `viewportStore`; цвет/толщина захардкожены.
- `preferences.ts`: `rulerColor` отсутствует; `netLabelColor`/`netLabelStepPx` уже есть из G2.7.
- `useSelectionDelete.ts`: обрабатывает `cell`, `anno`, `roi`, `ignore`, `traceRegion`, `traceBlockage`, `pin`, `guide`, `floorplan`, `net`; `analog`/`note:` не обрабатываются.
- `backend/src/mcp/annotatedRender.ts`: `RULER_COLOR = "#3159c7"`, `RULER_SELECTED = "#9dbbff"`. Это текущее поведение backend-рендера; Frontend default — `#ffd966`.

## 3. Изменения G2.4

### 3.1 `frontend/src/lib/color.ts`

- Чистая `lightenColor(hex: string, amount: number): string`.
- Вход `#rrggbb`; `amount` clamp `0..1`; невалидный вход/`amount` → исходный валидный `hex`, иначе `#ffffff`.
- Смешивание каждого канала с белым: `c + (255 - c) * amount`, округление.
- Тест `color.test.ts`: обычный цвет, `amount=0/1`, некорректная строка.

### 3.2 `rulerColor` и согласованность UI/экспорта

- `preferences.ts`: ключ `rulerColor: string`, **default `#ffd966`** (текущий вид UI сохраняется). Setter `setRulerColor`: только `/^#[0-9a-f]{6}$/i`, нормализация к нижнему регистру, иначе no-op. Добавить в `partialize`; миграция не нужна. Тест default/setter/partialize/старые prefs без ключа.
- UI/Die Viewer: `RulerOverlay` получает `color` из prefs; обычный цвет = `color`, выбранный = `lightenColor(color, 0.55)` вместо `#ffffff`; подписи используют тот же цвет.
- `SettingsPanel`: минимальный color input «Ruler color» рядом с существующими Net ID controls, без нового стиля.
- **Проверка согласованности с annotated image export:** исследовать, как backend `annotatedRender.ts` получает цвета линейки (MCP image/export идёт через backend и не читает frontend prefs). Зафиксировать фактические значения: UI default `#ffd966`, backend `#3159c7`/`#9dbbff`. В G2.4:
  - не менять backend default цвет без необходимости, чтобы не менять существующий вид MCP/annotated image;
  - проверить, можно ли/нужно ли прокидывать выбранный `rulerColor` в backend-запрос аннотированного рендера; если API/контракт этого не позволяет, не расширять backend молча, а задокументировать расхождение и проверить, что UI-цвет и экспортируемый цвет не смешиваются в одном артефакте;
  - если согласованность требует изменения контракта — вынести в отчёт и запросить решение до изменения backend.
- Итог проверки фиксируется в отчёте G2.4 с точными значениями и выводом.

### 3.3 `RulerOverlay.tsx`

- Опциональный prop `color?: string` (default `#ffd966`).
- DPR-масштабирование canvas как в `RectDraftOverlay`/`PolyDraftOverlay`: `canvas.width = round(clientWidth * dpr)`, `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`, формула шрифта/layout не меняется.
- `DieViewerPage` передаёт `color` через обычный selector prefs.

### 3.4 `DraftReadout` в `DieViewerUI.tsx`

- Экспортировать компонент с подпиской через `useLiveValue` на rect/ruler stores; показывает `x`, `y`, `w`, `h` и площадь для rect, длину для ruler; при `umPerPx > 0` — µm/µm²; без изменения API `RulerOverlay`/формата measurement.
- Вставить в существующий `StatusBar` рядом с `CursorReadout`/`ZoomReadout`; передать `shapeRectLive`, `rulerDraftLive`, `umPerPx`.
- `cellRectLive`: либо второй экземпляр, либо prop; выбирается минимальный вариант без дублирования логики. Если add-cell уже имеет свои подсказки — достаточно основного rect.
- Никаких новых LiveValue и изменений `useCellTool`/`useMultiWireTool`/`useUndoRedoHotkeys`.

### 3.5 `PolyDraftOverlay.tsx`

- Любые расширения (`color/fill/closed/widthPx/worldWidthPx/dashPreview`) добавляются **только если реально используются** новым кодом G2.4. Если все текущие вызовы используют defaults — файл не меняется.
- При добавлении: строго обратная совместимость, текущие вызовы в `DieViewerPage` получают прежний вид.

### 3.6 `useSelectionDelete.ts`

- Без изменений: **не добавлять** `note:` и `analog:`/`<layer>:<shapeId>`.

## 4. Влияние на подсистемы

| Подсистема | Влияние G2.4 | Проверка |
|---|---|---|
| `shared/src/types.ts` | нет | diff пуст |
| `DieAnnotations`/`CellType` JSON | нет | fixture round-trip |
| Extraction/netlist/ERC/N2N | нет | существующие тесты, fixture smoke |
| Автослияние сетей | запрещено; `mergeNetsTouchingConductors` отсутствует | grep |
| GDSII Export | нет изменений | `gdsExport.test.ts` |
| Annotated render/MCP | только проверка согласованности ruler color; backend меняется только при отдельном согласовании | `mcp.test.ts` |
| Die Viewer | `DraftReadout`, `rulerColor`, DPR canvas, при необходимости `PolyDraftOverlay` props | targeted tests + smoke |
| UI `analogLayers` | дормантно | diff без analog-инструментов |

## 5. Тесты и проверки

- Unit: `color.test.ts`, prefs `rulerColor` (default `#ffd966`, invalid setter, old prefs), pure readout logic / DOM smoke.
- Регрессия: `npm test -w frontend`, `npx tsc --noEmit -p frontend/tsconfig.json`, `npm run build`, `npm test -w backend`, fixture regeneration/ZIP round-trip, Die Viewer/Cell RE/Merge Cells smoke, сравнение netlist/ERC/N2N/GDS вывода на fixture.
- `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md` обновляется после выполнения.

## 6. Утверждённые решения

- [x] F038 в сокращённом объёме §3; `rulerColor` default `#ffd966`; без `note:`/`analog:` delete.
- [x] F035–F037 Deferred; `analogConductors.ts`, `analogShapeIds.ts`, `analogShapeActions.ts` не переносятся.
- [x] `PolyDraftOverlay` расширять только при реальном использовании.
- [x] Проверить согласованность ruler color UI/annotated export без смены стиля по умолчанию.
- [x] Электрическая модель, автослияние и `analogLayers`-UI не меняются.
