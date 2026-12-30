#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Verify TableLens export artifacts (CSV / JSONL / Parquet / XLSX).

Reads a downloaded file and prints a JSON summary to stdout. Used by the
Playwright export specs to validate real browser-generated files.

Usage:
  python tests/e2e/verify_export.py --kind csv  --path artifacts/qa/downloads/orders.csv
  python tests/e2e/verify_export.py --kind jsonl --path ...
  python tests/e2e/verify_export.py --kind parquet --path ...
  python tests/e2e/verify_export.py --kind xlsx --path ... [--xlsx-read-only]

Dependencies (pyarrow, openpyxl) live in scripts/.pydeps; the script adds it to
sys.path itself, so it can run with the bundled Python without installation.
"""
from __future__ import annotations

import argparse
import csv
import datetime as _dt
import decimal
import io
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEPS = os.path.join(ROOT, "scripts", ".pydeps")
if DEPS not in sys.path:
    sys.path.insert(0, DEPS)

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:  # pragma: no cover - older Python
    pass

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")


def has_cjk(value) -> bool:
    return bool(isinstance(value, str) and CJK_RE.search(value))


def serialize(value):
    """Make arbitrary cell values JSON-safe while preserving useful types."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, decimal.Decimal):
        return float(value)
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray)):
        return value.hex()
    return str(value)


def json_default(value):
    return serialize(value)


# ─────────────────────────────────────────────────────────────────────────────
# CSV
# ─────────────────────────────────────────────────────────────────────────────


def analyze_csv(path: str) -> dict:
    raw = open(path, "rb").read()
    info: dict = {"kind": "csv", "bytes": len(raw), "path": path}
    bom = raw[:3] == b"\xef\xbb\xbf"
    info["bom"] = bom
    info["crlf"] = raw.count(b"\r\n")
    text = raw.decode("utf-8-sig")
    info["encoding"] = "utf-8-bom" if bom else "utf-8"
    info["utf8Decodable"] = True

    # Sniff delimiter from a small prefix; exports are comma by default.
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",\t;|")
        info["delimiter"] = dialect.delimiter
    except Exception:
        dialect = csv.excel
        info["delimiter"] = ","
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if r != []]
    info["totalRows"] = len(rows)
    info["blankLines"] = len(list(csv.reader(io.StringIO(text), dialect))) - len(rows)
    header = rows[0] if rows else []
    data = rows[1:] if rows else []
    info["columns"] = len(header)
    info["header"] = header
    info["dataRows"] = len(data)
    info["fieldCountsConsistent"] = all(len(r) == len(header) for r in data)
    info["firstRows"] = [[serialize(c) for c in r] for r in data[:3]]
    info["lastRow"] = [serialize(c) for c in data[-1]] if data else []
    info["hasChinese"] = bool(CJK_RE.search(text))
    info["chineseRows"] = sum(1 for r in data if any(has_cjk(c) for c in r))
    info["chineseHeaderCells"] = sum(1 for c in header if has_cjk(c))
    info["sizeBytes"] = len(raw)
    return info


# ─────────────────────────────────────────────────────────────────────────────
# JSONL
# ─────────────────────────────────────────────────────────────────────────────


def analyze_jsonl(path: str) -> dict:
    raw = open(path, "rb").read()
    text = raw.decode("utf-8-sig")
    info: dict = {"kind": "jsonl", "bytes": len(raw), "path": path, "utf8Decodable": True}
    records: list = []
    bad: list = []
    lines = text.splitlines()
    for lineno, line in enumerate(lines, start=1):
        s = line.strip()
        if not s:
            continue
        try:
            obj = json.loads(s)
            if not isinstance(obj, dict):
                bad.append({"line": lineno, "error": "not a JSON object"})
                continue
            records.append(obj)
        except Exception as exc:  # noqa: BLE001
            bad.append({"line": lineno, "error": str(exc)})
    info["rows"] = len(records)
    info["parsedRows"] = len(records)
    info["badLines"] = bad[:10]
    info["badLineCount"] = len(bad)
    info["emptyLines"] = sum(1 for line in lines if not line.strip())
    first_keys = list(records[0].keys()) if records else []
    info["columns"] = first_keys
    all_keys: list = []
    for rec in records:
        for key in rec.keys():
            if key not in all_keys:
                all_keys.append(key)
    info["allKeys"] = all_keys
    info["keysMatchFirst"] = all(set(r.keys()) == set(first_keys) for r in records)
    info["firstRecords"] = records[:3]
    info["lastRecord"] = records[-1] if records else None
    info["hasChinese"] = bool(CJK_RE.search(text))
    info["chineseRows"] = sum(1 for r in records if has_cjk(json.dumps(r, ensure_ascii=False)))
    info["typesOfFirstRecord"] = {k: type(v).__name__ for k, v in (records[0].items() if records else [])}
    return info


# ─────────────────────────────────────────────────────────────────────────────
# Parquet
# ─────────────────────────────────────────────────────────────────────────────


def analyze_parquet(path: str, columns_arg: str | None = None) -> dict:
    import pyarrow.parquet as pq

    raw = open(path, "rb").read()
    info: dict = {
        "kind": "parquet",
        "bytes": len(raw),
        "path": path,
        "magicStart": raw[:4].decode("latin-1"),
        "magicEnd": raw[-4:].decode("latin-1"),
        "magicOk": raw[:4] == b"PAR1" and raw[-4:] == b"PAR1",
    }
    pf = pq.ParquetFile(path)
    meta = pf.metadata
    schema = pf.schema_arrow
    info["rows"] = meta.num_rows
    info["rowGroups"] = meta.num_row_groups
    info["columns"] = list(schema.names)
    info["columnCount"] = len(schema.names)
    info["schema"] = [
        {"name": f.name, "type": str(f.type), "nullable": bool(f.nullable)} for f in schema
    ]
    info["createdBy"] = meta.created_by
    try:
        compressions = []
        for i in range(meta.num_columns):
            col_meta = meta.row_group(0).column(i)
            compressions.append(col_meta.compression)
        info["compression"] = sorted(set(compressions))
    except Exception:  # pragma: no cover
        info["compression"] = []

    selected = None
    if columns_arg:
        selected = [c.strip() for c in columns_arg.split(",") if c.strip()]
        missing = [c for c in selected if c not in schema.names]
        info["selectedColumns"] = selected
        info["missingSelectedColumns"] = missing
    table = pf.read(columns=selected) if selected else pf.read()
    n = table.num_rows
    info["readRows"] = n
    names = table.column_names
    sample_n = min(3, n)
    sample_rows = []
    for i in range(sample_n):
        sample_rows.append({name: serialize(table.column(name)[i].as_py()) for name in names})
    info["firstRow"] = sample_rows[0] if sample_rows else None
    info["sampleRows"] = sample_rows
    if n > 0:
        info["lastRow"] = {name: serialize(table.column(name)[n - 1].as_py()) for name in names}
    else:
        info["lastRow"] = None

    # Chinese detection on the first 5k rows (enough for orders/regional samples).
    chinese_rows = 0
    chinese_columns: list[str] = []
    check_n = min(n, 5000)
    for name in names:
        col = table.column(name)
        found = False
        for i in range(check_n):
            if has_cjk(col[i].as_py()):
                found = True
                break
        if found:
            chinese_columns.append(name)
    for i in range(check_n):
        if any(has_cjk(table.column(name)[i].as_py()) for name in names):
            chinese_rows += 1
    info["hasChinese"] = len(chinese_columns) > 0
    info["chineseColumnsSample"] = chinese_columns
    info["chineseRowsInFirst5k"] = chinese_rows
    return info


# ─────────────────────────────────────────────────────────────────────────────
# XLSX
# ─────────────────────────────────────────────────────────────────────────────


def analyze_xlsx(path: str, read_only: bool = False) -> dict:
    import openpyxl

    raw = open(path, "rb").read()
    info: dict = {"kind": "xlsx", "bytes": len(raw), "path": path}
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        info["zipOk"] = True
        info["zipEntries"] = len(names)
        info["hasWorksheetXml"] = any(re.match(r"xl/worksheets/sheet\d+\.xml$", n) for n in names)
        info["hasStylesXml"] = "xl/styles.xml" in names
        info["hasSharedStrings"] = "xl/sharedStrings.xml" in names
        info["zipTest"] = zf.testzip() is None
        sheet_xml = [n for n in names if re.match(r"xl/worksheets/sheet\d+\.xml$", n)]
        info["sheetXmlCount"] = len(sheet_xml)

    wb = openpyxl.load_workbook(path, read_only=read_only, data_only=True)
    try:
        ws = wb[wb.sheetnames[0]]
        info["sheetnames"] = list(wb.sheetnames)
        info["sheetName"] = ws.title
        info["max_row"] = ws.max_row
        info["max_column"] = ws.max_column
        info["freeze_panes"] = ws.freeze_panes
        info["auto_filter_ref"] = ws.auto_filter.ref if ws.auto_filter else None
        info["auto_filter_present"] = bool(ws.auto_filter and ws.auto_filter.ref)

        rows_iter = ws.iter_rows(values_only=True)
        header_raw = next(rows_iter, None)
        header = [serialize(c) for c in header_raw] if header_raw is not None else []
        info["header"] = header
        data_rows = 0
        first_rows: list = []
        last_row: list = []
        chinese_rows = 0
        non_empty = 0
        for row in rows_iter:
            if row is None:
                continue
            values = [serialize(c) for c in row]
            if all(v is None or v == "" for v in values):
                continue
            non_empty += 1
            data_rows += 1
            if len(first_rows) < 3:
                first_rows.append(values)
            last_row = values
            if any(has_cjk(v) for v in values):
                chinese_rows += 1
        info["dataRows"] = data_rows
        info["nonEmptyDataRows"] = non_empty
        info["firstRows"] = first_rows
        info["lastRow"] = last_row
        info["hasChinese"] = any(has_cjk(c) for c in header) or chinese_rows > 0
        info["chineseDataRows"] = chinese_rows
        info["headerHasChinese"] = any(has_cjk(c) for c in header)

        # Style inspection on header cells (needs a normal, non-read-only workbook).
        header_styles = []
        try:
            if read_only:
                # ReadOnlyCell does not reliably expose styles; parse a fresh normal workbook only for the header when forced.
                info["headerStylesSkipped"] = "read_only"
            else:
                last_col = min(ws.max_column or 1, 5)
                for col_idx in range(1, last_col + 1):
                    cell = ws.cell(row=1, column=col_idx)
                    fill = cell.fill
                    font = cell.font
                    alignment = cell.alignment
                    header_styles.append({
                        "value": serialize(cell.value),
                        "bold": bool(font.bold) if font is not None else False,
                        "fontColor": serialize(font.color.rgb) if font is not None and font.color is not None else None,
                        "fillPattern": getattr(fill, "patternType", None) or getattr(fill, "pattern_type", None),
                        "fillFgColor": serialize(fill.fgColor.rgb) if fill is not None and fill.fgColor is not None else None,
                        "wrapText": bool(alignment.wrap_text) if alignment is not None else False,
                    })
                info["headerStyles"] = header_styles
                info["headerAllBold"] = bool(header_styles) and all(s["bold"] for s in header_styles)
                info["headerAllFilled"] = bool(header_styles) and all(
                    s["fillPattern"] == "solid" and s["fillFgColor"] not in (None, "00000000") for s in header_styles
                )
                info["columnWidths"] = {
                    openpyxl.utils.get_column_letter(idx): round(ws.column_dimensions[openpyxl.utils.get_column_letter(idx)].width or 0, 2)
                    for idx in range(1, min(ws.max_column or 1, 5) + 1)
                }
        except Exception as exc:  # noqa: BLE001
            info["headerStylesError"] = repr(exc)
    finally:
        wb.close()
    return info


# ─────────────────────────────────────────────────────────────────────────────
# main
# ─────────────────────────────────────────────────────────────────────────────


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Verify TableLens export files")
    parser.add_argument("--kind", required=True, choices=["csv", "jsonl", "parquet", "xlsx"])
    parser.add_argument("--path", required=True)
    parser.add_argument("--columns", default=None, help="Parquet only: comma-separated columns to read")
    parser.add_argument("--xlsx-read-only", action="store_true", help="XLSX: skip style inspection, use read-only mode")
    parser.add_argument("--out", default=None, help="Also write the JSON result to this file")
    args = parser.parse_args(argv)

    if not os.path.isfile(args.path):
        print(json.dumps({"ok": False, "error": f"file not found: {args.path}"}, ensure_ascii=False))
        return 2

    try:
        if args.kind == "csv":
            result = analyze_csv(args.path)
        elif args.kind == "jsonl":
            result = analyze_jsonl(args.path)
        elif args.kind == "parquet":
            result = analyze_parquet(args.path, args.columns)
        else:
            result = analyze_xlsx(args.path, read_only=args.xlsx_read_only)
        result["ok"] = True
        result["sizeBytes"] = os.path.getsize(args.path)
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "kind": args.kind, "path": args.path, "error": repr(exc)}, ensure_ascii=False))
        return 1

    out = json.dumps(result, ensure_ascii=False, indent=2, default=json_default)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(out)
    else:
        print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
