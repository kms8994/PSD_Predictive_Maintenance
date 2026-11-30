"""psd/api.py 검증: 날씨 근거(weather_basis.causes) 표시값.

다른 테스트(test_cycle.py, test_status.py)와 달리 이 파일은 실제 MySQL DB가 필요하다 —
psd/api.py 자체가 DB 없이는 응답을 만들 수 없기 때문이다(psd/db.py가 .env로 바로 연결).
`python scripts/init_db.py`와 `python scripts/compute_cycles.py`를 먼저 실행해 둔 DB가
있어야 통과한다.

코드 리뷰로 찾은 공백 반영: CAUSES_COASTAL/CAUSES_INLAND를 CAUSES 하나로 합쳤을 때
(2026-10-25), weather_basis.causes에 실제로 어떤 값이 나오는지 검증하는 테스트가 하나도
없었다 — CAUSES의 비중 문자열에 오타가 나도 아무 테스트도 못 잡는 상태였다.
"""
from datetime import date

import pytest
from fastapi.testclient import TestClient

from psd.api import CAUSES, app

client = TestClient(app)


def _xlsx(*specs: dict) -> bytes:
    """양식 줄 엑셀(2026-11-24 v3). spec 기본값: 부전 역 단위 RF장치(RF), 사후조치·교체."""
    from psd.excel_io import record_row, rows_to_excel_bytes

    base = dict(day=date(2026, 1, 1), station="부전", reason="fail", unit_code="RF", action="full")
    return rows_to_excel_bytes([record_row(**{**base, **sp}) for sp in specs])


def _first_weather_sensitive_part_id() -> int:
    """역 1(부전)의 문 하나에서 DCU 부품 id를 찾는다(날씨 공식 dcm)."""
    station = client.get("/api/stations/1").json()
    door_id = station["sides"]["U"]["doors"][0]["id"]
    door = client.get(f"/api/doors/{door_id}").json()
    dcu = next(u for u in door["units"] if u["part_type_code"] == "DCU")
    return dcu["part_id"]


def test_part_detail_weather_basis_causes_match_causes_dict():
    part_id = _first_weather_sensitive_part_id()
    data = client.get(f"/api/parts/{part_id}").json()
    wb = data["weather_basis"]
    assert wb is not None

    expected = CAUSES["dcm"]
    assert len(wb["causes"]) == len(expected)
    for shown, (name, var, key, weight) in zip(wb["causes"], expected):
        assert shown["name"] == name
        assert shown["variable"] == var
        assert shown["weight_default"] == weight
        assert isinstance(shown["af"], float)


def test_part_detail_observatory_is_a_real_aws_station_name():
    from psd.cycle import AWS_STATION_NAMES

    part_id = _first_weather_sensitive_part_id()
    data = client.get(f"/api/parts/{part_id}").json()
    assert data["weather_basis"]["observatory"] in AWS_STATION_NAMES.values()


# ---------- 2026-10-27: 관리 현황(교체 예정 목록, 최근 교체 기록) ----------


def test_work_items_are_one_row_per_station_part_most_urgent_first():
    """2026-11-30: 챙길 목록 = 높음·보통·기록 부족인 부품이 있는 역 x 부품 한 줄, 가장 급한 상태·가장 높은 가능성 순.
    같은 역·부품이 두 줄로 갈라지지 않고, 예상 고장 수는 역 화면 "부품별 상태"와 같다."""
    from psd.status import RANK

    data = client.get("/api/work-items").json()
    items = data["items"]
    assert data["part_count"] == sum(x["count"] for x in items)
    assert len({(x["station_id"], x["part_type_code"]) for x in items}) == len(items)
    assert all(x["status"] != "초록" for x in items)
    keys = [(RANK[x["status"]], -x["prob"]) for x in items]
    assert keys == sorted(keys)
    for x in items:
        assert (x["part_id"] is not None) == (x["count"] == 1)
        assert sum(x["counts"].values()) == x["count"] <= x["total"]
        assert x["counts"][x["status"]] >= 1
        assert 0 <= x["prob"] <= 1 and x["prob"] * x["total"] >= x["expected"] - 0.01
        assert 0 <= x["repeat"] <= x["count"]
    counts = client.get("/api/stations").json()["totals"]
    for k in ("빨강", "노랑", "확인_필요"):
        assert sum(x["counts"][k] for x in items) == counts[k]
    one = items[0]
    st = client.get(f"/api/stations/{one['station_id']}").json()["parts"][one["part_type_code"]]
    assert st["expected"] == one["expected"] and st["prob"] == one["prob"]


def test_stations_data_quality_counts_parts_without_records():
    data = client.get("/api/stations").json()
    dq = data["data_quality"]
    assert 0 <= dq["no_record"] <= dq["parts"]
    assert dq["parts"] == sum(sum(s["counts"].values()) for s in data["stations"])


# ---------- 2026-11-02: 역 화면의 부품별 상태 표·노선 격자 ----------


def test_station_part_summary_adds_up_and_shows_the_most_urgent_unit():
    from psd.status import RANK

    data = client.get("/api/stations/13").json()
    parts = data["parts"]
    assert sum(p["total"] for p in parts.values()) == sum(data["counts"].values())
    for p in parts.values():
        assert sum(p["counts"].values()) == p["total"]
        # 표시하는 상태는 그 부품 중 가장 급한 것이어야 한다
        assert p["counts"][p["status"]] > 0
        assert all(RANK[s] >= RANK[p["status"]] for s, n in p["counts"].items() if n)
        assert p["prob"] == max(u["prob"] for u in p["units"])
        assert abs(p["expected"] - sum(u["prob"] for u in p["units"])) < 0.02
    assert parts["RF"]["total"] == 1


def test_station_part_summary_lists_every_door_most_urgent_first():
    """2026-11-02: "위험 12개"가 어느 문인지 역 화면에서 바로 보이게 부품 하나하나를 급한 순으로 준다."""
    from psd.status import RANK

    parts = client.get("/api/stations/13").json()["parts"]
    for p in parts.values():
        us = p["units"]
        assert len(us) == p["total"]
        assert us[0]["part_id"] == p["part_id"]  # 맨 앞 = 표에 보이는 가장 급한 부품
        assert [(RANK[u["status"]], -u["prob"]) for u in us] == sorted((RANK[u["status"]], -u["prob"]) for u in us)
    from psd.catalog import SIDES

    assert all(u["side"] in SIDES and u["no"] for u in parts["DCU"]["units"])
    assert parts["RF"]["units"][0]["no"] is None
    assert "units" not in client.get("/api/stations").json()["stations"][0]["parts"].get("DCU", {})


def test_station_list_has_part_summary_only_for_stations_in_service():
    for s in client.get("/api/stations").json()["stations"]:
        assert bool(s["parts"]) == s["in_service"]


# ---------- 기준일 ----------
# 2026-11-28: 예정일로 센 교체 계획(12개월·3년·5년)은 내년 준비(/api/budget-plan) 하나로 합쳐 없앴다


def test_today_is_the_date_statuses_are_computed_for():
    assert client.get("/api/today").json()["today"] == client.get("/api/work-items").json()["today"]


def test_recent_replacement_records_are_newest_first_and_capped():
    data = client.get("/api/replacement-records?limit=5").json()
    assert len(data["records"]) <= 5
    assert len(data["records"]) <= data["total"]
    assert all(r["parts"] for r in data["records"])
    order = [(r["created_at"], r["replaced_on"], r["id"]) for r in data["records"]]
    assert order == sorted(order, reverse=True)


def test_recent_replacement_records_by_replaced_date():
    data = client.get("/api/replacement-records?limit=10&order=replaced").json()
    order = [(r["replaced_on"], r["id"]) for r in data["records"]]
    assert order == sorted(order, reverse=True)
    assert client.get("/api/replacement-records?order=wrong").status_code == 400


# ---------- 2026-10-27: 역별 PDF 보고서 ----------


def test_station_report_pdf_is_a_readable_pdf():
    import io

    from pypdf import PdfReader

    r = client.get("/api/stations/1/report.pdf")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    reader = PdfReader(io.BytesIO(r.content))
    assert len(reader.pages) >= 2  # v3: 소분류가 많아 2~3쪽
    text = reader.pages[0].extract_text()
    assert "부전역 PSD 부품 현황 보고서" in text and "점검·대비 목록" in text and "부품 사용 예상" in text


def test_all_stations_report_pdf_has_every_operating_station():
    import io

    from pypdf import PdfReader

    from psd.cycle import STATIONS

    r = client.get("/api/report.pdf")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    text = "".join(page.extract_text() for page in PdfReader(io.BytesIO(r.content)).pages)
    for s in STATIONS:
        if s.in_service:
            assert f"{s.name}역 PSD 부품 현황 보고서" in text


def test_station_report_pdf_not_in_service_or_unknown_station():
    assert client.get("/api/stations/24/report.pdf").status_code == 409  # 북울산(개통 전)
    assert client.get("/api/stations/999999/report.pdf").status_code == 404


# ---------- 2026-10-25: 엑셀 업로드 + 보고서 출력 ----------


def test_report_download_for_all_stations_is_a_readable_excel():
    """2026-11-28 보고서: 요약(내년 사용 예상) · 점검·대비(높음·보통 문 묶음) · 역별 사용 예상 · 전체 부품."""
    import io

    import openpyxl
    import pandas as pd

    from psd.cycle import STATIONS

    r = client.get("/api/report")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats")
    wb = openpyxl.load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["요약", "점검·대비", "역별 사용 예상", "전체 부품"]

    parts = pd.read_excel(io.BytesIO(r.content), sheet_name="전체 부품")
    assert list(parts.columns) == ["역", "선로", "문", "부품", "상태", "6개월 고장 가능성", "지금 나이(년)", "평균 수명(년)",
                                   "참고: 평균 수명으로 센 교체 시점", "마지막 교체일", "기준"]
    assert parts["역"].nunique() == len([s for s in STATIONS if s.in_service])  # 개통 전 역(북울산)은 부품이 없다
    assert set(parts["상태"]) <= {"높음", "보통", "낮음", "기록 부족"}  # 코드값이 아니라 화면과 같은 이름
    assert parts["6개월 고장 가능성"].between(0, 1).all()

    work = pd.read_excel(io.BytesIO(r.content), sheet_name="점검·대비")
    assert work["수량"].sum() == parts["상태"].isin(["높음", "보통"]).sum()

    # 요약의 사용 예상 합계 = 화면 "내년 준비"의 전체 합계(반올림)
    summary = wb["요약"]
    total_row = next(row for row in summary.iter_rows(values_only=True) if row[0] == "합계")
    budget = client.get("/api/budget-plan").json()["totals"]["전체"]["next"]
    assert abs(total_row[3] - (budget["full"]["mean"] + budget["partial"]["mean"])) <= 15  # 부품별 반올림·사전조치 몫 차이


def test_report_download_for_one_station_is_scoped_to_that_station():
    import io

    import openpyxl
    import pandas as pd

    r = client.get("/api/report?station_id=13")
    assert r.status_code == 200
    assert openpyxl.load_workbook(io.BytesIO(r.content)).sheetnames == ["요약", "점검·대비", "전체 부품"]  # 역 하나면 역별 시트 없음
    assert set(pd.read_excel(io.BytesIO(r.content), sheet_name="전체 부품")["역"]) == {"오시리아"}
    work = pd.read_excel(io.BytesIO(r.content), sheet_name="점검·대비")
    detail = client.get("/api/stations/13").json()["parts"]
    urgent = [u for p in detail.values() for u in p["units"] if u["status"] in ("빨강", "노랑")]
    assert work["수량"].sum() == len(urgent)


def test_report_download_for_unknown_station_is_404():
    r = client.get("/api/report?station_id=999999")
    assert r.status_code == 404


def test_upload_unknown_station_name_is_rejected_without_saving_anything():
    content = _xlsx({"station": "존재하지않는역"})
    r = client.post(
        "/api/replacement-records/sync",
        files={"file": ("t.xlsx", content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert r.status_code == 400
    body = r.json()["detail"]
    assert "존재하지않는역" in str(body)


def test_upload_rejects_excel_missing_required_columns():
    import pandas as pd
    from io import BytesIO

    buf = BytesIO()
    pd.DataFrame([{"역": "부전"}]).to_excel(buf, index=False)
    r = client.post(
        "/api/replacement-records/sync",
        files={"file": ("t.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert r.status_code == 400
    assert "머리글" in r.json()["detail"]


# ---------- 2026-11-01: 엑셀이 원본(올리면 DB를 엑셀에 맞춘다) ----------

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def test_exported_records_compare_as_unchanged():
    """전체 기록을 내려받아 그대로 다시 올리면 바뀌는 게 없어야 한다(내려받기 ↔ 올리기 형식이 같다)."""
    exported = client.get("/api/replacement-records/export")
    assert exported.status_code == 200
    r = client.post("/api/replacement-records/compare", files={"file": ("all.xlsx", exported.content, XLSX)}).json()
    total = client.get("/api/replacement-records?limit=1").json()["total"]
    assert r["counts"] == {"new": 0, "changed": 0, "missing": 0, "db_duplicates": 0, "same": total, "file_duplicates": 0}
    assert r["changes"] == []


def test_compare_does_not_save_anything():
    before = client.get("/api/replacement-records?limit=1").json()["total"]
    content = _xlsx({})
    r = client.post("/api/replacement-records/compare", files={"file": ("t.xlsx", content, XLSX)}).json()
    assert r["counts"]["new"] + r["counts"]["same"] == 1
    assert "batch_id" not in r
    assert client.get("/api/replacement-records?limit=1").json()["total"] == before


def test_compare_rejects_date_before_psd_start():
    """2026-11-02 QA: 사용개시 전 날짜(연도 오타)가 들어가면 설치일이 그날로 바뀌어 부품이 수천 일 지난 위험이 됐다."""
    content = _xlsx({"day": date(1990, 1, 1)})
    r = client.post("/api/replacement-records/compare", files={"file": ("t.xlsx", content, XLSX)})
    assert r.status_code == 400
    assert "PSD 사용개시일" in str(r.json()["detail"])


def test_template_has_empty_record_sheet_and_separate_examples():
    import io

    import pandas as pd

    from psd.excel_io import COLUMNS

    from psd.excel_io import parse_upload

    content = client.get("/api/replacement-records/template").content
    xl = pd.ExcelFile(io.BytesIO(content))
    assert xl.sheet_names == ["고장현황 전체", "작성 예시", "목록"]
    records, examples = (pd.read_excel(xl, s) for s in xl.sheet_names[:2])
    assert list(records.columns) == COLUMNS and records.empty  # 업로드는 "고장현황 전체" 시트만 읽는다
    assert len(examples) == 3
    import pytest

    from psd.excel_io import ExcelFormatError

    with pytest.raises(ExcelFormatError, match="한 줄도 없습니다"):  # 빈 양식을 그대로 올리면 아무것도 안 들어간다
        parse_upload(content)


def test_record_list_filters_by_station_and_part_and_pages():
    from psd.catalog import CODE_TO_NAME

    first = client.get("/api/replacement-records?limit=3&order=replaced&station_id=3&part=DCU").json()
    second = client.get("/api/replacement-records?limit=3&offset=3&order=replaced&station_id=3&part=DCU").json()
    assert first["total"] == second["total"]
    for r in first["records"] + second["records"]:
        assert r["station_id"] == 3 and CODE_TO_NAME["DCU"] in r["parts"]
    assert not {r["id"] for r in first["records"]} & {r["id"] for r in second["records"]}


def test_record_list_filters_by_date_range_and_reason():
    r = client.get("/api/replacement-records?limit=200&order=replaced&date_from=2026-01-01&date_to=2026-06-30&reason=fail").json()
    assert r["total"] > 0
    assert all("2026-01-01" <= x["replaced_on"] <= "2026-06-30" and x["reason"] == "fail" for x in r["records"])
    assert client.get("/api/replacement-records?reason=broken").status_code == 400


def test_compare_scope_names_the_excel_rows_at_both_ends():
    """2026-11-02: 범위가 왜 넓어졌는지 찾을 수 있게 가장 이른·늦은 날짜가 엑셀 몇 행인지 준다."""
    row = {"reason": "prev", "action": "reset"}
    content = _xlsx({**row, "day": date(2026, 10, 1)}, {**row, "day": date(2024, 3, 5)}, {**row, "day": date(2026, 10, 20)})
    scope = client.post("/api/replacement-records/compare", files={"file": ("t.xlsx", content, XLSX)}).json()["scope"]
    assert (scope["from"], scope["from_row"], scope["to"], scope["to_row"]) == ("2024-03-05", 3, "2026-10-20", 4)


def test_sync_records_who_uploaded():
    """2026-11-02: 업로드 이력에 올린 사람을 남긴다. 저장하지 않게 세션을 직접 열고 롤백한다."""
    from psd.api import _sync
    from psd.db import get_session
    from psd.models import UploadBatch

    content = _xlsx({"day": date(2026, 10, 2), "reason": "prev", "action": "reset"})
    s = get_session()
    try:
        r = _sync(s, content, "t.xlsx", False, uploaded_by="  홍길동 ")
        if r["batch_id"]:  # 이미 같은 기록이 있으면 이력이 안 생긴다
            assert s.get(UploadBatch, r["batch_id"]).uploaded_by == "홍길동"
    finally:
        s.rollback()
        s.close()


def test_station_detail_shows_psd_install_date_separately():
    from psd.calibrate import PSD_START

    st = client.get("/api/stations/13").json()["station"]
    assert st["psd_install_date"] == PSD_START[13].isoformat()


def test_undo_unknown_upload_is_404():
    assert client.post("/api/upload-batches/999999/undo").status_code == 404


def test_risk_ranking_is_sorted_and_part_detail_has_risk():
    """2026-11-16 ML 위험도(psd/risk.py). 모델 파일이 없으면 model=None으로 비어 있어야 한다."""
    r = client.get("/api/risk?limit=5").json()
    if r["model"] is None:
        assert r["parts"] == []
        return
    probs = [x["prob"] for x in r["parts"]]
    assert probs == sorted(probs, reverse=True) and [x["rank"] for x in r["parts"]] == [1, 2, 3, 4, 5]
    assert set(r["model"]["metrics"]) >= {"challenger", "baseline"}
    d = client.get(f"/api/parts/{r['parts'][0]['part_id']}").json()
    assert d["risk"]["rank"] == 1


def test_risk_models_lists_versions_and_retrain_state():
    r = client.get("/api/risk-models").json()
    assert set(r) == {"active", "models", "retrain"}
    if r["active"]:
        assert r["active"]["status"] == "active" and r["models"][0]["version"] >= r["active"]["version"]


# ---------- 2026-11-24 v3: 코레일 장애 이력 양식 ----------


def test_compare_creates_unseen_sub_track_and_skips_other_lines_without_saving():
    """처음 보는 부본선은 문을 만들고, 동해선이 아닌 줄은 건너뛴다. 비교는 롤백이라 문도 남지 않는다."""
    from psd.excel_io import record_row, rows_to_excel_bytes

    before = client.get("/api/stations/12").json()["sides"]
    rows = [record_row(day=date(2026, 10, 1), station="송정", reason="fail", unit_code="MOTOR", action="full", side="DB",
                       door_no="1-2", track_raw="하부본선(#7)")]
    rows.append({**rows[0], "노선": "경부선", "역": "서울"})
    r = client.post("/api/replacement-records/compare", files={"file": ("t.xlsx", rows_to_excel_bytes(rows), XLSX)}).json()
    if "DB" not in before:
        assert r["added_tracks"] == ["송정 하부본선"]
    assert r["skipped_other_line"] == 1 and r["counts"]["new"] + r["counts"]["same"] == 1
    assert client.get("/api/stations/12").json()["sides"].keys() == before.keys()


def test_part_types_endpoint_gives_form_vocabulary():
    r = client.get("/api/part-types").json()
    assert r["reasons"] == {"fail": "사후조치", "prev": "사전조치"}
    assert r["actions"]["full"] == "교체" and r["fault_type"]["reset"] == "예방보수"
    assert r["taxonomy"] in ("private", "sample") and r["part_types"]


# ---------- 고장 분석 (psd/analysis.py, 2026-11-27) ----------


def test_analysis_stations_ranking_adds_up_and_filters():
    r = client.get("/api/analysis/stations").json()
    assert r["stations"] and abs(sum(s["obs"] for s in r["stations"]) - r["total_obs"]) == 0
    ratios = [s["ratio"] for s in r["stations"]]
    assert ratios == sorted(ratios, reverse=True)
    assert {e["bundle"] for e in r["explain"]} >= {"humid", "heat", "cold", "wind"}
    assert r["coast"]["estimated"] and r["coast"]["coastal"] and r["coast"]["overall"]["obs"] == r["total_obs"]  # 바닷가 비교(2026-11-29)
    summer = client.get("/api/analysis/stations?season=여름&daytype=weekend").json()
    assert summer["total_obs"] <= r["total_obs"]
    assert client.get("/api/analysis/stations?code=NOPE").status_code == 400


def test_analysis_station_and_when_shapes():
    sid = client.get("/api/analysis/stations").json()["stations"][0]["station_id"]
    one = client.get(f"/api/analysis/stations/{sid}").json()
    assert one["detail"]["station_id"] == sid and one["detail"]["parts"]
    assert len(one["when"]["by_month"]) == 12 and len(one["when"]["by_weekday"]) == 7
    w = client.get("/api/analysis/when?months=7").json()
    assert [m["obs"] for m in w["by_month"] if m["key"] != 7] == [0] * 11
    assert len(w["heatmap"]) == len(client.get("/api/analysis/stations").json()["stations"])
    assert client.get("/api/analysis/stations/99999").status_code == 404


def test_analysis_part_weather_mixes_with_saved_half_n():
    """역 × 부품 × 날씨(2026-11-30): 역을 고르면 역 기록 비중 w = n/(n+K), 담당자가 K를 저장하면 그 값으로 섞고, 비우면 기본값."""
    route = client.get("/api/analysis/part-weather").json()
    assert route["station_id"] is None and route["parts"] and [m["key"] for m in route["measures"]] == ["humid", "temp", "rain", "cond", "wind"]
    assert all("w" not in c for p in route["parts"] for c in p["cells"].values())
    sid = client.get("/api/analysis/stations").json()["stations"][0]["station_id"]
    before = client.get(f"/api/analysis/part-weather?st={sid}").json()
    old = before["setting"]["value"] if before["setting"] else None
    try:
        assert client.post("/api/analysis/settings/half-n", json={"value": 80, "reason": "테스트"}).status_code == 200
        r = client.get(f"/api/analysis/part-weather?st={sid}").json()
        assert r["half_n"] == 80 and r["setting"]["reason"] == "테스트"
        c = next(c for p in r["parts"] for c in p["cells"].values() if c["b"] and c["n"] > 0)
        assert abs(c["w"] - c["n"] / (c["n"] + 80)) < 1e-9
        assert client.post("/api/analysis/settings/half-n", json={"value": 0}).status_code == 422  # 1건 아래는 안 됨
        client.post("/api/analysis/settings/half-n", json={"value": None})
        assert client.get(f"/api/analysis/part-weather?st={sid}").json()["half_n"] == route["half_n_default"]
    finally:
        client.post("/api/analysis/settings/half-n", json={"value": old})
    assert client.get("/api/analysis/part-weather?st=99999").status_code == 404


def test_analysis_location_follows_route_order_and_filters():
    """역 위치 × 날씨(2026-11-30): 노선 순서, 고장 합계가 역 순위와 같고, 날씨 5가지가 역마다 있다."""
    from psd.stations import STATION_BY_ID

    r = client.get("/api/analysis/location").json()
    rank = client.get("/api/analysis/stations").json()
    assert r["total_obs"] == rank["total_obs"] and len(r["stations"]) == len(rank["stations"])
    seqs = [STATION_BY_ID[s["station_id"]].seq for s in r["stations"]]
    assert seqs == sorted(seqs)
    assert [m["key"] for m in r["measures"]] == ["humid", "temp", "rain", "cond", "wind"]
    assert all(set(s["weather"]) == {"humid", "temp", "rain", "cond", "wind"} and s["aws"] for s in r["stations"])
    assert all(m["place"]["verdict"] and m["time"]["verdict"] for m in r["measures"])
    summer = client.get("/api/analysis/location?season=여름").json()
    hot = {s["station_id"]: s["weather"]["temp"] for s in summer["stations"]}
    assert all(hot[s["station_id"]] > s["weather"]["temp"] for s in r["stations"])  # 여름만 고르면 기온 평균이 오른다


def test_usage_chart_actuals_match_records_and_forecast_matches_budget():
    """내년 준비 막대 그래프(2026-11-30): 기록의 교체·단순교체 수가 그대로, 내년 예측은 /api/budget-plan과 같은 합계."""
    from collections import Counter

    u = client.get("/api/usage-chart").json()
    assert u["actual"] and all(n > 0 for *_, n in u["actual"])
    assert {s["vendor"] for s in u["stations"]} <= {*u["vendors"], ""}
    # 기록 수와 맞나: 교체 기록 목록에서 조치가 교체·단순교체인 건수(부품 하나씩)
    per_year = Counter()
    for y, _m, _sid, _code, n in u["actual"]:
        per_year[y] += n
    total_uses = sum(per_year.values())
    recs = client.get("/api/replacement-records?limit=1&action=full").json()["total"] + client.get("/api/replacement-records?limit=1&action=partial").json()["total"]
    assert total_uses >= recs  # 한 기록에 부품이 여럿이면 더 많다
    plan = client.get("/api/budget-plan").json()
    nxt = plan["totals"]["전체"]["next"]["uses"]["mean"]
    assert u["forecast_year"] == plan["year"] and u["totals"]["next"] == nxt
    by_station = sum(x[2] for x in u["forecast"]["by_station"])
    monthly = sum(sum(arr) for m in u["forecast"]["monthly"].values() for arr in m.values())
    assert abs(by_station - nxt) < 2 and abs(monthly - nxt) < 3  # 부품마다 반올림한 값의 합


def test_budget_plan_vendors_add_up_and_export_has_a_sheet_per_scope():
    """내년 부품 사용량(2026-11-28): 업체 1 + 업체 2 = 전체(업체 빈 역이 없을 때), 교체 + 단순교체 = 부품 합계, 엑셀 시트."""
    from io import BytesIO

    from openpyxl import load_workbook

    r = client.get("/api/budget-plan").json()
    assert r["year"] == date.today().year + 1 and r["units"] > 0
    t = r["totals"]
    if not r["no_vendor_stations"]:
        both = t["업체 1"]["next"]["uses"]["mean"] + t["업체 2"]["next"]["uses"]["mean"]
        assert abs(both - t["전체"]["next"]["uses"]["mean"]) < 0.2
    for row in [*r["rows"], {"by": t}]:
        b = row["by"]["전체"]["next"]
        assert abs(b["full"]["mean"] + b["partial"]["mean"] - b["uses"]["mean"]) < 0.2
        assert b["uses"]["lo"] <= b["uses"]["mean"] <= b["uses"]["hi"]
    assert sum(row["by"]["전체"]["next"]["uses"]["mean"] for row in r["rows"]) == pytest.approx(t["전체"]["next"]["uses"]["mean"], abs=0.5)
    assert client.get(f"/api/budget-plan?year={date.today().year}").status_code == 400

    wb = load_workbook(BytesIO(client.get("/api/budget-plan/export").content))
    assert wb.sheetnames == ["전체", "업체 1", "업체 2", "역별", "설명"]
    assert wb["전체"].cell(wb["전체"].max_row, 1).value == "합계"


def test_status_settings_change_thresholds_and_manual_cycle_then_clear():
    """상태 기준(2026-11-28): 부품 기준(%)·수동 수명을 바꾸면 상태·가능성이 바뀌고, 지우면 자동으로 돌아온다.
    개발 DB를 건드리므로 끝에 반드시 지운다."""
    import psd.api as api_mod

    retrains = []
    real = api_mod._auto_retrain
    api_mod._auto_retrain = lambda background, trigger: retrains.append(trigger)
    code = "DCU"
    try:
        before = client.get("/api/status-settings").json()
        row0 = next(p for p in before["parts"] if p["code"] == code)
        assert row0["setting"] is None and row0["manual_years"] is None
        assert client.post("/api/status-settings", json={"part_type_code": code, "high_pct": 10, "mid_pct": 20}).status_code == 400
        assert client.post("/api/status-settings", json={"part_type_code": "*", "manual_years": 3}).status_code == 400

        from sqlalchemy import select

        from psd.db import get_session
        from psd.models import Part

        with get_session() as s:
            pid = s.scalar(select(Part.id).where(Part.part_type_code == code).limit(1))
        d0 = client.get(f"/api/parts/{pid}").json()

        r = client.post("/api/status-settings", json={"part_type_code": code, "high_pct": 2, "mid_pct": 1, "manual_years": 2.5,
                                                      "updated_by": "테스트", "reason": "test"})
        assert r.status_code == 200 and retrains == ["manual"]
        row = next(p for p in client.get("/api/status-settings").json()["parts"] if p["code"] == code)
        assert (row["manual_years"], row["high_prob"], row["mid_prob"], row["setting"]["updated_by"]) == (2.5, 0.02, 0.01, "테스트")
        assert row["learned_min"] == row0["learned_min"]  # 배운 값은 그대로 보인다
        d = client.get(f"/api/parts/{pid}").json()
        assert d["cycle_years"] == 2.5 and d["calibration"]["manual_years"] == 2.5 and d["calibration"]["high_prob"] == 0.02
        assert d["prob"] > d0["prob"]  # 수명을 짧게 잡으면 같은 나이에서 가능성이 오른다
        assert d["status"] == ("빨강" if d["prob"] >= 0.02 else "노랑" if d["prob"] >= 0.01 else "초록")

        assert client.post("/api/status-settings", json={"part_type_code": code}).json()["cleared"] is True
        assert retrains == ["manual", "manual"]  # 수동 수명을 지웠으니 다시 학습
        row = next(p for p in client.get("/api/status-settings").json()["parts"] if p["code"] == code)
        assert row["setting"] is None and row["manual_years"] is None and row["high_prob"] == before["default"]["high_prob"]
        assert client.get(f"/api/parts/{pid}").json()["prob"] == d0["prob"]
    finally:
        client.post("/api/status-settings", json={"part_type_code": code})
        api_mod._auto_retrain = real
