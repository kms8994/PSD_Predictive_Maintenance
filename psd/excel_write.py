"""프로그램에서 쓴 정비기록을 연동 엑셀에도 한 줄 쓴다(2026-12-01).

- 쓰기 전에 원본을 data/private/excel_backup/에 복사한다(최근 KEEP_BACKUPS개).
- Excel에서 열려 있으면(~$ 임시 파일) 쓰지 않는다 — 열린 채 저장하면 우리가 쓴 줄을 덮어쓴다. 닫히면 감시 스레드가 쓴다.
- 머리글 줄은 읽을 때(psd/excel_io.parse_upload)와 같이 찾고, 마지막 기록 줄 바로 아래에 쓴다. 양식이 미리 만들어 둔 줄이면
  그 칸 서식을 그대로 쓰고, 없는 칸만 위 기록 줄 서식을 따른다. 수식이 깔린 칸은 그대로 둔다(양식이 계산하는 칸).
- 같은 폴더에 임시로 저장한 뒤 바꿔 끼운다 — 저장 중에 끊겨도 원본이 반쯤 쓰인 채 남지 않게.
- 파일을 다시 만들지 않는다: 그 시트 XML의 그 줄만 고치고 나머지(드롭다운·메모·외부 연결·숨긴 시트·서식)는 바이트 그대로.
  그래도 원본이라 백업을 남긴다.
"""
from __future__ import annotations

import os
import re
import shutil
import tempfile
from datetime import datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from psd import link
from psd.excel_io import _HEADER_KEY, SHEET_NAME
from psd.models import ExcelOutbox

ROOT = Path(__file__).resolve().parent.parent
BACKUP_DIR = ROOT / "data" / "private" / "excel_backup"
KEEP_BACKUPS = 30
KEY_COLS = ("년도", "월", "일", "역")  # 이 칸 중 하나라도 값이 있으면 기록 줄


class ExcelBusy(Exception):
    """지금은 쓸 수 없다(Excel에서 열려 있음·잠김) — 조금 뒤 다시."""


def _is_value(v) -> bool:
    return v is not None and not (isinstance(v, str) and (v.startswith("=") or not v.strip()))


def backup(path: Path, backup_dir: Path | None = None) -> Path:
    backup_dir = backup_dir or BACKUP_DIR
    backup_dir.mkdir(parents=True, exist_ok=True)
    dst = backup_dir / f"{path.stem}_{datetime.now():%Y%m%d_%H%M%S}{path.suffix}"
    shutil.copy2(path, dst)
    olds = sorted(backup_dir.glob(f"{path.stem}_*{path.suffix}"))
    for p in olds[:-KEEP_BACKUPS]:
        p.unlink(missing_ok=True)
    return dst


NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_q = lambda t: f"{{{NS}}}{t}"  # noqa: E731
_CELL = re.compile(r"^([A-Z]+)(\d+)$")


def _sheet_part(z) -> str:
    """'고장현황 전체' 시트(없으면 첫 시트)의 zip 안 경로."""
    from lxml import etree

    wb = etree.fromstring(z.read("xl/workbook.xml"))
    sheets = wb.find(_q("sheets"))
    pick = next((s for s in sheets if s.get("name") == SHEET_NAME), sheets[0])
    rid = pick.get(f"{{{_R}}}id")
    rels = etree.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    target = next(r.get("Target") for r in rels if r.get("Id") == rid)
    return target.lstrip("/") if target.startswith("/") else "xl/" + target


def _shared_strings(z) -> list[str]:
    from lxml import etree

    if "xl/sharedStrings.xml" not in z.namelist():
        return []
    sst = etree.fromstring(z.read("xl/sharedStrings.xml"))
    return ["".join(t.text or "" for t in si.iter(_q("t"))) for si in sst.iter(_q("si"))]


def _cell_text(c, sst: list[str]) -> str:
    t = c.get("t")
    if t == "inlineStr":
        return "".join(x.text or "" for x in c.iter(_q("t")))
    v = c.find(_q("v"))
    if v is None or v.text is None:
        return ""
    return sst[int(v.text)] if t == "s" else v.text


def _set_cell(row, ref: str, value, style: str | None) -> None:
    """한 칸에 값을 쓴다. 수식 칸은 건드리지 않고, 칸이 없으면 열 순서에 맞게 만든다(서식 = 위 기록 줄의 같은 열)."""
    from lxml import etree
    from openpyxl.utils import column_index_from_string as col_i

    col = col_i(_CELL.match(ref).group(1))
    c = next((x for x in row.findall(_q("c")) if x.get("r") == ref), None)
    if c is None:
        c = etree.Element(_q("c"), r=ref)
        if style:
            c.set("s", style)
        later = [i for i, x in enumerate(row) if x.tag == _q("c") and col_i(_CELL.match(x.get("r")).group(1)) > col]
        row.insert(later[0], c) if later else row.append(c)
    if c.find(_q("f")) is not None:
        return  # 양식이 계산하는 칸
    for x in list(c):
        if x.tag in (_q("v"), _q("is")):
            c.remove(x)
    c.attrib.pop("t", None)
    if value is None or value == "":
        return
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        etree.SubElement(c, _q("v")).text = str(value)
    else:  # 글자는 칸 안에(inlineStr) — 공유 문자열 표를 건드리지 않는다. "2-1"도 글자라 날짜로 안 바뀐다
        c.set("t", "inlineStr")
        t = etree.SubElement(etree.SubElement(c, _q("is")), _q("t"))
        t.text = str(value)
        if t.text != t.text.strip():
            t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")


def _write_sheet_xml(xml: bytes, sst: list[str], rows: list[dict]) -> tuple[bytes, int]:
    from lxml import etree
    from openpyxl.utils import get_column_letter

    root = etree.fromstring(xml)
    data = root.find(_q("sheetData"))
    by_r = {int(r.get("r")): r for r in data.findall(_q("row"))}
    header, cols = 0, {}
    for rn in sorted(by_r)[:60]:
        if rn > 40:
            break
        keys = {_HEADER_KEY.get(re.sub(r"\s", "", _cell_text(c, sst))): _CELL.match(c.get("r")).group(1)
                for c in by_r[rn].findall(_q("c")) if _cell_text(c, sst).strip()}
        if "장애부위②(소분류)" in keys:
            header, cols = rn, {k: v for k, v in keys.items() if k}
            break
    if not header:
        raise ValueError(f"'{SHEET_NAME}' 시트에서 머리글 줄을 찾지 못했습니다")
    key_cols = {cols[k] for k in KEY_COLS if k in cols}
    last = header
    for rn in sorted(by_r):
        if rn <= header:
            continue
        for c in by_r[rn].findall(_q("c")):
            if _CELL.match(c.get("r")).group(1) in key_cols and c.find(_q("f")) is None and _cell_text(c, sst).strip():
                last = rn
                break
    styles = {}
    if last > header:
        styles = {_CELL.match(c.get("r")).group(1): c.get("s") for c in by_r[last].findall(_q("c"))}
    first = last + 1
    for i, values in enumerate(rows):
        rn = first + i
        row = by_r.get(rn)
        if row is None:
            row = etree.Element(_q("row"), r=str(rn))
            later = [j for j, x in enumerate(data) if int(x.get("r")) > rn]
            data.insert(later[0], row) if later else data.append(row)
        for name, letter in cols.items():
            if name in values:
                _set_cell(row, f"{letter}{rn}", values[name], styles.get(letter))
    dim = root.find(_q("dimension"))
    if dim is not None and ":" in dim.get("ref", ""):
        a, b = dim.get("ref").split(":")
        m = _CELL.match(b)
        if m and int(m.group(2)) < first + len(rows) - 1:
            dim.set("ref", f"{a}:{m.group(1)}{first + len(rows) - 1}")
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True), first


def _recalc_on_open(xml: bytes) -> bytes:
    """이 줄을 참조하는 다른 시트의 수식(집계 등)이 열 때 다시 계산되게 한다."""
    from lxml import etree

    root = etree.fromstring(xml)
    cp = root.find(_q("calcPr"))
    if cp is None:
        cp = etree.SubElement(root, _q("calcPr"))
    cp.set("fullCalcOnLoad", "1")
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def append_rows(path: Path, rows: list[dict], backup_dir: Path | None = None) -> int:
    """rows(양식 한 줄 dict, 열쇠 = 머리글)를 마지막 기록 줄 아래에 쓴다. 쓴 첫 행 번호를 돌려준다.

    2026-12-01 실제 코레일 양식으로 시험: openpyxl로 다시 저장하면 드롭다운 29개(확장 데이터 유효성)가 사라지고 메모가 바뀌었다.
    그래서 파일을 다시 만들지 않고 그 시트 XML의 해당 줄만 고치고, 나머지 zip 안 파일은 바이트 그대로 옮긴다."""
    import zipfile

    if link.excel_open(path):
        raise ExcelBusy("Excel에서 열려 있습니다 — 닫히면 씁니다")
    with zipfile.ZipFile(path) as z:
        part = _sheet_part(z)
        sheet_xml, first = _write_sheet_xml(z.read(part), _shared_strings(z), rows)
        wb_xml = _recalc_on_open(z.read("xl/workbook.xml"))
        backup(path, backup_dir)
        fd, tmp = tempfile.mkstemp(suffix=".xlsx", prefix=".psd_", dir=path.parent)
        os.close(fd)
        try:
            with zipfile.ZipFile(tmp, "w") as out:
                for info in z.infolist():
                    data = sheet_xml if info.filename == part else wb_xml if info.filename == "xl/workbook.xml" else z.read(info)
                    out.writestr(info, data, compress_type=info.compress_type)
            z.close()
            if link.excel_open(path):
                raise ExcelBusy("쓰는 사이 Excel에서 열렸습니다 — 닫히면 씁니다")
            try:
                os.replace(tmp, path)
            except PermissionError:
                raise ExcelBusy("파일이 잠겨 있습니다 — 조금 뒤 다시 씁니다")
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
    return first


def flush(db: Session) -> dict:
    """쓸 차례인 줄을 차례로 쓴다(감시 스레드·입력 직후). 열려 있으면 거기서 멈춘다. 결과: {written, waiting, error}."""
    out = {"written": 0, "waiting": 0, "error": None, "row_no": None}
    pending = list(db.scalars(select(ExcelOutbox).where(ExcelOutbox.written_at.is_(None)).order_by(ExcelOutbox.id)))
    for i, job in enumerate(pending):
        try:
            with link.exclusive(timeout=30):
                job.row_no = append_rows(Path(job.path), [job.row])
            job.written_at, job.error = datetime.now(), None
            out["written"] += 1
            out["row_no"] = job.row_no
        except (ExcelBusy, link.LinkBusy) as e:
            job.attempts += 1
            job.error = str(e)[:300]
            out["waiting"] = len(pending) - i
            break
        except Exception as e:  # 파일이 없어짐·양식이 다름 — 남겨 두고 화면에 알린다
            job.attempts += 1
            job.error = f"{type(e).__name__}: {e}"[:300]
            out["error"] = job.error
            out["waiting"] = len(pending) - i
            break
        finally:
            db.commit()
    return out


def pending_status(db: Session) -> dict:
    rows = list(db.scalars(select(ExcelOutbox).where(ExcelOutbox.written_at.is_(None)).order_by(ExcelOutbox.id)))
    return {"waiting": len(rows), "error": rows[0].error if rows else None, "path": rows[0].path if rows else None}
