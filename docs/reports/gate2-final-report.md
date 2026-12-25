# Gate 2 — итоговый отчёт

**Дата:** 2026-12-23
**Ветка:** `integration/analog-re-wip`
**Статус:** Gate 2 завершён. Gate 3–5 не начаты.

## 1. Состав Gate 2

| Пакет | Содержание | Коммит / результат |
|---|---|---|
| G2.1 | BMP-декодер (F002) | `347fc00` |
| G2.2 | Hardening overlay/tiles и независимые исправления импорта (F016/F024) | `33a1b95` |
| G2.3 | Numeric-виджеты и малые UX-правки (F045/F058) | `04fded9` |
| G2.7 | Label slots и рендер сетей (F040) | `fc29abb` |
| G2.8 | Проверка comments-only (F039) | `75e82f9` |
| G2.4 | Draft readout, ruler color, DPR ruler (F038 reduced) | `838eb44` |
| G2.5 | Circle Tool в Cell RE + адаптивный GDS | `8e899f7` |
| G2.6 | Text Tool в Cell RE + native GDSII TEXT | коммит G2.6 в текущей ветке |
| G2.12/F025 | Консолидация тестов и регрессия | в составе коммита G2.6 |

Дополнительно: `96d967a` — исправление зависания при низком zoom (clamp net bounds в grid queries). Бенчмарк: ~24 мс на 28 тайлах для fixture с 839 nets; браузерный repro исходного зависания не выполнялся.

F035–F037 (RE-инструменты) и карандашные заметки остаются Deferred. `gdsText:`-workflow контрибьютора отклонён.

## 2. Проверки

### 2.1. Тесты, typecheck, сборка

Все команды выполнялись с очищенным `JWT_SECRET`.

| Проверка | Результат |
|---|---|
| `npm test -w frontend` | 85 файлов, 697 тестов — все прошли |
| `npm test -w backend` | 37 файлов, 313 тестов: 306 pass, 7 skip, 0 fail |
| `npx tsc --noEmit -p frontend/tsconfig.json` | чисто |
| `npm run build -w frontend` | чисто (известные dynamic-import/chunk-size предупреждения) |
| `npm run build -w backend` | чисто |

7 backend skip — предсуществующие: vips CLI, lm2937 real-world fixture, clipper-dependent `analog-extraction` и др. Новых падений относительно baseline нет.

### 2.2. F025: расширение backend test-скрипта

В `backend/package.json` аддитивно добавлены 5 ранее не включённых проходящих файлов:

- `src/lib/compareByName.test.ts`
- `src/lib/compareByName.comprehensive.test.ts`
- `src/lib/normalizeNetlist.test.ts`
- `src/mcp/userPrompt.test.ts`
- `src/analog-extraction.test.ts`

Список вырос с 32 файлов/202 тестов до 37 файлов/313 тестов. Существующие записи не удалялись и не заменялись.

### 2.3. Fixture-регенерация и ZIP round-trip

- `projectRoundTrip.test.ts` генерирует проект во временном каталоге и проверяет annotations v2, комментарии, линейки, сети, ячейки, overlay, `LayerCircle`, `texts`, ZIP export/import и prefs.
- Внешняя fixture-регенерация `make-fixtures.mjs` и сверка с `fixture-manifest.json`: все проверки `true` (`dieIdPreserved`, размеры 256×192, annotations v2, rev, nets `VDD`, cellTypes/cells, comment, ruler, overlay, prefs).

### 2.4. G2.6 KLayout 0.29.0

- Генератор: `testdata/gdsii/textValidation.ts`; чекер: `testdata/gdsii/check_text_klayout.py`.
- Результат: 32 native TEXT, 32 flattened instance texts; raw binary: 2 TEXT elements.
- Покрыто: 9/9 align×valign, font 0–3, mirror, angle 0/90/180/270, несколько nominal sizes, anchors, layer/TEXTTYPE, repeated/scaled/rotated/mirrored instances, text-only structures, Circle+Text в одной Cell, порядок records boundaries → paths → texts → references.
- Подробности и команды: `docs/reports/gate2-text-klayout-validation.md`.
- Ограничение: в системе установлен KLayout 0.29.0, а не упомянутый ранее 0.26.7; raw binary assertions в том же скрипте не зависят от версии KLayout.

### 2.5. Неизменность электрики и GDS без Text

- `frontend/src/lib/cellTextsElectrical.test.ts`: extraction, devices, ERC и netlist идентичны с `texts` и без; text-only cell не создаёт devices (1 instance, 0 ports, без warnings).
- Проекты без Text: record stream `simple.gds` и `hierarchy.gds` (без timestamp tags 0x01/0x05) побайтово идентичен baseline `8e899f7`.
- Backend round-trip покрывает `texts` на metal1/metal2 и ZIP.

### 2.6. Headless Edge smoke

Проверены на живом backend (порт 3001, временный `CHIPTOOL_DATA_ROOT`) и vite dev (порт 5173):

- Cell RE: Text tool hint, click-place, Cancel без коммита, Save с не-дефолтными параметрами (`angle=180`, `align=center`, `heightUm=10`, слой `polysilicon`), reload, double-click edit, undo/redo, drag move, copy/paste с новым id и сохранёнными параметрами, delete, undo delete; runtime errors — нет.
- Die Viewer: загрузка канвасов, рендер текстов, включая rotated/mirrored и text-only cell; runtime errors — нет.
- GDS Export dialog: `Ready: 3 structures, 2 references, 2 polygons, 0 paths, 5 texts.`
- Скриншоты: `C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo\smoke-*.png`.

## 3. Ограничения и замечания

- Браузерный repro исходного ~2% zoom freeze не выполнялся; исправление `96d967a` подтверждено бенчмарком тайлов, а не исходным сценарием.
- KLayout 0.26.7 отсутствует; валидация выполнена на 0.29.0 плюс независимые raw binary проверки.
- `tx.font` в KLayout читается как `-1` — KLayout игнорирует GDSII font bits; корректность font 0–3 проверена по raw `PRESENTATION` bits.
- Contributor `gdsText:`-маркеры (`LayerPoint.customName`, `CommentAnnotation`, `GdsText*`) не переносились.
- GDSII TEXT nominal size не гарантирует одинаковую physical glyph height во всех viewer'ах; это отражено в документации.

## 4. Документация

- `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md` — статусы пакетов и F025.
- `docs/reports/gate2-circle-text-proposal.md` — утверждённая спецификация G2.5/G2.6.
- `docs/reports/gate2-text-klayout-validation.md` — KLayout-валидация.
- `docs/reports/gdsii-core-audit.md` — native TEXT принят, contributor markers rejected.
- `docs/reports/gate2-local-demo.md` — локальная демонстрация.
