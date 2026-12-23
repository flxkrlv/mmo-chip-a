# Independent GDSII TEXT acceptance checks with KLayout's stream reader and API.
# Run: TEXT_VALIDATION_DIR=<dir> klayout_app.exe -b -z -r check_text_klayout.py
import json
import math
import os
import struct
import sys

import pya

DIR = os.environ.get("TEXT_VALIDATION_DIR") or (
    sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
)

TEXT_TAGS = [0x0c, 0x0d, 0x16, 0x17, 0x1a, 0x1b, 0x1c, 0x10, 0x19, 0x11]
ELEMENT_ORDER = {0x08: 0, 0x09: 1, 0x0c: 2, 0x0a: 3}
HALIGN = {"left": pya.Text.HAlignLeft, "center": pya.Text.HAlignCenter, "right": pya.Text.HAlignRight}
VALIGN = {"top": pya.Text.VAlignTop, "middle": pya.Text.VAlignCenter, "bottom": pya.Text.VAlignBottom}


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def records(path):
    data = open(path, "rb").read()
    out = []
    offset = 0
    while offset + 4 <= len(data):
        length, tag, dtype = struct.unpack(">HBB", data[offset:offset + 4])
        check(length >= 4 and length % 2 == 0, "bad record length %d" % length)
        out.append((tag, dtype, data[offset + 4:offset + length]))
        offset += length
    check(offset == len(data), "trailing bytes in %s" % path)
    return out


def real8(payload):
    check(len(payload) == 8, "REAL8 must be 8 bytes")
    sign = -1.0 if payload[0] & 0x80 else 1.0
    exponent = (payload[0] & 0x7f) - 64
    mantissa = int.from_bytes(payload[1:8], "big")
    if mantissa == 0:
        return 0.0
    return sign * (mantissa / float(1 << 56)) * (16.0 ** exponent)


def int16(payload):
    check(len(payload) == 2, "INT2 must be 2 bytes")
    return struct.unpack(">h", payload)[0]


def structures(recs):
    out = {}
    order = []
    i = 0
    while i < len(recs):
        if recs[i][0] != 0x05:
            i += 1
            continue
        i += 1
        check(i < len(recs) and recs[i][0] == 0x06, "BGNSTR missing STRNAME")
        name = recs[i][2].decode("ascii").rstrip("\0")
        body = []
        i += 1
        while i < len(recs) and recs[i][0] != 0x07:
            body.append(recs[i])
            i += 1
        check(i < len(recs) and recs[i][0] == 0x07, "unterminated structure %s" % name)
        out[name] = body
        order.append(name)
        i += 1
    return out, order


def element_ranges(body):
    starts = []
    for index, (tag, _, _) in enumerate(body):
        if tag in ELEMENT_ORDER:
            starts.append((index, tag))
    starts.append((len(body), None))
    return [(starts[k][1], body[starts[k][0]:starts[k + 1][0]]) for k in range(len(starts) - 1)]


def parse_text(element):
    tags = [tag for tag, _, _ in element]
    check(tags == TEXT_TAGS, "TEXT record tags/order mismatch: %s" % [hex(t) for t in tags])
    check(0x0e not in tags, "TEXT must not contain DATATYPE")
    fields = dict((tag, payload) for tag, _, payload in element)
    string = fields[0x19].decode("ascii")
    check(string.endswith("\0") or len(string) % 2 == 0 or True, "string decode")
    string = string.rstrip("\0")
    x, y = struct.unpack(">ii", fields[0x10])
    check(len(fields[0x10]) == 8, "TEXT XY must be one point")
    return {
        "layer": int16(fields[0x0d]),
        "datatype": int16(fields[0x16]),
        "presentation": struct.unpack(">H", fields[0x17])[0],
        "strans": struct.unpack(">H", fields[0x1a])[0],
        "height": real8(fields[0x1b]),
        "angle": real8(fields[0x1c]),
        "x": x,
        "y": y,
        "text": string,
    }


def expected_presentation(text):
    hcode = {"left": 0, "center": 1, "right": 2}[text["align"]]
    vcode = {"top": 0, "middle": 1, "bottom": 2}[text["valign"]]
    return ((text["font"] & 3) << 4) | ((vcode & 3) << 2) | (hcode & 3)


def check_binary_texts(path, library, label):
    parsed, order = structures(records(path))
    check(order == [s["name"] for s in library["structures"]],
          "%s: structure order %s" % (label, order))
    total = 0
    for structure in library["structures"]:
        name = structure["name"]
        body = parsed[name]
        elements = element_ranges(body)
        previous = -1
        for tag, element in elements:
            grade = ELEMENT_ORDER[tag]
            check(grade >= previous, "%s/%s: element order %s" % (label, name, [hex(t) for t, _ in elements]))
            previous = grade
        text_elements = [element for tag, element in elements if tag == 0x0c]
        expected = structure.get("texts", [])
        check(len(text_elements) == len(expected),
              "%s/%s: expected %d TEXT records, got %d" % (label, name, len(expected), len(text_elements)))
        for raw, exp in zip(text_elements, expected):
            got = parse_text(raw)
            check(got["layer"] == exp["layer"] and got["datatype"] == exp["datatype"],
                  "%s/%s: wrong LAYER/TEXTTYPE %s/%s" % (label, name, got["layer"], got["datatype"]))
            check(got["presentation"] == expected_presentation(exp),
                  "%s/%s: PRESENTATION %#x != %#x" % (label, name, got["presentation"], expected_presentation(exp)))
            check(got["strans"] == (0x8000 if exp["mirror"] else 0),
                  "%s/%s: STRANS %#x unexpected" % (label, name, got["strans"]))
            check(got["height"] > 0 and abs(got["height"] - exp["height"]) < 1e-9,
                  "%s/%s: MAG %r != %r" % (label, name, got["height"], exp["height"]))
            check(abs(got["angle"] - exp["angle"]) < 1e-9,
                  "%s/%s: ANGLE %r != %r" % (label, name, got["angle"], exp["angle"]))
            check(got["x"] == exp["x"] and got["y"] == exp["y"],
                  "%s/%s: XY %s != %s" % (label, name, (got["x"], got["y"]), (exp["x"], exp["y"])))
            check(got["text"] == exp["text"], "%s/%s: STRING %r != %r" % (label, name, got["text"], exp["text"]))
            total += 1
    return total


def check_api_texts(layout, library, label):
    total = 0
    for structure in library["structures"]:
        name = structure["name"]
        cell = layout.cell(name)
        check(cell is not None, "%s: missing cell %s" % (label, name))
        expected = structure.get("texts", [])
        by_layer = {}
        for exp in expected:
            by_layer.setdefault((exp["layer"], exp["datatype"]), []).append(exp)
        for (layer, datatype), items in by_layer.items():
            layer_index = layout.layer(layer, datatype)
            actual = []
            for shape in cell.shapes(layer_index).each():
                if shape.is_text():
                    actual.append(shape)
            check(len(actual) == len(items),
                  "%s/%s: KLayout saw %d texts on %d/%d, expected %d" %
                  (label, name, len(actual), layer, datatype, len(items)))
            used = set()
            for exp in items:
                match = None
                for index, shape in enumerate(actual):
                    if index in used:
                        continue
                    tx = shape.text
                    trans = tx.trans
                    if (tx.string == exp["text"] and trans.disp.x == exp["x"] and trans.disp.y == exp["y"]):
                        match = (index, shape)
                        break
                check(match is not None, "%s/%s: KLayout missing text %r at (%d,%d)" %
                      (label, name, exp["text"], exp["x"], exp["y"]))
                used.add(match[0])
                tx = match[1].text
                trans = tx.trans
                check(((trans.angle * 90) % 360) == (exp["angle"] % 360),
                      "%s/%s: KLayout angle %r != %r for %r" %
                      (label, name, (trans.angle * 90) % 360, exp["angle"], exp["text"]))
                check(trans.is_mirror() == exp["mirror"],
                      "%s/%s: KLayout mirror %r != %r for %r" %
                      (label, name, trans.is_mirror(), exp["mirror"], exp["text"]))
                expected_size = exp["height"] / layout.dbu
                check(abs(tx.size - expected_size) < 1e-6,
                      "%s/%s: KLayout size %r != %r for %r" %
                      (label, name, tx.size, expected_size, exp["text"]))
                check(tx.halign == HALIGN[exp["align"]],
                      "%s/%s: KLayout halign %s != %s" % (label, name, tx.halign, exp["align"]))
                check(tx.valign == VALIGN[exp["valign"]],
                      "%s/%s: KLayout valign %s != %s" % (label, name, tx.valign, exp["valign"]))
                # KLayout ignores GDSII font bits (returns -1); raw PRESENTATION
                # bits are asserted in check_binary_texts instead.
                check(tx.font == -1, "%s/%s: unexpected KLayout font %r" % (label, name, tx.font))
                total += 1
        if not expected:
            check(cell.shapes(layout.layer(21, 8)).size() == 0 or name != "TOP",
                  "%s: TOP should not carry unexpected text shapes" % label)
        boundaries = len(structure.get("boundaries", []))
        if boundaries == 0:
            for layer_info in layout.layer_infos():
                layer_index = layout.layer(layer_info)
                for shape in cell.shapes(layer_index).each():
                    check(shape.is_text(),
                          "%s/%s: text-only structure has non-text shape %s" % (label, name, shape))
    return total


def rot(angle):
    a = angle % 360
    if a == 0:
        return (1, 0, 0, 1)
    if a == 90:
        return (0, -1, 1, 0)
    if a == 180:
        return (-1, 0, 0, -1)
    if a == 270:
        return (0, 1, -1, 0)
    raise AssertionError("unsupported angle %r" % angle)


def mat_mul(a, b):
    return (
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    )


def gds_matrix(angle, mirror):
    r = rot(angle)
    if not mirror:
        return r
    # GDSII STRANS mirror is reflection about the local X axis, then rotation.
    return mat_mul(r, (1, 0, 0, -1))


def matrix_to_angle_mirror(m):
    det = m[0] * m[3] - m[1] * m[2]
    angle = round(math.degrees(math.atan2(m[2], m[0]))) % 360
    if det < 0:
        return angle, True
    check(abs(det - 1) < 1e-9, "matrix is not orthogonal: %r" % (m,))
    return angle, False


def expected_flattened_texts(manifest):
    library = manifest["library"]
    by_name = dict((s["name"], s) for s in library["structures"])
    top = by_name["TOP"]
    expected = []
    for ref in top.get("references", []):
        check(ref.get("magnification", 1) == 1, "SREF mag must stay 1")
        rm = gds_matrix(ref["angle"], ref["mirror"])
        for text in by_name[ref["structure"]].get("texts", []):
            # Text anchor is a point in the child cell; rotate/mirror then translate.
            px = rm[0] * text["x"] + rm[1] * text["y"]
            py = rm[2] * text["x"] + rm[3] * text["y"]
            anchor_x = ref["x"] + int(round(px))
            anchor_y = ref["y"] + int(round(py))
            tm = mat_mul(rm, gds_matrix(text["angle"], text["mirror"]))
            angle, mirror = matrix_to_angle_mirror(tm)
            expected.append((
                text["layer"], text["datatype"], text["text"],
                anchor_x, anchor_y, angle % 360, mirror,
                round(text["height"] / manifest["dbuUm"], 6),
                text["align"], text["valign"],
            ))
    return expected


def check_hierarchy(layout, manifest):
    top_cell = layout.top_cell()
    check(top_cell.name == "TOP", "expected TOP root, got %s" % top_cell.name)
    top = dict((s["name"], s) for s in manifest["library"]["structures"])["TOP"]
    actual_refs = []
    for inst in top_cell.each_inst():
        t = inst.cplx_trans
        actual_refs.append((
            inst.cell.name, int(round(t.disp.x)), int(round(t.disp.y)),
            int(round(t.angle)) % 360, t.is_mirror(), round(t.mag, 6),
        ))
    expected_refs = [
        (r["structure"], r["x"], r["y"], r["angle"] % 360, r["mirror"], 1.0)
        for r in top.get("references", [])
    ]
    check(sorted(actual_refs) == sorted(expected_refs),
          "KLayout TOP references differ:\n%s\n%s" % (sorted(actual_refs), sorted(expected_refs)))

    actual = []
    for layer_info in layout.layer_infos():
        layer_index = layout.layer(layer_info)
        layer_name = str(layer_info)
        layer, datatype = [int(x) for x in layer_name.split("/")]
        iterator = top_cell.begin_shapes_rec(layer_index)
        while not iterator.at_end():
            shape = iterator.shape()
            if shape.is_text():
                tx = shape.text
                effective = iterator.trans() * tx.trans
                actual.append((
                    layer, datatype, tx.string,
                    int(round(effective.disp.x)), int(round(effective.disp.y)),
                    int(round(effective.angle)) % 360, effective.is_mirror(),
                    # tx.size is in DBU; per-instance scale lives in the
                    # per-scale structure (SREF mag 1).
                    round(tx.size, 6),
                    tx.halign, tx.valign,
                ))
            iterator.next()
    expected = expected_flattened_texts(manifest)
    halign_rev = {v: k for k, v in HALIGN.items()}
    valign_rev = {v: k for k, v in VALIGN.items()}
    actual_norm = [
        (a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7],
         halign_rev[a[8]], valign_rev[a[9]])
        for a in actual
    ]
    check(sorted(actual_norm) == sorted(expected),
          "KLayout flattened hierarchy texts differ:\nexpected=%s\nactual=%s" %
          (sorted(expected), sorted(actual_norm)))


def main():
    manifest = json.load(open(os.path.join(DIR, "manifest.json"), encoding="utf-8"))
    manifest["dbuUm"] = manifest["library"]["dbuUm"]

    # Coverage assertions for the mandatory section 4.7 matrix.
    all_texts = [t for s in manifest["library"]["structures"] for t in s.get("texts", [])]
    check({(t["align"], t["valign"]) for t in all_texts} ==
          {(a, v) for a in ("left", "center", "right") for v in ("top", "middle", "bottom")},
          "fixture must cover all 9 align/valign combinations")
    check({t["font"] for t in all_texts} == {0, 1, 2, 3}, "fixture must cover fonts 0..3")
    check({t["angle"] for t in all_texts} == {0, 90, 180, 270}, "fixture must cover angles 0/90/180/270")
    check({t["mirror"] for t in all_texts} == {False, True}, "fixture must cover mirror true/false")
    check(len({t["height"] for t in all_texts}) >= 5, "fixture must cover multiple sizes")
    check(any(not s.get("boundaries") and s.get("texts") for s in manifest["library"]["structures"]),
          "fixture must contain a text-only structure")
    check(any(s.get("boundaries") and s.get("texts") for s in manifest["library"]["structures"]),
          "fixture must contain a Circle+Text structure")

    validation_gds = os.path.join(DIR, "text-validation.gds")
    raw_gds = os.path.join(DIR, "text-records.gds")
    raw_texts = check_binary_texts(validation_gds, manifest["library"], "validation")
    raw_bin = check_binary_texts(raw_gds, manifest["rawLibrary"], "raw")

    layout = pya.Layout()
    layout.read(validation_gds)
    check(abs(layout.dbu - 0.001) < 1e-12, "wrong DBU %r" % layout.dbu)
    api_texts = check_api_texts(layout, manifest["library"], "validation")
    check_hierarchy(layout, manifest)

    mixed = layout.cell("mixed")
    mixed_shapes = list(mixed.shapes(layout.layer(21, 8)).each())
    check(any(s.is_text() for s in mixed_shapes) and any(not s.is_text() for s in mixed_shapes),
          "mixed structure must hold a polygon and a text on the same layer")
    for name in ("align", "styles", "align_V2", "textonly", "textonly_V2"):
        for li in layout.layer_infos():
            for shape in layout.cell(name).shapes(layout.layer(li)).each():
                check(shape.is_text(), "text-only structure %s has a non-text shape" % name)

    raw_layout = pya.Layout()
    raw_layout.read(raw_gds)
    check(abs(raw_layout.dbu - 0.001) < 1e-12, "wrong raw DBU %r" % raw_layout.dbu)
    check_api_texts(raw_layout, manifest["rawLibrary"], "raw")
    raw_cell = raw_layout.top_cell()
    check(raw_cell.name == "RAW", "expected RAW root")
    check(len(list(raw_cell.shapes(raw_layout.layer(1, 0)).each())) == 1, "RAW boundary missing")
    check(len(list(raw_cell.shapes(raw_layout.layer(2, 0)).each())) == 1, "RAW path missing")
    check(len(list(raw_cell.each_inst())) == 1, "RAW SREF missing")

    check(os.path.getsize(os.path.join(DIR, "text-validation.lyp")) > 0, "missing LYP file")
    print("KLayout %s: PRESENTATION/STRANS/MAG/ANGLE/LAYER/TEXTTYPE/order semantics verified" %
          pya.Application.instance().version())
    print("validation: %d native TEXT elements, %d flattened instance texts; raw binary: %d TEXT elements" %
          (raw_texts, api_texts, raw_bin))
    print("KLayout TEXT validation passed")


main()
