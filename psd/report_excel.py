"""PSD 보고서(엑셀). 역 하나 또는 전체 역 (2026-11-02 다시 짬, 2026-11-28 화면 정리에 맞춤).

시트를 쓰임새대로 나눈다. 상태 = 앞으로 6개월 안 고장 가능성(psd/status.py), 사용 예상 = 화면 "내년 준비"(psd/demand.py).

1. 요약: 상태별 개수, 내년 부품 사용 예상(부품별 + 예비품 참고), 읽는 법
2. 점검·대비: 높음·보통인 부품을 부품별로 묶고 대상 안전문을 나열. 확인일·비고 칸은 비워 둔다
3. 역별 사용 예상(전체 역 보고서만): 역 x 부품 내년 사용 예상 — 역마다 자재를 나눠 보낼 때
4. 전체 부품: 부품 하나하나. 거르기·정렬용
"""
from __future__ import annotations

from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from psd.catalog import SIDES
from psd.report_common import NAME, PART_ORDER, STATUS_LABEL, DoorPos, doors_text, pct_text, usage_rows, work_groups
from psd.status import UnitStatus

# 화면 .pill 색과 맞춘다(psd/web/index.html)
FILL = {"빨강": "FBE8E4", "노랑": "FBF1DC", "초록": "E2F3E9", "확인_필요": "ECEFF3"}
FONT = {"빨강": "CF4430", "노랑": "C98A12", "초록": "2B9457", "확인_필요": "7D8796"}
HEAD = PatternFill("solid", fgColor="1D5EA8")
SUB = PatternFill("solid", fgColor="EEF2F7")
THIN = Border(*(Side(style="thin", color="C9D1DB"),) * 4)


def _header(ws, row: int, values: list[str]) -> None:
    for col, v in enumerate(values, start=1):
        c = ws.cell(row=row, column=col, value=v)
        c.font, c.fill, c.border = Font(bold=True, color="FFFFFF"), HEAD, THIN
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _widths(ws, widths: list[float]) -> None:
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w


def _status_cell(cell, status: str) -> None:
    cell.value = STATUS_LABEL[status]
    cell.fill = PatternFill("solid", fgColor=FILL[status])
    cell.font = Font(bold=True, color=FONT[status])
    cell.alignment = Alignment(horizontal="center")


def build_report_workbook(
    statuses: list[UnitStatus],
    station_names: dict[int, str],
    doors: dict[int, DoorPos],
    install_dates: dict[int, date],
    recent_failures: dict[tuple[int, str], int],
    title: str,
    today: date | None = None,
    usage: dict[tuple[int, str], tuple[float, float]] | None = None,
    usage_year: int | None = None,
) -> Workbook:
    """install_dates: 역 id → PSD 사용개시일(교체 기록이 없는 부품의 기준일). recent_failures: (역, 부품) → 지난 1년 고장 교체 수.
    usage: (역, 부품) → 내년 (주요 부품 교체, 부속 교체) 예상(psd/demand.py)."""
    usage = usage or {}
    yl = f"{usage_year}년" if usage_year else "내년"
    today = today or date.today()
    multi = len({u.station_id for u in statuses}) > 1
    wb = Workbook()

    # ---------- 1. 요약 ----------
    ws = wb.active
    ws.title = "요약"
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=15)
    n_doors = len({u.door_id for u in statuses if u.door_id})
    ws["A2"] = f"기준일 {today:%Y.%m.%d} · 안전문 {n_doors:,}개 · 관리 부품 {len(statuses):,}개"
    ws["A2"].font = Font(color="666666")

    counts = {k: sum(1 for u in statuses if u.status == k) for k in STATUS_LABEL}
    _header(ws, 4, ["높음", "보통", "낮음", "기록 부족", "6개월 예상 고장"])
    for col, k in enumerate(STATUS_LABEL, start=1):
        c = ws.cell(row=5, column=col, value=counts[k])
        c.font, c.alignment, c.border = Font(bold=True, size=13, color=FONT[k]), Alignment(horizontal="center"), THIN
    c = ws.cell(row=5, column=5, value=round(sum(u.prob for u in statuses), 1))
    c.font, c.alignment, c.border = Font(bold=True, size=13), Alignment(horizontal="center"), THIN

    ws["A7"] = f"{yl} 부품 사용 예상"
    ws["A7"].font = Font(bold=True, size=12)
    ws["A8"] = "부품마다 내년 말까지 굴려 본 시뮬레이션 평균(화면 '내년 준비'와 같은 값). 예비품은 오른쪽 '지난 1년 고장'을 참고하세요."
    ws["A8"].font = Font(color="666666")
    _header(ws, 9, ["부품", "주요 부품(교체)", "부속(단순교체)", "합계", "지난 1년 고장(예비품 참고)"])
    use_by_code: dict[str, tuple[float, float]] = {}
    for (sid, code), (f, pa) in usage.items():
        a0, b0 = use_by_code.get(code, (0.0, 0.0))
        use_by_code[code] = (a0 + f, b0 + pa)
    fails_by_code = {code: sum(n for (sid, c), n in recent_failures.items() if c == code) for code in PART_ORDER}
    r = 10
    totals = [0.0, 0.0, 0.0, 0]
    for code, full, partial, f in usage_rows(use_by_code, fails_by_code):
        vals = [round(full), round(partial), round(full + partial), f]
        totals = [a + b for a, b in zip(totals, vals)]
        ws.cell(row=r, column=1, value=NAME[code]).border = THIN
        for col, v in enumerate(vals, start=2):
            c = ws.cell(row=r, column=col, value=v or None)
            c.border, c.alignment = THIN, Alignment(horizontal="center")
            if col == 4:
                c.font, c.fill = Font(bold=True), SUB
        r += 1
    ws.cell(row=r, column=1, value="합계").font = Font(bold=True)
    for col, v in enumerate(totals, start=2):
        c = ws.cell(row=r, column=col, value=v)
        c.font, c.border, c.alignment = Font(bold=True), THIN, Alignment(horizontal="center")

    notes = [
        "읽는 법",
        "· 상태 = 지금 나이까지 버틴 부품이 앞으로 6개월 안에 고장 날 가능성. 기본 높음 25% 이상, 보통 10% 이상(화면 '설정'에서 바꿈).",
        "· 기록 부족 = 그 부품의 전 역 고장 기록이 적어 수명을 아직 믿기 어려움. 기록이 쌓이면 자동으로 바뀝니다.",
        "· 수명은 제조사 권장 10년을 역 날씨와 고장 기록으로 배운 값이고, 수리는 나이를 그대로, 교체는 새것으로 셉니다.",
        "· '점검·대비' 시트에 어느 안전문의 무엇을 먼저 볼지 묶어 두었습니다. 확인일·비고 칸에 적어 현장에서 쓰세요.",
    ]
    for i, t in enumerate(notes):
        c = ws.cell(row=r + 2 + i, column=1, value=t)
        c.font = Font(bold=True) if i == 0 else Font(color="555555")
    _widths(ws, [20, 16, 16, 12, 24])

    # ---------- 2. 점검·대비 ----------
    ws = wb.create_sheet("점검·대비")
    cols = (["역"] if multi else []) + ["상태", "부품", "수량", "가장 높은 가능성", "6개월 예상 고장", "대상 안전문", "확인일", "비고"]
    _header(ws, 1, cols)
    groups = work_groups(statuses, doors)
    for i, g in enumerate(groups, start=2):
        vals = ([station_names[g.station_id]] if multi else []) + [None, NAME[g.part_type_code], g.count, pct_text(g.prob), round(g.expected, 1), doors_text(g), None, None]
        for col, v in enumerate(vals, start=1):
            c = ws.cell(row=i, column=col, value=v)
            c.border = THIN
            c.alignment = Alignment(vertical="top", wrap_text=cols[col - 1] == "대상 안전문")
        _status_cell(ws.cell(row=i, column=cols.index("상태") + 1), g.status)
        ws.cell(row=i, column=cols.index("수량") + 1).alignment = Alignment(horizontal="center", vertical="top")
    if not groups:
        ws.cell(row=2, column=1, value="고장 가능성이 높음·보통인 부품이 없습니다.")
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    _widths(ws, ([10] if multi else []) + [11, 16, 7, 14, 14, 52, 12, 20])

    # ---------- 3. 역별 사용 예상(전체 역) ----------
    if multi:
        ws = wb.create_sheet("역별 사용 예상")
        _header(ws, 1, ["역", "부품", f"{yl} 주요 부품", f"{yl} 부속", "합계", "지난 1년 고장"])
        for sid in sorted(station_names):
            for code in PART_ORDER:
                f, pa = usage.get((sid, code), (0.0, 0.0))
                fl = recent_failures.get((sid, code), 0)
                if f + pa < 0.5 and not fl:
                    continue
                ws.append([station_names[sid], NAME[code], round(f, 1), round(pa, 1), round(f + pa, 1), fl or None])
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions
        _widths(ws, [10, 16, 14, 12, 10, 12])

    # ---------- 4. 전체 부품 ----------
    ws = wb.create_sheet("전체 부품")
    cols = ["역", "선로", "문", "부품", "상태", "6개월 고장 가능성", "지금 나이(년)", "평균 수명(년)", "참고: 평균 수명으로 센 교체 시점", "마지막 교체일", "기준"]
    _header(ws, 1, cols)

    def sort_key(u: UnitStatus):
        d = doors.get(u.door_id) if u.door_id else None
        return (u.station_id, d is None, list(SIDES).index(d.side) if d else 0, d.car if d else 0, d.position if d else 0, PART_ORDER.index(u.part_type_code))

    for i, u in enumerate(sorted(statuses, key=sort_key), start=2):
        d = doors.get(u.door_id) if u.door_id else None
        replaced = u.install_date != install_dates.get(u.station_id)
        ws.append([station_names[u.station_id], SIDES[d.side] if d else "역 장비", d.no if d else "-", NAME[u.part_type_code], None,
                   round(u.prob, 3), round(u.age, 1), round(u.cycle_years, 1), u.due, u.install_date,
                   "마지막 교체일" if replaced else "PSD 사용개시일(교체 기록 없음)"])
        _status_cell(ws.cell(row=i, column=5), u.status)
        ws.cell(row=i, column=6).number_format = "0%"
        for col in (9, 10):
            ws.cell(row=i, column=col).number_format = "yyyy-mm-dd"
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    _widths(ws, [10, 12, 11, 16, 11, 14, 12, 12, 16, 13, 26])
    return wb


def _print_setup(ws, header_row: int, last_col: int) -> None:
    """A4 가로, 너비를 한 장에 맞춤, 머리 줄을 쪽마다 되풀이 — 현장에 출력해 들고 가는 표라서."""
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = f"{header_row}:{header_row}"
    ws.print_area = f"A1:{get_column_letter(last_col)}{ws.max_row}"
    ws.freeze_panes = ws.cell(row=header_row + 1, column=1)


def build_checklist_workbook(rows: list[dict], repeat_rows: list[dict], title: str, today: date, window_years: int) -> Workbook:
    """이번 달 점검표(2026-12-01, 첫 화면 "점검표 내려받기").

    rows: 부품 한 줄씩(업체·역·선로·문·부품·상태·가능성·반복 고장 의심·마지막 고장), 이미 업체 → 역 → 문 → 부품 순.
    repeat_rows: 반복 고장 의심 문. 점검 결과·조치 내용·점검자·점검일 칸은 비워 둔다(현장에서 적음).
    """
    wb = Workbook()
    ws = wb.active
    ws.title = "점검표"
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=14)
    n_st = len({r["station"] for r in rows})
    ws["A2"] = (f"기준일 {today:%Y.%m.%d} · {n_st}개 역 · 부품 {len(rows):,}개 · 문마다 부품 한 줄 · "
                "점검 결과·조치·점검자·점검일 칸은 현장에서 적어 주세요")
    ws["A2"].font = Font(color="666666")
    head = ["업체", "역", "선로", "문", "부품", "상태", "6개월 안\n고장 가능성", "반복 고장\n의심 문", "마지막 고장",
            "점검 결과\n(이상 없음/조치)", "조치 내용", "점검자", "점검일"]
    _header(ws, 4, head)
    ws.row_dimensions[4].height = 32
    prev = None
    for i, r in enumerate(rows, start=5):
        vals = [r["vendor"] or "-", r["station"], r["side"], r["door"], r["part"], None, pct_text(r["prob"]),
                "↻ 의심" if r["repeat"] else "", f"{r['last_fail']:%Y.%m.%d}" if r["last_fail"] else "기록 없음", "", "", "", ""]
        for col, v in enumerate(vals, start=1):
            c = ws.cell(row=i, column=col, value=v)
            c.border = THIN
            c.alignment = Alignment(vertical="center", horizontal="center" if col in (1, 3, 4, 7, 8, 9) else "left")
        _status_cell(ws.cell(row=i, column=6), r["status"])
        if r["repeat"]:
            ws.cell(row=i, column=8).font = Font(bold=True, color="7A4BC2")
        if prev is not None and prev != r["station"]:  # 역이 바뀌는 줄 위에 굵은 선 — 출력했을 때 역 단위로 끊어 보이게
            for col in range(1, len(head) + 1):
                c = ws.cell(row=i, column=col)
                c.border = Border(left=THIN.left, right=THIN.right, bottom=THIN.bottom, top=Side(style="medium", color="1D5EA8"))
        prev = r["station"]
    if not rows:
        ws.cell(row=5, column=1, value="해당하는 부품이 없습니다.")
    _widths(ws, [8, 10, 9, 6, 15, 8, 11, 10, 12, 16, 26, 10, 11])
    _print_setup(ws, 4, len(head))

    ws = wb.create_sheet("반복 고장 의심 문")
    ws["A1"] = "반복 고장 의심 문 — 부품보다 문 자체(설치·정렬·주변 환경)를 함께 볼 곳"
    ws["A1"].font = Font(bold=True, size=14)
    ws["A2"] = f"최근 {window_years}년 고장이 같은 역 다른 문보다 유난히 많은 문 · 기준일 {today:%Y.%m.%d}"
    ws["A2"].font = Font(color="666666")
    head2 = ["업체", "역", "선로", "문", f"최근 {window_years}년\n고장", "같은 역\n다른 문 평균", "고장 난 부품", "마지막 고장",
             "점검 결과", "조치 내용", "점검자", "점검일"]
    _header(ws, 4, head2)
    ws.row_dimensions[4].height = 32
    for i, r in enumerate(repeat_rows, start=5):
        vals = [r["vendor"] or "-", r["station"], r["side"], r["door"], r["failures"],
                round(r["peer_mean"], 1) if r["peer_mean"] is not None else "-", r["parts"],
                f"{r['last']:%Y.%m.%d}" if r["last"] else "-", "", "", "", ""]
        for col, v in enumerate(vals, start=1):
            c = ws.cell(row=i, column=col, value=v)
            c.border = THIN
            c.alignment = Alignment(vertical="center", wrap_text=col == 7, horizontal="left" if col in (2, 7, 10) else "center")
    if not repeat_rows:
        ws.cell(row=5, column=1, value="반복 고장 의심 문이 없습니다.")
    _widths(ws, [8, 10, 9, 6, 9, 11, 34, 12, 14, 26, 10, 11])
    _print_setup(ws, 4, len(head2))
    wb.active = 0
    return wb
