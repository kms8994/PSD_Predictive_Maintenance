"""psd/report_pdf.py 검증: DB 없이 가짜 상태로 PDF를 만든다 (2026-11-28 상태 = 6개월 고장 가능성으로 맞춤).

개발 DB의 상태가 어떻든 점검·대비 표(1번)와 색칠 칸이 나오는 경로를 여기서 확인한다.
"""
import io
from datetime import date
from types import SimpleNamespace

from pypdf import PdfReader

from psd.report_pdf import DOOR_CODES, DoorInfo, RecordInfo, build_station_pdf
from psd.status import UnitStatus, judge_status

TODAY = date(2026, 10, 27)


def _unit(part_id, door_id, code, prob, known=True):
    return UnitStatus(
        part_id=part_id, station_id=1, door_id=door_id, part_type_code=code, install_date=date(2022, 1, 1),
        has_record=True, cycle=SimpleNamespace(base_years=7.0), due=date(2029, 1, 1), days_left=800,
        status=judge_status(prob, known), prob=prob, age=4.8, known=known,
    )


def _build(statuses, doors, records=(), usage=None):
    return build_station_pdf(
        station_id=1, station_name="부전", psd_install_date=date(2022, 1, 1), statuses=statuses,
        doors=doors, records=list(records), record_total=len(records), today=TODAY, usage=usage, usage_year=2027,
    )


def _text(pdf, page=None):
    pages = PdfReader(io.BytesIO(pdf)).pages
    return "".join(p.extract_text() for p in (pages if page is None else [pages[page]]))


def test_check_list_puts_high_before_mid_and_shows_probability():
    doors = [DoorInfo(1, "U", 1, 1, "상선 1-1"), DoorInfo(2, "D", 1, 1, "하선 1-1")]
    statuses = [_unit(i, 1, code, 0.02) for i, code in enumerate(DOOR_CODES)]
    statuses += [_unit(100 + i, 2, code, 0.02) for i, code in enumerate(DOOR_CODES)]
    statuses[0] = _unit(0, 1, DOOR_CODES[0], 0.14)  # 보통
    statuses[7] = _unit(107, 2, DOOR_CODES[1], 0.41)  # 높음
    statuses.append(_unit(999, None, "RF", 0.30, known=False))  # 기록 부족(목록에 안 넣음)
    records = [RecordInfo(date(2026, 10, 1), "상선 1-1", ["DCU"], "fail", "정비1팀")]

    text = _text(_build(statuses, doors, records))
    p1 = text[text.index("1. 점검·대비 목록"):text.index("2. 2027년")]
    assert p1.index("41%") < p1.index("14%")  # 높음 묶음이 먼저
    assert "RF장치" not in p1  # 기록 부족은 점검 목록에 넣지 않는다
    assert "DCU(MCU)" in text and "사후조치" in text


def test_no_high_or_mid_parts_says_so_and_shows_the_highest():
    doors = [DoorInfo(1, "U", 1, 1, "상선 1-1")]
    statuses = [_unit(i, 1, code, 0.01 + i / 1000) for i, code in enumerate(DOOR_CODES)] + [_unit(99, None, "RF", 0.03)]

    text = _text(_build(statuses, doors), page=0)

    assert "고장 가능성이 높음·보통인 부품이 없습니다" in text
    assert "가장 높은 것: RF장치(지상) 3%" in text


def test_check_list_groups_doors_and_usage_table_uses_the_forecast():
    """같은 부품·상태인 문은 한 줄로 묶어 문 번호를 나열하고(수량 = 문 수), 사용 예상은 넘겨준 예측을 그대로 쓴다."""
    doors = [DoorInfo(i, "U" if i <= 2 else "D", 1, (i - 1) % 2 + 1, "") for i in range(1, 5)]
    statuses = [_unit(10 * i + k, i, code, 0.02) for i in range(1, 5) for k, code in enumerate(DOOR_CODES)]
    dcu = DOOR_CODES.index("DCU")
    for i in (1, 2, 3):  # 문 세 개의 DCU가 높음
        statuses[(i - 1) * len(DOOR_CODES) + dcu] = _unit(10 * i + dcu, i, "DCU", 0.3 + i / 100)
    statuses.append(_unit(999, None, "RF", 0.02))

    text = _text(_build(statuses, doors, usage={"DCU": (6.4, 2.2), "RF": (0.3, 0.0)}), page=0)

    assert "3개" in text and "33%" in text  # 한 줄로 묶인 수량, 가장 높은 가능성
    assert "상선 1-1, 1-2" in text and "하선 1-1" in text
    assert "2027년 부품 사용 예상" in text and "지난 1년 고장" in text
    usage = text[text.index("2. 2027년"):text.index("3. 부품별 상태")]
    assert "DCU(MCU)\n6\n2\n9" in usage  # 주요 6, 부속 2, 합계 8.6 → 9
    assert "RF장치" not in usage  # 0.5개 미만이고 고장도 없으면 뺀다
