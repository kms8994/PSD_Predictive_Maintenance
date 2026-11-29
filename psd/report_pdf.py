"""역 1곳의 PSD 부품 교체 현황 보고서(PDF, A4).

받는 사람이 알고 싶은 "어느 안전문의 무엇을 먼저 보고, 내년에 몇 개 살지"가 1쪽에 바로 보이게 짰다(2026-11-02 다시 짬,
2026-11-28 화면 정리에 맞춤 — 상태 = 앞으로 6개월 고장 가능성, psd/status.py). 1쪽: 한눈에(상태별 개수·6개월 예상 고장),
점검·대비 목록(높음·보통을 부품별로 묶고 대상 문 나열, 확인일 칸), 내년 부품 사용 예상(psd/demand.py + 예비품 참고),
부품별 상태. 2쪽: 안전문별 6개월 고장 가능성 표, 최근 정비 이력. 화면의 역 상세에서 내려받는다.

reportlab만 쓴다(크롬·GTK 같은 외부 프로그램 없이 어느 PC에서나 돌게). 한글 글꼴은 맑은 고딕이
있으면 그걸, 없으면 reportlab에 내장된 한글 CID 글꼴(HYGothic)을 쓴다.
"""
from __future__ import annotations

import io
import os
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import HRFlowable, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from psd.catalog import ACTIONS, PART_TYPES, REASONS, SIDES
from psd.report_common import DoorPos, doors_text, pct_text, usage_rows, work_groups
from psd.status import UnitStatus

BLUE = colors.HexColor("#0065b3")
RED = colors.HexColor("#d0281e")
AMBER = colors.HexColor("#a66f00")
GRAY = colors.HexColor("#666666")
MUTED = colors.HexColor("#555555")
HEAD_BG = colors.HexColor("#f2f4f6")
BORDER = colors.HexColor("#bfc6ce")
FILL = {"빨강": colors.HexColor("#fbd9d6"), "노랑": colors.HexColor("#fdeec4"), "확인_필요": colors.HexColor("#e3e6ea")}
STATE = {"빨강": ("높음", RED), "노랑": ("보통", AMBER), "초록": ("낮음", BLUE), "확인_필요": ("기록 부족", GRAY)}
REASON = REASONS  # 장애인지(사후조치/사전조치)
ACTION = ACTIONS  # 조치사항
NAME = {p["code"]: p["name"] for p in PART_TYPES}
DOOR_CODES = [p["code"] for p in PART_TYPES if p["unit"] == "door"]
STATION_CODES = [p["code"] for p in PART_TYPES if p["unit"] == "station"]
CONTENT_W = A4[0] - 28 * mm


@dataclass(frozen=True)
class DoorInfo:
    id: int
    side: str  # 선로 코드(catalog.SIDES)
    car: int
    position: int
    label: str


@dataclass(frozen=True)
class RecordInfo:
    replaced_on: date
    location: str
    part_type_codes: list[str]
    reason: str
    created_by: str | None
    action: str = "full"  # 조치(psd/catalog.py ACTIONS)


@lru_cache
def _fonts() -> tuple[str, str]:
    """(본문, 굵게) 글꼴 이름. 맑은 고딕 → 나눔고딕 → 내장 CID 순으로 찾는다."""
    font_dir = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for regular, bold in [("malgun.ttf", "malgunbd.ttf"), ("NanumGothic.ttf", "NanumGothicBold.ttf")]:
        if (font_dir / regular).exists():
            pdfmetrics.registerFont(TTFont("KR", str(font_dir / regular)))
            has_bold = (font_dir / bold).exists()
            pdfmetrics.registerFont(TTFont("KR-B", str(font_dir / (bold if has_bold else regular))))
            return "KR", "KR-B"
    pdfmetrics.registerFont(UnicodeCIDFont("HYGothic-Medium"))
    return "HYGothic-Medium", "HYGothic-Medium"



def _ymd(d: date, short: bool = False) -> str:
    return d.strftime("%y.%m.%d" if short else "%Y.%m.%d")


def _numbered_canvas(footer: str, font: str):
    """쪽 번호를 "n / 전체"로 찍으려면 전체 쪽 수를 알아야 해서, 쪽을 모았다가 저장할 때 한꺼번에 찍는다."""

    class NumberedCanvas(canvas.Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._pages = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._pages)
            for state in self._pages:
                self.__dict__.update(state)
                self.setFont(font, 8)
                self.setFillColor(colors.HexColor("#777777"))
                self.drawCentredString(A4[0] / 2, 9 * mm, f"{footer} · {self._pageNumber} / {total}")
                super().showPage()
            super().save()

    return NumberedCanvas


def build_station_pdf(
    *,
    station_id: int,
    station_seq: int | None = None,  # 노선 순서(없으면 station_id)
    station_name: str,
    psd_install_date: date,
    statuses: list[UnitStatus],
    doors: list[DoorInfo],
    records: list[RecordInfo],
    record_total: int,
    today: date | None = None,
    recent_failures: dict[str, int] | None = None,
    usage: dict[str, tuple[float, float]] | None = None,  # 부품 → 내년 (주요 부품 교체, 부속 교체) 예상(psd/demand.py)
    usage_year: int | None = None,
) -> bytes:
    """recent_failures: 부품 코드 → 이 역에서 지난 1년 고장으로 바꾼 수(예비품 참고, 없으면 0)."""
    today = today or date.today()
    font, bold = _fonts()

    def ps(size=9, f=None, color=colors.black, lead=None, align=0):
        return ParagraphStyle("p", fontName=f or font, fontSize=size, leading=lead or size * 1.35, textColor=color, alignment=align)

    body, small, small_c = ps(9), ps(8, color=MUTED), ps(8, color=MUTED, align=1)
    th = ps(8.5, bold, align=1)
    P = lambda text, style=body: Paragraph(text, style)  # noqa: E731

    def grid_table(rows, widths, extra=(), header=True):
        t = Table(rows, colWidths=widths, repeatRows=1 if header else 0)
        style = [
            ("GRID", (0, 0), (-1, -1), 0.6, BORDER),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("FONTNAME", (0, 0), (-1, -1), font),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("TOPPADDING", (0, 0), (-1, -1), 2.5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
        ]
        if header:
            style += [("BACKGROUND", (0, 0), (-1, 0), HEAD_BG), ("FONTNAME", (0, 0), (-1, 0), bold)]
        t.setStyle(TableStyle(style + list(extra)))
        return t

    def section(title, sub=""):
        t = Table([[P(f"<font name='{bold}' size='11'>{escape(title)}</font>"
                      + (f"  <font size='8' color='#666666'>{escape(sub)}</font>" if sub else ""), ps(11))]],
                  colWidths=[CONTENT_W])
        t.setStyle(TableStyle([("LINEBEFORE", (0, 0), (0, 0), 3.5, BLUE), ("LEFTPADDING", (0, 0), (0, 0), 7),
                               ("TOPPADDING", (0, 0), (0, 0), 1), ("BOTTOMPADDING", (0, 0), (0, 0), 1)]))
        return [Spacer(1, 4.5 * mm), t, Spacer(1, 2 * mm)]

    pos = {d.id: DoorPos(d.side, d.car, d.position) for d in doors}
    fails = recent_failures or {}
    counts = {k: sum(1 for u in statuses if u.status == k) for k in STATE}
    groups = work_groups(statuses, pos)
    story = []

    # 머리글 + 결재란
    sign = Table([["결\n재", "담당", "검토", "승인"], ["", "", "", ""]],
                 colWidths=[7 * mm, 19 * mm, 19 * mm, 19 * mm], rowHeights=[6 * mm, 15 * mm])
    sign.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.8, colors.HexColor("#444444")), ("SPAN", (0, 0), (0, 1)),
        ("BACKGROUND", (0, 0), (-1, 0), HEAD_BG), ("BACKGROUND", (0, 0), (0, 1), HEAD_BG),
        ("FONTNAME", (0, 0), (-1, -1), bold), ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    n_doors = len(doors)
    title = [P("동해선 승강장안전문(PSD) 정비", ps(8.5, bold, BLUE)),
             P(f"{escape(station_name)}역 PSD 부품 현황 보고서", ps(17, bold, lead=23)),
             P(f"기준일 {today:%Y. %m. %d.} · 동해선 {station_seq or station_id}번째 역 · PSD 사용개시 {psd_install_date:%Y. %m. %d.}<br/>"
               f"안전문 {n_doors}개(선로 {len({d.side for d in doors})}개) · 역 단위 장치 {len(STATION_CODES)}종 · 관리 부품 {len(statuses):,}개", small)]
    head = Table([[title, sign]], colWidths=[CONTENT_W - 66 * mm, 66 * mm])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (1, 0), (1, 0), 0)]))
    story += [HRFlowable(width="100%", thickness=3, color=BLUE, spaceAfter=3 * mm), head, Spacer(1, 3 * mm)]

    # 한눈에: 상태별 개수 + 앞으로 6개월 예상 고장
    exp6 = sum(u.prob for u in statuses)
    kpis = [(f"{counts['빨강']:,}", RED, "높음"), (f"{counts['노랑']:,}", AMBER, "보통"),
            (f"{counts['초록']:,}", BLUE, "낮음"), (f"{counts['확인_필요']:,}", GRAY, "기록 부족")]
    cells = [[P(n, ps(16, bold, c, lead=20, align=1)), P(label, small_c)] for n, c, label in kpis]
    cells.append([P("앞으로 6개월 예상 고장", small_c), P(f"약 {round(exp6):,}건", ps(12, bold, align=1, lead=15))])
    kpi = Table([cells], colWidths=[CONTENT_W * 0.16] * 4 + [CONTENT_W * 0.36])
    kpi.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, BORDER), ("LINEAFTER", (0, 0), (-2, 0), 0.6, BORDER),
                             ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                             ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    story.append(kpi)

    # 1. 점검·대비 목록: 높음·보통인 부품을 부품별로 묶고 문 번호를 나열한다. "확인일"은 현장에서 적는 칸
    story += section("1. 점검·대비 목록", "앞으로 6개월 고장 가능성이 높음·보통인 부품, 높은 순 · 확인일은 점검 후 기입")
    if groups:
        rows = [["상태", "부품", "수량", P("가장 높은<br/>가능성", th), P("6개월<br/>예상 고장", th), "대상 안전문", "확인일"]]
        rows += [[P(STATE[g.status][0], ps(8.5, bold, STATE[g.status][1], align=1)), NAME[g.part_type_code], f"{g.count}개",
                  pct_text(g.prob), f"{g.expected:.1f}건", P("<br/>".join(escape(t) for t in doors_text(g, "\n").split("\n")), ps(8.5)), ""]
                 for g in groups]
        story.append(grid_table(rows, [16 * mm, 24 * mm, 12 * mm, 18 * mm, 18 * mm, CONTENT_W - 106 * mm, 18 * mm],
                                extra=[("ALIGN", (5, 1), (5, -1), "LEFT")]))
    else:
        top = max(statuses, key=lambda u: u.prob)
        box = Table([[[P("<font name='%s'>고장 가능성이 높음·보통인 부품이 없습니다.</font>" % bold),
                       P(f"가장 높은 것: {NAME[top.part_type_code]} {pct_text(top.prob)}")]]],
                    colWidths=[CONTENT_W])
        box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, BORDER), ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f7f8fa")),
                                 ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6), ("LEFTPADDING", (0, 0), (-1, -1), 8)]))
        story.append(box)

    # 2. 내년 부품 사용 예상(화면 "내년 준비"와 같은 값) + 돌발 고장 예비품 참고
    yr_label = f"{usage_year}년" if usage_year else "내년"
    story += section(f"2. {yr_label} 부품 사용 예상", "주요 부품 = 조치 '교체', 부속 = '단순교체' · 예비품은 지난 1년 고장 참고")
    rows = [["부품", "주요 부품", "부속", "합계", P("지난 1년 고장<br/>(예비품 참고)", th)]]
    tot = [0.0, 0.0, 0.0, 0]
    for code, full, partial, f in usage_rows(usage or {}, fails):
        tot = [tot[0] + full, tot[1] + partial, tot[2] + full + partial, tot[3] + f]
        n = lambda v: str(int(v + 0.5)) if v >= 0.5 else "-"  # noqa: E731 — 0.5는 1로(파이썬 round는 0.5를 0으로 내려 "0"이 찍혔다)
        rows.append([NAME[code], n(full), n(partial), n(full + partial), f or "-"])
    rows.append(["합계", str(int(tot[0] + 0.5)), str(int(tot[1] + 0.5)), str(int(tot[2] + 0.5)), tot[3]])
    w = (CONTENT_W - 38 * mm) / 4
    story.append(grid_table(rows, [38 * mm] + [w] * 4, extra=[
        ("ALIGN", (0, 1), (0, -1), "LEFT"), ("FONTNAME", (0, -1), (-1, -1), bold), ("BACKGROUND", (0, -1), (-1, -1), HEAD_BG),
        ("FONTNAME", (3, 1), (3, -1), bold), ("BACKGROUND", (3, 1), (3, -2), colors.HexColor("#f7f8fa"))]))

    # 3. 부품별 상태
    story += section("3. 부품별 상태", "평균 수명 = 이 역 날씨·고장 기록으로 배운 값")
    rows = [["부품", "수량", "평균 수명", "가장 높은 가능성", "높음", "보통", "낮음"]]
    extra = [("ALIGN", (0, 1), (0, -1), "LEFT")]
    for code in DOOR_CODES + STATION_CODES:
        us = [u for u in statuses if u.part_type_code == code]
        if not us:
            continue
        top = max(us, key=lambda u: u.prob)
        k = lambda st: sum(1 for u in us if u.status == st) or "-"  # noqa: E731
        label = "기록 부족" if top.status == "확인_필요" else pct_text(top.prob)
        rows.append([NAME[code], len(us), f"{us[0].cycle_years:.1f}년", label, k("빨강"), k("노랑"), k("초록")])
        if k("빨강") != "-":
            extra += [("TEXTCOLOR", (4, len(rows) - 1), (4, len(rows) - 1), RED), ("FONTNAME", (4, len(rows) - 1), (4, len(rows) - 1), bold)]
    story.append(grid_table(rows, [38 * mm, 15 * mm, 22 * mm, 30 * mm] + [(CONTENT_W - 105 * mm) / 3] * 3, extra=extra))

    story += [Spacer(1, 4 * mm), HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#cccccc"), spaceAfter=2 * mm)]
    for note in [
        "※ 상태 = 지금 나이까지 버틴 부품이 앞으로 6개월 안에 고장 날 가능성. 수명은 제조사 권장 10년을 이 역 날씨(기상청 AWS)와 고장 기록으로 배운 값이고, 수리는 나이를 그대로, 교체는 새것으로 셉니다.",
        "※ 기준은 화면 '설정'에서 정합니다(기본 높음 25% 이상, 보통 10% 이상). 기록 부족 = 그 부품의 전 역 고장 기록이 적어 아직 믿기 어려움.",
        "※ 내년 부품 사용 예상은 부품마다 내년 말까지 굴려 본 시뮬레이션 평균입니다(화면 '내년 준비'). 안전문 수(선로당 16개)와 PSD 사용개시일은 확인 전 임시값입니다.",
    ]:
        story.append(P(note, ps(7.6, color=MUTED)))

    # 4. 안전문별 6개월 고장 가능성(2쪽)
    story += [PageBreak()] + section("4. 안전문별 6개월 고장 가능성", "칸 = 그 부품이 앞으로 6개월 안에 고장 날 가능성, 색 = 상태")
    by_door: dict[int, dict[str, UnitStatus]] = {}
    for u in statuses:
        if u.door_id is not None:
            by_door.setdefault(u.door_id, {})[u.part_type_code] = u
    for side, side_label in SIDES.items():
        side_doors = sorted((d for d in doors if d.side == side), key=lambda d: (d.car, d.position))
        if not side_doors:
            continue  # 이 역에 없는 선로(부본선)
        rows = [["문"] + [P(escape(NAME[c]), ps(7.5, bold, align=1, lead=9)) for c in DOOR_CODES]]
        extra = [("FONTNAME", (0, 1), (0, -1), bold), ("BACKGROUND", (0, 1), (0, -1), colors.HexColor("#f7f8fa")),
                 ("TOPPADDING", (0, 0), (-1, -1), 1.3), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.3)]
        for d in side_doors:
            units = by_door.get(d.id, {})
            rows.append([f"{d.car}-{d.position}"] + [pct_text(units[c].prob) if c in units else "-" for c in DOOR_CODES])
            for col, c in enumerate(DOOR_CODES, start=1):
                if c in units and units[c].status in FILL:
                    extra += [("BACKGROUND", (col, len(rows) - 1), (col, len(rows) - 1), FILL[units[c].status]),
                              ("FONTNAME", (col, len(rows) - 1), (col, len(rows) - 1), bold)]
        story += [P(side_label, ps(9, bold)), Spacer(1, 1 * mm),
                  grid_table(rows, [16 * mm] + [(CONTENT_W - 16 * mm) / len(DOOR_CODES)] * len(DOOR_CODES), extra=extra), Spacer(1, 2 * mm)]
    legend = "칸 색:  " + "   ".join(f"<font color='{FILL[k].hexval().replace('0x', '#')}'>■</font> {STATE[k][0]}" for k in FILL) + "   □ 낮음"
    story.append(P(legend, small))
    st_units = [u for u in statuses if u.door_id is None]
    if st_units:
        story += [Spacer(1, 1 * mm), P("역 장비: " + " · ".join(f"{NAME[u.part_type_code]} {pct_text(u.prob)}({STATE[u.status][0]})" for u in st_units), small)]

    # 5. 최근 정비 이력
    story += section("5. 최근 정비 이력", f"최근 {len(records)}건 / 전체 {record_total:,}건")
    rows = [["작업일", "위치", "부품", "사유·조치", "입력"]]
    # 문 부품 전부를 점검한 줄은 "전체"로 줄인다 — 6종 이름을 다 쓰면 두 줄로 늘어 쪽이 넘어갔다(2026-11-16)
    part_text = lambda codes: "전체" if set(codes) >= set(DOOR_CODES) else ", ".join(NAME[c] for c in codes)  # noqa: E731
    rows += [[_ymd(r.replaced_on), r.location, P(escape(part_text(r.part_type_codes)), ps(8.5)),
              " · ".join(x for x in (REASON.get(r.reason, r.reason), ACTION.get(r.action, r.action)) if x),
              r.created_by or "-"] for r in records] or [["교체 기록 없음", "", "", "", ""]]
    story.append(grid_table(rows, [24 * mm, 36 * mm, CONTENT_W - 118 * mm, 34 * mm, 24 * mm],
                            extra=[("ALIGN", (1, 1), (2, -1), "LEFT"), ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5)]
                            + ([("SPAN", (0, 1), (-1, 1))] if not records else [])))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=14 * mm, rightMargin=14 * mm, topMargin=14 * mm, bottomMargin=16 * mm,
                            title=f"{station_name}역 PSD 부품 교체 현황 보고서", author="PSD 교체주기 관리 시스템")
    doc.build(story, canvasmaker=_numbered_canvas(f"{station_name}역 PSD 부품 교체 현황", font))
    return buf.getvalue()
