"""첫 화면 "이번 달 할 일"(2026-12-01): /api/home 요약, 반영 전 상태와 견준 "바뀐 것", 점검표 엑셀.

test_api.py처럼 실제 MySQL DB가 필요하다. 업로드는 끝나면 되돌리고 시험으로 생긴 이력·상태 기록은 지운다.
"""
import io
from datetime import date

import openpyxl
import pytest
from fastapi.testclient import TestClient

from psd.api import app

client = TestClient(app)


def _xlsx(*specs: dict) -> bytes:
    from psd.excel_io import record_row, rows_to_excel_bytes

    base = dict(day=date(2026, 1, 1), station="부전", reason="fail", unit_code="RF", action="full")
    return rows_to_excel_bytes([record_row(**{**base, **sp}) for sp in specs])


def test_home_summary_matches_station_totals_and_repeat_doors():
    h = client.get("/api/home").json()
    st = client.get("/api/stations").json()
    # 부품별 묶음의 높음·보통 합 = 역 목록 합(같은 상태를 다시 센 것)
    for k in ("빨강", "노랑", "확인_필요"):
        assert sum(p["counts"][k] for p in h["parts"]) == st["totals"][k]
    # 높음이 많은 부품부터
    keys = [(-p["counts"]["빨강"], -p["counts"]["노랑"]) for p in h["parts"]]
    assert keys == sorted(keys)
    assert all(p["stations"] <= 23 and p["total"] >= p["counts"]["빨강"] + p["counts"]["노랑"] for p in h["parts"])
    assert h["repeat"]["doors"] == client.get("/api/repeat-doors").json()["doors"]
    d = h["data"]
    assert d["records"] > 0 and d["from"] <= d["to"]


def test_checklist_lists_flagged_parts_in_route_order_with_blank_columns():
    st = client.get("/api/stations").json()
    wb = openpyxl.load_workbook(io.BytesIO(client.get("/api/checklist").content))
    assert wb.sheetnames == ["점검표", "반복 고장 의심 문"]
    ws = wb["점검표"]
    head = [c.value for c in ws[4]]
    assert head[:6] == ["업체", "역", "선로", "문", "부품", "상태"] and head[-1] == "점검일"
    rows = [r for r in ws.iter_rows(min_row=5, values_only=True) if r[1]]
    assert len(rows) == st["totals"]["빨강"] + st["totals"]["노랑"]
    assert {r[5] for r in rows} <= {"높음", "보통"}
    assert all(r[9] is None and r[12] is None for r in rows)  # 점검 결과·점검일은 현장에서 적는다
    seq = {s["name"]: s["seq"] for s in st["stations"]}
    order = [(r[0], seq[r[1]]) for r in rows]
    assert order == sorted(order)  # 업체 → 노선 순서
    assert ws.print_title_rows == "$4:$4" and ws.page_setup.orientation == "landscape"

    high = openpyxl.load_workbook(io.BytesIO(client.get("/api/checklist?level=high").content))["점검표"]
    hrows = [r for r in high.iter_rows(min_row=5, values_only=True) if r[1]]
    assert len(hrows) == st["totals"]["빨강"] and {r[5] for r in hrows} <= {"높음"}
    assert client.get("/api/checklist?level=x").status_code == 400

    rep = wb["반복 고장 의심 문"]
    assert len([r for r in rep.iter_rows(min_row=5, values_only=True) if r[1]]) == len(client.get("/api/repeat-doors").json()["doors"])


@pytest.fixture
def uploaded():
    """기록 한 줄을 화면 업로드로 반영하고, 끝나면 되돌린 뒤 이력 줄과 그 사이 찍힌 상태 기록을 지운다."""
    from sqlalchemy import delete, func, select

    from psd.db import get_session
    from psd.models import StatusSnapshot, UploadBatch

    db = get_session()
    max_snap = db.scalar(select(func.coalesce(func.max(StatusSnapshot.id), 0)))
    db.close()
    content = _xlsx({"day": date(2026, 9, 30), "reason": "fail", "action": "full"})
    r = client.post("/api/replacement-records/sync", files={"file": ("t.xlsx", content)}, data={"uploaded_by": "테스트"})
    assert r.status_code == 201
    batch_id = r.json()["batch_id"]
    try:
        yield batch_id
    finally:
        db = get_session()
        try:
            if batch_id:
                assert client.post(f"/api/upload-batches/{batch_id}/undo").status_code == 200
                db.delete(db.get(UploadBatch, batch_id))
            db.execute(delete(StatusSnapshot).where(StatusSnapshot.id > max_snap))
            db.commit()
        finally:
            db.close()


def test_changes_since_last_batch_compares_with_state_before_upload(uploaded):
    from sqlalchemy import select

    from psd.db import get_session
    from psd.models import StatusSnapshot, UploadBatch

    if not uploaded:
        pytest.skip("같은 기록이 이미 있어 업로드 이력이 안 생김")
    db = get_session()
    try:
        prev = db.scalar(select(UploadBatch.id).where(UploadBatch.undone_at.is_(None), UploadBatch.id < uploaded)
                         .order_by(UploadBatch.id.desc()).limit(1))
        snap = db.scalar(select(StatusSnapshot).where(StatusSnapshot.base_batch_id == prev).order_by(StatusSnapshot.id.desc()))
        assert snap is not None  # 반영 직전에 찍혔다
        # 지금 높음인 부품 하나를 "반영 전엔 낮음"으로 바꿔 두면 새로 챙길 것에 나와야 한다
        hot = next(u for u in client.get("/api/work-items").json()["items"] if u["counts"]["빨강"])
        from psd.status import all_unit_statuses

        u = next(x for x in all_unit_statuses(db) if x.station_id == hot["station_id"] and x.part_type_code == hot["part_type_code"]
                 and x.status == "빨강")
        snap.parts = {**snap.parts, str(u.part_id): ["초록", 0.01]}
        db.commit()
    finally:
        db.close()

    ch = client.get("/api/home").json()["changes"]
    assert ch["batch"]["id"] == uploaded and ch["compared"] > 0
    g = next(g for g in ch["up"] if g["station_id"] == hot["station_id"] and g["part_type_code"] == hot["part_type_code"])
    assert g["to_high"] >= 1 and g["prob_before"] == 0.01 and g["station_name"] and g["part_name"]


def test_no_changes_without_an_earlier_upload_to_compare():
    from psd.snapshot import changes_since_last_batch

    class FakeDb:  # 업로드가 하나뿐이면(초기 데이터) 견줄 이전 상태가 없다
        def scalars(self, _q):
            return [1]

    assert changes_since_last_batch(FakeDb(), []) is None
