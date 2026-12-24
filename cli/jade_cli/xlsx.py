"""A tiny XLSX writer (stdlib only: zipfile + hand-written OOXML).

write_xlsx(path, sheets) where each sheet is
  {"name": str, "columns": [{"header": str, "width": float, "type": "text"|"date"|"number"}], "rows": [[cell, ...]],
   "freeze": bool, "filter": bool, "bold_rows": [row_index, ...]}
Cells: str, int/float (number), datetime.date or "YYYY-MM-DD" in a date column, None (empty).
Strings are stored inline (t="inlineStr"), so no shared-string table is needed. Styles: 0 plain, 1 bold header,
2 date yyyy-mm-dd, 3 number 0.00, 4 bold text.
shortcut: no merged cells, formulas, hyperlinks or rich text; add them here when a report needs them.
"""
from __future__ import annotations

import datetime as dt
import re
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

EPOCH = dt.date(1899, 12, 30)
ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
MAX_CELL = 32000  # Excel limit is 32767 characters per cell
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'


def col_letter(i: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA."""
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _text(v) -> str:
    return escape(ILLEGAL.sub("", str(v))[:MAX_CELL])


def _serial(v) -> int | None:
    if isinstance(v, dt.datetime):
        v = v.date()
    if isinstance(v, str):
        try:
            v = dt.date.fromisoformat(v[:10])
        except ValueError:
            return None
    return (v - EPOCH).days if isinstance(v, dt.date) else None


def _cell(ref: str, v, kind: str, bold: bool = False) -> str:
    if v is None or v == "":
        return ""
    if kind == "date":
        n = _serial(v)
        if n is not None:
            return f'<c r="{ref}" s="2"><v>{n}</v></c>'
    elif kind == "number" and isinstance(v, (int, float)) and not isinstance(v, bool):
        return f'<c r="{ref}" s="3"><v>{round(float(v), 4)!r}</v></c>'
    s = ' s="4"' if bold else ""
    return f'<c r="{ref}"{s} t="inlineStr"><is><t xml:space="preserve">{_text(v)}</t></is></c>'


def sheet_xml(sheet: dict) -> str:
    cols = sheet["columns"]
    n = len(cols)
    rows_xml = []
    head = "".join(f'<c r="{col_letter(i)}1" s="1" t="inlineStr"><is><t xml:space="preserve">{_text(c["header"])}</t></is></c>' for i, c in enumerate(cols))
    rows_xml.append(f'<row r="1">{head}</row>')
    bold = set(sheet.get("bold_rows") or [])
    for r, row in enumerate(sheet["rows"]):
        cells = "".join(_cell(f"{col_letter(i)}{r + 2}", row[i] if i < len(row) else None, cols[i].get("type", "text"), r in bold) for i in range(n))
        rows_xml.append(f'<row r="{r + 2}">{cells}</row>')
    last = f"{col_letter(max(n - 1, 0))}{len(sheet['rows']) + 1}"
    colxml = "".join(f'<col min="{i + 1}" max="{i + 1}" width="{float(c.get("width", 14))}" customWidth="1"/>' for i, c in enumerate(cols))
    pane = ('<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
            '<selection pane="bottomLeft"/></sheetView></sheetViews>') if sheet.get("freeze", True) else '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'
    flt = f'<autoFilter ref="A1:{last}"/>' if sheet.get("filter", True) and n else ""
    return (f'{HEAD}<worksheet xmlns="{NS}">{pane}<sheetFormatPr defaultRowHeight="15"/><cols>{colxml}</cols>'
            f'<sheetData>{"".join(rows_xml)}</sheetData>{flt}</worksheet>')


STYLES = (f'{HEAD}<styleSheet xmlns="{NS}">'
          '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>'
          '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
          '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
          '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
          '<cellXfs count="5">'
          '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
          '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
          '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
          '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
          '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
          '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')


def _sheet_name(name: str, used: set) -> str:
    base = re.sub(r"[\[\]:*?/\\]", " ", str(name)).strip("' ")[:31] or "Sheet"
    out, k = base, 2
    while out.lower() in used:
        out = f"{base[:28]} {k}"
        k += 1
    used.add(out.lower())
    return out


def write_xlsx(path, sheets: list[dict]) -> int:
    """Write the workbook to `path`; returns the file size in bytes."""
    if not sheets:
        raise ValueError("a workbook needs at least one sheet")
    used: set = set()
    names = [_sheet_name(s.get("name", "Sheet"), used) for s in sheets]
    n = len(sheets)
    content = (f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
               '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
               '<Default Extension="xml" ContentType="application/xml"/>'
               '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
               '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
               + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(n))
               + "</Types>")
    root_rels = (f'{HEAD}<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" '
                 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
    wb = (f'{HEAD}<workbook xmlns="{NS}" xmlns:r="{REL_NS}"><sheets>'
          + "".join(f'<sheet name="{escape(nm, {chr(34): "&quot;"})}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, nm in enumerate(names)) + "</sheets></workbook>")
    wb_rels = (f'{HEAD}<Relationships xmlns="{PKG_REL}">'
               + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(n))
               + f'<Relationship Id="rId{n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
    p = Path(path)
    with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("xl/workbook.xml", wb)
        z.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        z.writestr("xl/styles.xml", STYLES)
        for i, s in enumerate(sheets):
            z.writestr(f"xl/worksheets/sheet{i + 1}.xml", sheet_xml(s))
    return p.stat().st_size
