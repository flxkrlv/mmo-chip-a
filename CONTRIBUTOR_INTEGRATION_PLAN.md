# План избирательной интеграции contrib-кода MMO-CHIP-A (Gate 0)

- **Дата:** 2026-12-22 (обновлено 2026-12-24: Gate 4/F031 принят и запушен `f2c6b5e`; Gate 5, Gate 6, Gate 7 и Gate 8 завершены локально; Gate 9 не начат)
- **Статус:** Gate 0–4 завершены и приняты (Gate 0.1 baseline, Gate 1 F030/F033/F018/F051, Gate 2 все пакеты, Gate 3 F057/F019/F017/F029, Gate 4 F031 минимальный light/dark на всех canvas-редакторах). Gate 5 выполнен: инвентаризация tiers, per-tier persistence/ETag/409/WS-sync, user settings export/import v2, вкладочный SettingsPanel; отчёт `docs/gate5-settings-report.md`. Gate 6 выполнен локально: Image Library (global + project scope, SHA-256 dedup, collections, usage/409, BMP→PNG), composite preview с детерминированным кешем, DIE/ZIP-совместимость (`settings.json` + `image-library/` в ZIP, overlay from-library), страница `/images` и выбор из библиотеки в Die Viewer, ThumbCard composite + presence badge; отчёт `docs/gate6-image-library-report.md`. Gate 7 выполнен локально: Image Workspace `/workspace` (Registration + Photo Stitch), сохранённые сессии `image-workspace/sessions.json` в ZIP, control-point fitting, детерминированная NCC-регистрация, серверный неразрушающий renderer/stitch job manager, лимиты/прогресс/отмена, 35 frontend-тестов и fixture/benchmark; отчёт `docs/gate7-image-workspace-report.md`. Gate 8 (i18n EN/RU) выполнен локально: лёгкий runtime без новых npm-зависимостей, 8 namespaced-словарей EN/RU по 583 leaf-ключа с exact parity, интерполяция, плюрализация, EN-fallback с записью missing keys, typed keys, `registerLanguage`, live-переключение с persistence и settings export/import, перевод shell/login/dialogs/library/images/settings/workspace, 16 скриншотов EN/RU × Light/Dark; отчёт `docs/gate8-i18n-report.md`; сводный отчёт `docs/gate5-8-final-report.md`. Gate 9 (администрирование) не начат.
- **Текущий этап:** работа на `integration/analog-re-wip` от принятого `f2c6b5e`; Gate 5, Gate 6, Gate 7 и Gate 8 закоммичены локально, push/merge не выполнялись. Итоговые отчёты: `docs/gate2-final-report.md`, `docs/gate3-final-report.md`, `docs/gate4-theme-report.md`, `docs/gate5-settings-report.md`, `docs/gate6-image-library-report.md`, `docs/gate7-image-workspace-report.md`, `docs/gate8-i18n-report.md`, `docs/gate5-8-final-report.md`; локальная демонстрация: `docs/gate2-local-demo.md`; baseline: `docs/gate3-performance-baseline.md`.
- **Ветка:** `integration/analog-re-wip` (текущая рабочая ветка Gate 3, отведена от `analog-re-wip`)
- **Базовый HEAD:** `9e4b07613a2e5278dc0e942b197a0cf33937f02c`
- **Версия проекта:** `2.0.0`
- **Исходный материал:** `F:\MMOCHIP\boron\mca\mmo-chip-a-analog-re-wip` (только чтение, не изменялся)
- **Аудит:** `CONTRIBUTOR_CODE_AUDIT.md` (F001–F061; GDSII исключён)
- **Изменения кода в Gate 0:** не выполнялись

---

## 1. Цель и границы

Цель Gate 0 — зафиксировать исходное состояние, проверить совместимость функций дорожной карты с текущей архитектурой MMO-CHIP-A и подготовить исполнимый план избирательной интеграции. Перенос кода, коммиты и push в Gate 0 не выполняются.

Принципы интеграции:

- Только избирательный перенос по функциональным пакетам. Полный merge, копирование ветки или массовый перенос файлов контрибьютора запрещены.
- Текущая архитектура MMO-CHIP-A является определяющей: модель данных DIE, базовая картинка + overlay-слои, формат хранения проекта, система координат, определения и экземпляры ячеек, Cell RE, AnalogLib, модель аннотаций, электрическая связность, извлечение netlist, ERC, N2N, GDSII Export и интеграция с NetlistDraw сохраняются.
- Не переносится визуальный дизайн контрибьютора: палитры, типографика, layout и AI-стилистика. Новые элементы встраиваются в компактный инженерный CAD-интерфейс.
- Отдельная интеграционная ветка; незакоммиченные пользовательские файлы не затрагиваются; commit и push — только с разрешения пользователя.
- Атрибуция и лицензии сохраняются. GDSII-реализация контрибьютора не переносится: в текущем репозитории GDSII Export уже есть.
- Каждый функциональный пакет оформляется отдельным логически завершённым коммитом. Существующие тесты не ослабляются.
- Если для функции требуется изменение формата проекта, модели данных, извлечения, связности или существенная переработка архитектуры — работа останавливается и запрашивается согласование.

---

## 2. Исходное состояние (Baseline)

### 2.1. Репозиторий и ветка

| Параметр | Значение |
|---|---|
| Рабочий каталог | `F:\MMOCHIP\boron\mmo-chip-a` |
| Базовая ветка | `analog-re-wip` |
| Базовая ревизия | `9e4b07613a2e5278dc0e942b197a0cf33937f02c` |
| Интеграционная ветка | `integration/analog-re-wip` |
| HEAD интеграционной ветки | `9e4b07613a2e5278dc0e942b197a0cf33937f02c` |
| Коммиты сверх базы | нет |
| Версия root `package.json` | `2.0.0` |
| Незакоммиченные файлы до Gate 0 | `CONTRIBUTOR_CODE_AUDIT.md` (untracked), `session-723cae9a-7eac-4c72-a3e4-de078878525f.md` (untracked) |
| Новый файл Gate 0 | `CONTRIBUTOR_INTEGRATION_PLAN.md` |

Каталог контрибьютора не содержит `.git`. Точная ревизия контрибьютора недоступна; по совпадению содержимого аудит оценивает базу как `73dcc62`. Это ограничение зафиксировано в разделе 10 аудита и не влияет на пофайловый перенос.

### 2.2. Окружение и особенность `JWT_SECRET`

В окружении оболочки присутствует переменная `JWT_SECRET`, из-за которой 30 backend-тестов падают на проверке авторизации. Для дочерних процессов перед тестами и сборкой переменная очищается:

```powershell
Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue
```

Все приведённые ниже результаты получены с очищенным `JWT_SECRET`.

### 2.3. Результаты baseline-проверок

| Проверка | Команда | Результат |
|---|---|---|
| Frontend-тесты | `npm test -w frontend` | 65 файлов, 557 тестов — все прошли |
| Backend-тесты | `npm test -w backend` | 170 тестов: 166 прошли, 3 упали, 1 пропущен |
| Production build | `npm run build` | Успешно: backend `tsc` чисто; frontend `tsc --noEmit && vite build` чисто |

Артефакты baseline:

- `C:\Users\comes\AppData\Local\Temp\opencode\mmo-audit\baseline-test.log` — корневой прогон с ambient `JWT_SECRET` (30 падений backend);
- `...\baseline-backend-nojwt.log` — backend без `JWT_SECRET`;
- `...\baseline-frontend.log` — frontend;
- `...\baseline-build.log` — production build;
- `...\app-test-single.log` — отдельный разбор падений `app.test.ts`.

### 2.4. Предсуществующие падения backend-тестов

Эти падения существуют в baseline и не связаны с интеграцией. Они не должны маскироваться и не должны ослабляться:

1. `backend/src/api/cellDetection.test.ts:182` — расхождение пути кеша: `predictions/<dieId>/nohash` против ожидаемого `v3-nohash`.
2. `backend/src/app.test.ts:172` — проверка `current_mirror` в сценарии только с LLM, без соответствующего изменения данных.
3. `backend/src/app.test.ts:249` — нестабильное падение (`flaky`) при overlay prebuild / `ENOENT` во время очистки временного каталога.

Правило приёмки для каждого последующего пакета: отсутствие **новых** падений относительно baseline; три известных падения перечисляются отдельно в отчёте прогона. Вопрос о их исправлении вынесен в открытые вопросы (раздел 8).

### 2.5. Предсуществующие предупреждения build

- Динамический и статический импорт `overlayImages` в frontend-сборке.
- Крупный chunk около `4 216.58 kB`.

Оба предупреждения присутствуют в baseline и не являются ошибками сборки.

### 2.6. Gate 0.1 — стабилизация baseline

Утверждён отдельный подготовительный пакет до начала Gate 1:

- устранить три предсуществующих падения backend после установления реальных причин; assertions не ослаблять, продуктовая семантика не меняется ради зелёного прогона, при существенной переработке — остановиться и запросить согласование;
- перенести генератор регрессионных фикстур и воспроизводимый round-trip тест в тестовую директорию проекта; бинарные данные в репозиторий не добавлять; тест не должен зависеть от абсолютных путей и временной директории;
- зафиксировать новый baseline и сделать отдельный коммит.

Первичная диагностика:

1. `cellDetection.test.ts` записывает фикстуру в устаревший путь `predictions/<dieId>/nohash`, тогда как реализация намеренно использует версионированный кеш `v3-nohash` (комментарий в `predict.ts` объясняет смену версии декодера). Это устаревшая фикстура теста, а не дефект продукта; исправить путь через `cacheDirFor`/актуальный формат без изменения логики кеша.
2. `app.test.ts` ожидает жёстко закодированный `current_mirror` от ассистента, хотя текущая семантика — LLM-only: при отсутствии LLM findings пусты, а диагностика явно сообщает об отсутствии hard-coded findings. Это устаревшее ожидание старой реализации; обновить проверку контракта read-only/без изменений ревизии и отсутствия hard-coded findings.
3. `app.test.ts:249` — гонка в `measureTreeBytes`: между `readdir` и `stat` временный `.tmp`-файл overlay-тайла переименовывается/удаляется, `stat` бросает `ENOENT`, endpoint `tile-info` отвечает 500, и тест падает на `sources`. Это реальный дефект устойчивости измерения хранилища к параллельной записи; исправить обработку исчезнувших файлов, не ослабляя проверки теста.

---

## 3. Compatibility Gate: методика и итог

### 3.1. Что проверялось

Для каждой функции дорожной карты выполнена статическая проверка:

- наличие соответствующих файлов, экспортов и маршрутов в текущем репозитории и у контрибьютора;
- совместимость с текущей моделью `DieAnnotations`, `DieRecord`, форматом `data/dies/<id>`, координатами изображения и `umPerPx`;
- совместимость с WS-слоем, `store.ts`, `api/annotations.ts`, `api/overlayImages.ts`, `api/tiles.ts`, `api/dieImport/importer.ts`, `api/projectIO.ts`;
- наличие/отсутствие зависимостей от отклонённых решений: нового layout `data/projects`, image-only DIE, фиксированной области `40000×40000`, auth/admin/profile, тем и шрифтов;
- влияние на GDSII Export, ERC, N2N, NetlistDraw, Cell RE, AnalogLib, API, CLI и MCP.

### 3.2. Ключевые результаты Compatibility Gate

| Область | Результат проверки |
|---|---|
| F030 `eventKey` | В текущем коде нет `eventKey`; обработчики используют `e.key`. Добавление `eventKey` совместимо и не меняет формат данных. Требуется обновление всех горячих клавиш Die Viewer и overlay. |
| F033 grid snap | В текущем коде отсутствуют `gridSnap.ts`, `scale.ts`, `GridOverlay.tsx`. Текущий `umPerPx` и калибровка уже есть. Совместимо при использовании `umPerPx` и координат изображения; константы `WORK_AREA_ORIGIN=20000` и `40000` из F034 не переносятся. |
| F018 WS clientId | В текущем `ws.ts` и `annotationsWebSocket.ts` нет `clientId`, подавления echo и debounce. Расширение протокола обратно совместимо: клиенты без `clientId` получают рассылку как раньше. |
| F051 presence/remote cursors | Текущая версия уже имеет presence: `OnlineUsersPanel.tsx`, `state/onlineUsers.ts`, серверный presence в WS. У контрибьютора есть presence с дедупликацией, но **нет реализации удалённых курсоров**. Часть presence — `ALREADY EXISTS`; удалённые курсоры требуют `REIMPLEMENT` поверх текущего WS. Профиль, аватар, admin и directory из F051 отклонены. |
| F002 BMP | В текущем backend нет `image/bmp.ts`; декодер изолирован и совместим. Нужны лимиты пикселей/размера до декодирования и подключение к импорту DIE/overlay. |
| F016 hardening | `api/overlayImages.ts` в текущей ветке изменялся под multi-layer preview, поэтому перенос только ручной по хункам. `api/tiles.ts` и `importer.ts` совместимы. Зависимостей от нового layout нет. |
| F024 импорт/хранилища | Большая часть F024 завязана на отклонённые F014/F015/F001/F007. Извлекаются только самостоятельные безопасные исправления: zero-byte tiles, Unicode-slugify, путь checkpoint sidecar, цвета линеек в MCP, актуализация документации MCP. `managedProjectDir`, дисковый merge, архивирование в Image Library и фоновая миграция не переносятся. |
| F045 виджеты | `NumberField`, `NumericInput`, `numericWheel`, `AppTooltip` в текущем коде отсутствуют; компоненты автономны и совместимы с текущими CSS-токенами. |
| F058 малые UX-правки | Набор частично зависит от отклонённых F015/F031/F032 и от продуктового решения по viewport. Переносится только совместимое подмножество; `hasBaseImage`, темы и fit-to-screen по умолчанию не переносятся без отдельного решения. |
| F038 draft UX | Целевые файлы и хуки в текущем коде есть в упрощённом виде; изменения точечные, схема аннотаций не меняется. |
| F035–F037 RE-инструменты | Отложены (Deferred): в Die Viewer нет UI/selection для `analogLayers`, свободное рисование техслоёв и электрические изменения не утверждены; библиотеки и тесты «на будущее» не переносятся. Альтернативная модель рисования слоёв, фиксированная область 40000 и GDS-хунки отклоняются. |
| F040 net labels | `labelSlots.ts` отсутствует. `nets.ts`, `style.ts`, `dieAnnotations.ts` требуют ручного отделения GDS-хунков текущего GDSII. Совместимо с текущими предпочтениями при добавлении ключей через F032. |
| F039 notes/pencil | В текущем коде уже есть `CommentAnnotation` и comments overlay. У контрибьютора заметки хранятся как обычные `CommentAnnotation` с текстовыми префиксами `noteText:` и `notePencil:`. Изменения схемы `DieAnnotations`, backend и формата проекта не требуются. |
| F025 тесты | Тесты алгоритмов и API переносятся вместе с пакетами; список тестов backend расширяется, а не заменяется. Обновлённые тесты контрибьютора под image-only/layout не переносятся. |
| F057 performance mode | Текущие `TiledRenderer`, `TiledCanvas`, `useCanvasGestures` совместимы; добавляется только `performanceMode`/`imageSmoothing` и оптимизации. Темы и шрифты не требуются. |
| F019 ETag/notify | В текущем `api/annotations.ts` нет ETag и уведомлений при записи `analogLayers`. Ревизия `annotations.rev` уже есть. Требуется проверить все пути записи и связать с F018. |
| F017 compression | В текущем `app.ts` сжатия нет. Синхронная реализация контрибьютора не переносится; требуется асинхронная переработка с корректными `Vary`, `Content-Length`, `ETag` и q-значениями. |
| F029 lazy routes | Текущие `App.tsx` и `vite.config.ts` содержат собственные маршруты и настройки; перенос ручной, с сохранением всех текущих страниц, включая GDSII/ERC/N2N/NetlistDraw. |
| F031 темы | Текущая тема фиксированная тёмная. Шесть тем, палитры и JetBrains Mono отклоняются. В Gate 4 допускается только минимальное переключение light/dark на существующих CAD-токенах. |
| F044 Stitch/Paint | В текущем коде отсутствуют; Stitch контрибьютора опирается на создание image-only DIE (F015 отклонён) и не имеет тестов. В Gate 5 допускается только исследование и проектирование, без переноса кода и без изменения DIE. |
| F032 preferences | Текущий `preferences.ts` уже содержит собственные ключи и миграции. Переносятся только ключи, необходимые активным пакетам, группами вместе с потребителями; полный набор из ~30 ключей не переносится. |
| GDSII Export | Текущая реализация GDSII Export является основной и сохраняется. Альтернативный GDSII-экспорт контрибьютора не переносится. |

### 3.3. Сводка по категориям

| Категория | Количество | ID |
|---|---:|---|
| Gate 0.1 (утверждён) | 2 | три baseline-падения backend; F025 частично (генератор фикстур) |
| Gate 1 (утверждён) | 4 | F018, F030, F033, F051 |
| Gate 2 | 12 | F002, F016, F024, F025, F035, F036, F037, F038, F039, F040, F045, F058 |
| Gate 3 | 4 | F017, F019, F029, F057 |
| Gate 4 | 1 | F031 (минимальный light/dark) |
| Gate 5 | 1 | F044 (только исследование/дизайн) |
| Сквозная поддержка | 1 | F032 (выборочные ключи) |
| Отложено (Deferred) | 23 | F001, F003, F009–F013, F020–F023, F026–F028, F041–F043, F046–F049, F052, F053 |
| Отклонено (Rejected) | 15 | F004–F008, F014, F015, F034, F050, F054–F056, F059–F061 |
| Уже существует | 1 | GDSII Export |

Статусы в таблице: `Pending` — ожидает выполнения; `Approved` — пакет утверждён к реализации; `In Progress` — выполняется; `Deferred` — отложено на неопределённый срок; `Rejected` — отклонено; `Already Exists` — уже реализовано в текущем репозитории. Gate 0–5 завершены; Gate 5 (settings), Gate 6 (Image Library) и Gate 7 (Image Workspace) закоммичены локально; Gate 8 (i18n) выполняется локально; Gate 9 не начат.

---

## 4. Сводная таблица решений

| ID | Функция | Решение | Compatibility Gate | Статус | Commit | Тесты | Ограничения |
|---|---|---|---|---|---|---|---|
| F001 | Image Library: backend-хранилище и API | ADAPT | Отложено: нет в утверждённых гейтах; зависит от пересмотра auth/GC | Deferred | — | — | Не переносить до отдельного решения; не менять layout и auth |
| F002 | BMP-декодер `bmpToPng`/`isBmp` | ADOPT / ADAPT | PASS: изолированный helper; лимиты до декодирования и интеграция в существующий импорт DIE/overlay без изменения форматов хранения | Done | коммит G2.1 в текущей ветке | `image/bmp.test.ts` (8/24/32-bit, palette, padding, top-down, BI_BITFIELDS, ошибки, лимиты); `importer.test.ts` (BMP DIE и `--keep-original` → PNG); `app.test.ts` (HTTP импорт BMP, BMP overlay, отказ RLE); backend 193 pass/1 skip, frontend 622 теста, production build и fixture round-trip зелёные | Без RLE/16-bit; входной лимит по умолчанию 512 MiB и 100 M пикселей; без image-only |
| F003 | Composite preview DIE (512 px кеш) | ADAPT | Отложено: бэклог Image Library/preview | Deferred | — | — | Не переносить в текущих гейтах |
| F004 | Пароли проектов и unlock-токены | REJECT | Отклонено: неполная модель доступа, не входит в утверждённую область | Rejected | — | — | Не переносить |
| F005 | Удаление проекта/фото в backup | REJECT | Отклонено: зависит от auth/ACL и backup-политики | Rejected | — | — | Не переносить |
| F006 | Администрирование пользователей и роли | REJECT | Отклонено: вне утверждённой области | Rejected | — | — | Не переносить; дефолтный админ недопустим |
| F007 | Профиль: displayName, avatar, directory | REJECT | Отклонено: вне утверждённой области | Rejected | — | — | Не переносить |
| F008 | JWT TTL 30 дней | REJECT | Отклонено: не менять срок жизни JWT | Rejected | — | — | Оставить текущую политику |
| F009 | Синхронизация global settings | ADAPT | Отложено: бэклог подсистемы настроек; меняет модель хранения | Deferred | — | — | Требует отдельного решения по tiers и правам |
| F010 | Синхронизация project settings (grid/colors) | ADAPT | Отложено: добавляет `settings.json`, меняет формат проекта | Deferred | — | — | Запрещено без согласования формата проекта |
| F011 | User prefs и user-project settings/viewport | ADAPT | Отложено: серверные per-user файлы; меняет поведение viewport | Deferred | — | — | Отдельное решение по хранению и viewport |
| F012 | Персистентность overlay settings + WS-событие | ADAPT | Отложено: бэклог настроек; пересекается с ядром overlay | Deferred | — | — | Не переносить без согласования хранения |
| F013 | Классификация tiers и импорт/экспорт настроек | ADOPT | Отложено: зависит от F009–F012 и финального списка ключей | Deferred | — | — | Не переносить до решения по tiers |
| F014 | Layout `data/projects` + `migrateManagedLayout` | REJECT | Отклонено: ломает текущий формат хранения, есть `fs.rm` | Rejected | — | — | Сохранить `data/dies/<id>` |
| F015 | Image-only DIE и миграция base image | REJECT | Отклонено: несовместимо с текущей моделью base image + overlays | Rejected | — | — | Не менять `DieRecord`, `DieSummary`, `DieUpdateRequest` |
| F016 | Hardening overlay upload/crop/tiles | ADAPT | PASS с ручным переносом: `overlayImages.ts` изменён в текущей ветке; без layout/image-only | Done | коммит G2.2 в текущей ветке | `overlayImages.test.ts` (длинный Win32 путь one-pass prebuild, zero-byte и неконтрактные тайлы, замена zero-byte тайла); `tiles.test.ts` (короткий стабильный hash-префикс кеша overlay, отсутствие коллизий и эхо длинного id); `tileScheduler.test.ts` (zero-byte не считается и пересоздаётся); backend 201 pass/1 skip, frontend 622 теста, production build и fixture round-trip зелёные | Только текущие пути `data/dies` и `overlay-images`; fallback для пустого DIE не переносить |
| F017 | Brotli/gzip сжатие JSON/статики | REIMPLEMENT | PASS идеи; синхронную реализацию не брать | Done | `bd54fba` | `httpCompression.test.ts` (gzip/br, порог 1024, `Vary`, `Content-Length`, q=0, wildcard, HEAD, без двойного сжатия, weak ETag/304, статический LRU); backend 320 тестов (313 pass, 7 skip), замер wires annotations: identity 1,973,086 B / median 20.94 ms → br 539,963 B / 35.96 ms (~73% меньше), gzip 554,767 B / 55.92 ms | Асинхронно; для JSON ≥1024 и текстовой статики; `/` SPA fallback HTML (1.2 KB) не сжимается, прямой `/index.html` сжимается; CPU-цена сжатия на больших JSON |
| F018 | WS `clientId` echo suppression + debounce | ADAPT | PASS: расширение протокола обратно совместимо; обязательна авторитетная ревизия, reconnect и очистка | Done | коммит F018 в текущей ветке | `ws.test.ts` (WS-фильтр по `clientId`, отсутствие/длина >128, `x-client-id` в API); frontend `client.test.ts`, `annotationsWebSocket.test.ts`, `actions.test.ts` (debounce 150 мс, скрытая вкладка/visibility/focus, reconnect, adoption rev/rollback); backend 173 pass/1 skip, frontend 611 тестов, production build и fixture round-trip зелёные | Старые клиенты без `clientId` получают рассылку как раньше; `clientId` не является авторизацией; ETag/304 остаётся F019 |
| F019 | ETag/304 для annotations и realtime notify analogExport | ADOPT | PASS: ETag из существующей `rev`; уведомления добавить в WS; зависит от F018 | Done | `62228a3` | `annotationsPersistence.test.ts`: GET `ETag: W/"rev-N"` + `Cache-Control: no-cache`, `If-None-Match` → 304 без тела, PUT/analogLayers увеличивают rev, analog layers пишутся под `withDieLock`/`writeAnnotations`, broadcast `onAnnotationsChanged(..., originClientId)` с фильтром автора; backend 320 тестов (313 pass, 7 skip), 0 fail | Weak ETag; клиенты ревалидируют (no-cache); изолированный замер латентности 304 не выделялся; старые клиенты без ETag получают 200 |
| F020 | Очередь фоновых загрузок overlay | ADAPT | Отложено: не входит в утверждённые гейты | Deferred | — | — | Не переносить |
| F021 | ML-каналы `g-rb`/`model` + color model | ADAPT | Отложено: бэклог ML; затрагивает Python sidecar | Deferred | — | — | Не переносить |
| F022 | ML offset, overlay<die, live downscale, cache delete | ADAPT | Отложено: бэклог ML; требуется ревизия координат | Deferred | — | — | Не переносить |
| F023 | Отмена decode и устойчивость ML sidecar | ADAPT | Отложено: бэклог ML; кодировка Python-файлов | Deferred | — | — | Не переносить |
| F024 | Адаптация импорта/хранилищ/данных DIE | ADAPT | Частично PASS: только независимые фиксы (Unicode slugify, percent-encoding `X-Filename`, checkpoint path, MCP ruler colors/docs, zero-byte tiles); layout/image-only/ImageLibrary части отклонены | Done | коммит G2.2 в текущей ветке | `importer.test.ts` (Unicode-имя оригинала), `projectIO.test.ts` (Unicode ZIP export/import и filename header), `mcp.test.ts` (цвета линеек, 38/39 tool names), `tileScheduler.test.ts` (zero-byte tiles); backend 201 pass/1 skip, frontend 622 теста, production build и fixture round-trip зелёные | Не менять layout; не добавлять Image Library; не переносить `updateUser` и миграции |
| F025 | Тесты и test-скрипт | ADAPT | PASS: тесты переносятся с пакетами; текущий список тестов не заменять; генератор фикстур и round-trip тест — в Gate 0.1 | Done | Gate 0.1: fixture round-trip; G2.12: `backend/package.json` расширен 5 тестами | backend 37 файлов/313 тестов (306 pass, 7 skip — vips CLI, lm2937 fixture, clipper и др. предсуществующие), frontend 85 файлов/697 тестов, typecheck/build чисто, fixture-регенерация и ZIP round-trip (`fixture-manifest.json`) зелёные | Не переносить обновлённые тесты под image-only/layout; тесты baseline не ослаблять |
| F026 | Desktop: переиспользование запущенного sidecar | ADOPT | Отложено: не входит в утверждённые гейты | Deferred | — | — | Не переносить |
| F027 | Локальный лаунчер `start-local.mjs`/`start-app.bat` | ADAPT | Отложено: не входит в утверждённые гейты | Deferred | — | — | Не переносить; bat с захардкоженным Node непригоден |
| F028 | Документация `docs/local-run.ru.md` | ADAPT | Отложено: не входит в утверждённые гейты | Deferred | — | — | Не переносить |
| F029 | Lazy routes + vendor chunks | ADOPT | PASS: ручной перенос в текущие `App.tsx`/`vite.config.ts` | Done | `3a047c0` | production build зелёная, `index` 4,281,789 → 99,314 B (gzip 34.03 kB), lazy chunks всех 9 страниц, vendor-react 232,445 B / vendor-tanstack 45,429 B; smoke всех 9 прямых URL ранее пройден; frontend 86 файлов/698 тестов, tsc clean | `spiceWorker` 20.2 MB остаётся крупнейшим ассетом; предсуществующее warning >500 kB не скрывалось; все текущие маршруты сохранены, без Stitch/Admin |
| F030 | Layout-independent hotkeys (`eventKey`) | ADOPT / ADAPT | PASS: аддитивная утилита; обновлены все вызовы `e.key` в Die Viewer, Cell RE, Merge Cells, Schematic/Netlist views и других редакторах | Done | коммит F030 в текущей ветке | unit физических клавиш US/RU/DE, модификаторов, input/textarea/contenteditable, IME, диалогов; frontend 569 тестов и production build зелёные | Не создавать параллельный менеджер; специальные клавиши и ввод текста не сломаны; браузерные сочетания не перехватываются |
| F031 | Темы (6), CSS-токены, шрифты JetBrains Mono | ADAPT | Частично PASS: только минимальный light/dark на текущих CAD-токенах; 6 тем и шрифты отклонены | Done | `8d0ee8c` + доработка поверх `7f2fb4e` | `preferences.theme.test.ts`, `workspaceTheme.test.ts`, `netlist2svgSkin.test.ts`, `waveform/theme.test.ts`; `capture-theme-shots.mjs` 24 скриншота × dark-final/light-after; Light 0 contrast failures (min 4.72), functional 12/12, переключение 28 мс без reload с сохранением viewport/selection/tool/undo-redo, engineering canvas pixels идентичны, data fingerprint (project/annotations/analog/SPICE/image/tile) совпадает до/после, Light сохраняется после restart без Dark flash; frontend 89 файлов/704 теста, backend 320 (313 pass/7 skip/0 fail); `docs/gate4-theme-report.md` | Dark токены не менялись (предсуществующие dark-контраст-дефициты 954/24 стр. сохранены); без новых палитр, типографики, шрифтов и AI-стиля; toggle в существующей SettingsPanel; NetlistDraw/waveform export фиксированы light/white |
| F032 | Расширение `preferences.ts` (~30 ключей) | ADAPT (частично) | PASS выборочно: ключи добавляются группами под активные пакеты с сохранением текущих дефолтов и миграций | Approved | — | тесты загрузки старых prefs, сериализации и отсутствия новых ключей | Не переносить полный набор ключей; не менять текущие дефолты |
| F033 | Grid snap, калибровка масштаба, GridOverlay | ADAPT | PASS: использовать `umPerPx` и координаты изображения; без F034; независимые Show Grid / Snap to Grid / Grid Step | Done | коммит F033 в текущей ветке | `gridSnap.test.ts`; `scale.test.ts`; `preferences.grid.test.ts`; дробный шаг, px/µm fallback, Alt-bypass, независимые toggles, pan/zoom без сдвига координат; frontend 590 тестов и production build зелёные | Не вводить `WORK_AREA_ORIGIN=20000`/`40000`; не менять координаты аннотаций и электрическую связность |
| F034 | Фиксированная рабочая область 40000×40000 и оси | REJECT | Отклонено: меняет систему координат и совместимость с ML/GDS/аннотациями | Rejected | — | — | Не переносить |
| F035 | RE conductors (связность металлов/сетей) | ADAPT / DEFER | Deferred: нет UI/selection для `analogLayers`; свободное рисование техслоёв и электрические изменения не утверждены; `analogConductors.ts` не переносится | Deferred | — | — | Не переносить; без новой модели слоёв, без автослияния сетей и F034 |
| F036 | RE shape actions: move/paste/orient/copy | ADAPT / DEFER | Deferred: `analogShapeIds.ts`/`analogShapeActions.ts` не переносятся без реального использования в UI; чистые геометрические helper'ы для Circle/Text извлекаются узко отдельно | Deferred | — | — | Не добавлять библиотеки/тесты «на будущее»; без альтернативной layer-drawing модели |
| F037 | Улучшения analog draw/wire tools | ADAPT / DEFER | Deferred: свободное рисование техслоёв в Die Viewer и wire-tool изменения не утверждены; F035/F036 Deferred | Deferred | — | — | Не активировать `analogRect`/`analogPoly`/`useAnalogDrawTool`; не ломать текущие wire/analog-инструменты и GDS/ERC/N2N |
| F038 | Draft readout, ruler colors, polygon/draft UX | ADOPT (reduced) | PASS: сокращённый объём — `DraftReadout`, `rulerColor` default `#ffd966`, DPR `RulerOverlay`, проверка согласованности ruler color UI/annotated export; `PolyDraftOverlay` только при реальном использовании; без `note:`/`analog:` delete | Approved (reduced) | — | unit readout/color/prefs; ручной UX-чеклист draft/ruler; проверка UI ↔ annotated render | Зависит от F030; не менять текущий визуальный стиль и электрическую модель |
| F039 | Текстовые и карандашные заметки | ADAPT (частично) / DEFER | Карандашные заметки и сериализация структур в `noteText:`/`notePencil:` отклонены; обычные комментарии уже существуют и проверяются без новой подсистемы | Done (comments-only) / Deferred (pencil) | G2.8: без изменений кода, проверка | обычные комментарии и их round-trip (fixture test); `gdsExport.test.ts` подтверждает отсутствие comments в GDS-геометрии; префиксы `noteText:`/`notePencil:` в коде отсутствуют | Не использовать префиксы как контейнер; не добавлять новую подсистему; не экспортировать комментарии в GDSII |
| F040 | Net label collision manager и рендер сетей | ADOPT | PASS с ручным отделением GDS-хуков в `dieAnnotations.ts`; `labelSlots.ts` перенесён с защитными лимитами; GDS/электрика не затронуты | Done | коммит G2.7 в текущей ветке | `labelSlots.test.ts` (7), `nets.test.ts` (24: LOD/zoom, null/empty, slots, детерминизм, cap), `AnnotationLayer.test.ts` (общий grid + reset), `preferences.netLabel.test.ts`; targeted 35 тестов, frontend 79 файлов/647 тестов, backend 201 pass/1 skip, analog extraction 18 pass/4 skip, tsc/build/fixture round-trip зелёные | GDSII-текст, `getJunctionsOnly` defaults, `dieAnnotations` analog/GDS, metal7–12, halo и net-layer hide не менялись; `NetlistDraw` не применим к размещению подписей в Die Viewer и не изменялся |
| F041 | Порядок слоёв и конвейер аннотаций | ADOPT | Отложено: не входит в утверждённые гейты; затрагивает z-order | Deferred | — | — | Не переносить |
| F042 | Overlay transform/crop + tile retry/backoff | ADAPT | Отложено: бэклог; высокий риск регрессии multi-layer preview | Deferred | — | — | Не переносить |
| F043 | Image Paint Dialog | ADAPT | Отложено: бэклог; зависит от Stitch/UI-контейнера | Deferred | — | — | Не переносить |
| F044 | Photo Stitch Editor + StitchPage | ADAPT | Частично PASS: F015 отклонён, поэтому код контрибьютора не копируется; в Gate 7 адаптированы идеи non-destructive `stitchRender` в Image Workspace (сервер, лимиты, прогресс/отмена, архив в project library, без image-only DIE) | Done (Gate 7) | локальный коммит Gate 7 | `imageRegistration.test.ts` 3/3, `imageStitch.test.ts` 5/5, frontend Gate 7 suite 35/35; benchmark: accuracy dx +0.0375px/dy -0.05px/rot 0deg/scale +0.0005, score 0.99869, median 260ms; stitch 2048x1536 x2 ~408–474ms; отчёт `docs/gate7-image-workspace-report.md` | Только адаптация идей Stitch; Paint Dialog (F043) остаётся Deferred; маршруты/код контрибьютора не переносятся целиком |
| F045 | Общие numeric/tooltip-виджеты | ADOPT | PASS: автономные компоненты, встраиваются в текущие CSS-токены; `AppTooltip` исключён как глобальная визуальная замена | Done | коммит G2.3 в текущей ветке | `numericInputs.test.ts` (парсинг `.`/`,`, неполные черновики, clamp), `numericWheel.test.ts` (шаг, границы, округление 1e-6); frontend 77 файлов/632 теста, backend 201 pass/1 skip, build и fixture round-trip зелёные | Без визуального редизайна; `useNumericWheelStepping` подключён глобально, `NumericInput` — в ширине резистора Cell RE |
| F046 | SettingsPanel: темы, фон, сетка, net labels, импорт | ADAPT | Отложено: зависит от F009–F013, F031, F032 | Deferred | — | — | Не переносить панель целиком |
| F047 | OutlineTree: поиск, группы, RE-слои, удаление | ADAPT | Отложено: бэклог; монолитный компонент, зависит от многих фич | Deferred | — | — | Не переносить |
| F048 | DieToolbar: RE-инструменты, TRACE, grid, note | ADAPT | Отложено: бэклог; пересекается с текущими GDS/ERC/N2N | Deferred | — | — | Не переносить целиком |
| F049 | InspectorPanel: группы, аналоговые редакторы, ML | ADAPT | Отложено: бэклог; пересекается с текущими панелями | Deferred | — | — | Не переносить целиком |
| F050 | DieViewerPage как интеграционный хаб | REJECT | Отклонено: рефакторинг/перенос страницы целиком несовместим с текущей архитектурой | Rejected | — | — | Не переносить; подключать фичи точечно |
| F051 | TopBar: профиль/аватар/admin/presence | ADAPT / REIMPLEMENT | Только presence и эфемерные удалённые курсоры поверх текущего WS; профиль/admin/directory отклонены; remote cursors у контрибьютора отсутствуют | Done | коммит F051 в текущей ветке | backend `ws.test.ts` (broadcast по dieId, echo suppression по socket/clientId, anon-курсоры, отклонение не-subscribed/несуществующих DIE, плохих координат и oversize, лимит 30 мс, очистка при unsubscribe/disconnect/TTL, snapshot позднему подписчику); frontend `annotationsWebSocket.test.ts`, `lib/remoteCursors.test.ts`, `state/remoteCursors.test.ts`, `preferences.remoteCursors.test.ts` (throttle 40 мс с trailing, leave, очистка при close, zoom/pan, TTL, настройка); backend 180 pass/1 skip, frontend 622 теста, production build и fixture round-trip зелёные | Без профиля/аватаров/admin/directory; курсоры эфемерны, не меняют документ/rev/undo/проект; разрешения конфликтов нет (last-write-wins) |
| F052 | LibraryPage: Image Library UI и scope загрузки | ADAPT | Отложено: бэклог Image Library | Deferred | — | — | Не переносить |
| F053 | ThumbCard: preview/progress/presence/actions | ADAPT | Отложено: бэклог Image Library | Deferred | — | — | Не переносить |
| F054 | AdminPage UI | REJECT | Отклонено: админ-UI вне утверждённой области | Rejected | — | — | Не переносить |
| F055 | LoginPage: редизайн и русские строки | REJECT | Отклонено: редизайн и русификация не входят в задачу | Rejected | — | — | Не переносить |
| F056 | NewYearEgg | REJECT | Отклонено: не относится к продукту | Rejected | — | — | Не переносить |
| F057 | Performance mode и оптимизации рендера/жестов | ADOPT | PASS: `TiledRenderer`/`TiledCanvas`/`useCanvasGestures` совместимы; pref добавляется выборочно | Done (без изменения кода) | — | A/B 2% zoom freeze: fixed 3/3 completed, prefix 3/3 hung; gesture paths baseline 60 fps; `TiledCanvas` уже имеет `ResizeObserver`, рендер уже rAF; производительность после Gate 3 замерена `g33-after2`, см. `docs/gate3-final-report.md` | DPR=1/сжатие кеша/выключение сглаживания не включались по умолчанию (потеря качества); Performance Mode не обоснован baseline, опциональный переключатель отложен; без тем и шрифтов |
| F058 | Малые UX-исправления (группа) | ADOPT | Частично PASS: перенесены `SubBar` flex-wrap и `ShortcutsPanel` Esc/LVS; `hasBaseImage`, темы, токены, fit-to-screen и крупный рефакторинг `AnalogNetlistPage` не переносились | Done | коммит G2.3 в текущей ветке | frontend 77 файлов/632 теста, backend 201 pass/1 skip, build и fixture round-trip зелёные; viewport и формат данных не менялись | `hasBaseImage`, темы, токены F031 и fit-to-screen требуют отдельного решения |
| F059 | Локализация и проблемы кодировки | REJECT | Отклонено: сквозная русификация/редизайн не входят в задачу | Rejected | — | — | Кодировку чинить только в переносимых фрагментах |
| F060 | Дневники `memory/*.md` в дереве | REJECT | Отклонено: мета-файлы не относятся к продукту | Rejected | — | — | Не переносить |
| F061 | Расхождение версии `0.1.0` и прочий шум | REJECT | Отклонено: версия проекта остаётся `2.0.0` | Rejected | — | — | Не переносить |
| GDSII | Альтернативный GDSII Export контрибьютора | ALREADY EXISTS | PASS: текущий GDSII Export сохраняется, contrib-реализация исключена | Already Exists | — | существующие GDSII-тесты и фикстуры | Не переносить GDSII-хунки из общих файлов |

---

## 5. Пакеты работ по гейтам

Общая последовательность: Gate 0.1 → Gate 1 → Gate 2 → Gate 3 → Gate 4 → Gate 5. Gate 0.1 и Gate 1 утверждены; Gate 2–5 начинаются только после отдельного утверждения. Внутри гейта пакеты выполняются в указанном порядке; каждый пакет — отдельный коммит.

### Gate 0.1 — стабилизация baseline (Completed, commit `48c2098`)

#### Пакет 0.1.1 — три предсуществующих падения backend (Completed)

- **Диагностика:** `cellDetection.test.ts` — устаревший путь кеша `nohash` вместо `v3-nohash`; `app.test.ts:172` — устаревшее ожидание hard-coded `current_mirror`, тогда как ассистент намеренно LLM-only; `app.test.ts:249` — реальная гонка `measureTreeBytes` (`readdir` → `stat` по исчезающему `.tmp`), приводящая к 500 от `tile-info`.
- **Исправление:** тест использует `cacheDirFor`; тест ассистента проверяет актуальный read-only контракт и отсутствие hard-coded findings; `measureTreeBytes` устойчиво пропускает исчезнувшие файлы (ENOENT), не скрывая других ошибок.
- **Проверка:** целевые тесты, полный backend (170 pass, 1 skipped, 0 fail), frontend (65 файлов, 557 pass), production build; новых падений нет.

#### Пакет 0.1.2 — перенос генератора фикстур и round-trip теста (F025 частично) (Completed)

- **Файлы:** `backend/src/testFixtures/projectRoundTrip.test.ts` (генератор и тест), регистрация в `backend/package.json`; бинарные фикстуры не коммитятся.
- **Метод:** сценарий `make-fixtures.mjs` перенесён на импорты исходников, временные каталоги `os.tmpdir()` через `mkdtemp`, без абсолютных путей. Генерирует DIE (256×192 base image), annotations v2, сеть, тип/экземпляр ячейки, комментарий, линейку, overlay (128×96) и preferences; экспортирует ZIP, импортирует в чистый dataRoot и проверяет DIE size, base image (preview + tile), overlay, version/rev, nets, cellTypes, cells, comments, rulers, preferences.
- **Проверка:** тест проходит повторно из `backend`; полный backend 171 тест (170 pass, 0 fail, 1 skipped), frontend 557 pass; production build проходит с известными предупреждениями.

### Gate 1 — базовые UX/WS-улучшения (утверждён)

Состав: F030, F033, F018, F051. Перед каждым пакетом повторно проверять Compatibility Gate по актуальному коду.

#### Пакет 1.1 — F030: layout-independent hotkeys (`eventKey`)

- **Зависимости:** нет.
- **Файлы:** `frontend/src/lib/hotkeys.ts`; `frontend/src/components/dieViewer/useUndoRedoHotkeys.ts`; `frontend/src/components/dieViewer/ShortcutsPanel.tsx`; `frontend/src/routes/DieViewerPage.tsx`; дополнительно проверенные обработчики `frontend/src/lib/useOverlayHotkeys.ts` и буквенные хоткеи в `frontend/src/routes/AnalogNetlistPage.tsx`, `MergeCellsPage.tsx`, `IcPackagePage.tsx`, `CodePage.tsx` — только в объёме, где используется раскладко-зависимый `e.key`.
- **Метод:** перенести `CODE_TO_KEY`/`eventKey(event)` из `hotkeys.ts` контрибьютора, сохранив текущие карты хоткеев и их действия. Нормализовать буквенные клавиши по `event.code`, fallback на `event.key`. Специальные клавиши (`Escape`, `Enter`, `Tab`, `Delete`, `Backspace`, `Space`) и проверки `isTypingTarget` оставить на `e.key`/`e.code` там, где это уже корректно. Обновить отображение клавиш в `ShortcutsPanel` без изменения дизайна.
- **Тесты:** новый unit `frontend/src/lib/hotkeys.test.ts`: `KeyZ`, `KeyC`, `Slash`, `Digit1`, `BracketLeft/Right` на US/RU/DE, модификаторы Ctrl/Meta/Shift/Alt, fallback при отсутствии `code`; smoke-проверка хоткеев в Die Viewer и overlay. `npm test -w frontend`, `npm run build`.
- **Критерии приёмки:** переключение раскладки не ломает хоткеи; существующие действия и подсказки сохранены; новые тесты зелёные; новых падений backend нет (backend не меняется).
- **Риски:** конфликт с текущими картами хоткеев; неверная обработка `?`/`/`/`+`/`-` на не-US раскладках. Митигация: покрыть таблицей тестов и сохранить fallback.

#### Пакет 1.2 — F033: grid snap, scale, GridOverlay

- **Зависимости:** F030 (не обязательно, но выполняется после); F032 — только ключи `snapGridUm`, `snapGridOn`, `snapGridVisible`, `snapGridUnit`, `snapGridProfiles`.
- **Файлы:** новые `frontend/src/lib/gridSnap.ts`, `frontend/src/lib/scale.ts`, `frontend/src/lib/gridSnap.test.ts`, `frontend/src/components/dieViewer/GridOverlay.tsx`; правки `frontend/src/components/dieViewer/DieToolbar.tsx` (минимальный контрол шага/включения/видимости), `frontend/src/components/dieViewer/DieProperties.tsx` (ввод/калибровка `umPerPx`), `frontend/src/components/cellRE/CellRECanvas.tsx` (snap + отрисовка), `frontend/src/state/preferences.ts` (только перечисленные ключи), `frontend/src/components/dieViewer/useWireTool.ts`, `useAnalogDrawTool.ts` (привязка точек).
- **Метод:** перенести чистые функции `snapGridPx`, `snapWorldPoint`, `nearestGridSize`, `isGridSize` и `scale.ts`, адаптировав к текущему `umPerPx`. Убрать любые импорты `workArea.ts`, `WORK_AREA_SIZE`, `WORK_AREA_ORIGIN`, `gridCenter` и F034-осей. `GridOverlay` рисует сетку в границах видимой области изображения/мира с ограничением числа линий; без фиксированного поля 40000. Добавить ключи prefs с дефолтами, не меняя существующие миграции.
- **Тесты:** перенести `gridSnap.test.ts`; добавить тесты `scale.ts` (px↔µm, отсутствие калибровки, px-режим), тесты границ/шага; ручная проверка: сетка не ломает zoom/pan, snap в Die Viewer и Cell RE, переключение px/µm, сохранение старых prefs.
- **Критерии приёмки:** координаты аннотаций и оверлеев не меняются; при отсутствии `umPerPx` доступен px-режим; сборка и тесты зелёные.
- **Риски:** производительность при мелком шаге и сильном zoom-out; расхождение с координатами overlay-слоёв. Митигация: лимит линий, использовать текущие координаты изображения, визуальные проверки.

#### Пакет 1.3 — F018: WS `clientId`, подавление echo, debounce

- **Зависимости:** нет; F051 использует результат.
- **Файлы:** `backend/src/ws.ts`; `backend/src/api/annotations.ts`; `frontend/src/api/client.ts`; `frontend/src/api/annotationsWebSocket.ts`; новые/расширенные тесты WS и frontend API.
- **Метод:** добавить `Subscription.clientId`, чтение `clientId` из query/websocket URL с лимитом 128 символов; фильтровать `annotations`-рассылку по `originClientId`; отсутствие `clientId` — рассылка всем. На клиенте стабильный per-tab `clientId` в `sessionStorage` (ключ `mca-client-id`, 12 случайных байт), передача в WS URL и заголовке `x-client-id` мутаций. В `annotationsWebSocket.ts` — debounce инвалидации 150 мс на `dieId`, пропуск refetch при `document.hidden`, очистка таймеров при закрытии/размонтировании. `analogExport` подключить к `originClientId` в пакете F019, чтобы не дробить изменения файла.
- **Тесты:** backend unit: подписка с `clientId` не получает собственное событие, подписка без `clientId` получает, чужой `clientId` получает, ограничение длины; тест мутации annotations с заголовком. Frontend unit: генерация/стабильность `clientId`, debounce, hidden tab, cleanup. Smoke двух вкладок.
- **Критерии приёмки:** обратная совместимость старых клиентов; нет утечек таймеров; существующие WS-сценарии не ломаются.
- **Риски:** потеря события при разрыве WS; гонки debounce. Митигация: финальный refetch по фокусу/видимости, очистка карты таймеров.

#### Пакет 1.4 — F051: presence и удалённые курсоры (reimplement)

- **Зависимости:** F018 (WS-протокол и `clientId`), существующие `state/onlineUsers.ts` и `OnlineUsersPanel.tsx`.
- **Файлы:** `backend/src/ws.ts` (presence + ephemeral cursor message); `frontend/src/api/annotationsWebSocket.ts`; `frontend/src/state/onlineUsers.ts`; новый `frontend/src/state/remoteCursors.ts` или аналогичный; новый компонент отрисовки курсоров в Die Viewer; минимальные правки `TopBar.tsx`/`OnlineUsersPanel.tsx` только для присутствия и списка пользователей.
- **Метод:** изучить/адаптировать дедупликацию presence по `userId` у контрибьютора при необходимости. Компактный индикатор присутствия: имя/идентификатор и индивидуальный цвет. Удалённые курсоры реализовать заново: клиент отправляет throttled-события `cursor:move` (dieId, координаты в системе проекта/изображения, `clientId`, цвет/идентификатор) не чаще ~30–60 мс; сервер валидирует размеры/числа и проверяет принадлежность клиента к DIE средствами текущей модели доступа, рассылает подписчикам того же dieId, исключая `originClientId`; хранит последние позиции с TTL ~5 с и очищает при отключении. Клиент рисует курсоры в canvas-оверлее с учётом zoom/pan и показывает имя рядом. Предусмотреть настройку отключения отображения удалённых курсоров. Позиции не сохраняются в проект, не меняют rev, не попадают в аннотации и undo/redo.
- **Тесты:** backend unit: broadcast только по dieId, echo suppression, проверка доступа к DIE, лимит частоты/длины, очистка при disconnect/TTL; frontend unit: throttle, отключение, истечение TTL, преобразование координат zoom/pan; smoke двух клиентов на одном DIE, клиенты разных проектов, reconnect/закрытие вкладки.
- **Критерии приёмки:** presence работает как раньше и не дублирует пользователей; курсоры появляются/исчезают без утечек; профиль/аватар/admin/directory отсутствуют.
- **Риски:** флуд WS при быстром движении мыши, дрейф координат при overlay-слоях, конфликт с будущими F019/F017. Митигация: throttle, TTL, компактный JSON, координаты в единой системе изображения.
- **Ограничение:** разрешения конфликтов (блокировок/OT/CRDT) нет — presence и курсоры эфемерны, конкурентные изменения документа остаются last-write-wins на уровне API. Проверка доступа к DIE ограничена текущей моделью авторизации: подписка на `dieId` и проверка существования DIE через `readDieRecord`; per-DIE ACL в текущей auth-модели отсутствует.

### Gate 2 — функциональные улучшения CAD/RE

Состав: F002, F016, F024, F045, F038, F040, F039, F058, F025, плюс утверждённые G2.5 Circle и G2.6 Text/native GDSII TEXT. F035–F037 Deferred.

Порядок: F002 → F016 → F024 → F045 → G2.4/F038 (reduced) → G2.5 Circle → G2.6 Text → оставшиеся проверки Gate 2 → G2.12/F025 (тесты пакетов идут вместе с кодом; F025 — финальная консолидация и регрессия). F035–F037 не начинать. Проектные документы: `docs/gate2-geometry-proposal.md`, `docs/gate2-circle-text-proposal.md`.

#### Пакет 2.1 — F002: BMP-декодер (Completed)

- **Реализация:** новый `backend/src/image/bmp.ts`: `isBmp`, `isBmpFile`, `bmpToPng`, `bmpToPngFromFile`, `BmpDecodeError`, лимиты `DEFAULT_BMP_MAX_INPUT_BYTES` (512 MiB) и `DEFAULT_BMP_MAX_PIXELS` (100 M). Поддержаны 8-bit indexed palette, 24-bit BI_RGB, 32-bit BI_RGB и 32-bit BI_BITFIELDS (включая V2-заголовок и произвольные маски с масштабированием), bottom-up/top-down, 3-канальный выход без alpha. Явные ошибки для RLE, 16-bit, неверных заголовков/палитр/масок, переполнений и лимитов. BMP конвертируется в PNG и далее идёт через существующий pipeline; `tiledOriginal:false` сохраняет декодированный PNG, а не сырой BMP. Overlay upload также декодирует BMP в PNG; временный BMP удаляется после записи манифеста.
- **Интеграция:** `backend/src/dieImport/importer.ts`, `backend/src/api/overlayImages.ts`, `backend/src/qoiImage.ts` (`sharpToPyramidalTiff` принимает `string | Buffer`), `backend/src/dieImport/jobs.ts`, `backend/src/dieImport/importDieCli.ts`, `frontend/src/routes/LibraryPage.tsx`, `frontend/src/components/dieViewer/OutlineTree.tsx`.
- **Проверка:** backend 194 теста (193 pass, 1 skip — vips CLI), frontend 75 файлов/622 теста, `npm run build` чисто, fixture round-trip и ZIP export/import успешны. `umPerPx` остаётся единственным источником физического масштаба в аннотациях; BMP-декодер его не вводит и не изменяет.
- **Ограничения:** RLE и 16-bit BMP отклоняются; альфа-канал игнорируется; без image-only DIE и без нового формата хранения.

#### Пакет 2.2 — F016: hardening overlay upload/crop/tiles (Completed)

- **Зависимости:** F002.
- **Файлы:** `backend/src/api/overlayImages.ts`, `backend/src/api/tiles.ts`, `backend/src/dieImport/importer.ts`, `backend/src/tileScheduler.ts`; новые тесты `backend/src/api/overlayImages.test.ts`, `backend/src/api/tiles.test.ts`; обновлён `backend/package.json`.
- **Реализация:** zero-byte тайлы отклоняются в `ensureTile`/`ensureTileImpl` через `fs.stat` + `size > 0`; фоновые генерации ограничены `MAX_CONCURRENT_BACKGROUND_TILE_GENERATIONS = max(1, active - 1)`; `preGenerateFullPyramid` сбрасывает failed-состояние и пересканирует диск; добавлен `markPrebuildFailed` и пересчёт live-кеша для stored-levels prebuild; one-pass prebuild пишет во временный каталог `os.tmpdir()/mca-pyr-*`, проверяет число merged/live тайлов, очищает staging; прогресс не считает пустые и неконтрактные файлы, staging не маскирует failed; `countTileFiles` принимает только фактическое расширение endpoint и непустые файлы; `mergePrebuiltTiles` отклоняет пустые staged-тайлы, обрабатывает `EXDEV`, заменяет существующий zero-byte target; `getOverlayCropSource` предпочитает original рядом с манифестом через `resolveOverlayOriginalPath`; `CHIPTOOL_OVERLAY_PREBUILD_CONCURRENCY` по умолчанию 4 (диапазон 2–8). В `tiles.ts` кеш overlay-кропа использует стабильный hash-префикс `ov-<sha256(sourceId)[0..12]>-`, base-кропы сохраняют `base-`. В `tileScheduler.ts` и `importer.ts` zero-byte base-тайлы не считаются готовыми и пересоздаются; в `importer.ts` сохранена атомарная запись через temp+rename.
- **Проверка:** целевые тесты G2.2 — 32/32 pass; backend полный — 202 теста (201 pass, 1 skip — vips CLI); frontend — 75 файлов/622 теста; `npm run build` чисто (существующие warnings dynamic import/chunk size); fixture round-trip и ZIP export/import успешны (dieId/name/width/height, annotations v2/rev, nets `VDD`, cell types/cells, comment, ruler, overlay, prefs); `analog-extraction.test.ts` — 22 теста (18 pass, 4 skip — clipper). Файлы extraction/netlist/ERC/N2N/GDSII не изменялись; соответствующие существующие наборы тестов зелёные, электрическая модель не затронута. `umPerPx` остаётся единственным источником физического масштаба.
- **Ограничения:** без Image Library, image-only DIE, смены layout `data/dies`/`data/projects`, без альтернативной модели координат и без ослабления существующих тестов.

#### Пакет 2.3 — F024: независимые исправления импорта/хранилища (Completed)

- **Реализация:** Unicode NFKC `sanitizeName` перенесён в `backend/src/api/projectIO.ts` и `backend/src/dieImport/importer.ts` (кириллица/греческий/японский сохраняются в имени оригинала); backend формирует `X-Filename` через `encodeURIComponent`, `frontend/src/api/dies.ts` декодирует с fallback, ASCII-имена не меняются; `scripts/run_sidecar.js` явно передаёт `--checkpoint checkpoints/model.pt`; `backend/src/mcp/annotatedRender.ts` использует `RULER_COLOR = "#3159c7"` и `RULER_SELECTED = "#9dbbff"` через `rulerStrokeColor(selected)`; `docs/mcp.md` отражает фактическое `Tools (39)`; zero-byte base-тайлы исправлены в `tileScheduler.ts` и `importer.ts`; в `mcp.test.ts` проверяются 38 имён `listMcpTools()`, 39 записей `tools/list`, уникальность имён и цвет линейки.
- **Проверка:** тесты G2.2/F024 — 32/32 pass; backend 201 pass/1 skip; frontend 622 теста; build и fixture round-trip зелёные. `managedProjectDir`, `projects/dies`, Image Library, `updateUser`, миграции и image-only fallback не переносились.
- **Ограничения:** существующий layout и формат проекта сохранены; старые проекты открываются как раньше.

#### Пакет 2.4 — F045: numeric/tooltip-виджеты (Completed)

- **Файлы:** новые `frontend/src/components/NumberField.tsx`, `NumericInput.tsx`, `frontend/src/lib/numericWheel.ts`; тесты `frontend/src/components/numericInputs.test.ts`, `frontend/src/lib/numericWheel.test.ts`; подключены `NumericInput` в `CellRERightPanel.tsx` (ширина резистора) и `useNumericWheelStepping` в `App.tsx`. `AppTooltip` не переносился: глобальная замена native `title` меняет визуальный стиль всего приложения и отклонена рамками «no contributor visual style».
- **Реализация:** `NumberField` — строковый draft, `parseNumberFieldDraft`/`isNumberFieldDraft`, commit по blur/Enter, Escape-возврат, ArrowUp/Down с `step`, clamp `min/max`, `commitOnChange`/`onEditStart`; `NumericInput` — draft с `.` и `,`, `parseNumericInputDraft`/`isNumericInputDraft`/`clampNumericValue`, commit по blur/Enter, Escape, стрелки, `min/max/step`, `inputMode="decimal"`; `numericWheel` — `nextWheelValue` с clamp и округлением 1e-6, глобальный capture-listener для `type=number`, `inputMode=decimal|numeric` и `data-wheel-step`, защита от модификаторов, `data-wheel-commit="blur"`. В резисторе Cell RE сохранены прежние визуальные стили и семантика округления µm→px.
- **Проверка:** targeted 10/10; frontend 77 файлов/632 теста; backend 202 теста (201 pass, 1 skip — vips CLI); `npm run build` (tsc + vite) чисто; fixture round-trip/ZIP export-import зелёные. Файлы extraction/netlist/ERC/N2N/GDSII не изменялись; электрическая модель не затронута.
- **Ограничения:** `AppTooltip` исключён; wheel-шаг действует только на числовые поля и не перехватывает canvas-zoom; формат данных и `umPerPx` не менялись.

#### Пакет 2.4 (G2.4) — F038: draft readout, ruler colors, draft UX (Completed, commit `838eb44`)

- **Документ:** `docs/gate2-geometry-proposal.md` (утверждён с сокращением).
- **Объём:** `DraftReadout` в `StatusBar`; `rulerColor` в prefs с **сохранённым дефолтом `#ffd966`**; `RulerOverlay` цвет + DPR scaling; проверка согласованности цвета ruler UI ↔ annotated image export без изменения текущего визуального стиля; `PolyDraftOverlay` расширять только при реальном использовании; без новых веток `note:`/`analog:` в `useSelectionDelete`.
- **Проверка:** unit readout/color/prefs; ручной чеклист draft/ruler; полный frontend/backend/build/fixture round-trip. Дополнительно исправлено зависание при низком zoom (`96d967a`, clamp net bounds в grid queries): бенчмарк ~24 мс на 28 тайлах для fixture 839 nets; браузерный repro исходного зависания не выполнялся.
- **Ограничения:** электрическая модель, extraction/netlist/ERC/N2N/GDSII и `analogLayers`-UI не меняются; никаких новых библиотек/тестов «на будущее».

#### Пакеты 2.5–2.8 — F035–F037: Deferred

- **Решение:** не переносить `analogConductors.ts`, `analogShapeIds.ts`, `analogShapeActions.ts`; не активировать `analogRect`/`analogPoly`/`useAnalogDrawTool`/wire-tool изменения и UI `analogLayers`. Причина: соответствующего UI/selection в Die Viewer нет, свободное рисование техслоёв и электрические изменения не утверждены; автоматическое слияние сетей запрещено.
- **Будущее:** при появлении отдельного одобренного UI-пакета — новое согласование. Узкие чистые геометрические helper'ы для Circle/Text извлекаются только под конкретное использование.

#### Пакет G2.5 — Circle Tool в Cell RE (Completed, commit `8e899f7`)

- **Документ:** `docs/gate2-circle-text-proposal.md` §3 (утверждён с уточнениями).
- **Объём:** существующий `LayerCircle`; toolbar + hotkey `C` через layout-independent механизм; drag и two-click; preview окружности + радиуса; Grid & Snap; Esc и cancel при смене инструмента/слоя; 2 handles (центр + радиус); числовой радиус в существующем Inspector; copy/paste/delete/undo/redo; save/load. Без изменений схемы/backend.
- **Transforms:** без `sqrt(|sx*sy|)`; явные translate (центр), rotate (центр, радиус постоянный), mirror (центр, радиус постоянный), uniform scale (центр + радиус); non-uniform circles fail closed; `mapShapePoints` без эвристик; `MIN_CIRCLE_RADIUS_PX = 1e-3`; finite validation; отрицательные координаты допустимы.
- **GDS:** адаптивная аппроксимация только для явного `LayerCircle`; via остаются общим 16-сегментным `shapeToPolygon`; extraction не менялся; circular/ring recognition rules не добавлялись.
- **Проверка:** unit geometry/transforms/tool/clipboard/GDS; smoke Cell RE; extraction/ERC/N2N/GDS regressions; fixture/ZIP round-trip — всё зелёное. Проекты без Circle дают идентичный GDSII-вывод.

#### Пакет G2.6 — Text Tool в Cell RE + native GDSII TEXT (Completed, коммит G2.6 в текущей ветке)

- **Документ:** `docs/gate2-circle-text-proposal.md` §4 (утверждён с уточнениями); KLayout-валидация: `docs/gate2-text-klayout-validation.md`.
- **Схема:** `LayerText`, `CellTexts`, optional `CellType.texts` отдельно от `LayerShape`/`CellLayers`; `heightUm` — nominal physical text size, единственный масштаб `umPerPx`, без `heightPx`; preview-only fallback `TEXT_PREVIEW_HEIGHT_PX = 14` при отсутствии калибровки; printable ASCII 1..512; angle/mirror/font/align/valign; дефолты `text=""`, `heightUm=10`, `angle=0`, `mirror=false`, `font=0`, `align="left"`, `valign="bottom"`.
- **Cell RE:** hotkey `T`, Text button, выбор слоя, click-to-place, компактный `CellRETextEditor`, select/move/edit/delete, Grid & Snap, undo/redo, save/load, текущий стиль Cell RE. Copy/paste текстов — обратно совместимое расширение clipboard (`texts?`); старый payload читается; тесты same/other cell, новые id, params/layer, undo/redo. Без contributor `gdsText:`/`CommentAnnotation`.
- **Die Viewer:** без инструмента создания/редактирования техтекста; `CellType.texts` рендерятся в placed instances с учётом position/scale/rotation/mirror, видимости слоёв, zoom/pan; text-only cell рендерится текстом, без solid block; без отдельного `DieAnnotations`-хранилища.
- **GDSII:** `gdsWriter.ts`/`gdsExport.ts` пишут `TEXT`/`LAYER`/`TEXTTYPE`/`PRESENTATION`/`STRANS`/`MAG`/`ANGLE`/`XY`/`STRING`/`ENDEL`; `TEXTTYPE` из `GdsLayerMap.datatype`; `STRANS`/`MAG`/`ANGLE` всегда явно; порядок элементов структуры boundaries → paths → texts → references; scale-once (per-scale structures + SREF mag 1); `docs/gdsii-core-audit.md` обновлён (native TEXT принят, contributor markers rejected). Nominal size не выдается за одинаковую physical glyph height во всех viewers.
- **KLayout (mandatory):** KLayout 0.29.0 (`pya`, API/inspector, raw binary records) — все 9 align/valign, font 0–3, mirror, angle 0/90/180/270, несколько nominal sizes, anchors, layer/TEXTTYPE, repeated/scaled/rotated/mirrored instances, text-only structures, Circle+Text в одной Cell; отдельный raw binary TEXT structure test. PASS: 32 native TEXT/32 flattened instance texts, 2 raw binary TEXT elements.
- **Проверка:** electrical invariance (`cellTextsElectrical.test.ts`): extraction/devices/ERC/netlist идентичны с texts и без; проекты без Text — побайтово идентичный record stream GDSII (кроме timestamp tags) против `8e899f7`; backend/fixture round-trip `texts` и ZIP; headless Edge smoke Cell RE/Die Viewer/GDS Export; frontend 85 файлов/697 тестов, backend 37 файлов/313 тестов (306 pass, 7 skip), typecheck/build чисто.

#### Пакет 2.9 — F040: labelSlots и рендер сетей (Completed)

- **Зависимости:** F032-ключи `netLabelColor`/`netLabelStepPx` добавлены только в объёме F040; F035/F037 не требуются, аналоговые фигуры/сети не менялись.
- **Реализация:**
  - новый `frontend/src/renderer/annotations/labelSlots.ts`: `createLabelSlots()`, `LabelSlots.reserve(bounds, x, y, halfWidth, halfHeight)`; экранная сетка `CELL_PX=12`, упакованные ключи ячеек; самодобавленные защиты: проверка конечности `zoom`/координат/полуразмеров, `MAX_LABEL_CELLS=4096` (патологический бокс → `false`), выход за диапазон ячеек → `true`;
  - `nets.ts`: экспортирован `NetLabelStyle { color; stepPx; fontPx }`, 11-й параметр `getNetLabel?: () => NetLabelStyle | null`, пасс `"netlabel"` (LOD-подгонка шрифта, upright-поворот, клиппинг по краю тайла, offset по центру провода, контрастный outline, fill+stroke, `labelSlots.reserve`); защиты `NET_LABEL_MIN_FONT_PX=6.5`, `NET_LABEL_MAX_PER_EDGE=256`, guard на неположительный/NaN zoom;
  - `AnnotationLayer.ts`: `AnnotationDrawState.pass` расширен `"netlabel"` + `labelSlots?: LabelSlots`; `draw()` создаёт свежий `createLabelSlots()` после dots и перед via labels, поэтому сетка живёт один тайл и подписи детерминированы для вьюпорта;
  - `dieAnnotations.ts`: `netLabel` в `PopulateOptions`, прокинут в `buildNetAnnotation`;
  - `preferences.ts`: `netLabelColor` (default `#ffffff`), `netLabelStepPx` (default `160`, clamp `40..800`, округление, non-finite → `160`), сеттеры и partialize; `showTermNetIds` остаётся `false` по умолчанию;
  - `DieViewerPage.tsx`: getter `netLabel` возвращает `{ color, stepPx, fontPx: 11 }` только при `showTermNetIds`, инвалидирует канвас на `showTermNetIds`/`netLabelColor`/`netLabelStepPx`;
  - `SettingsPanel.tsx`: минимальные контролы Net ID color и step на существующем `NumericInput`.
- **Осознанно исключено:** halo `getPhysicalWidthWorld`, глобальный hide net-layer при `zoom<0.04`, зависимость `LAYER_ORDER`, оптимизация `hasLayer`, `idSelectable`/lock, цвета metal7–12 в `style.ts`, изменение `NET_NODE_RADIUS_MULT`, изменения analog/GDS TEXT/physical-halo в `dieAnnotations.ts`, смена дефолтов `getJunctionsOnly`.
- **NetlistDraw:** проверено — `netlistdraw`/`@netlistdraw/react` — внешний schematic-пакет с canvas-редактором и layout-движком; API размещения подписей для Die Viewer отсутствует. Для F040 не использовался и не изменялся; совместная работа ограничивается схематикой/экспортом и от F040 не зависит.
- **Проверка:** targeted 4 файла/35 тестов; frontend 79 файлов/647 тестов; `npx tsc --noEmit -p frontend/tsconfig.json` чисто; `npm run build` зелёный (только известные dynamic-import/chunk-size предупреждения); backend 202 теста (201 pass, 1 skip vips CLI); analog extraction 22 теста (18 pass, 4 skip clipper); fixture-регенерация и ZIP round-trip прошли.
- **Критерии приёмки:** подписи не накладываются (общий per-tile grid), повторяемый рендер; GDSII Export, GDS-текст, электрика, netlist/ERC/N2N не изменены; настройки читаются из prefs.

#### Пакет 2.10 — F039: текстовые и карандашные заметки (Completed comments-only; pencil Deferred)

- **Решение:** карандашные заметки, префиксы `noteText:`/`notePencil:` как контейнер и новая annotation-подсистема отклонены. Обычные `CommentAnnotation` уже существуют в текущей модели, backend, projectIO, MCP и UI; изменений схемы/кода не требуется.
- **Проверка:** `backend/src/testFixtures/projectRoundTrip.test.ts` — ZIP export/import round-trip сохраняет `comments` без изменений; `frontend/src/lib/export/gdsExport.test.ts` (5 тестов) — `collectGdsGeometry` строит геометрию только из `analogLayers`, `nets`, `annotations`, `cellTypes/cells` и не включает `comments`, поэтому комментарии и любые заметки не попадают в GDSII Export; поиск по коду подтверждает отсутствие `noteText`/`notePencil`.
- **Ограничения:** pencil-заметки и их UI остаются Deferred; новая подсистема заметок не добавлялась.

#### Пакет 2.11 — F058: выборочные малые UX-исправления (Completed в составе G2.3)

- **Реализация:** `frontend/src/components/shell/SubBar.tsx` получил flex-wrap вместо горизонтального скролла (outer border сохранён, right-группа прижата `marginLeft:auto`); `ShortcutsPanel.tsx` получил строку Esc и метку LVS, при этом сохранены ARIA-атрибуты диалога и `var(--mono, monospace)`. Не переносились: `CodePage.tsx` (hotkey-рефакторинг и класс без текущих CSS), крупный рефакторинг `AnalogNetlistPage.tsx` (`RIGHT_VIEW_KEY`/default schematic/редизайн), `MergeCellsPage.tsx` (`hasBaseImage`, F015 отклонён), темы/токены (F031), `usePersistedViewport` fit-to-screen, массовая замена цветов и всё, что требует F032/F009–F012.
- **Проверка:** frontend 77 файлов/632 теста; backend 201 pass/1 skip; `npm run build` и fixture round-trip зелёные; поведение viewport и формат данных не менялись.
- **Ограничения:** `hasBaseImage`, темы, токены F031 и fit-to-screen требуют отдельного решения.

#### Пакет 2.12 — F025: тесты и регрессионная консолидация (Completed)

- **Зависимости:** все пакеты Gate 2.
- **Файлы:** `backend/package.json` (только добавление новых test-файлов в существующий список, не замена), новые/адаптированные тестовые файлы из пакетов, `backend/src/testFixtures/projectRoundTrip.test.ts` (fixture-генератор + ZIP round-trip, включая `LayerCircle` и `texts`).
- **Метод:** backend test-скрипт расширен 5 ранее пропущенными проходящими файлами (`src/lib/compareByName.test.ts`, `src/lib/compareByName.comprehensive.test.ts`, `src/lib/normalizeNetlist.test.ts`, `src/mcp/userPrompt.test.ts`, `src/analog-extraction.test.ts`); frontend `vitest` обнаруживает новые тесты автоматически; `projectRoundTrip.test.ts` генерирует проект во временном каталоге, проверяет annotations v2, комментарии, линейки, сети, ячейки, overlay, ZIP export/import round-trip, prefs, circle и texts. Обновлённые тесты контрибутора под image-only/layout не переносились; baseline-падения не маскировались.
- **Тесты/команды:** `npm test -w frontend` — 85 файлов/697 тестов; `npm test -w backend` (с очищенным `JWT_SECRET`) — 37 файлов/313 тестов: 306 pass, 7 skip (vips CLI, lm2937 fixture, clipper и др. предсуществующие), 0 fail; `npx tsc --noEmit -p frontend/tsconfig.json` чисто; `npm run build -w frontend`/`-w backend` чисто (только известные dynamic-import/chunk-size предупреждения); fixture-регенерация и сверка с `fixture-manifest.json` — все проверки `true`.
- **Критерии приёмки:** все новые тесты проходят; отсутствуют новые падения относительно baseline; build чистый; отчёт по тестам приложен (`docs/gate2-final-report.md`).

#### Приёмка Gate 2 (пользовательская GUI)

- **Дата:** 2026-12-23. Пользовательская ручная GUI-приёмка Gate 2 пройдена; замечаний, блокирующих приёмку, нет.
- **Принятое состояние:** `6c3c63f` (`feat(cell-re): add text tool with native GDSII TEXT export (G2.6, F025)`), 38 файлов; проверено, что в коммит входят reconstructed `shared` изменения (`shared/src/types.ts`: `LayerText`/`CellTexts`/`CellType.texts`; `shared/src/cellLibrary.ts`: `scaleText`/`scaleTexts`/`scaleCellType`). Пользовательские untracked-файлы (`CONTRIBUTOR_CODE_AUDIT.md`, `session-723cae9a-7eac-4c72-a3e4-de078878525f.md`) не включены.
- **Контрольный baseline:** frontend 85 файлов / 697 тестов; backend 37 файлов / 306 passed, 7 pre-existing skipped; typecheck clean; production build successful; ZIP round-trip successful; KLayout TEXT validation passed; GUI acceptance passed.
- **Интеграция:** `integration/analog-re-wip` объединена с `analog-re-wip` через fast-forward; принятое состояние запушено в `origin/analog-re-wip`; интеграционная ветка не удалялась, `main` не создавался, force push не выполнялся. Дальнейшая работа Gate 3 ведётся в `integration/analog-re-wip` от принятого состояния.

### Gate 3 — производительность, кеш, транспорт, загрузка (Completed)

Состав: F057, F019, F017, F029. Дополнительно: G3.0 Baseline, G3.5 исследование F020 (Deferred, только исследование), G3.6 итоговая регрессия.
Итог: `docs/gate3-final-report.md`; коммиты `62228a3` (F019), `bd54fba` (F017), `3a047c0` (F029); F057 — без изменения кода по A/B-замерам; F020 — только исследование/Deferred.

#### G3.0 — Performance Baseline (Completed)

- **Цель:** измерить производительность до оптимизаций на Small/Medium/Large проектах, воспроизводимо, несколько повторов, cold/warm cache.
- **Документ:** `docs/gate3-performance-baseline.md`.
- **Инструменты:** `testdata/performance/` (без абсолютных путей и привязки к имени пользователя/временным файлам машины).
- **Отдельно:** браузерное воспроизведение zoom-freeze около 2% и проверка исправления `96d967a`.
- **Выход:** измеренные bottlenecks, профилирование, список предлагаемых оптимизаций с приоритетами/эффектами/рисками, пригодность частей контрибьютора, ALREADY EXISTS/REJECTED. До утверждения G3.0 массовые изменения рендерера/инфраструктуры не начинаются.

#### Пакет 3.1 — F057: performance mode и оптимизации рендера/жестов (Done — без изменения кода)

- **Итог:** A/B 2% zoom freeze: fixed-вариант 3/3 завершён, prefix 3/3 завис; текущий clamp `96d967a` устраняет freeze. Жесты на baseline уже 60 fps; `TiledCanvas` уже имеет `ResizeObserver`, рендер уже rAF. DPR=1/уменьшение кеша/выключение сглаживания отклонены для дефолта (потеря качества); опциональный Performance Mode отложен до доказанной необходимости.

- **Файлы:** `frontend/src/renderer/TiledRenderer.ts`, `TiledCanvas.tsx`, `useCanvasGestures.ts`, `frontend/src/state/preferences.ts` (ключи `performanceMode`, `imageSmoothing`), `AppShell.tsx`/`DieViewerPage.tsx` (применение атрибута/режима), при необходимости минимальный контрол в `SettingsPanel.tsx`; тесты/бенчмарк-замеры.
- **Метод:** DPR=1 и уменьшенный лимит кэша при `performanceMode`; `TiledCanvas` слушает `resize` окна с корректным cleanup и пересчётом размера; `useCanvasGestures` коалесцирует drag/wheel через `requestAnimationFrame` с очисткой pending-кадра. Не добавлять темы, шрифты и F032-ключи, не нужные для этой функции. Включение performance mode не должно менять данные проекта.
- **Тесты:** unit rAF-коалесценции (или выделенной чистой функции), проверка cleanup resize/слушателей; smoke drag/wheel/pinch, переключение режима, замер FPS/памяти на типовом изображении до/после.
- **Критерии приёмки:** визуально корректный рендер в обоих режимах; нет утечек слушателей; жесты работают; сборка зелёная.
- **Риски:** регрессии wheel/pinch/drag, визуальные отличия DPR=1. Митигация: тесты и ручной smoke на разных DPI.

#### Пакет 3.2 — F019: ETag/304 и realtime-уведомления analogExport (Done, `62228a3`)

- **Зависимости:** F018 (`originClientId`, WS-фильтрация).
- **Файлы:** `backend/src/api/annotations.ts`, `backend/src/api/analogExport.ts`, `backend/src/app.ts` (связывание `onAnnotationsChanged` с брокером), `backend/src/store.ts` (проверка/при необходимости корректировка `rev` только если обнаружена реальная ошибка; без изменения формата), тесты.
- **Метод:** `GET /api/dies/:dieId/annotations` отдаёт `ETag: "rev-N"` (или согласованный с F017 вариант валидатора) и `Cache-Control: no-cache`; при совпадении `If-None-Match` — `304` без тела. Запись `analogLayers` через `analogExport` выполнять под существующим `withDieLock`/`writeAnnotations`, увеличивать `rev` и вызывать `onAnnotationsChanged(dieId, rev, originClientId)`; WS уведомляет подписчиков, кроме автора. Проверить все пути записи annotations, чтобы `rev` увеличивался всегда; если найден путь без инкремента — исправить в этом пакете с тестом.
- **Тесты:** GET → ETag → If-None-Match → 304; после PUT/analogLayers rev меняется и ETag новый; `304` не содержит тела; broadcast при записи RE-слоёв с фильтром автора; отсутствие уведомления при ошибке записи; совместимость старых клиентов.
- **Критерии приёмки:** экономия трафика на повторных GET; RE-слои синхронизируются между клиентами; формат данных не меняется.
- **Риски:** устаревший 304 при пропущенном инкременте `rev`, слабые/сильные валидаторы, гонки с compression. Митигация: тесты всех write-путей и согласование ETag с F017.

#### Пакет 3.3 — F017: асинхронное Brotli/gzip сжатие (Done, `bd54fba`)

- **Файлы:** `backend/src/app.ts` (или новый `backend/src/httpCompression.ts` + подключение в `app.ts`), `backend/src/app.test.ts` (новые тесты, без изменения семантики существующих), при необходимости модуль кеша.
- **Метод:** реализовать асинхронное сжатие через `promisify(zlib.brotliCompress/gzip)` (или `node:zlib` callback API) для JSON-ответов ≥1024 байт и для текстовых статических ассетов. Выбор кодировки с учётом q-значений (`br;q=0` не должен выбираться), `Vary: Accept-Encoding`, корректный `Content-Length`, запрет повторного сжатия при уже установленном `Content-Encoding`, корректная обработка HEAD, потоковых/скачиваемых ответов, ошибок сериализации. Для статики — ограниченный LRU-кеш сжатых версий по ключу путь+mtime+size+encoding. Не использовать синхронные `brotliCompressSync`/`gzipSync` в обработке запроса. Согласовать ETag: сильный ETag не должен совпадать у разных представлений; использовать weak ETag либо суффикс кодировки, чтобы 304/условные запросы работали корректно с F019.
- **Тесты:** gzip и br для JSON ≥1024, отсутствие сжатия <1024, q=0, `Accept-Encoding` без поддержки, `Vary`, `Content-Length`/декодирование, HEAD, уже сжатый ответ, статика (JS/CSS/HTML), ошибка `JSON.stringify`, 304 с ETag; замер p95 задержки и размера ответа на большом `annotations.json`.
- **Критерии приёмки:** корректные заголовки и декодируемое тело; event loop не блокируется синхронным сжатием; замеры приложены; все тесты проходят.
- **Риски:** неправильные заголовки длины/валидаторы, нагрузка CPU на LAN, кеш статики. Митигация: тесты заголовков, LRU с лимитом, замеры.

#### Пакет 3.4 — F029: lazy routes и vendor chunks (Done, `3a047c0`)

- **Файлы:** `frontend/src/App.tsx`, `frontend/vite.config.ts`; при необходимости общий `Suspense` fallback-компонент.
- **Метод:** перевести существующие страницы текущего приложения на `React.lazy` + `Suspense`, сохранив все маршруты (включая GDSII/ERC/N2N/NetlistDraw и текущие страницы; без Stitch/Admin из отклонённых/отложенных фич). В `vite.config.ts` добавить `manualChunks` для `react`/`scheduler` и `@tanstack` (и при необходимости других крупных vendor-библиотек), не скрывать реальные проблемы размера необоснованным повышением лимита; проверить, что текущие ассеты и base path работают. Добавить обработку ошибки загрузки чанка (перезагрузка/сообщение) на усмотрение реализации, если это не меняет UX.
- **Тесты:** production build, проверка размера и состава чанков, smoke навигации по всем маршрутам (включая прямой заход по URL), `tsc --noEmit`.
- **Критерии приёмки:** все текущие маршруты доступны; начальный bundle уменьшен или разделён на vendor-чанки; нет ошибок сборки; новые предупреждения отсутствуют.
- **Риски:** старые чанки после деплоя, мигание Suspense fallback. Митигация: fallback в стиле текущего UI, проверка сборки.

### Gate 4 — минимальная тема light/dark (Completed, доработка ожидает финальной GUI-приёмки)

Состав: F031 (резко сокращённый объём). Итог: `docs/gate4-theme-report.md`; базовый коммит `8d0ee8c`, доработка — локальный коммит поверх `7f2fb4e`. Light/Dark на существующих CAD-токенах распространён на все canvas-редакторы через `workspaceTheme.ts` (кэшированный snapshot, без per-frame `getComputedStyle`); chrome-токены отделены от инженерных данных; NetlistDraw/waveform export фиксированы light/white. 24 скриншота × dark-final/light-after, Light 0 contrast failures (min 4.72), functional 12/12, переключение 28 мс без reload с сохранением состояния, engineering canvas pixels идентичны, data fingerprint совпадает до/после, Light сохраняется после restart без Dark flash; Dark-дефициты предсуществующие и не менялись.

#### Пакет 4.1 — F031: минимальный light/dark на текущих CAD-токенах (Done)

- **Зависимости:** текущие `tokens.css`/`global.css`; F032-ключ `siteTheme` (и при необходимости `imageSmoothing` из F057 уже добавлен).
- **Файлы:** `frontend/src/styles/tokens.css`, `global.css` (только переопределения текущих токенов для light), `frontend/src/state/preferences.ts` (тип `siteTheme: "dark" | "light"`, дефолт `dark`, миграция существующих prefs), `frontend/index.html`/`main.tsx`/`AppShell.tsx` (установка `data-theme` до/при рендере без flash), минимальный контрол выбора темы в существующей панели настроек/шелле; в доработке — `frontend/src/lib/workspaceTheme.ts` и все canvas-компоненты Die Viewer, Cell RE, Merge Cells, Multi-layer Preview, AnalogLib, схем/NetlistDraw/NetGraph, IC Package, Waveform.
- **Метод:** сохранить текущую тёмную тему как дефолт и эталон; добавить только light-набор значений для существующих CSS-переменных, не менять палитры/типографику/компоновку и не добавлять 6 тем, шрифты JetBrains Mono, `@font-face` и AI-стили. Проверить все ключевые поверхности: Die Viewer, Cell RE, схемы/NetlistDraw, ERC/N2N, модальные окна, таблицы, контраст текста/границ. Canvas-цвета, завязанные на тёмный фон, при необходимости получают токен-совместимые значения без изменения данных. Инженерные данные (микрограф, project/process/user colors, геометрия, координаты, extraction/ERC/N2N/GDSII) не зависят от темы; изображения не инвертируются, глобальные CSS-фильтры не применяются.
- **Тесты:** unit выбора/миграции prefs (старый prefs без `siteTheme` → dark), `workspaceTheme.test.ts`, `netlist2svgSkin.test.ts`, `waveform/theme.test.ts`; визуальная проверка скриншотами ключевых экранов в dark/light, контраст; harness-проверки мгновенного state-preserving переключения, неизменности data fingerprint и сохранения темы после реального restart браузера; сборка и тесты.
- **Критерии приёмки (обновлённые, заменяют требование побайтовой идентичности canvas):** инженерные данные/микрограф/цвета/геометрия/координаты/extraction/ERC/N2N/GDSII не меняются; chrome-контраст корректен (Light 0 failures, min 4.72; Dark — эталон с задокументированными предсуществующими дефицитами); нет регрессии производительности; переключение мгновенное (28 мс), без reload, с сохранением viewport/selection/active tool/undo-redo; тема сохраняется после restart без Dark flash; никаких глобальных CSS-фильтров/инверсии.
- **Риски:** пропущенные хардкод-цвета, регрессии существующих стилей. Митигация: аудит текущих токенов, скриншоты, минимальный diff.

### Gate 5 — Settings Architecture, Import/Export, Sync (Completed локально)

Состав: F009–F013 (адаптированы в единую архитектуру tiers), F032 (используется существующий набор prefs), F044 research перенесён в Gate 7 как основа проектирования Image Workspace.

- **Tiers:** `shared/src/settings.ts` — Global (8 ключей), Project (13: grid + colors), User (88), User×Project (15 карт по dieId), Session (3 эфемерных); секрет `llmProvider.apiKey`, машинный путь `ngspicePath`.
- **Backend:** `backend/src/api/settings.ts` — четыре tier-маршрута, версионируемые документы `{rev, updatedAt, updatedBy, settings}`, weak ETag `W/"rev-N"`, `If-None-Match`→304, `If-Match`/`baseRev`→409 с current, allowlist/размерные лимиты, strip секретов; global в `<dataRoot>/global-settings.json`, project в папке проекта, user/userProject вне проекта и ZIP.
- **WS/sync:** события `globalSettings`/`userSettings`/`projectSettings`/`userProjectSettings` с фильтром origin и userId; `SettingsSync` с debounce 600 мс, serialized PUT, server-wins на load/WS/409, per-die slice для userProject.
- **Export/Import:** формат `mca-settings` v2, приём legacy `mca-user-settings` v1, zustand и raw; группы, preview статусов (valid/invalid/unknown/excluded-tier/secret/machinePath/session), частичное применение, сбросы по группам/всему; экспорт только user/userProject без секретов.
- **UI:** `SettingsPanel` — вкладки General / Appearance / Editor / Hotkeys / Project / Import-Export; все прежние пропсы и контролы сохранены; тема и палитра на существующих токенах.
- **Проверка:** backend `settings.test.ts` 7/7; frontend `userSettingsFile.test.ts` 11/11; backend 327 тестов (320 pass, 7 skip, 0 fail); frontend 90 файлов/715 тестов; tsc и production build чисто.
- **Отчёт:** `docs/gate5-settings-report.md`. Коммит локальный, без push. RBAC на запись global отложен до Gate 9.

### Gate 6 — Image Library, Composite Preview, DIE/ZIP Compatibility (Completed локально, `1fc818d`)

- **Backend/shared:** SHA-256 asset dedup по scope (global `<dataRoot>/image-library/`, project `<projectDir>/image-library/`), коллекции, поиск/сортировка/фильтры, usage/dependency checks с 409, безопасное удаление, BMP→PNG, производные thumb/preview/original, публичные GET-маршруты без ослабления мутаций; composite DIE preview с детерминированной сортировкой overlay и кешем по содержимому; импорт DIE/overlay архивирует оригинал в проектную библиотеку; ZIP export/import `settings.json` + `image-library/` с валидацией и откатом.
- **Frontend:** `/images` (scope global/project, поиск, формат/коллекции, сортировка, пагинация, загрузка/drag-drop, detail modal, 409 usage), `ImageLibraryPickerDialog` в Overlay Layers текущего Die Viewer; `ThumbCard` показывает composite preview и WS presence badge.
- **Дизайн Gate 6+7:** `docs/IMAGE_WORKSPACE_DESIGN.md`; отчёт `docs/gate6-image-library-report.md`. Image-only DIE не вводился (F015 отклонён), Paint (F043) отложен, RBAC — Gate 9.

### Gate 7 — Image Workspace: Registration + Non-destructive Stitch (Completed локально, `4cadf0f`)

- **Shared/backend:** `shared/src/imageWorkspace.ts`, `backend/src/imageRegistration.ts` (NCC auto-registration, control-point Procrustes/similarity fit), `backend/src/imageWorkspace.ts` (серверный неразрушающий render registered copy и stitch job manager с прогрессом/отменой/лимитами), сессии `image-workspace/sessions.json` в проекте и ZIP.
- **Frontend:** `/workspace` (Registration + Photo Stitch, `Shift+7`), числовые dx/dy/rotation/scale/pivot, flip, nudge, undo/redo, control points, auto-register, overlay/side-by-side/difference, stitch row/col/manual, прогресс/отмена, результат.
- **Проверка:** `testdata/performance/gate7-workspace-bench.mjs` — детерминированная точность (truth dx=13.4, dy=-7.2, rot=2.5°, scale=1.015 → dx=13.4375, dy=-7.25, rot=2.5, scale=1.0155, NCC 0.99869; 5/5 идентично), медиана регистрации 260 мс, stitch 2048×1536×2 → 4096×1536 261–474 мс, 4×960×720 → 3768×720 261 мс; backend 345 тестов (338 pass, 7 skip), frontend 95 файлов/755 тестов, tsc/build чисто.
- **Отчёт:** `docs/gate7-image-workspace-report.md`. Paint (F043) отложен, F015 отклонён, RBAC — Gate 9.

### Gate 8 — Lightweight i18n EN/RU (Completed локально)

- **Runtime:** `frontend/src/i18n/index.ts` + `useI18n.ts` без новых npm-зависимостей: 8 namespaces (`common`, `shell`, `login`, `dialogs`, `library`, `settings`, `images`, `workspace`), `{{name}}`-интерполяция, `Intl.PluralRules` (`_one/_few/_many/_other`), fallback active→EN→key с `getMissingKeys`, `checkDictionaryParity`, типизированный `TranslationKey`, `registerLanguage`/`resetRegisteredLanguages`, `applyLanguageToDocument`.
- **Словари:** EN/RU по 583 leaf-ключа, exact parity, без пустых значений; технические идентификаторы и единицы сохранены.
- **Persist/UI:** `language` в user-tier (`USER_SETTING_KEYS` + `appearance` enum `["en","ru"]`), default `en`, persistence/rehydrate/fallback, export/import v2 round-trip; `LanguageSelect` в TopBar, Login и Settings → Appearance; переведены shell, login, dialogs/toast/MCP prompt, Library, Images, SettingsPanel (6 вкладок), WorkspacePage; live-переключение с `document.lang/dir`.
- **Проверка:** frontend 97 файлов/765 тестов pass, backend 345 тестов (338 pass, 7 skip, 0 fail), `tsc --noEmit` чисто, production build backend/frontend чисто; 16 скриншотов EN/RU × Light/Dark × (library, images, workspace, settings) в ignored `testdata/performance/.out/gate8/shots/`.
- **Ограничения:** `ShortcutsPanel` (`SHORTCUT_GROUPS`), `SheetRConfigPanel`, `CapDensityConfigPanel` пока English (технические подпанели внутри Settings); сырые серверные сообщения/статусы job остаются как есть. Полный отчёт: `docs/gate8-i18n-report.md`. Gate 9 (RBAC/Multi-user Administration) не начат.

---

## 6. Обратная совместимость

### 6.1. Подготовленные fixture-проекты Gate 0

Артефакты находятся вне репозитория, чтобы не засорять рабочее дерево; генератор и манифест сохранены для повторного запуска и последующего переноса в тесты F025:

- Корень фикстур: `C:\Users\comes\AppData\Local\Temp\opencode\mmo-audit\fixtures`
- Исходный проект: `...\fixtures\data-legacy`
- Проект после re-import ZIP: `...\fixtures\data-reimported`
- Экспортированный архив: `...\fixtures\legacy-project-export.zip`
- Манифест проверок: `...\fixtures\fixture-manifest.json`
- Генератор: `C:\Users\comes\AppData\Local\Temp\opencode\mmo-audit\make-fixtures.mjs`
- Лог генерации: `C:\Users\comes\AppData\Local\Temp\opencode\mmo-audit\fixtures-generate.log`

Команда повторной генерации из корня репозитория:

```powershell
Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue
node --import tsx "$env:LOCALAPPDATA\Temp\opencode\mmo-audit\make-fixtures.mjs"
```

### 6.2. Проверенный round-trip

Фикстура создаёт DIE 256×192, добавляет сети, типы/экземпляры ячеек, комментарий, линейку, overlay-изображение, экспортирует проект в ZIP с preferences, импортирует ZIP в чистый `dataRoot` и сверяет данные. Результаты из `fixture-manifest.json`:

| Проверка | Результат |
|---|---|
| `dieIdPreserved` | `true` |
| Имя DIE | `legacy-die` |
| Размер | `256×192` |
| Версия аннотаций | `2` |
| `rev` после round-trip | `1` |
| Сети | `["VDD"]` |
| Типы ячеек | `["ct-legacy-1"]` |
| Экземпляры ячеек | `["cell-legacy-1"]` |
| Текст комментария | `"legacy comment must survive round-trip"` |
| Линейка | `["ruler-legacy-1"]` |
| Overlay | 1 шт., id `7dc626b1f1b84f62afd2f54567245aa8` |
| Preferences | `{"legacyFixture":true,"theme":"dark"}` |
| `dieId` фикстуры | `cf1d5db2-926b-49ca-9947-15879411c056` |

### 6.3. Матрица обратной совместимости по гейтам

| Гейт / пакет | Что может затронуть | Обязательная проверка |
|---|---|---|
| Gate 1 F030 | только UI-обработчики клавиш | старые prefs и проекты не меняются; smoke хоткеев |
| Gate 1 F033 | новые prefs-ключи, отрисовка сетки | старые prefs загружаются; координаты аннотаций/overlay не меняются; fixture round-trip |
| Gate 1 F018 | WS-сообщения и заголовки | клиенты без `clientId` работают; старый проект не меняется |
| Gate 1 F051 | эфемерные WS-события курсоров | курсоры не пишутся в проект; presence и аннотации не ломаются; fixture round-trip |
| Gate 2 F002/F016/F024 | импорт BMP, имена новых папок, пути временных файлов | существующие PNG/JPEG/WebP/TIFF/QOI проекты открываются; ZIP export/import; fixture round-trip; `data/dies` не меняется |
| Gate 2 F045/F038 | UI-виджеты и prefs | существующие значения и миграции prefs; визуальный smoke |
| Gate 2 F035–F037 | Deferred — код не переносится | существующие `analogLayers`/сети не меняются; fixture round-trip; GDSII/ERC/N2N тесты остаются зелёными |
| Gate 2 G2.5 Circle | Cell RE tool, схема без изменений, GDS-аппроксимация | старые проекты без circle не меняют GDSII output; fixture/ZIP round-trip; extraction/ERC/N2N тесты |
| Gate 2 G2.6 Text | новый optional `CellType.texts`, GDS TEXT | старые проекты без `texts` читаются без миграции и дают прежний GDSII output; electrical результаты не меняются; backend/fixture round-trip |
| Gate 2 F040 | рендер сетей/подписей | GDSII-текст и экспорт не затронуты; старые аннотации рендерятся |
| Gate 2 F039 | комментарии с префиксами в `CommentAnnotation` | схема не меняется; старые комментарии не перехватываются; round-trip |
| Gate 2 F058 | поведение страниц | smoke всех текущих страниц; никаких изменений формата |
| Gate 2 F025 | тестовый runner | полный прогон + fixture-регрессия; baseline-падения не маскируются |
| Gate 3 F057 | рендер/жесты, pref | проектные данные не меняются; smoke drag/wheel/resize |
| Gate 3 F019 | ETag/304 и WS-уведомления | GET/PUT/304; rev растёт; старые клиенты без ETag получают 200; fixture round-trip |
| Gate 3 F017 | HTTP-заголовки/сжатие | корректное декодирование gzip/br/identity; ETag/304 совместимы; проект не меняется |
| Gate 3 F029 | маршруты/сборка | все текущие URL открываются; fixtures не меняются |
| Gate 4 F031 | prefs `siteTheme`, CSS | старые prefs без ключа → dark; данные проекта не меняются; визуальный smoke |
| Gate 5 settings | новые tier-файлы, WS-события, вкладки Settings | старые prefs без новых ключей читаются; project settings в папке проекта не ломают ZIP round-trip; fixture round-trip; 409/304/WS-фильтры |
| Gate 6 Image Library | новые backend-маршруты и `/images`, производные/миниатюры | DIE base image + overlays и ZIP export/import не меняются; существующие проекты открываются; access/isolation проектов сохраняется |
| Gate 7 Image Workspace | новая страница `/workspace`, сессии/регистрация/stitch | DIE создаётся только существующим импортом; старые проекты и ZIP не меняются; фикстуры регистрации/stitch воспроизводимы |
| Gate 8 i18n | словари и переключение языка | данные проекта и API/CLI/MCP не меняются; EN/RU × Light/Dark; export/import настроек совместим |

Обязательное правило для каждого пакета: после изменений повторно запускать fixture-генератор и полный набор тестов/build; расхождение с `fixture-manifest.json` или новые падения блокируют коммит.

---

## 7. Риски и условия остановки

### 7.1. Условия остановки и запроса согласования

Работа по пакету немедленно останавливается, если обнаружено одно из условий:

- требуется изменить `DieAnnotations` или `CommentAnnotation` в несовместимую сторону, `DieRecord`, `DieSummary`, `DieUpdateRequest`, формат `metadata.json`/`annotations.json`;
- требуется перейти на `data/projects`, image-only DIE (`imagesOnly`, `hasBaseImage`) или иную модель хранения;
- требуется ввести фиксированную координатную область `40000×40000`, `WORK_AREA_ORIGIN=20000` или изменить систему координат аннотаций/ML/GDS;
- требуется изменить извлечение netlist, электрическую связность, ERC, N2N, GDSII Export, NetlistDraw, Cell RE или AnalogLib API/семантику;
- требуется ломающее изменение публичного API, CLI или MCP, либо миграция существующих пользовательских данных;
- существующий тест приходится ослаблять/удалять, чтобы новый код прошёл;
- функциональный пакет невозможно завершить отдельным коммитом без зависимостей из `Deferred`/`Rejected`;
- обнаружено, что перенос кода контрибьютора требует лицензионно несовместимых файлов или удаления атрибуции.

### 7.2. Основные технические риски

| Риск | Проявление | Митигация |
|---|---|---|
| Конфликт с текущими изменениями `overlayImages.ts`, `DieViewerPage.tsx`, `DieToolbar.tsx`, `InspectorPanel.tsx`, `state/dieViewer.ts`, `preferences.ts` | ручной merge, регрессии | переносить по хункам, минимальный diff, тесты после каждого пакета |
| Регрессия multi-layer preview / base image + overlays | overlay не отображается или меняет координаты | fixture и smoke, не менять ядро `overlayLayers` в Gate 1–3 без необходимости |
| Ошибки координат сетки/фигур | смещение аннотаций/ML/GDS | использовать `umPerPx` и текущие координаты изображения; тесты границ; запрет F034 |
| Производительность F035/F040 | O(n²) на больших проектах | лимиты, пространственные индексы, нагрузочные тесты |
| WS-флуд курсоров F051 | нагрузка на сервер/клиент | throttle, TTL, компактный формат, очистка |
| ETag/сжатие F019 + F017 | неверные 304/заголовки/двойное сжатие | тесты представлений и валидаторов, единый дизайн заголовков |
| Конфликт префикса заметок F039 | обычный комментарий принят за заметку | строгий парсер формата, fallback, тесты |
| Потеря существующих prefs | сброс настроек пользователей | ключи добавлять аддитивно, сохранять версии/миграции, тесты |
| Baseline-падения | неотличимы от новых регрессий | фиксированный список из 3 падений, отдельный отчёт каждого прогона |
| Отсутствие `.git` у контрибьютора | нельзя точно сопоставить ревизию/авторство | фиксировать путь источника в описании коммитов; переносить только проверенные файлы |
| Неполнота F051 у контрибьютора | нет remote cursors | явный `REIMPLEMENT` в Gate 1, не считать presence реализацией курсоров |

---

## 8. Утверждённые решения по открытым вопросам Gate 0

1. **F051:** только Presence и эфемерные удалённые курсоры поверх текущего WebSocket; без профилей, аватаров, admin и directory. Throttle 30–60 мс и TTL около 5 с — начальные параметры; предусмотреть отключение отображения курсоров.
2. **Baseline:** выделен Gate 0.1 для трёх падений backend; причины установлены, тесты не ослабляются, продуктовая семантика не меняется.
3. **F058:** текущее поведение viewport сохраняется; fit-to-screen по умолчанию не переносится.
4. **F024:** только независимые исправления: Unicode-slugify, checkpoint path, MCP ruler colors/docs, zero-byte tiles, с проверкой актуальности каждого.
5. **F035–F037:** Deferred — свободное рисование техслоёв в Die Viewer и связанные `analogConductors.ts`/`analogShapeIds.ts`/`analogShapeActions.ts` не переносятся. Circle (G2.5) и Text/native GDSII TEXT (G2.6) для Cell RE утверждены отдельно с уточнениями (см. `docs/gate2-circle-text-proposal.md`). Автоматическое слияние электрических сетей и изменение правил связности запрещены без отдельного согласования.
6. **F032:** только необходимые prefs-ключи вместе с функциями; текущие дефолты и совместимость старых настроек сохраняются.
7. **F031:** минимальные light/dark на текущих CAD-токенах; тёмная тема — эталон и дефолт; без визуального стиля контрибьютора.
8. **Фикстуры:** бинарные данные вне репозитория; генератор и воспроизводимый регрессионный тест переносятся в Gate 0.1.
9. **Порядок:** после Gate 0.1 — Gate 1; один логически завершённый коммит на пакет; push запрещён до отдельного разрешения.

---

## 9. Стратегия коммитов и проверок

- Ветка: `integration/analog-re-wip`, база `9e4b07613a2e5278dc0e942b197a0cf33937f02c`.
- Один функциональный пакет — один логически завершённый коммит. Сообщение коммита в формате `feat(fNNN): краткое описание` или `fix(fNNN): ...`; в теле можно указать `Source: analog-re-wip contribution (FNNN)` для атрибуции.
- Перед коммитом пакета:
  1. `Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue`
  2. целевые тесты пакета;
  3. полный `npm test -w frontend` и `npm test -w backend` (ожидается 0 падений; после Gate 0.1 baseline зелёный);
  4. `npm run build`;
  5. fixture-регенерация и сверка с `fixture-manifest.json`.
- Коммит допускается только при отсутствии новых падений и новых ошибок сборки; предупреждения build фиксируются отдельно.
- Статусы в таблице раздела 4 обновляются по мере выполнения: `Approved` после утверждения гейта, `In Progress`, `Testing`, `Completed` с хэшем коммита. `Rejected`/`Deferred`/`Already Exists` не меняются без решения пользователя.
- Push и публикация ветки — только после отдельного разрешения. Незакоммиченные пользовательские файлы (`CONTRIBUTOR_CODE_AUDIT.md`, `session-...md`) не добавляются в коммиты и не изменяются.
- Не переносить в коммиты: `node_modules`, `dist`, `data`, временные файлы, GDSII-реализацию контрибьютора, визуальный дизайн, отклонённые/отложенные фичи.

---

## 10. Итог Gate 0

Выполнено:

- Изучены аудит F001–F061 и исходники текущего репозитория/контрибьютора; определены конфликты и ограничения.
- Зафиксированы baseline HEAD, версия, состояние ветки и незакоммиченных файлов; создана ветка `integration/analog-re-wip`.
- Проведены baseline-тесты и production build; зафиксированы три предсуществующих падения backend и два предупреждения сборки.
- Подготовлены и проверены fixture-проекты обратной совместимости с round-trip через ZIP export/import.
- Проведён Compatibility Gate для функций дорожной карты; решения распределены по `ADOPT`/`ADAPT`/`EXTRACT`/`REIMPLEMENT`/`ALREADY EXISTS`/`DEFER`/`REJECT`.
- Составлен данный план с таблицей F001–F061 и GDSII, пакетами Gate 1–5, тестами, рисками, условиями остановки и открытыми вопросами.
- Код проекта не изменялся; изменения ожидают утверждения.

До утверждения плана Gate 1 не начинается.
