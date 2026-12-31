# NetlistDraw v4 · передача инженерного ядра, этап 1

Оба репозитория: `feature/placement-v3-static-benchmark` → локальная
`feature/operating-regions-and-component-placement`. SHA до коммита этой записки:

| Репозиторий | BASE_SHA | ENGINE_SHA |
|---|---|---|
| NetlistDraw | `632629dde49e9188f756b0c4c5d4f640ae8b86e0` | `acddb9ec50835814db396f4e0712686ba2aec88a` |
| mmo-chip-a | `0b9cc3bec4f115526309d5d789c8853b7157ab30` | `b1e575d9fcd31bc6eb2f4d1a1107091524357af5` |

Базы были грязными: в NetlistDraw изменён `scripts/inspect-drawing.mjs`, untracked `benchmarks/reverse/`; в MMO были untracked задания, материалы аудита, бенчмарка и документация. Они оставлены на месте. Node 24.22.3, MMO 2.3.0, netlistdraw 0.2.3, React-пакет 0.2.5. Версии не повышались. **После npm ci повторить локальную сборку и линковку**, опубликованные пакеты тех же версий не обеспечивают новые экспорты (включая `confirmedRailKind` в NetGraphView). Проверены парные SHA-256 `dist/index.js` core и React.

## Проверка интеграции после этапа 1

MMO использует опубликованные `netlistdraw@0.2.4` и `@netlistdraw/react@0.2.6` (NetlistDraw `3cd0799`). Для сборки достаточно `npm ci`. Для полного `npm test` укажите в `NETLISTDRAW_HOME` путь к исходникам NetlistDraw этого коммита: проверка галереи читает `apps/web` и `examples` из репозитория. Эталон v3 для LM2937 хранит CRLF, поэтому при чтении из чистой LF-копии восстановлены переносы этого эталона до сверки размера и SHA-256.

Проверены ngspice WASM 45.2 и native 47. Для вложенных M/Q сервер проверяет путь по иерархии; `.save all` сохраняет и обычные напряжения. Экспорт BJT с подложкой `0` поддержан. При смене версии классификатора нужен **Refresh OP**. Модели и смещения пользователя при обновлении не меняются.

Для оценки отсечки с низкой уверенностью проверяются оба перехода (ниже 14 kT/q), токи базы, коллектора, их сумма и произведения `gm`, `gpi`, `gmu` на kT/q (по модулю ниже 100 пА). При B=C или |VBC| ≤ kT/q эта оценка не применяется. Близость к границе и недостаточные данные остаются основаниями для `unknown`. Предупреждения о вырожденной матрице требуют проверки связности и DC-смещений.

Для браузерной проверки создать три синтетических проекта командой `npx tsx scripts/v4-demo-seed.ts <пустой-каталог>`. Запустить отдельный экземпляр MMO с этим `CHIPTOOL_DATA_ROOT` и собранным frontend. Выполнить `node scripts/v4-browser.mjs http://127.0.0.1:<порт>`. Опции окружения: `V4_NATIVE=1` для сравнения с установленным ngspice и `V4_LANG=ru` для русской локализации. Проверяются 14 кодов режимов, карточки, обновление после смены температуры и число групп до и после соединения сигнальной цепью.

## Режимы — исходный контракт этапа 1

MMO: `frontend/src/lib/simulation/operatingPoint/{regions,nodeMapping,runner,integration,types}.ts`.
Core: `packages/core/src/operatingRegions.ts`. Вход — явная привязка исходного прибора к экземпляру **производного deck**, включая обёртку DUT. Подключить при вызове `runDcOperatingPointForDut` в host. Пустой список по умолчанию сохраняет обычный `.op`. Автоматическое восстановление путей из одних имён не реализовано. Брать подтверждённый parent из экспорта, учитывать пользовательский testbench; при неоднозначности не привязывать. Для переименованного примитива передать `PrimitiveBinding` с отдельными `path` и `deviceKey`. Проверка net ID на стороне экспортёра обязательна.

```ts
// Из operatingPoint: bindPrimitive, runDcOperatingPointForDut, freshRegions.
// Из netlistdraw: instancePoint, regionCodes, type DeviceOperatingPoint.
const primitiveBindings = [bindPrimitive(device, "x1", "pch", "pmos")];
const { snapshot } = await runDcOperatingPointForDut({ ...args, primitiveBindings });
const points = freshRegions(snapshot, currentFingerprints, primitiveBindings, args.backend, args.scope);
const p = points && instancePoint(points, JSON.stringify(args.scope), deviceKey, "x1.m1");
const badge = p && (p.source === "estimated" ? "≈" : "") + regionCodes[p.region];
```

`currentFingerprints` из `computeOperatingPointFingerprints` для текущих DUT, моделей, условий/температуры, mapping и testbench. `snapshot.regions` v1 добавляет backend, scope и привязки. Старый/просроченный снимок → нет overlay. При collapse вызывать без path: несколько совпадений → нет единого badge. Смена бинарника при том же backend отдельно не отслеживается. В `InteractiveSchematic` подключить независимо от `electricalHints` рядом с `overlayHints`, `showNodeVoltages`, `hoverDevice`. Отсутствие общей OP → без значков.

| Backend / модель | Результат |
|---|---|
| eecircuit-engine 1.9.0, ngspice WASM 45.2 MOS1 | `id` (A, у прямого PMOS положительный), `von`, `vdsat` (V, знаковые), `gm`, `gds` (S). `temperatureK` из `temp` °C. Разности VGS/VDS/VBS внешние, нормализация по полярности, Δsat в V. Граница ±kT/q. Обратное включение, конфликт данных → `unknown`. Отсечка только при жёсткой модели MOS1 и малом токе. |
| Тот же WASM, BJT level 1 | Внешние VBE/VBC/VCE в V; внутренние `vbe/vbc` уже нормализованы, включая PNP. `ic/ib` в A знаковые, `gm/gpi/gmu` в S. Оценка по двум переходам, температуре, токам и проводимостям. 16 kT/q и 1 pA — консервативные эвристики; B=C → граница. |
| Native/server — проверено после этапа 1 | ngspice 47: имена вложенных параметров и знаки проверены на PNP и PMOS, коды режимов сверены с WASM для обеих полярностей MOS и BJT. |
| Другие уровни, X-макромодели, неясные пути | PARTIAL: `unknown`, без переноса режима внутреннего прибора на X. Только простые M/Q, DGSB/CBE. Нет декодера `region`, слабой инверсии или пробоя. |

Параметры сверены с таблицами `src/spicelib/devices/{mos1/mos1.c,bjt/bjt.c}` тега [ngspice-45.2](https://github.com/ngspice/ngspice/tree/ngspice-45.2/src/spicelib/devices). Реальный тест: `X1.M1` и `X2.M1` с разными потенциалами, `X1.Q1`; `.save all` и адресные `.save`, один запуск. При ошибке одна повторная обычная OP в том же таймауте. Не смешивать `@`, `v(@…)`, `i(@…)` с узлами/токами источников.

Легенда приложения (MOS / BJT): **0** отсечка; **1** линейный / прямой активный; **2** насыщение канала / оба перехода открыты; **3** слабая инверсия / инверсный активный; **4** подтверждённый пробой; **?** граница или недостаток данных. Не назначать общей оценки цифре 2. Отдельно показывать `channel`, `saturationMargin`, `boundary`, `source`, `confidence`, `reason`, `missing`, `warnings` (включая generic).

## Компоновка — PARTIAL

`layoutCircuit`, `runInteractiveLayout`, `InteractiveSchematic`: `engine:"semantic"`, `layoutShape:"analog"`, `rails:"continuous"`. Два независимых необязательных boolean, оба по умолчанию false, путь Semantic v3. Legacy/v2 не используют их.

- `separateIndependentGroups` → `layout/components.ts`, `independentGroups`, `result.components` и `onDiagnostics(...).components`: membership, исключённые net ID, bbox, нарушения, время анализа и проверки. `supply.ts` и NetGraphView делят `confirmedRailKind` (0, VEE, домены; VBAT и имена с `!` могут требовать явного назначения). Только топологически предполагаемые шины остаются связями. Колонки разделяются после refinement до оценки и routing; высота общая. Служебные элементы группируются по набору шин справа, близость к домену не оптимизирована. Bbox с фиксированным запасом; нет гарантии для длинных надписей, конфликтующих locks и сложных блоков. Предпочитается чистая трассировка; если все нарушают границы, смотреть `violations`/warnings. При fallback проверить наличие `components`.
- `experimentalV4` → `placementV3.ts`, `semanticV3.ts`, `tracks.ts`: второй порядок на naturalRows проходит refinement, отбор по минимуму пересечений среди финалистов после guards; `preCost` и `cost` взвешены (crossings / 2.5), `measureTracks` выдаёт физические метрики. Общие концы разных сетей считаются контактами. Контроль overdraw: 60→40 px, 2→1 пересечение. Независимый benchmark не менялся.
- `render/labels.ts`: `reserveAnnotations(items, obstacles)` → карты `labels`, `badges` в координатах сцены. Передать измеренные размеры, прямоугольники символов, пинов и сегментов. Вызывать независимо от видимости OP; пустой слот → только hover. Подключение SVG/React и проверка шрифтов остаются интегратору.

## Точечное воспроизведение

```sh
# NetlistDraw
npm run typecheck -w netlistdraw
npm test -- packages/core/test/v4-engine.test.ts
# MMO
node --disable-warning=DEP0190 scripts/link-netlistdraw-local.mjs --build
npm test -w frontend -- operatingPoint/regions.test.ts operatingPoint/nodeMapping.test.ts operatingPoint/runner.test.ts operatingPoint/store.test.ts operatingPoint/integration.test.ts operatingPoint/netlistDrawDevLink.test.ts
node_modules/.bin/tsc --noEmit -p frontend/tsconfig.json
# NetlistDraw после сборки
npm run typecheck -w @netlistdraw/react
```

Проверены 4 теста core (обе fixtures внутри `v4-engine.test.ts`, Strict success/failure, locks, детерминизм, реальные провода) и 72 теста MMO по шести указанным файлам **в каталоге operatingPoint**; реальный deck в `regions.test.ts`. Typecheck прошёл. Для сравнения `loadCircuit(text)` → `layoutCircuit` с настройками выше, OP off, группы off, `experimentalV4:false/true` → `measureTracks(layout.wires)`.

`examples/bipolar-ota.sp`: proxy 0 у обоих порядков t3, после routing 5→1, 3193→3093 px, 730×630→910×630, 3 ряда. Входная пара осталась на месте, Q6/I1 правее на 180, CL в отдельной колонке. `benchmarks/supply-layout-v2/fixtures/p19-dual-domain-ota-pair.sp`: 70→70, 39950 px, 2700×1170, 6 рядов, 5 трассировок; одиночный замер под нагрузкой 550→657 мс (routing 310→391), ускорение не доказано. Контактов 0 в обоих примерах. Demo, полная регрессия и GUI не проверялись.

Без повторного ревью не менять таблицы знаков/уровней, физический порядок выводов, freshness, `layoutGuard`/`analogLayoutGuard`, Strict/Soft, ручные позиции, net ID, публичные defaults и замороженные метрики. Не переносить физику в UI. Публикаций нет.
