# Финальный отчёт: OP-guided layout (Gates 0–8)

Дата: 2026-12-29. Русская версия итогового отчёта по задаче
`docs/op-guided-layout-prompt.md`. Все изменения закоммичены только локально в
ветки `feature/op-guided-layout`; публикация, слияние, force-push и изменение
`main`/деплоя не выполнялись.

## 1. Список завершённых Gate

| Gate | Содержание | Статус |
|---|---|---|
| 0 | Аудит архитектуры и baseline, `docs/op-guided-layout/architecture.md`, нормализация Spectre `subckt/ends`, улучшение поиска верхнего модуля | завершён |
| 1 | Модель DC Operating Point, store, производный `.op` deck, runner, node mapping, fingerprints, reliability | завершён |
| 2 | DC Setup / Custom testbench в Spice Sim, модели, backend WASM/Server, предпросмотр deck, Run/Cancel | завершён |
| 3 | Настройки размещения: вертикальный бюджет, экспериментальный OP-раздел, статусы/fallback, переход в Spice Sim и возврат | завершён |
| 4 | Публичный API `ElectricalLayoutHints` / `VerticalPlacementOptions`, row budget, soft/strict, диагностика в NetlistDraw | завершён |
| 5 | Извлечение напряжений главных выводов, deadband/confidence, графические ориентации, запрет изменения электрики | завершён |
| 6 | Относительные потенциалы, influence low/balanced/high, сохранение семантических групп, детерминированный порядок | завершён |
| 7 | Диагностика OP/уверенности, независимый DC voltage overlay, форматирование единиц, исключение overlay из экспорта по умолчанию, компактный отчёт, локальная линковка | завершён |
| 8 | 18 синтетических схем, benchmark A–G, метрики, галерея, документация, регрессионные тесты, полные сборки/тесты, запуск локального стека | завершён |

## 2. Ветки и SHA коммитов

Базы: MMO-CHIP-A `2d8514d37deeb443146000a51c5ed2f54a9c3f15`,
NetlistDraw `a39456fc8c6fc970364629efc9f37ef08c3ac733` (`origin/main`).

### MMO-CHIP-A — ветка `feature/op-guided-layout`

- `14a0b174445f83cd0c9878cd810bfe64506704ff` — Gate 0
- `2556b9487186935219397edf75139681253afaec` — Gate 1
- `26e12fa7c44cd2b13e7f185f49ec3971005bfa26` — Gate 2
- `e11009226111794065116462a0a68c8130191839` — Gate 3
- `b2748fd09a41f5f1dd25e7cc35411a44d42e6cf` — Gate 7 (интеграция MMO + overlay)
- `55f88f5241a2a2ce280fb8c9d266c113566411c7` — Gate 8 (benchmark, тесты, документация, wiring-фиксы)
- финальный отчёт (`docs/op-guided-layout/final-report.md`) добавлен отдельным локальным docs-коммитом поверх `55f88f5`; его SHA не может быть указан внутри самого файла и приведён в ответе ассистента.

### NetlistDraw — ветка `feature/op-guided-layout` (от `origin/main`)

- `ea8633a7f821333706498d8abb257323ae5fb964` — Gate 4: OP-guided placement + row budget
- `3af2b5c1506d73486a1607b6ab3475b718c55069` — Gate 4–7: независимый DC voltage overlay (core/React)
- `08a6f91740df663814d095c52ef7e000780649bd` — Gate 4–7: props overlay/rows/diagnostics в React
- `8f47f95696106af6a8d2464de8777a2c9ff0a2fb` — Gate 4–7: influence presets, strict-диагностика, тесты
- `2043fb7589ca2dae30f93e171477dbfab156a843` — Gate 8: регрессионные тесты и передача layout-опций

Пользовательские изменения `NetlistDraw/scripts/inspect-drawing.mjs` и
`NetlistDraw/benchmarks/reverse/`, а также untracked-файлы MMO
(`CONTRIBUTOR_CODE_AUDIT.md`, `docs/architecture/mmo-spec-research/`,
`docs/op-guided-layout-prompt.md`, `session-723cae9a...md`,
`benchmarks/op-guided-layout/last-run.log`) не затронуты и не закоммичены.
Удалённых изменений и публикаций нет.

## 3. Основные архитектурные решения

1. **Разделение ответственности.** MMO-CHIP-A приобретает и хранит рабочую
   точку; NetlistDraw не содержит ngspice/WASM/серверных/MMO-зависимостей и
   получает только сериализуемый `ElectricalLayoutHints` через публичный API.
2. **Жизненный цикл OP вне React.** `DcOperatingPointStore` и snapshot/DC Setup
   хранятся по `projectId/dieId/scope` в `localStorage` (инжектируемое
   хранилище), переживают переключение вкладок и перезагрузку; глобальные
   preferences не содержат электрических данных.
3. **Производный deck.** Исходный DUT и пользовательский тестбенч не
   мутируются: `.op`-deck собирается отдельно, конфликтующие директивы и
   `.control` вырезаются только из копии, reference rewiring — только в копии,
   ровно один `.op`; malformed model cards отсекаются до запуска симулятора.
4. **Явное сопоставление цепей.** Цепочка MMO net → exported netlist name →
   нормализованный ngspice vector → NetlistDraw net. Только точное каноническое
   совпадение (без substring/suffix), алиасы/иерархия/sanitization/equivalents
   с понижением confidence; неоднозначности и конфликты исключаются, никогда не
   подставляется 0 В; только явный узел SPICE `0` даёт 0 В.
5. **Fingerprints.** 64-bit FNV-1a по netlist/models/excitation/mapping;
   панорамирование, zoom, тема, ручные позиции и настройки раскладки не
   инвалидируют OP. Изменение электрики/моделей/источников/DUT даёт `Stale` с
   явными причинами.
6. **Reliability — эвристика.** Все findings помечены `heuristic: true` и дают
   предупреждения и множители confidence для цепей; это не жёсткие факты о
   схеме.
7. **NetlistDraw placement.** OP влияет на графические ориентации
   нетранзисторных пар выводов, порядок семантических полос (P1 питание >
   P2 пары/симметрия > P3 напряжение) и при `balanced`/`high` — на вертикальные
   строки по убыванию DC-потенциала (структурные equality-units, порядок стеков
   и X-колонки сохраняются; `low` — только ориентации). Транзисторы OP не
   вращает, электрика, terminal IDs, модели и net assignments не меняются.
   Суффиксные шины `VCC_1`/`GND_1` распознаются по потенциалу только при
   активном `balanced`/`high`, а `powerKinds` задаёт правильный символ
   питания/земли. Бюджет строк — отдельный placement-stage механизм (semantic
   folding и ELK/grid reflow с локальной перетрассировкой), soft/strict, не
   зависит от OP.
8. **Overlay.** Независим от переключателя OP-размещения; показывается только
   для известных цепей с видимыми wire-сегментами; неизвестные/невалидные
   значения опускаются (никогда `0 V`); авто-единицы nV/mV/V/kV; UI-экспорт
   SVG/PNG по умолчанию без overlay, headless opt-in через
   `renderSchematicSvg(..., { showNodeVoltages: true, electricalHints })`.
9. **Обратная совместимость.** `useOperatingPoint=false` и
   `maxDeviceRows=undefined` проходят прежние ветки кода; baseline 18/18
   детерминирован.

## 4. Список изменённых файлов

### MMO-CHIP-A (85 файлов в `2d8514d..55f88f5`)

- **OP-инфраструктура:** `frontend/src/lib/simulation/operatingPoint/{types,store,deck,runner,nodeMapping,reliability,fingerprints,layoutState,integration,setup,dcSetupState,runs,useOperatingPointLayout,layoutBenchmark,index}.ts` и тесты (`*.test.ts`, включая `opGuidedRegression.test.ts`);
  `frontend/src/lib/simulation/spiceService.ts`.
- **UI:** `frontend/src/components/simulation/{DcSetupWorkspace,SubcircuitPicker}.tsx` (+тесты), `frontend/src/components/netlist/{LayoutDiagnosticsPanel,NetlistSettingsPanel,SchematicViewPanel,InteractiveAnalogSchematic}.tsx` (+тесты), `frontend/src/routes/SpiceSimulationPage.tsx`, `frontend/src/i18n/{en,ru}/operatingPoint.json`, `frontend/src/i18n/index.ts`.
- **Настройки:** `frontend/src/state/preferences.ts`, `preferences.operatingPoint.test.ts`, `shared/src/settings.ts`, `frontend/src/lib/settingsTiers.ts`, `frontend/src/lib/userSettingsFile.test.ts`.
- **Spectre/иерархия:** `shared/src/spiceNetlist.ts`.
- **Локальная линковка:** `scripts/link-netlistdraw-local.mjs`, `package.json` (`netlistdraw:link`).
- **Benchmark:** `benchmarks/op-guided-layout/{manifest.json,run.ts,gallery.ts,serve.mjs,package.json,results.json,gallery/index.html,circuits/*.sp}` (18 схем; `last-run.log` не коммитится).
- **Документация:** `docs/README.md`, `docs/op-guided-layout/{architecture,operating-point,node-mapping,placement-algorithm,row-budget,benchmark,limitations,manual-test-plan,final-report}.md`.

### NetlistDraw (15 файлов в `a39456f..2043fb7`)

- **Core:** `packages/core/src/{index,layout,generate}.ts`,
  `packages/core/src/layout/{electrical,engine,placement,semantic}.ts`,
  `packages/core/src/render/{svg,voltageOverlay}.ts`,
  `packages/core/test/{electrical,op-guided-regression}.test.ts`.
- **React:** `packages/react/src/{index,InteractiveSchematic}.tsx`,
  `packages/react/src/voltageOverlay.tsx`.

## 5. Результаты тестов и production build

Все запуски — 2026-12-29, очищены `JWT_SECRET`/`MMOCHIP_TOKEN`.

| Проверка | Команда | Результат |
|---|---|---|
| MMO backend tests | `npm test` (backend) | 362 теста: 355 passed, 7 skipped, 0 failed |
| MMO frontend tests | `npm test` (frontend, Vitest) | 125 файлов, 1080 passed, 0 failed |
| MMO build | `npm run build` | backend `tsc` и frontend `tsc --noEmit && vite build` успешно (только предупреждения chunk size) |
| NetlistDraw tests | `npm test` | 9 файлов, 200 passed, 0 failed |
| NetlistDraw build | `npm run build` | core/react/cli/web успешно (только chunk-size warning в web) |
| NetlistDraw typecheck | `npm run typecheck` | успешно во всех 4 пакетах |
| Tauri Rust tests | `cargo test -j 1 --manifest-path desktop-tauri/src-tauri/Cargo.toml` | не выполнен из-за окружения: build-script `proc-macro2` падает с `STATUS_ACCESS_VIOLATION` (`0xc0000005`) и в отдельном `--target-dir`; Rust-код не менялся |
| Benchmark | `npx tsx benchmarks/op-guided-layout/run.ts` | 18 схем, 0 mode errors, 18/18 детерминированных baseline, 0 connectivity violations, 0 electrical-preservation violations, 6 skipped (circuit 17 × OP-режимы) |

Дополнительно перед коммитом точечно перепроверены после TS-фиксов:
`deck.test.ts` + `layoutBenchmark.test.ts` (47 passed),
NetlistDraw `op-guided-regression` + `integration` (31 passed).

Галерея и стенд запущены локально (см. раздел 11); HTTP-проверка:
`5173` → 200, `3001/api/health` → `{"ok":true,"version":"2.3.0"}`,
`4175/` и `4175/results.json` → 200, sidecar Uvicorn запущен на `127.0.0.1:8001`.

## 6. Сравнительная таблица benchmark до и после

18 открытых синтетических схем, реальный ngspice (`eecircuit-engine` WASM
ngspice-45.2) через `runOperatingPoint`; `results.json` от 2026-12-30T07:09:22.273Z
(повторный запуск 2026-12-30 после вертикального OP-размещения).
Средние по успешным запускам (A/B/G — 18 схем; C/D/E/F — 17, схема 17
`invalid-models` пропускает OP-режимы).

| Режим | Строк | Пересечений | Изгибов | Длина проводов | Bbox Ш×В | Δ строк | Δ пересечений | Δ изгибов | Δ длины | Инверсии напряжения | Размещение, мс |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|---:|
| A — baseline Semantic/Auto | 3.61 | 1.17 | 13.28 | 2158.56 | 746.06×548.89 | — | — | — | — | 3 / 109 | 11.24 |
| B-3 — rows ≤ 3 (soft) | 2.56 | 1.17 | 14.78 | 2497.83 | 935.56×596.67 | −1.06 | 0 | +1.50 | +339.28 | 3 / 109 | 0.36 |
| B-4 — rows ≤ 4 (soft) | 2.67 | 1.17 | 14.33 | 2477.83 | 915.56×610.00 | −0.94 | 0 | +1.06 | +319.28 | 3 / 109 | 0.25 |
| B-6 — rows ≤ 6 (soft) | 2.89 | 1.17 | 13.89 | 2444.50 | 895.56×636.67 | −0.72 | 0 | +0.61 | +285.94 | 3 / 109 | 0.25 |
| C — OP low | 3.65 | 1.29 | 13.65 | 2474.41 | 898.82×727.65 | −0.06 | +0.06 | 0 | +241.59 | 0 / 109 | 0.30 |
| D — OP balanced | 4.00 | 1.29 | 13.47 | 2516.76 | 898.82×770.00 | +0.29 | +0.06 | −0.18 | +283.94 | 0 / 109 | 0.38 |
| E — OP high | 4.06 | 1.35 | 13.65 | 2540.29 | 898.82×777.06 | +0.35 | +0.12 | 0 | +307.47 | 0 / 109 | 0.31 |
| F-3 — OP balanced + rows ≤ 3 | 2.71 | 1.35 | 15.71 | 2742.65 | 1004.71×614.71 | −1.00 | +0.12 | +2.06 | +509.82 | 0 / 109 | 0.29 |
| F-4 — OP balanced + rows ≤ 4 | 2.94 | 1.35 | 15.00 | 2682.06 | 962.35×642.94 | −0.76 | +0.12 | +1.35 | +449.24 | 0 / 109 | 0.31 |
| F-6 — OP balanced + rows ≤ 6 | 3.29 | 1.29 | 13.94 | 2608.53 | 920.00×685.29 | −0.41 | +0.06 | +0.29 | +375.71 | 0 / 109 | 0.29 |
| G — ELK baseline | 4.17 | 1.50 | 10.67 | 1198.13 | 209.34×354.54 | +0.56 | +0.33 | −2.61 | −960.43 | 2 / 109 | 28.14 |

Инварианты всех режимов: `rowLimitViolations=0`, `symbolOverlaps=0`,
`connectivityViolations=0`. Семантические группы сохранены 1.0 во всех
семантических режимах; у G нет семантических групп, 8 наложений подписей
(среднее 0.44), отклонение симметрии 54.26 px против 0.86 px, routing 0 мс.
Режим D убирает все инверсии напряжения (3 → 0), сохраняет семантические
группы, но увеличивает среднюю длину проводов на +13% (+283.94 px), высоту
bbox и среднее число строк на +0.29; пересечения +0.06 в среднем.

## 7. Лучшие и худшие примеры использования OP

**Лучшие (реальный ngspice, A → D):**

- **12 negative-supply amplifier:** инверсии 2/7 → 0/7, строки 3 → 5,
  длина 3006 → 2996 (низкое влияние даёт 2336 только за счёт ориентаций),
  семантические группы 1/1 сохранены.
- **10 two-stage Miller OTA:** инверсии 1/14 → 0/14, пересечения 7 → 6, длина
  6196 → 6446, группы 7/7, 4 OP ordering relations.
- **02 long resistive chain:** 13 OP-ориентаций и 11 связей порядка, инверсии
  остаются 0, строки 12, длина 820 → 1068.
- **08 differential pair with active load:** группы 6/6 сохранены, геометрия
  не ухудшена.

**Худшие / компромиссные:**

- **03 resistive bridge:** длина 633 → 2188 (+245%), пересечения 0; полярность
  пассивных элементов разворачивает компактную мостовую раскладку.
- **14 floating nodes:** длина 190 → 1088 (+473%), OP `partial` (6
  confidence-предупреждений `no_dc_path`) — штатный безопасный fallback.
- **01 resistive divider:** длина 280 → 838 (+199%).
- **13 dual supply domains:** D даёт строки 2 → 5, пересечения 1 → 3 и длину
  3202 → 4102; E — пересечения 1 → 2 и длину 3202 → 4602; `high`
  переоценивает конфликт доменов питания.
- **09 common-source amplifier:** D/E добавляют строку (2 → 3) и длину
  2004 → 2184 (+9%) при нулевых пересечениях.
- **16 multiple instances:** D/E совпадают с baseline (длина 3332,
  пересечения 4): вертикальный remap не меняет раскладку, если подсказки не
  дают различных уровней потенциала.

## 8. Найденные регрессии и исправления

Существующий baseline не сломан: 18/18 детерминированных baseline, 0
электрических нарушений и 0 нарушений связности во всех режимах; регрессионные
наборы Gate 8.1 проходят в обоих репозиториях (MMO 8 тестов, NetlistDraw 14
тестов).

В ходе работы найдены и исправлены до коммита:

1. **Ложные `no_dc_path`/`floating_nodes` для цепей с проводом на ground** в
   `reliability.ts` — исправлен обход DC-графа, добавлены регрессионные тесты.
2. **Malformed model parameters** проходили валидацию deck — добавлена проверка
   нечисловых параметров `.model` до запуска симулятора и тесты.
3. **Дочерние ячейки иерархии** в `InteractiveAnalogSchematic` не получали
   `electricalHints`/`verticalPlacement` — исправлена передача и deps.
4. **`generateSchematic`/`buildCellScenes`** не пробрасывали
   `hideStandardMosBulk` в `buildScene` — исправлено для main и child scenes.

Наблюдаемые компромиссы (не регрессии baseline): рост длины проводов/bbox в
OP-режимах на пассивных цепях и при малом row budget; `high` influence
увеличивает пересечения на dual-supply схеме 13; ELK имеет больше наложений
подписей и хуже симметрию, чем semantic.

## 9. Ограничения и незавершённые задачи

- Валидация и benchmark выполнены на синтетических открытых схемах; реальные
  кремниевые нетлисты и foundry-модели не проверялись.
- Сопоставление узлов строго точное; переименованные локальные узлы без
  алиасов/exported names будут исключены (статус `partial`/`unavailable`), а не
  угаданы.
- OP не вращает транзисторы, не делает analog matching/compaction и не
  оптимизирует длину проводов; при `balanced`/`high` он меняет и вертикальные
  строки по DC-потенциалу (структурные единицы и X-колонки сохраняются), а
  `low` остаётся только ориентациями; `strict` row budget при невыполнении
  возвращает валидную best-effort раскладку с `strictFailure`, а не отказ.
- Overlay не покрыт React DOM snapshot-тестами; экспорт из UI не включает
  overlay по умолчанию (headless opt-in есть).
- Импорта файла раскладки нет ни в одном проекте; экспорт SVG/PNG/Analog
  Canvas/RNL/JSON и импорт netlist сохранены.
- `filterTopLevel` остаётся эвристикой с fallback на последнюю подсхему.
- `cargo test` для Tauri не запустился из-за `STATUS_ACCESS_VIOLATION`
  build-script в окружении; Rust-файлы не изменялись.
- Публикация npm-пакетов и слияние не выполнялись — используется локальная
  линковка `node scripts/link-netlistdraw-local.mjs`.

## 10. Рекомендации по выбору весов

- **По умолчанию — Balanced (confidence ≥ 0.5):** убирает инверсии напряжения
  (3 → 0), сохраняет семантические группы и ставит цепи, привязанные к питанию,
  выше ground/bias-цепей; пересечения растут на +0.06 в среднем, строки на
  +0.29, длина на +13% (+283.94 px).
- **Low (confidence ≥ 0.85):** когда важна только уверенная переориентация;
  вертикальные строки не меняются, меньше влияния на пассивные цепочки, но и
  меньше пользы для слабых подсказок.
- **High (confidence ≥ 0.2):** только осознанно для пассивных/negative-rail схем
  с чистым маппингом; на dual-supply (схема 13) растут пересечения, строки и
  длина.
- **Row budget:** 4–6 предпочтительнее 3 (меньше горизонтального складывания и
  роста длины: F-3 +509.82 px, F-4 +449.24 px, F-6 +375.71 px); 6 сохраняет
  большинство строк, но ограничивает длинные цепочки. Soft — для читаемости,
  Strict — когда предел обязателен и допустима диагностика `strictFailure`.
- Для floating/частично смоделированных схем (14) лучше отключать OP или
  использовать Low.

## 11. URL запущенных локальных приложений и галереи

Оставлены запущенными (фоновые процессы dev-стека и gallery-сервера):

- MMO-CHIP-A GUI (Vite dev): <http://localhost:5173/> (Light/Dark, локально
  слинкованный экспериментальный NetlistDraw).
- Backend API: <http://localhost:3001/> (health: <http://localhost:3001/api/health>).
- ML sidecar: <http://127.0.0.1:8001/>.
- Галерея benchmark: <http://localhost:4175/>.
- Машиночитаемые результаты: <http://localhost:4175/results.json>.
- Swagger/ngspice: `ngspiceMode` в Spice Sim переключает WASM/Server; при
  необходимости серверный запуск использует backend на 3001.

## 12. Пошаговая инструкция ручной проверки

Полная процедура с чек-листом Gate 8.1 — в
[manual-test-plan.md](manual-test-plan.md). Краткая последовательность:

1. Открыть <http://localhost:5173/>, проект с аналоговым нетлистом; при
   необходимости пересобрать/слинковать NetlistDraw:
   `cd F:\MMOCHIP\NetlistDraw && npm run build:packages`, затем
   `node scripts/link-netlistdraw-local.mjs --build` из `mmo-chip-a` (скрипт
   сам очищает `frontend/node_modules/.vite` и `node_modules/.vite`), затем
   перезапустить Vite.
2. Открыть **Spice Sim**, выбрать DUT (проверить SPICE/Spectre `subckt/ends`,
   несколько блоков, один блок, плоский нетлист, X-экземпляры).
3. В **DC operating point setup → DC Setup** задать Reference, DC voltage,
   при необходимости DC current/High-Z/External, проверить **Generated SPICE
   sources** и **Show deck** (ровно один `.op`, нет конфликтующих директив).
   Проверить **Models** и предупреждения; при ошибке модели убедиться, что
   запуск заблокирован. Нажать **Run .op**, проверить статус, mapped nets и
   список напряжений; проверить Cancel.
4. Переключиться в **Custom testbench** и обратно: текст редактора не
   перезаписывается, DC Setup сохраняется.
5. Перейти в **Schematic**, открыть **Layout settings**.
6. Включить **Use node voltages for placement**, нажать **Arrange**; проверить
   диагностику `Semantic + OP`, mapped/usable/ignored hints, ориентации,
   отношения порядка, сохранение групп. Переключить Low/Balanced/High и
   повторить.
7. Включить **Show DC voltages on schematic** (независимо от размещения):
   проверить формат единиц, отсутствие меток у неизвестных цепей и отсутствие
   `0 V` для них; выключить размещение — overlay остаётся.
8. Изменить нетлист/модель/источники: статус становится **Stale**, подсказки и
   overlay исчезают, Arrange использует стандартную раскладку с причиной.
   Переключить блок — чужой OP не применяется (`otherBlock`).
9. **Vertical placement:** Auto / 3 / 4 / 6 / 12 / Custom (проверить отказ для
   0, отрицательных, дробных), Soft/Strict; проверить сворачивание длинной
   цепочки, `strictFailure` при невозможности, блокировки и сохранённые позиции.
10. Проверить регрессионный чек-лист: детерминизм Arrange, электрическая
    эквивалентность, terminal IDs, отсутствие потерянных устройств и новых/
    исчезнувших связей, отсутствие наложений, collapse equivalents, MOS bulk,
    иерархические ячейки, ручное размещение, сохранённые позиции, импорт
    netlist и экспорт SVG/PNG/Analog Canvas/RNL (без overlay по умолчанию),
    переключение блоков, Light/Dark через **Settings (Ctrl+,) → Appearance**.
11. Открыть <http://localhost:4175/>, сверить 18 схем, режимы A–G, статусы OP,
    SVG и overlay режима A с `results.json`; убедиться в 18 детерминированных
    baseline, 0 ошибок, 0 нарушений связности/электрики.
12. Для повторного benchmark: `npx tsx benchmarks/op-guided-layout/run.ts` из
    корня `mmo-chip-a`; для галереи: `node benchmarks/op-guided-layout/serve.mjs`.

## 13. Bug-fix addendum (2026-12-30): Vertical placement не перерисовывал схему

Сообщение пользователя: «Vertical placement ничего не перерисовывает и не
меняет (dc .op не используется при этом), вне зависимости от prefer/strict,
даже не перерисовывается схема». Найдены и исправлены две независимые причины.

### Причина 1 — устаревший Vite prebundle NetlistDraw

Vite во `frontend/` использовал `optimizeDeps.include: ["netlistdraw",
"@netlistdraw/react"]`, поэтому в `frontend/node_modules/.vite/deps` лежал
prebundle от 25 декабря без `verticalPlacement`, `rowsSig` и layout-диагностики.
Пересборка и `link-netlistdraw-local.mjs` обновляли `node_modules/netlistdraw`,
но браузер продолжал получать старый оптимизированный бандл; скрипт линковки
также чистил только корневой `node_modules/.vite`, а не
`frontend/node_modules/.vite`.

Исправление:

- `frontend/vite.config.ts`: `optimizeDeps.exclude` для `netlistdraw` и
  `@netlistdraw/react`; их ESM отдаётся напрямую, prebundle остаётся только для
  CJS-зависимости `elkjs/lib/elk.bundled.js`.
- `scripts/link-netlistdraw-local.mjs`: после копирования пакетов удаляет оба
  кэша Vite (`frontend/node_modules/.vite` и `node_modules/.vite`) и сообщает о
  необходимости перезапустить dev-сервер.
- `frontend/src/lib/simulation/operatingPoint/netlistDrawDevLink.test.ts`:
  регрессионный тест на конфигурацию Vite и очистку обоих кэшей.

### Причина 2 — row budget сравнивался с числом constraint-уровней до skyline

`placeBranches()` принимал решение о сворачивании по числу сырых уровней
ограничений (`levelValues.length`), а не по фактическим строкам после skyline
упаковки. Для широких схем (> 14 колонок; например, проверенная плата с 91
устройством и 128 цепями) фактические строки были 12, а сырых уровней — мало,
поэтому при `maxRows=3/4/6` сворачивание не запускалось: геометрия не менялась,
а strict ошибочно сообщал о невыполнении лимита.

Исправление в `NetlistDraw/packages/core/src/layout/placement.ts`: сначала
строится неограниченная раскладка (включая skyline), затем измеряется
фактическое число строк по округлённым Y-координатам устройств; если оно больше
`maxRows`, центры очищаются и выполняется folding по чанкам. Добавлены тесты:

- NetlistDraw `packages/core/test/op-guided-regression.test.ts`: redraw и
  восстановление Auto без OP-подсказок; срабатывание бюджета по фактическим
  skyline-строкам на широкой схеме.
- MMO `frontend/src/lib/simulation/operatingPoint/opGuidedRegression.test.ts`:
  смена геометрии при row budget без DC OP (soft и strict), отсутствие
  электрических нарушений, точное восстановление baseline при Auto.

### Проверка

- Headless Chrome/CDP, die `0f76cd51-7ffd-402a-85db-952045223ce3` (91 устройство,
  128 цепей), DC OP выключен (`Operating point: off`):
  - Auto: 12 строк, baseline-подпись геометрии `2166:M1translate(510, 102)|…`.
  - Rows 2 soft/strict: 2 строки, диагностика `2 rows · limit 2 met`, подпись
    геометрии `2203:M1translate(460, 102)|…` (схема перерисована).
  - Rows 3 strict: 3 строки, `3 rows · limit 3 met`, подпись
    `2201:M1translate(460, 102)|…`.
  - Rows 2 strict повторно: возврат к 2-строчной геометрии; Auto: точное
    совпадение baseline-подписи и диагностики. Ошибок консоли нет.
- Тесты после исправления: NetlistDraw — 9 файлов, 202 passed; MMO backend —
  355 passed, 7 skipped, 0 failed; MMO frontend — 126 файлов, 1083 passed.
- Сборки: NetlistDraw `npm run build:packages` и `npm run typecheck` успешно;
  MMO `npm run build` (backend `tsc` + frontend `tsc --noEmit && vite build`)
  успешно. `cargo test` для Tauri по-прежнему не запускается из-за окружения
  (`STATUS_ACCESS_VIOLATION` в build-script `proc-macro2`); Rust не менялся.
- Benchmark перезапущен (`npx tsx benchmarks/op-guided-layout/run.ts`,
  `results.json` от 2026-12-29T21:49:07.823Z): 18/18 детерминированных
  baseline, 0 mode errors, 0 connectivity violations, 0 electrical-preservation
  violations, 6 skipped (схема 17 × OP-режимы); метрики совпадают с таблицей
  раздела 6, обновлены только тайминги.

### Локальные коммиты исправления (без push/merge)

- NetlistDraw `dfabda41c0470a71357e2809c2efec216f9941e2` — row-budget reflow
  по фактическим skyline-строкам и регрессионные тесты.
- MMO-CHIP-A `386303b225a5bc5ff626b3339d6c075cb741aaeb` — Vite/link fix,
  регрессионные тесты, обновлённые документация и результаты benchmark.
- Финальный docs-коммит с этим addendum добавлен поверх `386303b` отдельно; его
  SHA приведён в ответе ассистента.

## 14. Bug-fix addendum 2 (2026-12-30): паритет Analog Netlist/Spice Sim, иерархический mapping, row-budget plateau

Сообщения пользователя: (1) при валидном `.op` в Spice Sim в **Analog
Netlist → Layout settings** показывается `Not configured`/`unavailable`;
(2) пресеты вертикальных строк 8–12 дают одинаковую геометрию, скачок только
на 13; (3) маппинг OP находит только `2 / 94` цепей, подсказки размещения не
перерисовывают схему, а overlay не показывает напряжения внутренних узлов.
Все три проблемы исправлены и проверены живьём на полном DUT
`new_test_2937` и подсхеме `bandgap`.

### 14.1 Паритет статуса Analog Netlist и Spice Sim

**Причины.** Две страницы строили контекст OP по-разному: Analog Netlist не
передавал общий DUT-контекст (согласованные merged config, иерархический
Spectre-нетлист, выбор моделей, директивы и имя scope), а выбор региона
floorplan не отображался в то же имя подсхемы, которое использует Spice Sim.
В Spice Sim идентификатор региона из SchematicViewPanel мог не совпадать с
именем подсхемы и сбрасывать выбор на полный нетлист. Дополнительно
`autoInstantiateDut` в `shared/src/spiceNetlist.ts` выбирал первую
объявленную подсхему (`bandgap`) вместо неинстанцированной верхней
`new_test_2937`, что ломало полный DUT в тестбенче.

**Исправление.**

- Добавлен общий модуль `frontend/src/lib/simulation/operatingPoint/dutContext.ts`
  (и `defaultModelFile.ts` для единого default-файла моделей):
  `buildOperatingPointDutInventory`, `buildOperatingPointDutContext`,
  `mergeOperatingPointSpiceConfig`, `resolveRegionScopeSelection`,
  `findSubcircuitForRegion`/`findRegionForSubcircuit`,
  `resolveDutParamRegion`, `buildGeneratorNetAliases` и
  `buildConfigureOperatingPointUrl`.
- `SpiceSimulationPage.tsx` и `AnalogNetlistPage.tsx` теперь используют один
  и тот же inventory/context: одинаковые merged config, модели, директивы,
  backend и scope (`full/<module>` или `subcircuit/<name>`). На Analog Netlist
  выбор региона floorplan преобразуется в имя подсхемы по тем же правилам
  `sanitizeSpiceName(region.name || Region_<id8>)`; `?dut=bandgap` открывает
  соответствующий регион, `?dut=<module>` и неизвестное значение остаются на
  полном/flat scope, явный выбор **Flat schematic** имеет приоритет.
- Deep link и кнопка **Configure in Spice Sim** сохраняют scope: для полного
  DUT в URL идёт имя модуля (не обёртка `chip`), для региона — имя подсхемы;
  **Return to schematic** возвращает исходный путь, search и выбранный scope.
- `autoInstantiateDut` выбирает неинстанцированную верхнюю подсхему, а не
  первую по порядку; добавлены регрессионные тесты в
  `frontend/src/lib/simulation/spiceNetlist.test.ts`.

### 14.2 Иерархический node mapping, порт-алиасы, redraw и overlay

**Причины.** ngspice хранит локальные узлы подсхем как `<instance>.<node>`
(вложенно `x1.x1.net_35`). Старый маппинг пробовал только
`instancePath.name`, поэтому для полного DUT и вложенных блоков терял
внутренние цепи и оставлял лишь VDD/GND (`2 / 94`). Кроме того, генератор
иерархического нетлиста переименовывает глобальные порты floorplan
(например `VCC → VCC_1`), но mapping не знал этих алиасов и не мог
сопоставить экспортированные имена.

**Исправление (`nodeMapping.ts`, `integration.ts`, `layoutState.ts`,
`runner.ts`, `DcSetupWorkspace.tsx`, `SpiceSimulationPage.tsx`,
`SchematicViewPanel.tsx`, `fingerprints.ts`).**

- `nodeMapping.ts`: разбор иерархии нетлиста (`parseHierarchyNetlist`) и
  явное разрешение путей `buildHierarchyNodeMap(netlist)`. Учитываются
  `.subckt`/`.ends`, продолжения строк `+`, `.global`, порты и связи
  экземпляров, вложенные `X…`, `0` как reference и защита от циклов.
  Результат передаётся как `hierarchyNodes` (каноническое локальное имя →
  отсортированные пути узлов) в маппинг и `remapSnapshot()` из runner и
  layout-state resolver. Кандидаты путей ищутся только по точным ключам
  (raw, exported, sanitized) с confidence 0.9; подстрочного или leaf-угадывания
  нет.
- `dutContext.ts`/`integration.ts`: `buildGeneratorNetAliases()` повторяет
  пропуск VDD/GND/reference и санитизацию генератора; `netAliases`
  передаётся через inventory и общий контекст. `buildDutMappingContext()`
  использует алиасы при фильтрации цепей выбранного scope и при построении
  `exportedNames` (reference-терминал по-прежнему ведёт в `0`).
- `fingerprints.ts`: версия mapping-отпечатка поднята до `mapping|v2|…`,
  чтобы старые снимки с неполным маппингом не переиспользовались.
- Подсказки размещения (`Use node voltages for placement`) теперь меняют
  геометрию схемы и полностью её восстанавливают при выключении, а overlay
  (`Show DC voltages on schematic`) независим от размещения, показывает
  числовые напряжения только известных цепей и исчезает при выключении.

**Живая проверка (headless Chrome/CDP, backend 3001, Vite 5173).**

- Полный scope `new_test_2937`: mapping `92 mapped + 2 reference`, `0 missing`
  (94 записи; 91 уникальная подсказка из-за схлопывания совпадающих имён),
  среди них алиасные цепи `VCC_1`, `GND_1`, `ref`, `Net 54`, `Net 116`,
  `Net 70`. Хеш геометрии при включении OP изменился
  `3115358228 → 1019970573` и вернулся к исходному при выключении. Overlay:
  73 числовые метки, `unknown: []`, `mismatched: []`, `nonNumeric: []`,
  подсказки обновляются вместе с маппингом; `VCC`/`GND` пропускаются по
  правилам коллизий/размещения; ошибок консоли нет.
- Подсхема `bandgap` (регион `4f47ce4e-bd85-4ced-828f-3f099f0b8ead`): модели
  `{"npn":"npn-gp","diode":"diode-generic"}`, DC Setup
  `GND = reference, ref = high_z, VCC_1 = 5 V, GND_1 = 0 V`; `.op` валиден
  (WASM), 24 узловых напряжения, mapping `27 / 29`. Подсказки включают
  алиасы и внутренние узлы; OP-размещение изменило хеш
  `1863590 → 2309271035` и восстановило исходный при выключении. Overlay:
  19 числовых меток, `unknown: []`, `mismatched: []`, `nonNumeric: []`, в том
  числе `VCC_1 = 5 V`, `ref = 3.261 V`, `GND_1 = 0 V`,
  `Net 35 = 0.7349 V`; при выключении overlay удаляется. Ошибок консоли нет.
  По завершении проверки исходные localStorage-ключи восстановлены,
  тестовые ключи `bandgap` удалены, настройки возвращены в
  `useOperatingPoint:false`, `showNodeVoltages:false`, `maxDeviceRows:null`,
  `rowLimitMode:"soft"`.

### 14.3 Plateau пресетов вертикальных строк 8–12

**Диагноз.** Исходный код NetlistDraw уже содержал сворачивание по
фактическим строкам skyline (`dfabda41` и `3c578e6`): для широкой платы
(91 устройство, 128 цепей) фактические строки — 14, поэтому бюджеты 2…13
должны давать разную геометрию. В живом браузере Vite отдавал устаревший
prebundle локально слинкованного NetlistDraw без актуального кода
сворачивания. После чистого `npm run build:packages` в NetlistDraw,
`node scripts/link-netlistdraw-local.mjs --build`, остановки Vite, очистки
`frontend/node_modules/.vite` и перезапуска Vite с `--force` (и свежего
Chrome) живой probe показал:

- бюджеты 2…13 — каждый даёт собственную геометрию (разные хеши),
  `actualRows === maxRows`, `rowLimitSatisfied: true`, без `strictFailure`;
- Auto (и бюджет ≥ 14) — базовую геометрию: 152 устройства, хеш
  `1052117239`, 14 строк;
- ошибок консоли нет. Временные отладочные `console.warn` удалены,
  `placement.ts` совпадает с HEAD `3c578e6`; в NetlistDraw остались только
  пользовательские изменения `scripts/inspect-drawing.mjs` и
  `benchmarks/reverse/`, которые не коммитились.

Временный предупреждающий раздел добавлен в `row-budget.md`; отдельная
регрессия NetlistDraw `op-guided-regression.test.ts` (14 параллельных стоек ×
8 последовательных резисторов, baseline 16 строк, бюджеты 8…13 в soft и
strict дают 6 разных геометрий, бюджеты ≥ baseline восстанавливают baseline)
проходит.

### 14.4 Тесты, сборка и документация

- MMO-CHIP-A: `npm test` (при очищенных `JWT_SECRET`/`MMOCHIP_TOKEN`) —
  backend `355 passed, 7 skipped, 0 failed`; frontend `127 files, 1110
  passed`. `npm run build` (backend `tsc` + frontend `tsc --noEmit && vite
  build`) успешно. До коммита также проходили focused-тесты
  `operatingPoint`/`spiceNetlist`: `16 files, 253 tests`.
- NetlistDraw: `npm test` — `9 files, 203 passed`; `npm run typecheck` по всем
  четырём workspace прошёл; focused `op-guided-regression.test.ts` — `17
  passed`.
- Новые/расширенные тесты: иерархический резолвер (явные пути, вложенные
  порты, globals, дубли путей, продолжения строк, некорректные `subckt`);
  явные `hierarchyNodes` (приоритет, неоднозначность); маппинг производного
  deck в runner; remap сохранённых вложенных векторов в `layoutState`;
  `buildGeneratorNetAliases` (пропуск VDD/GND/reference, пустые случаи);
  alias-aware `buildDutMappingContext` (фильтрация scope и exported names);
  `dutContext.test.ts` (инвентарь, DUT-контекст, выбор региона, `?dut=`,
  Configure/Return); `autoInstantiateDut`; регрессии паритета/overlay.
- Документы обновлены: `node-mapping.md` (иерархия, `hierarchyNodes`,
  порт-алиасы, `mapping|v2|`), `manual-test-plan.md` (паритет, deep link,
  Configure/Return, прогрессия row budget), `row-budget.md` (диагноз
  устаревшего prebundle и порядок пересборки), этот раздел.

### 14.5 Локальные коммиты этого addendum (без push/merge/publish)

- MMO-CHIP-A `dd41f2eb476e1f33db4f1e290e82a686fd5e5b20` — общий DUT-контекст
  и паритет Analog Netlist/Spice Sim, иерархический mapping и порт-алиасы,
  `mapping|v2|`, тесты и обновлённые руководства.
- Отдельный финальный docs-коммит с этим разделом добавлен поверх
  `dd41f2e`; его SHA приведён в ответе ассистента.
- Новых изменений исходников NetlistDraw в этом addendum нет: используются
  уже закоммиченные локально `dfabda41c0470a71357e2809c2efec216f9941e2` и
  `3c578e6`; пользовательские файлы NetlistDraw не затронуты.

## 15. Bug-fix addendum 3 (2026-12-30): вертикальное OP-размещение, суффиксные шины и символы питания

Запрос пользователя: при включённом OP (`balanced`/`high`) схема должна
размещать источник 20 В и зеркала, привязанные к питанию, сверху, землю 0 В —
снизу, а bias-приборы около 0.7 В — ближе к низу; одновременно нужно было
обновить документацию по вертикальному OP-размещению и применить
подготовленный docs-патч. Все изменения сделаны только в графическом
размещении: электрические соединения, terminal identity, полярность, модели
и назначения net не менялись.

### 15.1 Причины и исправления

- **Не было вертикального ограничения по потенциалу.** OP-подсказки влияли на
  горизонтальный порядок семантических полос и ориентацию пассивных приборов,
  но Y-строки оставались структурными. В `placement.ts` добавлен
  `remapVerticalByPotential()`, вызываемый только при активных подсказках и
  `influence !== "low"`:
  - структурные equality-units берутся из union-find (`rows.find`) — зеркала,
    пары, active load и shared bias двигаются одной строкой и сохраняют
    выравнивание;
  - потенциал прибора — максимальный нормализованный потенциал его главных
    токовых выводов, чьи подсказки проходят порог confidence; потенциал unit —
    среднее по его приборам;
  - при частичном маппинге неподсказанные units детерминированно
    интерполируются по базовой Y между направляемыми units (с зажимом на
    концах); remap требует минимум два направляемых unit и span больше
    `POTENTIAL_TIER_TOLERANCE = 1e-4`, иначе остаётся no-op;
  - units сортируются по убыванию потенциала в tiers (значения в пределах
    допуска делят строку; tie-break по базовой Y и ключу), верхний потенциал
    получает строку 0;
  - сохраняются структурные stack-edges, одинаковые X-колонки разводятся
    детерминированным сдвигом вниз, одно-колоночные differential tails остаются
    рядом со строкой пары; минимальная строка нормализуется в 0, X и колонки не
    меняются;
  - row budget (`soft`/`strict`) применяется после vertical remap; при
    `useOperatingPoint=false`, неактивных/нулевых подсказках и `low` влияние
    baseline остаётся прежним (для `low` — только ориентации).
- **Суффиксные шины не распознавались.** `VCC_1`/`GND_1` не проходили legacy
  `railKind`. В `electrical.ts` добавлены `potentialRailKind()` и
  `hintedRailKind()`: при активном OP и `balanced`/`high` имена
  `VDD/VCC/GND/VSS/VEE` с суффиксом (`_1`, `:core`, `.x`, `-x`) получают kind
  по нормализованному потенциалу (≤ 1e-3 — `gnd`, ≥ 1−1e-3 — `vcc`) только
  при прохождении confidence-порога; `low` и неактивные подсказки суффиксные
  шины не повышают. Промежуточные и неизвестные напряжения никогда не
  считаются шиной или 0 В.
- **Неверный символ питания для `GND_1`.** `scene.ts` и
  `InteractiveSchematic.tsx` определяли kind только через legacy `railKind`,
  поэтому `GND_1` мог рисоваться как `vcc`/open-pin. `semanticLayout()` теперь
  сохраняет фактически выбранные kinds в
  `InteractiveLayoutResult.powerKinds`, а scene/React используют их с прежним
  fallback на legacy `railKind`.

### 15.2 Тесты и проверки

- NetlistDraw: `npm test` — `9 файлов, 205 passed`; `npm run typecheck` по всем
  четырём workspace прошёл. В `packages/core/test/electrical.test.ts` добавлены
  регрессии: 20 В source и supply-зеркала сверху, 0 В земля снизу, 0.7 В bias
  рядом с низом, правильные символы `VCC_1:1`/`GND_1:2`, детерминизм
  `balanced`/`high`, `low` без vertical remap и без OP-символов суффиксных шин,
  row budget `soft`/`strict` на 3 строки, валидность рисунка.
- MMO-CHIP-A: focused
  `npx vitest run frontend/src/lib/simulation/operatingPoint/opGuidedRegression.test.ts`
  — `10/10 passed`; полный frontend `npm test -w frontend` — `127 файлов, 1111
  passed`; полный backend `npm test -w backend` — `362 tests, 355 passed, 0
  failed, 7 skipped`. Первый параллельный backend-прогон дал единичное падение
  `backend/src/mcp/mcp.test.ts` (рядом с прохождением этого файла отдельно
  `11/11`), повторный полный прогон прошёл без ошибок. В
  `opGuidedRegression.test.ts` добавлена интеграционная регрессия вертикального
  размещения, символов питания, `low` и strict row budget с проверкой
  электрической эквивалентности.
- Проверка на реальном fixture `data/dies/import-051b66d5e52b` (регион
  `bandgap`): `errors []`, `contacts 0`, `overlaps 0`, `intrusions 0`, OP-режим
  даёт 9 строк, `VCC_1:111`/`GND_1:160` получают правильные kinds; baseline
  сохраняет 8 строк и прежний bbox.
- Benchmark перезапущен на реальном ngspice:
  `benchmarks/op-guided-layout/results.json` (`generatedAt
  2026-12-30T07:09:22.273Z`) и `gallery/index.html` обновлены. Инварианты:
  18/18 детерминированных baseline, 0 mode errors, 6 skipped, 0 connectivity
  violations, 0 electrical-preservation violations, 0 row-limit violations,
  0 symbol overlaps. Mode D: строки 4.00 (+0.29), пересечения 1.29 (+0.06),
  изгибы 13.47 (−0.18), длина 2516.76 (+283.94), инверсии 0/109. Mode E:
  строки 4.06 (+0.35), пересечения 1.35 (+0.12), длина 2540.29 (+307.47).
  Mode C (`low`) остаётся orientation-only; F-3/F-4/F-6 дают +509.82/+449.24/
  +375.71 px длины соответственно.

### 15.3 Документация

- Применён `mmo-docs.patch` после успешного `git apply --check`:
  `README.md`/`README.ru.md` (преемственность цифрового маршрута и аналоговой
  экстракции), `docs/user-guide.md`/`docs/user-guide.ru.md` (практический
  маршрут для цифровых и аналоговых ячеек на одном DIE), новый
  `docs/architecture/ARCHITECTURE_PRINCIPLES.md`; ссылка на него добавлена в
  `docs/README.md`.
- Обновлены `docs/op-guided-layout/`: `placement-algorithm.md` (распознавание
  шин, vertical remap phase, `powerKinds`), `architecture.md`, `limitations.md`,
  `manual-test-plan.md` (строка 20 и подробные шаги), `benchmark.md`,
  `final-report.md` (разделы 3, 6, 7, 9, 10 и этот addendum).
- В NetlistDraw обновлены `README.md` (краткое описание opt-in
  `electricalHints`/`verticalPlacement`) и `docs/ANALOG_LAYOUT.md` (раздел
  «Optional electrical hints and vertical placement»: API, пороги, вертикальный
  remap, суффиксные шины и `powerKinds`, неизменность baseline без опций).
- `AGENTS.md` не изменялся. Для последующего согласования предлагается добавить
  в него ссылку на `docs/architecture/ARCHITECTURE_PRINCIPLES.md` и правило
  «Engineering changes» из подготовленного шаблона; без отдельного решения
  пользователя файл не трогался.
- Пользовательские untracked-файлы MMO (`CONTRIBUTOR_CODE_AUDIT.md`,
  `docs/architecture/mmo-spec-research/`, `docs/op-guided-layout-prompt.md`,
  `session-723cae9a-7eac-4c72-a3e4-de078878525f.md`,
  `benchmarks/op-guided-layout/last-run.log`) и NetlistDraw
  (`scripts/inspect-drawing.mjs`, `benchmarks/reverse/`) сохранены без
  изменений и не включены в коммиты.

### 15.4 Git

Изменения закоммичены в `feature/op-guided-layout` обоих репозиториев и по
явному запросу пользователя отправлены в `origin/feature/op-guided-layout`
(MMO-CHIP-A — fast-forward от базы ветки; NetlistDraw — новая ветка явным
refspec, не `main`). Merge в `main`, force-push, npm publish и deploy не
выполнялись. SHA коммитов приведены в ответе ассистента.
