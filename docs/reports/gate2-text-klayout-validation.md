# G2.6 — GDSII TEXT validation in KLayout

**Tool:** KLayout 0.29.0 (`klayout_app.exe -b -z -r`), `pya` API.
The originally noted 0.26.7 was not installed on this machine; 0.29.0 was used
for the mandatory `docs/reports/gate2-circle-text-proposal.md` §4.7 check. The raw
binary assertions in the same script check the GDSII record stream directly,
independent of KLayout version.

**Generator:** `testdata/gdsii/textValidation.ts`
**Checker:** `testdata/gdsii/check_text_klayout.py`

```powershell
npx tsx testdata/gdsii/textValidation.ts C:\Users\comes\AppData\Local\Temp\opencode\gate2-text-klayout
$env:TEXT_VALIDATION_DIR='C:\Users\comes\AppData\Local\Temp\opencode\gate2-text-klayout'
& "C:\Users\comes\AppData\Roaming\KLayout\klayout_app.exe" -b -z -r testdata/gdsii/check_text_klayout.py
```

Output:

```text
KLayout KLayout 0.29.0: PRESENTATION/STRANS/MAG/ANGLE/LAYER/TEXTTYPE/order semantics verified
validation: 32 native TEXT elements, 32 flattened instance texts; raw binary: 2 TEXT elements
KLayout TEXT validation passed
```

## Coverage

- 9/9 `align` × `valign` combinations, verified via raw `PRESENTATION` bits
  and KLayout `halign`/`valign`.
- Fonts 0–3 via raw `PRESENTATION` bits. KLayout ignores GDSII font bits and
  returns `font == -1`; this is asserted explicitly.
- Angles 0/90/180/270 and `mirror` false/true, including combined
  mirror + angle on repeated instances.
- Multiple physical heights (2.5 to 20 µm), `MAG` read back as DBU size.
- Layer + `TEXTTYPE` from `GdsLayerMap.datatype` (21/8 and 22/7 in the fixture).
- Repeated, scaled, rotated and mirrored placed instances; hierarchical text
  anchors/angles/mirrors are compared against a matrix-composition reference
  (`iterator.trans() * shape.text.trans`).
- Text-only structures (`textonly`, `textonly_V2`, `align`, `styles`) contain
  no boundaries; a text-only cell renders as text, not a solid block.
- `mixed` structure carries a Circle (adaptive boundary) and two texts on
  separate layers in the same cell.
- Structure element order boundaries → paths → texts → references is checked
  in both the validation fixture and the raw binary fixture.
- Every TEXT element has exactly
  `TEXT, LAYER, TEXTTYPE, PRESENTATION, STRANS, MAG, ANGLE, XY, STRING, ENDEL`
  and no `DATATYPE`.
- Separate raw binary fixture `text-records.gds`: structure `RAW` with a
  boundary, a path, two texts and one SREF to `LEAF`.

Generated binaries are temporary artifacts and are not committed; rerun the
two commands above to reproduce them.
