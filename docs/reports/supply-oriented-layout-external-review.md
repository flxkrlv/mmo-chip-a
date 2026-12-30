# Supply-oriented placement v2 — external review handoff

Дата: 2026-12-30. Файл для внешнего ревью ветки
`feature/supply-oriented-placement` в двух репозиториях. Публичный default
не менялся, merge/publish/deploy не выполнялись; запушены только ветки
`feature/supply-oriented-placement`.

## 1. Коммиты и ветки

| Репозиторий | Ветка | Base (до работы) | Review commit |
|---|---|---|---|
| `flxkrlv/NetlistDraw` (`F:\MMOCHIP\NetlistDraw`) | `feature/supply-oriented-placement` | `d206d81faeaa0feed3d758fbe6463ffafe976bf4` | `70ebc32c4ac669a74a6faa653f05648663fd308e` |
| `flxkrlv/mmo-chip-a` (`F:\MMOCHIP\boron\mmo-chip-a`) | `feature/supply-oriented-placement` | `d31029090a075c051f7070909b731e9e13d8c7ae3` | `ed0e972b66fbcd9240ee68751c9556dce8cf6994` (реализация, benchmark, docs); этот handoff-файл — следующим коммитом в той же ветке |

Ссылки на ветки:
- https://github.com/flxkrlv/NetlistDraw/tree/feature/supply-oriented-placement
- https://github.com/flxkrlv/mmo-chip-a/tree/feature/supply-oriented-placement

## 2. Что проверять в первую очередь

### NetlistDraw (`70ebc32`)

- `packages/core/src/layout/supply.ts` — supply-domain analysis: provenance
  (`explicit/name/topology/op/structure`), роли `top/bottom/reference`,
  независимые домены, конфликты, структурные единицы, natural height,
  logical rows, locks.
- `packages/core/src/layout/placementV2.ts` — модель строк/колонок для
  `analog/compact/wide`, OP-ограничения и ранжирование до геометрии,
  кандидаты, cost, dominance, locks.
- `packages/core/src/layout/semanticV2.ts` — пайплайн v2: валидация опций,
  baseline control point, свежий поиск под лимитом, Soft guard (≥15% длина /
  ≥25% ширина), Strict failure без false success, диагностика `search`.
- `packages/core/src/layout/treeRouter.ts` — rail-bus shared-tree маршрутизация
  (pre-reserved шины, Prim-подключение выводов, escaped pins).
- `packages/core/src/layout/engine.ts` — диспетчеризация v2 до legacy
  `semanticLayout`; при неудаче/отказе — legacy semantics/ELK/grid с явной
  пометкой fallback и Strict failure.
- `packages/core/src/layout.ts`, `electrical.ts`, `index.ts` — публичные
  `layoutShape`, `verticalPlacement`, `lockedPositions`, типы и экспорты
  валидаторов/диагностики.
- `packages/react/src/InteractiveSchematic.tsx` — проброс `layoutShape`.
- `packages/core/test/v2-placement.test.ts` — 17 v2-тестов (включая locks,
  Soft/Strict, fallback, rail geometry).
- Legacy-файлы `placement.ts`/`semantic.ts` не менялись и остаются A/B
  control при отсутствии `layoutShape`.

### MMO-CHIP-A (`ed0e972`)

- `frontend/src/lib/schematic/layoutShape.ts` — чистая модель preferences
  (`legacy/analog/compact/wide/custom`), маппинг в API-запрос, миграция,
  env default.
- `frontend/src/state/preferences.ts` — schema v4, `maxDeviceRows`,
  `lastCustomMaxDeviceRows`, `rowLimitMode`; миграция нормализует старые
  значения, сохранённый положительный лимит открывает Custom, Custom→Auto
  снимает активный лимит с запоминанием числа, OP не включается автоматически.
- `frontend/src/components/netlist/NetlistSettingsPanel.tsx`,
  `LayoutDiagnosticsPanel.tsx`, `SchematicViewPanel.tsx`,
  `InteractiveAnalogSchematic.tsx` — GUI, диагностика, Debug JSON, проброс
  `layoutShape` и `lockedPositions`.
- `frontend/src/i18n/{en,ru}/operatingPoint.json` — строки Layout v2,
  диагностики и статусов; русские строки проверены.
- `shared/src/settings.ts` — сериализация новых полей.
- `benchmarks/supply-layout-v2/` — Gate 6 runner, независимые проверки,
  ngspice OP, fixtures, gallery, `summary.json`; в `.gitignore` вынесены
  тяжёлые генерируемые `results.json`, `gallery/data.json`, `gallery/svg/`.
- `docs/supply-oriented-layout/` и `docs/reports/supply-oriented-layout-*.md` —
  архитектура, API, GUI/миграция, benchmark, ограничения, финальный отчёт.

## 3. Результаты проверок (локально, перед push)

- NetlistDraw: `npx tsc --noEmit -p packages/core/tsconfig.json` — OK;
  `npm test` — 10 файлов / 222 теста PASS; `npm run typecheck` — OK;
  `npm run build -w netlistdraw` и `npm run build -w @netlistdraw/react` — OK.
- MMO-CHIP-A (с очищенными `JWT_SECRET`, `MMOCHIP_TOKEN`): `npm test` —
  backend 355 PASS / 7 skip, frontend 129 файлов / 1120 тестов PASS;
  `npx tsc --noEmit -p frontend/tsconfig.json` — OK; `npm run build` — OK.
- Повторный прогон MMO после исправления русских строк i18n дал те же
  результаты (355/1120, tsc OK, build OK).
- Gate 6 benchmark (`npx tsx benchmarks/supply-layout-v2/run.ts`, exit 0):
  46 схем (18 исторических + 28 новых, holdouts `p15`, `p23`), 1 128
  sweep-прогонов, 0 ошибок; детерминизм 0/184; control point 184/184;
  реальный ngspice OP — 44/46 (не прошли `p21-plusminus-reference`:
  `instance vg is a shorted VSRC`, и `17-invalid-models` с намеренно
  невалидными моделями).

### P0/P1 — все PASS

- P0: 0 новых электрических ошибок; 184/184 control-point; Strict 0 false
  success (415 success / 149 честных отказа); Soft 204 задокументированных
  exceed; `p12-par-14-d8` 14×8: limit 16 и 15 дают идентичный fingerprint
  `92d5250a42015d28a6413acc7f51f5cf3c7d835b75b71a4c28a94db10de83b87`
  (8 строк), limit 7 Soft guard отклоняет 4-строчный кандидат (длина +87.7%,
  ширина +89.4%) и оставляет baseline 8 с warning; rails глобально вне
  device shell; unusable/equal OP identity; структурные пары/каскоды; 3
  примера улучшения Balanced.
- P1: large analog 17 схем, OP Off — медиана длины 1.084 (total 1.272,
  worst 1.923); crossings 266→244 (−8.3%); wide parallel depth не растёт;
  медиана placement+routing 1.19× (worst 3.226× на `p19`).

### Лучшие/худшие по длине (OP Off, legacy continuous → v2 Analog continuous)

- Лучшие: `p20-zero-minus5` −25.7% (3426→2546, crossings 2→0),
  `p22-boosted-node` −21.3% (4270→3360), `14-floating-nodes` −17.1%
  (1168→968); далее `09-common-source-amplifier` −15.0%, `p12-par-14-d8`
  −11.9% (16→8 строк, crossings 2→0).
- Худшие: `p19-dual-domain-ota-pair` +92.3% (32280→62070, rows 13→3,
  crossings 70→92, timing 3.23×), `p17-fully-diff-ota-cmfb` +77.9%
  (13546→24096), `03-resistive-bridge` +47.1% (2188→3218); далее `p25`
  +43.1% (16700→23900), `p28` +42.1%, `p15` +40.2%.

### OP Off → Balanced (отдельный вывод)

Фиксированный знаменатель **1603** отношения на **44** схемах: **82 → 51**
нарушение; улучшены 12 схем, ухудшена 1 (`p28`: 3→4), без изменений 16,
структурных регрессий 0. Взаимное размещение (не rotation) подтверждено по
SVG transforms: `12-negative-supply` (R1/R2 под Q1, 5→0), `p22-boosted-node`
(Rboot/Rnboot swap, 6→0), `p14-cascode-mirror-multi-output` (6→0).

### P1 separate-analysis (не FAIL, см. `limitations.md`)

- Длина >20%: `13-dual-supply-domains` +24%, `p19` +92.3%, `p23` +35.9%,
  `p25` +43.1%, `p26` +21.9%, `p28` +42.1%.
- Ширина >50%: `p05` +165%, `p06` +248%, `p10` +135%, `p11` +150%,
  `p19` +214%, `p23` +116%, `p25` +94%, `p26` +228%, `p27` +180%,
  `p28` +62%.
- Crossings +≥3: `p19` 70→92, `p28` 21→24.
- Worst timing: `p19` 3.226× (placement 3.02→6.29 ms, routing
  19.62→66.75 ms).

## 4. Что не закоммичено намеренно

Пользовательские/чужие файлы и тяжёлые генерируемые артефакты не входят в
коммиты:

- MMO-CHIP-A: `CONTRIBUTOR_CODE_AUDIT.md`, `benchmarks/op-guided-layout/baseline-v1/`,
  `benchmarks/op-guided-layout/last-run.log`, `docs/architecture/mmo-spec-research.zip`,
  `docs/architecture/mmo-spec-research/`, `docs/op-guided-layout-prompt.md`,
  `session-*.md`; а также `benchmarks/supply-layout-v2/results.json` (34.5 MB),
  `gallery/data.json` (6.2 MB), `gallery/svg/` (29.6 MB) — исключены через
  `benchmarks/supply-layout-v2/.gitignore`, пересоздаются командой
  `npx tsx benchmarks/supply-layout-v2/run.ts`. Лёгкий `summary.json` (103 KB)
  закоммичен.
- NetlistDraw: `scripts/inspect-drawing.mjs` (локальная правка пользователя),
  `benchmarks/reverse/` (untracked пользователя).

## 5. Как воспроизвести

```powershell
# 1. NetlistDraw
cd F:\MMOCHIP\NetlistDraw
npx tsc --noEmit -p packages/core/tsconfig.json
npm test
npm run typecheck
npm run build -w netlistdraw
npm run build -w @netlistdraw/react

# 2. Связать локальный NetlistDraw с MMO-CHIP-A
cd F:\MMOCHIP\boron\mmo-chip-a
node scripts/link-netlistdraw-local.mjs

# 3. MMO-CHIP-A тесты/сборка
$env:JWT_SECRET=$null; $env:MMOCHIP_TOKEN=$null
npm test
npx tsc --noEmit -p frontend/tsconfig.json
npm run build

# 4. Gate 6 benchmark + пересборка Gate 7 галереи
npx tsx benchmarks/supply-layout-v2/run.ts
node benchmarks/supply-layout-v2/serve.mjs   # http://127.0.0.1:4185/
```

Ручная проверка GUI: `docs/supply-oriented-layout/gui-and-migration.md` §4
(10-минутный план). Rollout для fresh settings:
`VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog` в `.env.local`; rollback — Layout
shape → `Legacy (previous)` (или убрать/сменить env на `legacy`). Публичный
default остаётся legacy до решения владельца.

## 6. Документы для чтения

- `docs/supply-oriented-layout/final-report.md` — полный русский отчёт
  (таблица 46 схем, OP-таблица, P0/P1, 10-минутный путь, stop-команды).
- `docs/supply-oriented-layout/architecture.md` — архитектура и пайплайн.
- `docs/supply-oriented-layout/api-and-options.md` — API, приоритеты,
  валидация, fallback, диагностика, сериализация.
- `docs/supply-oriented-layout/gui-and-migration.md` — GUI, preferences v4,
  миграция, rollout/rollback, manual acceptance.
- `docs/supply-oriented-layout/benchmark.md` — фикстуры, метрики, все
  таблицы, sweep `p12`, timing, P0/P1, галерея.
- `docs/supply-oriented-layout/limitations.md` — ограничения и P1
  separate-analysis.
- `docs/reports/supply-oriented-layout-report.md` — краткая сводка.

## 7. Известные открытые вопросы (не дефекты P0/P1)

- Ручная приёмка GUI владельцем ещё не проведена; публичный default
  осознанно оставлен legacy.
- P1 separate-analysis случаи роста длины/ширины/crossings перечислены выше
  и в `limitations.md`; `p19` — худший по времени (3.23×) и длине (+92.3%).
- `p28` Balanced ухудшил OP-нарушения на 1 (3→4) без структурных регрессий.
- Все 46 схем синтетические; реальные foundry netlists не проверялись.
- `p21` не проходит ngspice OP; `17-invalid-models` намеренно невалиден.
- Нерешённых FAIL/NOT TESTED среди P0/P1 нет.

## 8. Локальный loopback (если ещё запущен)

- MMO GUI: `http://localhost:5173/` (PID 27628)
- Backend health: `http://localhost:3001/api/health` (PID 20596)
- Галерея: `http://127.0.0.1:4185/` (PID 10392)

Остановка:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 3001,5173,4185 |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```
