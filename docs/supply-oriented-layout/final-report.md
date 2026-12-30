# Финальный отчёт: supply-oriented semantic placement и OP-guided layout v2 (Gates 0–7)

Дата: 2026-12-30. Русская версия итогового отчёта по задаче
`supply-oriented-placement-agent-prompt.md`. Работа выполнена локально в
ветках `feature/supply-oriented-placement` обоих репозиториев; изменения
**не закоммичены**, не выполнены push, merge, публикация, деплой и смена
публичного default.

## 1. Репозитории, ветки и SHA

| Репозиторий | Ветка | Фактический HEAD (не изменялся) | Состояние |
|---|---|---|---|
| NetlistDraw (`F:\MMOCHIP\NetlistDraw`) | `feature/supply-oriented-placement` | `d206d81faeaa0feed3d758fbe6463ffafe976bf4` | все изменения локальные, незакоммиченные; `scripts/inspect-drawing.mjs`, `benchmarks/reverse/` сохранены |
| MMO-CHIP-A (`F:\MMOCHIP\boron\mmo-chip-a`) | `feature/supply-oriented-placement` | `d31029090a075c051f7070909b731e9e13d8c7ae3` | все изменения локальные, незакоммиченные; пользовательские untracked-файлы сохранены |

Примечание: SHA из промпта были перепутаны относительно репозиториев;
записаны фактические HEAD, история не переписывалась.

## 2. Статус Gates 0–7

| Gate | Содержание | Статус |
|---|---|---|
| 0 | Аудит архитектуры, фиксация baseline, выбор точек интеграции | завершён |
| 1 | Новый путь v2 без destructive row folding / skyline-порогов / OP Y-remap; rails отвязаны от 12-device threshold; legacy сохранён | завершён |
| 2 | Supply-domain analysis (provenance, домены, структурные единицы, natural height, logical rows, locks) | завершён |
| 3 | OP relations в ограничениях/ранжировании до геометрии; low/balanced/high; fallback; unusable/equal identity | завершён |
| 4 | Auto/Compact/Wide/Custom, baseline control point, свежий поиск под лимитом, Soft guard, Strict без false success, dominance, shortlist, wide без второй полки | завершён |
| 5 | NetlistDraw API/types + MMO GUI (Layout shape, Power rails, OP, Custom/Advanced, diagnostics, debug JSON), preferences/migration, env toggle, rollback | завершён |
| 6 | Benchmark 46 схем (18 старых + 28 новых), независимые проверки, sweep, timing, determinism, P0/P1 | завершён |
| 7 | Локальная A/B HTML-галерея с real-browser проверкой, документация/отчёты, русский handoff, 10-минутный путь приёмки | завершён |

## 3. Что удалено, что сохранено

**Удалено:** только собственные временные файлы бенчмарка
(`probe*.ts`, `probe.log`, `run.log`, `tmp/`, `prof/`). Пользовательские
файлы, старые отчёты, legacy placement, старые benchmark-схемы и режимы A–G
не удалялись.

**Сохранено и не изменено по смыслу:** legacy semantic/ELK/grid размещение,
старые вызовы `layoutCircuit` без `layoutShape`, старое поведение
`electricalHints`/`verticalPlacement` на legacy-пути, все существующие тесты,
документация `docs/op-guided-layout/` (история сохранена), baseline-артефакты
`benchmarks/op-guided-layout/baseline-v1/`, `last-run.log`, пользовательские
`docs/op-guided-layout-prompt.md`, `CONTRIBUTOR_CODE_AUDIT.md`,
`session-*.md`, `docs/architecture/mmo-spec-research*`,
`scripts/inspect-drawing.mjs`, `benchmarks/reverse/`.

**Новый путь v2 не использует:** destructive row folding (`centers.clear`,
`floor(level/max)`, `level % max`, `foldCol++`), порог >14 колонок / `sqrt`
skyline, post-placement OP Y-remap, 12-device dense threshold для rails.
Legacy-путь остаётся доступным как A/B control.

## 4. Проверки сборки и тестов

- NetlistDraw: `npx tsc --noEmit -p packages/core/tsconfig.json` — OK;
  `npm test` — 10 файлов / 222 теста PASS; `npm run typecheck` — OK;
  `npm run build -w netlistdraw` и `npm run build -w @netlistdraw/react` — OK.
- MMO-CHIP-A (с очищенными `JWT_SECRET`, `MMOCHIP_TOKEN`): `npm test` —
  backend 355 PASS / 7 skip, frontend 129 файлов / 1120 тестов PASS;
  `npx tsc --noEmit -p frontend/tsconfig.json` — OK; `npm run build` — OK.
- Standalone linked-package прогон (`node standalone-v2.mjs`): default
  semantic rows 7; `layoutShape: "analog"` rows 3 (naturalHeight 3); rollback
  default идентичен (`rollbackIdentical: true`); Strict limit 2 на
  структурной глубине 3 возвращает валидный рисунок с `satisfied: false` и
  предупреждением `Strict row limit 2 is impossible: Mandatory structural
  depth 3 exceeds limit 2.`
- Локальный стек запущен: backend `http://localhost:3001/api/health` (200,
  `{"ok":true,"version":"2.3.0"}`), frontend `http://localhost:5173/` (200),
  gallery `http://127.0.0.1:4185/` (200, плюс `/data.json`, `/results.json`,
  `/summary.json`).

## 5. P0/P1 — итог

Все P0 и P1 **PASS**; FAIL и NOT TESTED среди P0/P1 нет.

| Уровень | Критерий | Результат |
|---|---|---|
| P0 | Новые электрические ошибки / потеря устройств / перестановка выводов / нарушение locks / overlap / wire intrusion | **PASS** — 0 |
| P0 | Контрольная точка: лимит неактивен → геометрия и backend не меняются; Auto воспроизводим | **PASS** — 184/184 |
| P0 | Strict: нет false success; невозможно выполнимый лимит и два locked на одной линии / два разных covered | **PASS** — false 0 main, 0 sweep; 149 честных отказов |
| P0 | Soft: документированный exceed с причиной; Strict дороже при выборе fitting; оба fit | **PASS** — 204 exceed с причиной; unit-тесты Soft guard/Strict fitting/impossible |
| P0 | 14×8: нет разрыва 16→15; ≤15 baseline не меняется; R→R−1 проверен | **PASS** — baseline 8; limit16=limit15=fingerprint `92d5250a…`; R−1=7 Soft guard вернул 8 с warning; limit15 unchanged |
| P0 | Глобальные шины и символы вне device shell; Auto Analog single-domain без фрагментации; multi-domain независимы | **PASS** |
| P0 | Структурные отношения (pairs/cascodes) с OP и без OP | **PASS** |
| P0 | ≥2 примера улучшения Balanced, один — взаимное размещение (не rotation) | **PASS** — 3 примера |
| P1 | Медиана длины large analog continuous OP Off / old ≤1.10 | **PASS** — 1.084 (total 1.272, worst 1.923) |
| P1 | Рост суммарных crossings ≤10% | **PASS** — 266→244 (−8.3%) |
| P1 | Wide: глубина parallel branches не растёт | **PASS** (p01..p12, noSecondShelf) |
| P1 | Analog: нет новых «этажей» только ради квадратности | **PASS** |
| P1 | Balanced снижает OP violations без структурных регрессий | **PASS** — 82→51 из 1603, structural regressions 0 |
| P1 | Медиана placement+routing large set ≤2× old fixed backend | **PASS** — 1.19 (worst 3.226, p19) |

P1 случаи, требующие отдельного анализа (не FAIL, описаны в
`docs/supply-oriented-layout/limitations.md`):

- рост длины >20%: `13-dual-supply-domains` +24.0%, `p19-dual-domain-ota-pair`
  +92.3%, `p23-large-ota-bias-mirror-60` +35.9%, `p25-miller-ota-bias-bank`
  +43.1%, `p26-bandgap-buffer` +21.9%, `p28-cascode-mirror-bank6` +42.1%;
- рост ширины >50%: `p05` +165%, `p06` +248%, `p10` +135%, `p11` +150%,
  `p19` +214%, `p23` +116%, `p25` +94%, `p26` +228%, `p27` +180%, `p28`
  +62%;
- рост crossings ≥3: `p19` 70→92 (+22), `p28` 21→24 (+3);
- худший timing: `p19` 3.226× (placement 3.02→6.29 мс, routing 19.62→66.75 мс).

## 6. Старые/новые результаты по схемам (OP Off, legacy continuous → v2 Analog continuous)

Полная таблица 46 схем (`*` — holdout фикстуры; 18 исторических + 28 новых).
Δ длины — в скобках; W×H — bbox сцены.

| Схема | Кат. | Устр. | Строки | Длина (Δ) | Пересеч. | W×H old → new |
|---|---|---:|---|---:|---:|---|
| 01-resistive-divider | passive | 4 | 3→3 | 838→898 (+7.2%) | 0→0 | 480×650 → 480×630 |
| 02-long-resistive-chain | passive | 13 | 12→12 | 2548→2608 (+2.4%) | 0→0 | 480×1730 → 480×1710 |
| 03-resistive-bridge | passive | 6 | 3→3 | 2188→3218 (+47.1%) | 0→1 | 840×650 → 1200×630 |
| 04-nmos-current-mirror | current-mirror | 5 | 2→2 | 1424→1584 (+11.2%) | 0→0 | 660×530 → 720×510 |
| 05-pmos-current-mirror | current-mirror | 5 | 2→2 | 1444→1564 (+8.3%) | 0→0 | 660×530 → 720×510 |
| 06-cascode-current-mirror | current-mirror | 7 | 3→3 | 2650→2850 (+7.5%) | 1→1 | 840×650 → 840×630 |
| 07-bjt-current-mirror | current-mirror | 5 | 2→2 | 1348→1478 (+9.6%) | 0→0 | 660×530 → 720×510 |
| 08-diff-pair-active-load | amplifier | 10 | 3→3 | 4982→5522 (+10.8%) | 4→6 | 1380×650 → 1380×630 |
| 09-common-source-amplifier | amplifier | 5 | 2→2 | 2004→1704 (−15.0%) | 0→0 | 840×530 → 840×510 |
| 10-two-stage-ota | amplifier | 15 | 3→3 | 8706→9436 (+8.4%) | 12→12 | 1740×650 → 2100×630 |
| 11-bandgap-like | reference | 8 | 3→3 | 3812→3382 (−11.3%) | 2→2 | 1020×650 → 1080×630 |
| 12-negative-supply | supply | 7 | 3→3 | 3006→3836 (+27.6%) | 1→4 | 1020×650 → 1020×690 |
| 13-dual-supply-domains | supply | 10 | 2→2 | 3202→3972 (+24.0%) | 1→2 | 1200×440 → 1200×570 |
| 14-floating-nodes | edge-case | 6 | 3→3 | 1168→968 (−17.1%) | 0→0 | 660×650 → 660×630 |
| 15-hierarchical-subcircuits | hierarchy | 3 | 2→1 | 1815→1905 (+5.0%) | 1→1 | 1160×530 → 1160×410 |
| 16-multiple-instances | hierarchy | 3 | 2→1 | 3332→3762 (+12.9%) | 4→3 | 1160×620 → 1160×554 |
| 17-invalid-models | edge-case | 3 | 2→2 | 896→986 (+10.0%) | 0→0 | 480×530 → 490×510 |
| 18-long-stack-insufficient-rows | edge-case | 13 | 12→12 | 2548→2608 (+2.4%) | 0→0 | 480×1730 → 480×1710 |
| p01-par-1-d2 | parallel-matrix | 3 | 2→2 | 648→708 (+9.3%) | 0→0 | 480×530 → 480×510 |
| p02-par-2-d2 | parallel-matrix | 5 | 2→2 | 1098→1228 (+11.8%) | 0→0 | 660×530 → 660×510 |
| p03-par-4-d2 | parallel-matrix | 9 | 2→2 | 2018→2148 (+6.4%) | 0→0 | 1020×530 → 1020×510 |
| p04-par-8-d2 | parallel-matrix | 17 | 2→2 | 3858→3988 (+3.4%) | 0→0 | 1740×530 → 1740×510 |
| p05-par-16-d2 | parallel-matrix | 33 | 6→2 | 8208→7668 (−6.6%) | 3→0 | 1200×1010 → 3180×510 |
| p06-par-32-d2 | parallel-matrix | 65 | 8→2 | 15398→15028 (−2.4%) | 5→0 | 1740×1250 → 6060×510 |
| p07-par-4-d3 | parallel-matrix | 13 | 3→3 | 2418→2548 (+5.4%) | 0→0 | 1020×650 → 1020×630 |
| p08-par-4-d3-plus1 | parallel-matrix | 14 | 3→3 | 2723→2953 (+8.4%) | 0→0 | 1200×650 → 1200×630 |
| p09-par-13-d2 | parallel-matrix | 27 | 2→2 | 6158→6228 (+1.1%) | 0→0 | 2640×530 → 2640×510 |
| p10-par-14-d2 | parallel-matrix | 29 | 6→2 | 7398→6748 (−8.8%) | 3→0 | 1200×1010 → 2820×510 |
| p11-par-15-d2 | parallel-matrix | 31 | 6→2 | 7758→7148 (−7.9%) | 3→0 | 1200×1010 → 3000×510 |
| p12-par-14-d8 | parallel-matrix | 113 | 16→8 | 15158→13348 (−11.9%) | 2→0 | 2100×2210 → 2820×1230 |
| p13-pmos-diffpair-active-load | differential-pair | 11 | 3→3 | 5356→5906 (+10.3%) | 3→7 | 1560×650 → 1560×630 |
| p14-cascode-mirror-multi-output | current-mirror | 19 | 3→3 | 9962→9692 (−2.7%) | 18→16 | 1740×650 → 1920×630 |
| p15-folded-cascode-ota* | amplifier | 20 | 8→4 | 11684→16384 (+40.2%) | 16→17 | 1210×1250 → 2820×750 |
| p16-bandgap-startup | reference | 13 | 3→3 | 4880→5620 (+15.2%) | 2→4 | 1380×650 → 1560×630 |
| p17-fully-diff-ota-cmfb | amplifier | 22 | 7→3 | 13546→24096 (+77.9%) | 34→28 | 1030×1130 → 3720×630 |
| p18-ladder-30-taps | passive | 48 | 31→31 | 14738→15758 (+6.9%) | 5→2 | 1920×4010 → 1920×3990 |
| p19-dual-domain-ota-pair | supply-domains | 60 | 13→3 | 32280→62070 (+92.3%) | 70→92 | 2100×2000 → 6600×810 |
| p20-zero-minus5 | supply | 7 | 1→2 | 3426→2546 (−25.7%) | 2→0 | 1380×320 → 1020×510 |
| p21-plusminus-reference | supply | 11 | 3→3 | 6410→8280 (+29.2%) | 8→11 | 1560×650 → 1560×750 |
| p22-boosted-node | supply | 8 | 2→2 | 4270→3360 (−21.3%) | 1→3 | 1380×530 → 1200×510 |
| p23-large-ota-bias-mirror-60* | amplifier | 72 | 7→3 | 32504→44174 (+35.9%) | 43→31 | 3550×1130 → 7680×630 |
| p24-chain-12-taps | passive | 17 | 12→12 | 4098→4168 (+1.7%) | 1→1 | 840×1730 → 840×1710 |
| p25-miller-ota-bias-bank | amplifier | 33 | 8→3 | 16700→23900 (+43.1%) | 31→23 | 1920×1250 → 3720×630 |
| p26-bandgap-buffer | reference | 23 | 8→3 | 15634→19064 (+21.9%) | 23→11 | 1080×1250 → 3540×630 |
| p27-four-channel-diff-bank | amplifier | 30 | 9→3 | 19880→23760 (+19.5%) | 40→41 | 1200×1370 → 3360×630 |
| p28-cascode-mirror-bank6 | current-mirror | 32 | 7→3 | 15280→21710 (+42.1%) | 21→24 | 1740×1130 → 2820×630 |

### 3 лучших и 3 худших по длине (OP Off)

**Лучшие:**
1. `p20-zero-minus5` — −25.7%: 3426→2546, crossings 2→0, rows 1→2.
2. `p22-boosted-node` — −21.3%: 4270→3360, rows 2→2 (crossings 1→3).
3. `14-floating-nodes` — −17.1%: 1168→968, crossings 0→0.

Следующие: `09-common-source-amplifier` −15.0% (2004→1704),
`p12-par-14-d8` −11.9% (15158→13348, rows 16→8, crossings 2→0).

**Худшие:**
1. `p19-dual-domain-ota-pair` — +92.3%: 32280→62070, rows 13→3, crossings
   70→92, ширина 2100→6600, timing 3.23×.
2. `p17-fully-diff-ota-cmfb` — +77.9%: 13546→24096, rows 7→3, crossings
   34→28, ширина 1030→3720.
3. `03-resistive-bridge` — +47.1%: 2188→3218, crossings 0→1, ширина
   840→1200.

Далее: `p25` +43.1%, `p28` +42.1%, `p15` +40.2%.

## 7. Влияние OP (отдельный вывод)

Сравнение OP Off → Balanced на одном и том же фиксированном наборе
отношений (44 схемы с пригодным OP, знаменатель 1603): **82 → 51
нарушение**. Улучшились 12 схем, ухудшилась 1 (`p28`: 3→4), без изменений
16 (нули), структурных регрессий **0**.

| Схема | Знаменатель | Off | Balanced | Δ | Строки | Длина |
|---|---:|---:|---:|---:|---|---|
| 12-negative-supply | 12 | 5 | 0 | −5 | 3→4 | 3836→3616 |
| 13-dual-supply-domains | 17 | 3 | 0 | −3 | 2→4 | 3972→5272 |
| p14-cascode-mirror-multi-output | 41 | 6 | 0 | −6 | 3→4 | 9692→12002 |
| p16-bandgap-startup | 28 | 1 | 0 | −1 | 3→4 | 5620→6100 |
| p18-ladder-30-taps | 102 | 4 | 0 | −4 | 31→31 | 15758→16718 |
| p22-boosted-node | 15 | 6 | 0 | −6 | 2→4 | 3360→4480 |
| p23-large-ota-bias-mirror-60 | 119 | 6 | 4 | −2 | 3→6 | 44174→48104 |
| p24-chain-12-taps | 34 | 1 | 0 | −1 | 12→12 | 4168→4288 |
| p25-miller-ota-bias-bank | 66 | 3 | 2 | −1 | 3→5 | 23900→25200 |
| p26-bandgap-buffer | 54 | 4 | 3 | −1 | 3→3 | 19064→18994 |
| 09-common-source-amplifier | 7 | 2 | 1 | −1 | 2→3 | 1704→1934 |
| 10-two-stage-ota | 36 | 5 | 4 | −1 | 3→5 | 9436→10796 |
| p28-cascode-mirror-bank6 | 79 | 3 | 4 | +1 | 3→4 | 21710→23320 |

Влияние OP **доказано** не только поворотом символов (по SVG
`data-device-id` transform):

- `12-negative-supply`: Off `R1@(295,175)`, `R2@(115,175)` над Q1; Balanced
  переносит оба под Q1 в `(115,415)`/`(115,535)` (взаимное размещение и
  смена рядов), violations 5→0, длина 3836→3616, ширина 1020→840.
- `22-boosted-node`: `Rboot`/`Rnboot` меняются рядами (`Rnboot@475,175`,
  `Rboot@475,295` → `Rboot@475,175`, `Rnboot@475,295`), M1/M2 сдвигаются,
  6→0.
- `p14-cascode-mirror-multi-output`: каскодные пары меняют ряды/ветви, 6→0.

Ограничения: OP полезен не всегда — `p28` ухудшился на 1 нарушение,
`13-dual-supply-domains` и `p22` платят длиной/рядами; `p21` и
`17-invalid-models` не имеют пригодного OP (ngspice для `p21`: `instance vg
is a shorted VSRC`; `17` — намеренно невалидные модели); равные/непригодные
подсказки не меняют геометрию относительно OP Off. Полные определения
знаменателя, исключений и категорий — в `benchmark.md`.

## 8. Нерешённые дефекты и ограничения

- Известных нерешённых P0/P1 дефектов нет; FAIL/NOT TESTED среди P0/P1 нет.
- Открытые вопросы (не дефекты): отдельный анализ P1-случаев роста
  длины/ширины/crossings (`p19`, `p17`, `p25`, `p28`, `p23`, `p26`, `p13`,
  `p05/p06/p10/p11/p27` — см. `limitations.md`); время `p19` 3.23× при
  медиане 1.19×; регрессия OP `p28` +1; синтетический характер всех 46 схем
  (нет реальных foundry netlist); ручная приёмка GUI владельцем ещё не
  проведена; публичный default осознанно оставлен legacy.
- Галерея и GUI не заявляют поддержку реальных кремниевых схем без
  дополнительной проверки; `p21` не проходит ngspice OP.

## 9. Готовность GUI и ручная приёмка

GUI готов к ручной приёмке: Layout settings содержит **Layout shape**
(`Legacy (previous)`, `Analog (Auto)`, `Compact`, `Wide`, `Custom`),
**Power rails**, независимые **Use node voltages for placement**,
**Voltage influence** Low/Balanced/High, **Show DC voltages on schematic**;
в Custom/Advanced — **Maximum device rows**, **Prefer limit / Soft**,
**Strict limit**. OP никогда не включается автоматически. Preferences
схемы v4: сохранённый положительный `maxDeviceRows` открывает Custom с
прежним режимом; отсутствие лимита = без лимита; невалидные старые
preferences нормализуются; Custom→Auto сбрасывает активный лимит, запоминая
последнее число; сохранённые ручные схемы не перезаписываются. Диагностика
показывает backend/fallback, shape, rails by domain, natural/actual rows,
request flags (binding/search attempted/geometry changed/satisfied),
покрытие OP, кандидатов с причинами отказа, cost breakdown, timings и
**Debug JSON**. Тема/терминология сохранены, aspect ratio отсутствует,
дублирующих контролов нет.

Переключатель для локальной проверки свежих настроек:
`VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog` в `.env.local` (действует только на
fresh settings, сохранённые настройки не переопределяет). Откат:
**Layout shape → Legacy (previous)** (или убрать/сменить env на `legacy`).
Публичный default остаётся старым до решения владельца по галерее.

## 10. Локальные URL, точные команды и 10-минутный путь приёмки

**URL (локальный loopback):**
- MMO-CHIP-A GUI: `http://localhost:5173/`
- Backend health: `http://localhost:3001/api/health`
- Галерея A/B: `http://127.0.0.1:4185/`
- Машиночитаемые результаты: `http://127.0.0.1:4185/results.json`,
  `http://127.0.0.1:4185/summary.json`

**Точные команды (из `F:\MMOCHIP\boron\mmo-chip-a`):**

```powershell
# полный Gate 6 benchmark + пересборка галереи
npx tsx benchmarks/supply-layout-v2/run.ts
# локальная галерея (127.0.0.1:4185)
node benchmarks/supply-layout-v2/serve.mjs
# MMO dev stack (backend 3001 + frontend 5173)
$env:JWT_SECRET=$null; $env:MMOCHIP_TOKEN=$null
npm run dev
```

Standalone-проверка v2 без MMO:
`node C:\Users\comes\AppData\Local\Temp\opencode\standalone-v2.mjs`
(импортирует `file:///F:/MMOCHIP/boron/mmo-chip-a/node_modules/netlistdraw/dist/index.js`).

**10-минутный путь ревью:**
1. Открыть `http://127.0.0.1:4185/` — выбрать `p12-par-14-d8` (14×8):
   переключить old/new, OP Off→Balanced, rails, Soft/Strict, лимит 16/15/7;
   убедиться в одинаковом масштабе/синхронном pan/zoom и отдельных Fit,
   метриках, причине выбора, худших сортировках и ссылках raw
   netlist/settings/SVG.
2. Открыть `p19-dual-domain-ota-pair`, `12-negative-supply`, `p22-boosted-node`,
   `p28-cascode-mirror-bank6` — сравнить лучшие/худшие и OP-эффект
   (взаимное размещение R1/R2, Rboot/Rnboot).
3. В MMO GUI (`http://localhost:5173/`) открыть аналоговый блок, пройти
   чек-лист из `docs/supply-oriented-layout/gui-and-migration.md` §4:
   Legacy → Analog → Compact/Wide → Custom Soft/Strict → OP Low/Balanced/High
   → диагностика/Debug JSON → locks/ручные позиции.
4. Проверить миграцию preferences (старый `maxDeviceRows` открывает Custom) и
   rollback на Legacy; убедиться, что OP не включается сам и ручная схема не
   перезаписывается.
5. Решение владельца: оставить публичный default legacy или переключить после
   приёмки.

**Loopback-процессы и остановка:** запущены backend PID 20596 (3001),
frontend PID 27628 (5173), gallery PID 10392 (4185); Chrome CDP 9223 не
слушает. Остановка (PID могут измениться при перезапуске):

```powershell
Get-NetTCPConnection -State Listen -LocalPort 3001,5173,4185 |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
# либо: Stop-Process -Id 20596,27628,10392 -Force
```

## 11. Real-browser доказательства Gate 7

- Скриншот: `C:\Users\comes\AppData\Local\Temp\opencode\gallery-gate7.png`.
- CDP-скрипты: `gallery-cdp-test.mjs`, `gallery-cdp-test2.mjs` — проверены
  загрузка, быстрые сценарии, переключение provider/scenario, OP
  Off→Balanced, 14×8 sweep, dual-domain, wide/strict, равенство transform
  pan/zoom, отдельные Fit L/R/Both, ссылки raw
  netlist/settings/diagnostics/SVG, сортировка worst и клик. NOT TESTED
  пунктов не осталось.

## 12. Документация

- `docs/supply-oriented-layout/architecture.md` — архитектура и пайплайн.
- `docs/supply-oriented-layout/api-and-options.md` — API, валидация,
  приоритеты, fallback, сериализация, диагностика.
- `docs/supply-oriented-layout/gui-and-migration.md` — GUI, миграция,
  rollout/rollback и ручной план приёмки.
- `docs/supply-oriented-layout/benchmark.md` — фикстуры, метрики, таблицы,
  sweep, timing, P0/P1, галерея.
- `docs/supply-oriented-layout/limitations.md` — ограничения и отдельный
  анализ.
- `docs/reports/supply-oriented-layout-report.md` — краткий отчёт-ссылка.
- Обновлены `docs/README.md` (история `docs/op-guided-layout/` сохранена),
  `NetlistDraw/docs/ANALOG_LAYOUT.md` и `NetlistDraw/README.md` (v2 API).
