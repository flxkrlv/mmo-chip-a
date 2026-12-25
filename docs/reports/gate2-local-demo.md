# Gate 2 — локальная демонстрация

Демонстрация Circle/Text в Cell RE, текстов в Die Viewer и native GDSII TEXT Export.
Артефакты демо лежат во временном каталоге и не коммитятся:
`C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo`.

## 1. Подготовка данных

Демо использует копию fixture-проекта `mmo-audit\fixtures\data-reimported` во временном `dataRoot`:

```powershell
node C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo\reset.mjs
```

`reset.mjs` создаёт `gate2-demo\data`, DIE `f724f631-2040-4ca1-ad1c-4afc3ca4c44a`, `umPerPx = 0.1`, Circle+тексты в `ct-legacy-1` и text-only тип `ct-text-only`.

## 2. Запуск

Backend (отдельное окно/процесс):

```powershell
$env:JWT_SECRET=''
$env:CHIPTOOL_DATA_ROOT='C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo\data'
$env:PORT='3001'
npx tsx backend/src/index.ts
```

Frontend dev (отдельное окно/процесс):

```powershell
$env:JWT_SECRET=''
npm run dev -w frontend -- --port 5173 --force
```

`--force` нужен после изменения зависимостей shared; при устаревшем prebundle удалить `frontend/node_modules/.vite`.

## 3. URL

- Cell RE: `http://localhost:5173/re?die=f724f631-2040-4ca1-ad1c-4afc3ca4c44a&cellType=ct-legacy-1`
- Die Viewer: `http://localhost:5173/die/f724f631-2040-4ca1-ad1c-4afc3ca4c44a`

## 4. Ручной сценарий

1. Cell RE: выбрать инструмент Text (кнопка или `T`), слой, кликнуть на канвасе.
2. Ввести текст, задать `heightUm`, `angle`, `mirror`, `font`, `align`, `valign`; Cancel не коммитит, Save коммитит.
3. Проверить select/move, double-click edit, delete, undo/redo, copy/paste (новый id, параметры и слой сохраняются).
4. Die Viewer: тексты видны в размещённых cell instances с учётом scale/rotation/mirror, видимости слоёв и zoom/pan; text-only cell рендерится текстом.
5. GDSII Export: назначить source-слои (например `metal1 → 21/8`, `metal2 → 22/7`, `polysilicon → 23/4`), Prepare export — в сводке должны быть texts.

## 5. Автоматический smoke

Headless Edge через CDP (`cdp.mjs`) — те же сценарии, плюс проверка диалога GDS Export:

```powershell
node C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo\reset.mjs
node C:\Users\comes\AppData\Local\Temp\opencode\gate2-demo\smoke.mjs
```

Ожидаемый результат всех проверок предыдущего прогона: `ALL PASS`.
Скриншоты: `smoke-re-placed.png`, `smoke-re-final.png`, `smoke-die-viewer.png`, `smoke-gds-dialog.png` в том же каталоге.

## 6. KLayout validation

```powershell
npx tsx testdata/gdsii/textValidation.ts C:\Users\comes\AppData\Local\Temp\opencode\gate2-text-klayout
$env:TEXT_VALIDATION_DIR='C:\Users\comes\AppData\Local\Temp\opencode\gate2-text-klayout'
& "C:\Users\comes\AppData\Roaming\KLayout\klayout_app.exe" -b -z -r testdata/gdsii/check_text_klayout.py
```

Ожидаемый вывод: `KLayout TEXT validation passed`.
