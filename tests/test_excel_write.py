"""프로그램 입력 → 연동 엑셀 쓰기(2026-12-01, psd/excel_write.py).

1~3은 DB 없이 엑셀 파일만, 4는 실제 MySQL DB가 필요하다(test_api.py처럼). 4는 끝나면 되돌리고 시험 흔적을 지운다.
"""
from datetime import date
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from psd.excel_io import COLUMNS, SHEET_NAME, parse_upload, record_row
from psd.excel_write import ExcelBusy, append_rows

from tests.test_link import state_guard  # noqa: F401  (연동 상태를 시험 전으로 돌려놓는 fixture)


def _form(path: Path, n_records: int = 2, formula_rows: int = 3) -> None:
    """코레일 양식 비슷하게: 제목 몇 줄, 12행 머리글, 기록 n줄, 그 아래 장애형태 칸에만 수식이 깔린 빈 줄."""
    wb = Workbook()
    ws = wb.active
    ws.title = SHEET_NAME
    ws["A1"] = "승강장안전문 장애 이력 관리 현황"
    for j, c in enumerate(COLUMNS, start=1):
        ws.cell(12, j, c)
    ft = COLUMNS.index("장애형태") + 1
    for i in range(n_records):
        r = record_row(day=date(2026, 3, 1 + i), station="부전", reason="fail", unit_code="RF", action="full")
        for j, c in enumerate(COLUMNS, start=1):
            ws.cell(13 + i, j, r.get(c) or None)
        ws.cell(13 + i, 1).number_format = "0"
    for k in range(formula_rows):
        ws.cell(13 + n_records + k, ft, f'=IF(V{13 + n_records + k}="","","장애")')
    wb.save(path)


def test_append_writes_below_last_record_keeps_formulas_and_backs_up(tmp_path):
    p = tmp_path / "장애이력.xlsx"
    _form(p)
    row = record_row(day=date(2026, 4, 2), station="부전", reason="prev", unit_code="MOTOR", action="adjust", side="U", door_no="2-1",
                     worker="홍길동")
    bdir = tmp_path / "bak"
    assert append_rows(p, [row], backup_dir=bdir) == 15  # 기록 13·14행 다음
    ws = load_workbook(p)[SHEET_NAME]
    head = {ws.cell(12, j).value: j for j in range(1, len(COLUMNS) + 1)}
    assert (ws.cell(15, head["역"]).value, ws.cell(15, head["출입문"]).value, ws.cell(15, head["조치자"]).value) == ("부전", "2-1", "홍길동")
    assert isinstance(ws.cell(15, head["출입문"]).value, str)  # 글자로 써서 날짜로 안 바뀜
    assert str(ws.cell(15, head["장애형태"]).value).startswith("=")  # 양식 수식은 그대로
    assert ws.cell(15, 1).number_format == "0"  # 위 기록 줄 서식을 따름
    assert len(list(bdir.glob("장애이력_*.xlsx"))) == 1
    parsed = parse_upload(p.read_bytes())
    assert len(parsed.rows) == 3 and parsed.rows[-1].door_no == "2-1" and parsed.rows[-1].unit_code == "MOTOR"


REAL_FORM = Path(__file__).resolve().parent.parent / "코레일제공_데이터양식" / "붙임1. 승강장안전문 장애 이력 관리 현황(양식).xlsx"


@pytest.mark.skipif(not REAL_FORM.exists(), reason="코레일 양식 파일(비공개 폴더)이 없음")
def test_real_korail_form_keeps_dropdowns_and_every_other_part(tmp_path):
    """2026-12-01: openpyxl로 다시 저장하면 이 양식의 드롭다운 29개가 사라졌다 — 이제는 그 시트의 그 줄만 바뀌어야 한다."""
    import re
    import shutil
    import zipfile

    p = tmp_path / "양식.xlsx"
    shutil.copy2(REAL_FORM, p)
    row = record_row(day=date(2026, 11, 30), station="부전", reason="fail", unit_code="DDET", action="full", side="U", door_no="2-1")
    rn = append_rows(p, [row], backup_dir=tmp_path / "bak")
    zb, za = zipfile.ZipFile(REAL_FORM), zipfile.ZipFile(p)
    assert zb.namelist() == za.namelist()
    assert [n for n in zb.namelist() if zb.read(n) != za.read(n)] == ["xl/workbook.xml", "xl/worksheets/sheet1.xml"]
    dv = lambda z: len(re.findall(rb"<x14:dataValidation ", z.read("xl/worksheets/sheet1.xml")))  # noqa: E731
    assert dv(za) == dv(zb) > 0
    rows = parse_upload(p.read_bytes()).rows
    assert rows[-1].row_no == rn and rows[-1].door_no == "2-1" and rows[-1].station_name == "부전"


def test_append_to_form_without_records_starts_under_header(tmp_path):
    p = tmp_path / "빈양식.xlsx"
    _form(p, n_records=0)
    row = record_row(day=date(2026, 4, 2), station="부전", reason="fail", unit_code="RF", action="reset")
    assert append_rows(p, [row], backup_dir=tmp_path / "bak") == 13


def test_open_in_excel_waits(tmp_path):
    p = tmp_path / "장애이력.xlsx"
    _form(p)
    (tmp_path / "~$장애이력.xlsx").write_bytes(b"x")
    before = p.read_bytes()
    with pytest.raises(ExcelBusy):
        append_rows(p, [record_row(day=date(2026, 4, 2), station="부전", reason="fail", unit_code="RF", action="reset")],
                    backup_dir=tmp_path / "bak")
    assert p.read_bytes() == before


def test_entry_api_saves_to_db_and_linked_excel_then_compares_same(tmp_path, state_guard, monkeypatch):  # noqa: F811
    from fastapi.testclient import TestClient
    from sqlalchemy import delete, func, select

    from psd import excel_write, link
    from psd.api import _link_compare, app
    from psd.db import get_session
    from psd.models import ExcelOutbox, Station, UploadBatch

    from psd.api import _ensure_weather_table

    _ensure_weather_table()  # 새 표(excel_outbox)는 서버가 켜질 때 만든다 — 테스트는 서버를 안 켜므로 여기서
    monkeypatch.setattr(excel_write, "BACKUP_DIR", tmp_path / "bak")
    client = TestClient(app)
    p = tmp_path / "장애이력.xlsx"
    _form(p, n_records=0)
    db = get_session()
    try:
        link.set_link(db, link.get_state(db), p, "테스트")
        db.commit()
        sid = db.scalar(select(Station.id).where(Station.name == "부전"))
        max_ob = db.scalar(select(func.coalesce(func.max(ExcelOutbox.id), 0)))
    finally:
        db.close()

    body = {"day": "2026-11-30", "station_id": sid, "unit_code": "RF", "reason": "prev", "action": "reset", "worker": "테스트",
            "entered_by": "테스트"}
    r = client.post("/api/replacement-records/entry", json=body)
    assert r.status_code == 201, r.text
    batch_id = r.json()["batch_id"]
    try:
        x = r.json()["excel"]
        assert x["linked"] and x["written"] and x["row_no"] == 13
        rows = parse_upload(p.read_bytes()).rows
        assert len(rows) == 1 and rows[0].replaced_on == date(2026, 11, 30) and rows[0].created_by == "테스트"
        cmp = _link_compare(p.read_bytes(), p.name)
        assert cmp["counts"]["new"] == 0 and cmp["counts"]["same"] == 1  # 엑셀에 쓴 줄 = DB 기록
        assert client.post("/api/replacement-records/entry", json=body).status_code == 409  # 같은 기록 두 번 안 들어감
        hist = client.get("/api/upload-batches?limit=3").json()["batches"]
        assert next(b for b in hist if b["id"] == batch_id)["source_label"] == "프로그램 입력"
        assert client.get("/api/replacement-records/outbox").json()["waiting"] == 0
    finally:
        assert client.post(f"/api/upload-batches/{batch_id}/undo").status_code == 200
        db = get_session()
        try:
            db.delete(db.get(UploadBatch, batch_id))
            db.execute(delete(ExcelOutbox).where(ExcelOutbox.id > max_ob))
            db.commit()
        finally:
            db.close()
