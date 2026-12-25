# Gate 2.5–2.6 — техническое предложение (утверждено с уточнениями): Circle Tool в Cell RE и Text Tool + native GDSII TEXT

**Статус:** утверждено с уточнениями. Пакеты G2.5 и G2.6 завершены (`8e899f7`, коммит G2.6 в текущей ветке); KLayout-валидация — `docs/reports/gate2-text-klayout-validation.md`.
**База:** `75e82f9` (`integration/analog-re-wip`).
**Связанные документы:** `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md`, `docs/reports/gdsii-core-audit.md`, `docs/reports/gate2-geometry-proposal.md`.

## 1. Цель и границы

Два отдельных логических пакета, каждый — отдельный коммит:

- **G2.5 — Circle Tool в Cell RE.** Инструмент построения окружности на существующем `LayerCircle`.
- **G2.6 — Text Tool в Cell RE и native GDSII TEXT.** Отдельная коллекция `CellType.texts`, редактор в Cell RE, отображение текстов в Die Viewer, запись настоящих GDSII `TEXT` в существующий `gdsWriter.ts`/`gdsExport.ts`.

Общие ограничения:

- Не использовать contributor-модель `gdsText:`/`LayerPoint.customName`; не переносить `gdsText.ts`, `GdsTextPopover.tsx`, `GdsTextPreviewOverlay.tsx`, отдельный GDS-экспорт.
- Единственный физический масштаб — существующий `umPerPx`; никакой независимой `heightPx` в схеме.
- Не менять `LayerShape`, `CellLayers`, extraction, netlist, ERC, N2N, connectivity, электрическую модель. Тексты не являются физической геометрией и исключаются из extraction/netlist/ERC/N2N.
- Сохранить текущий UI/стиль Cell RE; без редизайна и новых тем.
- После каждого пакета: backend/frontend tests, typecheck, production build, fixture regeneration, ZIP round-trip, old projects, undo/redo, clipboard, Cell RE, Die Viewer, Merge Cells, extraction, ERC, N2N, GDSII Export. Для Text доказать неизменность электрических результатов; для проектов без Text — неизменность GDSII output, кроме мест, где пакет осознанно затрагивает экспорт.

## 2. Текущее состояние (по `75e82f9`)

- `shared/src/types.ts`: `LayerCircle { id, kind: "circle", x, y, radius, label?, forcedType?, customName? }`; `LayerShape` включает circle; `CellLayers = Partial<Record<LayerType, LayerShape[]>>`; `CellType` без `texts`.
- `frontend/src/lib/cellLayers.ts`: есть `makeRect`/`makePolygon`/`makePoint`, hit/intersect/inRect, bounds, translate, `mapShapePoints`, rotate, mirror, `scaleAbout`, `shapeHandles`, `shapeHandleAt`, `moveShapeVertex`, actions. `makeCircle` нет. `shapeHandles(circle)` — только центр; `moveShapeVertex(circle)` двигает центр; `mapShapePoints(circle)`/`scaleAbout` двигают центр без масштаба радиуса.
- `frontend/src/state/cellRE.ts`: `ReToolKind = "select" | "pan" | "rect" | "polygon" | "point" | "polyline"`; `TOOL_LAYERS`; clipboard-валидация уже принимает `circle`. `ReToolId`/`CELL_RE_HOTKEYS` в `lib/hotkeys.ts` — `r/p/o/l`. Есть layout-independent механизм `eventKey` (F030).
- `CellRECanvas.tsx`: `drawShape`, rect drag, polygon/polyline click, selection `selectedShapeIds`, Delete через `buildRemoveShapesAction`, Esc. Текстового прохода/hit-test нет.
- `RECellPage.tsx`: `useLayerPolyTool`/`useLayerPolylineTool`, context menu, clipboard, dispatch `upsertCellType`.
- `extraction/common.ts`: `shapeToPolygon` уже обрабатывает `circle` 16-сегментным полигоном; `gdsExport.ts` экспортирует circle через `shapeToPolygon`.
- `gdsWriter.ts`: только BOUNDARY/PATH/SREF; нет TEXT/TEXTTYPE/PRESENTATION/STRING/texts.
- `gdsExport.ts`: `collectGdsGeometry` собирает `analogLayers`, nets, annotations, `CellType.layers`; `buildGdsExport` — TOP + per-scale structures + SREF, Y-flip, `umPerPx`, `dbuUm`, `GdsLayerMap`; counts — structures/references/boundaries/paths; пустая проверка `boundaries + paths === 0`.
- `GdsExportDialog.tsx`: показывает counts.
- `backend/src/api/annotations.ts`: generic `PUT /api/dies/:dieId/cell-types/:ctId` принимает полный `CellType`.
- `frontend/src/components/dieViewer/useAnalogDrawTool.ts`, `DieViewerPage.tsx`: проверить фактическое наличие non-uniform scale workflow до реализации G2.5; `analogLayers` дормантны.
- `frontend/src/components/dieViewer/InspectorPanel.tsx`: проверить, какой числовой редактор уже доступен для shape-свойств в Cell RE/Die Viewer, чтобы использовать существующий механизм для радиуса.
- `docs/reports/gdsii-core-audit.md`: ранее TEXT был вне Gate 1 из-за отклонённой contributor-модели; в G2.6 решение обновляется для native GDSII TEXT.

## 3. G2.5 — Circle Tool в Cell RE

### 3.1 Схема и storage

Без изменений: существующий `LayerCircle`, тот же `CellType.layers[layer]`, сохранение через `upsertCellType`. Backend, миграции, формат проекта не меняются.

### 3.2 Инструмент и UI

- `state/cellRE.ts`: `ReToolKind` += `"circle"`; `TOOL_LAYERS.circle` — совместимый список слоёв (как rect/polygon); слой выбирается существующими layer chips.
- `lib/hotkeys.ts`: `ReToolId` += `"circle"`; `CELL_RE_HOTKEYS["c"] = "circle"` через существующий layout-independent `eventKey`-механизм; другие хоткеи не меняются.
- `CellREToolbar.tsx`: кнопка Circle в группе фигур; активное состояние `activeTool === "circle"`.
- `CellRECanvas.tsx` + новый `useLayerCircleTool.ts` (по образцу `useLayerPolyTool`): состояние, preview и commit.

### 3.3 Interaction state machine

`idle → pendingCenter → dragging/preview → commit | cancel`.

1. Pointer down: центр (с текущим snap при включённом snap), `pendingCenter = p`, radius = 0.
2. Pointer move: `radius = hypot(cursor - center)`; preview — окружность + линия радиуса + подпись радиуса (px и/или µm при `umPerPx`).
3. Pointer up: если за drag курсор ушёл от центра — commit с этим радиусом; если движения не было (click) — остаётся `pendingCenter`, следующий click задаёт радиус и сразу commit (two-click).
4. Commit: валидные конечные координаты/радиус, новый `uuid()`, `buildUpsertShapeAction`, сброс pending/preview. Невалидный вход — no-op.
5. Esc / смена инструмента / смена слоя: отмена pending/preview без записи в `cellType`; инструмент остаётся активным. Esc в существующем порядке.
6. Правый клик/уход указателя/zoom/pan не сбрасывают центр; центр хранится в world-space. Preview не создаёт временный `LayerShape`, поэтому undo/persistence его не видят.

### 3.4 `cellLayers.ts`: конструктор, handles, **явные transform semantics**

- `makeCircle(x, y, radius, id = uuid()): LayerCircle`; валидация радиус/конечность — на границе инструмента/action builder.
- `shapeHandles(circle)`: 2 handles — `[center, { x: x + radius, y: y }]` (индекс 0 — центр, 1 — радиус).
- `moveShapeVertex(circle, vIdx, newPt)`:
  - `0` — перенос центра;
  - `1` — `radius = hypot(newPt - center)`, центр не двигается; невалидный/недопустимый радиус — no-op.
- **Никакого `sqrt(|sx*sy|)` и эвристик в `mapShapePoints`.** Сначала проверить, существует ли реальный non-uniform scale workflow для `LayerShape` в текущем коде. Если да — либо явно ограничить его для circle (зафиксировать), либо представить отдельное решение до кодирования; если нет — реализовать только реально используемые операции.
- Явные semantics:
  - translate: меняет центр, радиус постоянный;
  - rotate: меняет центр вокруг pivot, радиус постоянный;
  - mirror: меняет центр, радиус постоянный;
  - uniform scale: центр масштабируется, радиус умножается на scale (`scale > 0`; невалидный/неположительный — formal fail-closed/no-op согласно существующей конвенции).
- **Минимальный радиус** не хардкодить как «1 source px». Обосновать против: точности координат (`isGdsCoordinate`/DBU), дробного шага сетки, физической калибровки (`umPerPx`). Валидация — finite, положительный, не меньше обоснованного порога; точное значение и причина фиксируются в коде/отчёте.
- Отрицательные координаты центра допустимы, где это позволяет текущая координатная модель; проверяется только конечность и валидность радиуса.
- `rotateLayers`/`transformSelection`/`scaleAbout` должны использовать явную семантику, без heuristics в `mapShapePoints`.

### 3.5 Inspector: числовой радиус

- Для выбранной окружности в существующем Inspector (Cell RE/Die Viewer — там, где редактируются свойства фигур) добавить/подключить редактирование числового радиуса через уже существующий механизм (`NumericInput`/`NumberField` из G2.3), без нового UI-стиля.
- Редактирование радиуса идёт тем же action-путём/undo, валидирует конечность/минимум; если существующий Inspector не имеет подходящего места для shape-свойств Cell RE, минимально расширить текущий right panel/Inspector, не меняя архитектуру.

### 3.6 Clipboard, delete, undo/redo

- Clipboard уже валидирует circle — проверить copy/paste/delete/undo/redo и отсутствие регрессий формата localStorage.
- Delete — существующий `buildRemoveShapesAction`.

### 3.7 GDS / extraction: адаптивная аппроксимация — исследование

Текущий `shapeToPolygon` для circle — 16 сегментов (~1.92% радиальная ошибка). В G2.5:

- **Не менять общий `shapeToPolygon`** без анализа всех потребителей (extraction, GDS, и др.).
- **Не менять extraction в G2.5.**
- Исследовать адаптивную аппроксимацию в GDS Export: учесть радиус, физический масштаб (`umPerPx`), DBU, допустимый tolerance, лимит вершин, округление до целочисленных DBU. Зафиксировать расчёт числа сегментов и фактическую ошибку; применить в GDS-пути (или отдельном helper'е только для GDS) без изменения shared `shapeToPolygon` и extraction.
- Если геометрия GDS и extraction материально расходятся — задокументировать и запросить согласование до изменения extraction/общего кода.
- Никаких новых правил распознавания круглых/кольцевых устройств.

### 3.8 Тесты G2.5

- `cellLayers.test.ts`: `makeCircle`; 2 handles; move center/radius/no-op; явные transforms translate/rotate/mirror/uniform scale (и поведение при отсутствии/наличии non-uniform workflow); bounds/hit; radius validation/минимум; actions.
- `cellRE.test.ts`: clipboard validation/round-trip circle.
- `useLayerCircleTool`: drag commit, two-click, invalid/zero no-op, Esc, layer/tool switch cancel, finite guard, snap.
- `gdsExport.test.ts`: circle export, адаптивная аппроксимация (число сегментов/tolerance/DBU/радиус), отсутствие изменений для не-circle geometry, round-trip.
- Smoke: toolbar/hotkey C, drag/two-click, preview, snap, Esc, handles, Inspector radius, copy/paste/delete/undo/redo, save/load, GDS export, extraction geometry check.
- Fixture regeneration/ZIP round-trip; проекты без circle — неизменный GDS output.

## 4. G2.6 — Text Tool в Cell RE и native GDSII TEXT

### 4.1 Схема данных

В `shared/src/types.ts` отдельно от `LayerShape`:

```ts
export type LayerTextAlign = "left" | "center" | "right";
export type LayerTextVAlign = "top" | "middle" | "bottom";
export type LayerTextFont = 0 | 1 | 2 | 3;

export interface LayerText {
  id: string;
  x: number; // anchor, cell-local source px, Y-down
  y: number;
  text: string; // printable ASCII, 1..512
  heightUm: number; // nominal physical text height in µm
  angle: 0 | 90 | 180 | 270; // CCW physical rotation
  mirror?: boolean;
  font?: LayerTextFont;
  align?: LayerTextAlign;
  valign?: LayerTextVAlign;
}

export type CellTexts = Partial<Record<LayerType, LayerText[]>>;

export interface CellType {
  // existing fields unchanged
  texts?: CellTexts;
}
```

`DieAnnotations` не меняется. `texts` отдельно от `CellLayers`; отсутствие = пусто. Старые проекты/ZIP без миграции.

### 4.2 Единицы, naming, defaults, валидация

- **Один физический масштаб — `annotations.umPerPx`.** В `LayerText` нет `heightPx`. Экранная высота в Cell RE: `heightUm / umPerPx` (при валидном положительном). При отсутствии/невалидном `umPerPx` — preview-only fallback (например `TEXT_PREVIEW_HEIGHT_PX = 14`), который не сохраняется в модель; GDS-экспорт по-прежнему требует положительный `umPerPx`.
- **Naming/docs:** `heightUm` — это **nominal text size** (GDSII user-unit text height/MAG), а не гарантированная физическая высота глифов во всех просмотрщиках. Различать: nominal text size, font display height, cap height, фактический bbox текста; не обещать одинаковую physical glyph height в разных viewers. Сохранять одно имя/семантику в схеме, UI и документации.
- Defaults нового текста: `text: ""`, `heightUm: 10`, `angle: 0`, `mirror: false`, `font: 0`, `align: "left"`, `valign: "bottom"`. При чтении старых/частичных записей применять defaults (`??`).
- Валидация на границе (UI/helpers/writer/export):
  - `text` 1..512 символов, только printable ASCII `0x20..0x7E`; пустая/управляющие/переводы строк/non-ASCII отклоняются с сообщением; пробелы по краям сохраняются;
  - `x/y` конечные; `heightUm` конечный `> 0` (UI-диапазон фиксируется, например разумный физический); `angle` только 0/90/180/270; `font` 0..3; `align`/`valign` допустимые литералы;
  - `id` непустой, уникальный в пределах cell type;
  - невалидные записи при импорте не ломают рендер (пропускаются/фильтруются) и дают fail-closed ошибку в GDS-экспорте без частичной записи.

### 4.3 Cell RE: tool, editor, selection, actions

- `state/cellRE.ts`: `ReToolKind`/`ReToolId` += `"text"`; `TOOL_LAYERS.text` — совместимый список физических слоёв; состояние выбора/редактирования текста (например `selectedTextIds`, `editingTextId`/draft); черновик не пишется в `cellType` до Save.
- `lib/hotkeys.ts`: `CELL_RE_HOTKEYS["t"] = "text"` через `eventKey`.
- `CellREToolbar.tsx`: кнопка Text; layer chips работают существующим механизмом.
- `CellRETextEditor.tsx`: компактный popover в текущем стиле; поля text (max 512, ASCII), height µm (`NumericInput`), angle, align, valign, mirror, font 0..3; Save/Cancel; ошибки валидации; Save блокируется до валидного значения; редактирование существующего тем же popover; Cancel без изменений модели.
- `lib/cellTexts.ts`: pure helpers — defaults/limits, `isValidTextString`, `validateLayerText`, `textHeightPx`, `textBounds` (детерминированный AABB для hit-test с учётом angle/mirror; без DOM-зависимостей), actions insert/update/remove через существующий `upsertCellType` (`cellType` + `prevCellType`), пустые массивы/ключи чистятся; невалидный вход → `null`.
- `CellRECanvas.tsx`: draw pass текстов видимых слоёв в cell-local frame (translate/rotate с Y-down, mirror, font, align/valign, selection halo/цвет слоя); hit-test для select; Text tool click по canvas (snap к anchor) открывает редактор; клик по существующему тексту в text-режиме и double-click в select — редактирование; drag выбранного текста с commit на pointer up одним действием, Esc отменяет; Delete/Backspace удаляет выбранные тексты; при смешанном выборе shapes+texts — один batch/один undo; Esc-порядок: редактор → pending tool/preview → selectedTextIds → selectedShapeIds → существующий onEscape.
- `RECellPage.tsx`: editor state/callbacks, context menu Edit/Delete text, без изменения shape clipboard.
- `DieViewer`: **отдельного инструмента создания/редактирования техтекста в Die Viewer нет.** Но `CellType.texts` должны рендериться внутри размещённых Cell instances в Die Viewer с учётом instance position/scale/rotation/mirror, видимости слоёв, zoom/pan и производительности при множестве инстансов. Никакого отдельного `DieAnnotations`-хранилища текстов.

### 4.4 Copy/paste текстов — обязательно

Тексты **должны** поддерживать copy/paste, не исключаться молча:

- Расширить существующий clipboard обратно совместимо: отдельная коллекция текстов в payload (например `texts`) либо минимальный совместимый механизм; старый payload без текстов продолжает читаться.
- Copy выбранных текстов сохраняет слой и параметры; paste в тот же/другой cell создаёт новые `id`, сохраняет layer/params; учитывать offset/paste position; undo/redo одним действием; смешанный copy shapes+texts обрабатывается согласованно.
- Тесты: copy, paste в тот же cell, paste в другой cell, новые id, layer/params сохранены, undo/redo, старая clipboard payload-совместимость.
- Если обнаружен архитектурный блокер — представить его, не исключать тексты молча.

### 4.5 Native GDSII TEXT в `gdsWriter.ts`

Расширить writer, не меняя существующие BOUNDARY/PATH/SREF:

```ts
export interface GdsText extends GdsLayer {
  x: number;
  y: number;
  text: string;
  height: number; // physical/nominal user units (µm) -> REAL8 MAG
  angle: number;
  mirror: boolean;
  font: 0 | 1 | 2 | 3;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
}

export interface GdsStructure {
  name: string;
  boundaries: GdsBoundary[];
  paths?: GdsPath[];
  texts?: GdsText[];
  references?: GdsReference[];
}
```

Теги: `TEXT 0x0c`, `TEXTTYPE 0x16`, `PRESENTATION 0x17`, `STRING 0x19` (существующие `STRANS 0x1a`, `MAG 0x1b`, `ANGLE 0x1c`).

Порядок записи одного текста (проверить по GDSII spec/KLayout до коммита):

```
TEXT (no data)
LAYER (INT2)
TEXTTYPE (INT2)
PRESENTATION (BIT_ARRAY 2 bytes)
STRANS (BIT_ARRAY 2 bytes)   // ВСЕГДА явно, даже mirror=false и angle=0
MAG (REAL8 height)
ANGLE (REAL8 angle)          // проверить порядок/необходимость; писать при angle != 0 или всегда по выбранной спецификации
XY (one point)
STRING (ASCII 1..512)
ENDEL
```

- **STRANS всегда пишется явно**, включая `mirror=false, angle=0`; зафиксировать точное значение (`0x0000` при отсутствии mirror/abs/reflect; `0x8000` для mirror) и проверить порядок записей в KLayout/спеке до коммита.
- **MAG semantics:** проверить в KLayout, что MAG — размер текста в пользовательских единицах (µm с текущими UNITS `dbuUm=0.001`, 1 user unit = 1 µm). В TOP `height = heightUm`; в per-scale cell structure `height = heightUm * scale` (масштаб ячейки запечён в структуру, SREF magnification не используется). Не писать dbu(height).
- `ANGLE`: только physical CCW degrees; проверить семантику с Y-flip и STRANS порядок; писать явно по выбранному правилу (для angle != 0, а также проверить, не требуется ли ANGLE всегда — решение зафиксировать в отчёте после KLayout).
- `PRESENTATION`: `word = (font & 3) << 4 | (vcode & 3) << 2 | (hcode & 3)`; проверить соответствие кодов align/valign/font в KLayout 0.26.7 и исправить таблицу при расхождении. `TEXTTYPE` из текущего `GdsLayerMap.datatype` (отдельного texttype-редактора пока нет).
- `STRING`: ASCII 1..512, без NUL/управляющих/non-ASCII; writer валидирует до записи; пустая строка отклоняется (ошибка).
- `validateStructures`: проверить layer/datatype, конечность/диапазон координат (`isGdsCoordinate`), `height > 0` finite, angle/enums/string; длины records через существующий `StreamWriter.write`.
- Порядок элементов структуры: boundaries → paths → texts → references (зафиксировать тестом).
- Проекты без `texts` должны давать побайтово прежний GDSII output.

### 4.6 `gdsExport.ts` adapter, hierarchy, counts

- Добавить отдельную `texts`-коллекцию в geometry/cell definitions, не смешивая с shape polygon-логикой.
- `collectGdsGeometry`: собирать `type.texts` для используемых `CellType`; source layer учитывается так же, как для shapes (одна строка `GdsLayerMap` layer/datatype для source; `TEXTTYPE` = row.datatype). Маркерные слои (`wire_hitbox`/MARKERS) — тексты не экспортируются, warning/count как у shapes. Невалидные тексты → fail-closed ошибка/warnings по существующей политике; пустой/отсутствующий `texts` — норма. Ячейка только с текстами не считается пустой; уточнить warning «no physical layer shapes» до shapes/texts.
- `buildGdsExport`:
  - TOP: `x/y` через `topPoint` (Y flip, origin, `pxToDbu`); `height = heightUm`; `angle`, `mirror`, font/align/valign/defaults из `LayerText`.
  - Cell structure с `scale`: `x/y` через `pointToDbu({ x: p.x * scale, y: p.y * scale })`; `height = heightUm * scale`.
  - **Scale once:** проверить, что instance scale применяется ровно один раз (per-scale structure + SREF, без double-scaling heightUm/anchor; SREF использовать как для geometry, без magnification текста отдельно). Проверить на вложенных/повторных инстансах.
  - **Orientation/mirror:** проверить Cell RE Y-down ↔ GDSII Y-up и преобразование angle/mirror/anchor; зафиксировать конкретные формулы и проверить в KLayout.
  - `counts.texts`; пустая проверка `boundaries + paths + texts === 0` (учесть paths/texts); bounds/extent для текстов проверить по anchor/height/REAL8, не расширяя polygon-bbox shapes.
- `GdsExportDialog.tsx`: `texts` в сводке/предупреждениях.
- Никаких die-уровневых текстов в `DieAnnotations`; только `CellType.texts`.

### 4.7 KLayout mandatory validation до коммита G2.6

Сгенерировать фикстуру и экспортировать `.gds` (и `.lyp`), импортировать в KLayout 0.26.7; инспектировать свойства через KLayout API/inspector, приложить лог/скрипт/результаты:

- все комбинации align (left/center/right) × valign (top/middle/bottom);
- font 0–3;
- mirror true/false;
- angle 0/90/180/270;
- несколько nominal sizes (`heightUm`);
- anchor и layer/TEXTTYPE;
- повторные Cell instances; scaled, rotated, mirrored instances;
- text-only structures; Circle + Text в одной Cell;
- отдельный binary GDSII TEXT structure test (разбор потока записей: TEXT/LAYER/TEXTTYPE/PRESENTATION/STRANS/MAG/ANGLE/XY/STRING/ENDEL, порядок, explicit STRANS, MAG values);
- проверить semantics PRESENTATION/STRANS/MAG/ANGLE; если KLayout показывает иное — исправить до коммита. Не коммитить непроверенную семантику.

### 4.8 Документация и совместимость

- Обновить `docs/reports/gdsii-core-audit.md`: native GDSII TEXT утверждён и реализован; contributor `gdsText:`-маркеры и связанные UI/модель по-прежнему отклонены.
- Backend generic `cell-types` route сохраняет `texts`; добавить round-trip тест (PUT→GET/файл проекта) и fixture round-trip с Circle+Text.
- Extraction: `texts` не читается нигде; тесты «только текст → 0 shapes/devices/nets» и «текст рядом с diffusion не меняет netlist/ERC/N2N»; сравнение electrical outputs до/после.
- Старые проекты без `texts` и без `LayerCircle`-изменений открываются без миграции.

### 4.9 Тесты G2.6

- `cellTexts.test.ts`: defaults, validation (string/512/ASCII, height, angle, enums, id), `textHeightPx` (umPerPx и preview fallback), `textBounds` (angle/mirror), insert/update/remove actions, undo/redo round-trip, empty cleanup.
- `gdsWriter` text tests: бинарный разбор записей, порядок, explicit STRANS даже при mirror=false/angle=0, MAG в µm, PRESENTATION word, ANGLE, XY, STRING, ошибки, отсутствие TEXT при отсутствии texts и побайтовая совместимость старого вывода.
- `gdsExport.test.ts`: TOP и cell structures со scale; TEXTTYPE из map; skip excluded/unmapped/marker с warnings; counts.texts; text-only library; shapes+texts; round-trip coordinates/angle/mirror; scale-once/hierarchy/orientation; invalid fail-closed; существующие тесты зелёные. Проекты без Text — GDS output не изменился (кроме осознанных мест структуры/пустой проверки, зафиксировать).
- Clipboard tests: copy/paste same cell, paste other cell, new ids, layer/params preserved, undo/redo, old payload compatibility.
- Die Viewer rendering: texts в placed instances с position/scale/rotation/mirror, layer visibility, zoom/pan; performance smoke с множеством инстансов.
- Cell RE UI smoke: hotkey T, Text button, layer selection, click-to-place, editor validation/Save/Cancel, select/move/edit/delete, Grid & Snap, undo/redo, save/load.
- Backend/fixture round-trip; extraction/ERC/N2N неизменность; KLayout demo/script/log.

## 5. Влияние на подсистемы

| Подсистема | G2.5 Circle | G2.6 Text |
|---|---|---|
| `shared/src/types.ts` | без изменений | `LayerText`/`CellTexts`/`CellType.texts?` |
| `LayerShape`/`CellLayers` | без изменений | без изменений |
| Extraction/netlist | код не меняется; пользовательские circle — существующая геометрия | `texts` игнорируются; тест равенства |
| ERC/N2N | без изменений | без изменений |
| Auto-merge | не затрагивается | не затрагивается |
| GDSII Export | адаптивная аппроксимация только в GDS-пути после исследования; writer не ломается для старых | native TEXT, TEXTTYPE из map, hierarchy/scale/orientation, counts |
| Backend/API | без изменений | generic route; round-trip `texts` |
| Die Viewer | без изменений | рендер `CellType.texts` в инстансах; без инструмента редактирования |
| Cell RE clipboard | circle уже поддержан | обязательная обратно совместимая поддержка текстов |

## 6. Порядок реализации

1. G2.5 Circle: исследование non-uniform scale workflow и min radius/адаптивного GDS → схема/helpers/tool/UI/Inspector/адаптация GDS → тесты/проверки → отдельный коммит.
2. G2.6 Text: schema + helpers/actions → Cell RE UI/editor/render/selection + clipboard → Die Viewer instance render → writer TEXT → export adapter/dialog/counts → KLayout обязательная проверка → audit doc/backend/fixture tests → коммит → проверки.
3. Обновить план отдельным docs-коммитом после фактического выполнения; затем G2.12/F025, финальный отчёт Gate 2 и локальное демо. Gate 3 не начинать.

## 7. Утверждённые решения

- [x] G2.5: существующий `LayerCircle`, без схемных/backend изменений; toolbar, hotkey `C` через layout-independent механизм, drag и two-click, preview circle+radius, Grid & Snap, Esc/cancel on switch, 2 handles (center+radius), numeric radius в существующем Inspector, copy/paste/delete/undo/redo, save/load.
- [x] G2.5: никакого `sqrt(|sx*sy|)`; явные semantics translate/rotate/mirror/uniform scale; проверить реальный non-uniform workflow и при наличии ограничить или представить отдельное решение до кодирования; не эвристичить `mapShapePoints`; минимальный радиус обосновать против точности координат/шага сетки/калибровки, не хардкодить 1 px; finite validation, отрицательные координаты допустимы.
- [x] G2.5 GDS: исследовать адаптивную аппроксимацию с учётом radius/scale/DBU/tolerance/vertex limit/rounding; не менять shared `shapeToPolygon` без анализа потребителей; extraction в G2.5 не менять; при материальном расхождении GDS/extraction — документировать и запросить согласование; без новых circular/ring device rules.
- [x] G2.6: `LayerText`, `CellTexts`, optional `CellType.texts`, отдельно от `LayerShape`/`CellLayers`; `heightUm` physical nominal size, единственный масштаб `umPerPx`; preview-only fallback; printable ASCII max 512; angle/mirror/font/align/valign; без contributor `gdsText:`/`CommentAnnotation`; texts исключены из extraction/netlist/ERC/N2N.
- [x] G2.6 UI: hotkey `T`, Text button, layer selection, click-to-place, компактный параметрический редактор, select/move/edit/delete, Grid & Snap, undo/redo, save/load, текущий стиль Cell RE.
- [x] G2.6 copy/paste текстов обязателен; обратно совместимое расширение clipboard; тесты same/other cell, new ids, params/layer, undo/redo, old payload compatibility; при блокере — представить, не исключать молча.
- [x] G2.6 Die Viewer: без инструмента создания/редактирования; `CellType.texts` рендерятся в placed instances с position/scale/rotation/mirror, layer visibility, zoom/pan, performance; никакого отдельного DieAnnotations text storage.
- [x] G2.6 GDS: native TEXT в существующих `gdsWriter.ts`/`gdsExport.ts`, записи TEXT/LAYER/TEXTTYPE/PRESENTATION/STRANS/MAG/ANGLE/XY/STRING/ENDEL; `TEXTTYPE` из `GdsLayerMap.datatype`; STRANS всегда явно даже при mirror=false/angle=0; проверить порядок записей и MAG semantics в KLayout; не обещать одинаковую physical glyph height во всех viewers, различать nominal size/font display height/cap height/actual bbox; без независимой `heightPx`; проверить scale-once и orientation/mirror Y-down↔Y-up.
- [x] G2.6 KLayout 0.26.7 обязательная проверка до коммита по полному списку §4.7; без проверки не коммитить.
- [x] Обновить `docs/reports/gdsii-core-audit.md` (native TEXT принят, contributor markers rejected).
