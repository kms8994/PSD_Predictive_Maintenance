"""엑셀·PDF 보고서가 같이 쓰는 계산 (2026-11-02 "무엇을·어디서·몇 개" 중심으로 짬, 2026-11-28 화면 정리에 맞춤).

보고서를 받는 사람(역 PSD 관리자·자재 담당)이 알고 싶은 것:
- 어느 안전문의 어떤 부품을 먼저 볼까 → work_groups(): 앞으로 6개월 고장 가능성이 높음·보통인 부품을 역 x 부품 x 상태로
  묶고 문 번호를 나열(psd/status.py). 예전엔 예정일로 묶었는데, 현장은 고장 나야 바꿔 예정일이 할 일이 되지 않았다
- 내년에 얼마나 살까 → usage_rows(): 내년 부품 사용 예상(psd/demand.py, 화면 "내년 준비"와 같은 값) + 지난 1년 고장
"""
from __future__ import annotations

from dataclasses import dataclass, field

from psd.catalog import PART_TYPES, SIDES
from psd.status import RANK, UnitStatus, urgency

NAME = {p["code"]: p["name"] for p in PART_TYPES}
PART_ORDER = [p["code"] for p in PART_TYPES]
STATUS_LABEL = {"빨강": "높음", "노랑": "보통", "초록": "낮음", "확인_필요": "기록 부족"}


@dataclass(frozen=True)
class DoorPos:
    side: str  # 선로 코드(catalog.SIDES)
    car: int
    position: int

    @property
    def no(self) -> str:
        return f"{self.car}-{self.position}"


@dataclass
class WorkGroup:
    """점검·대비 한 줄: 한 역에서 같은 부품·같은 상태인 부품들."""

    station_id: int
    part_type_code: str
    status: str
    prob: float = 0.0  # 묶음에서 가장 높은 6개월 고장 가능성
    expected: float = 0.0  # 6개월 예상 고장(가능성 합)
    doors: list[DoorPos] = field(default_factory=list)  # 역 장비는 비어 있다
    count: int = 0


def pct_text(p: float) -> str:
    """가능성 0~1 → "34%"(1% 미만은 "1% 미만"). 화면의 pct()와 같다."""
    return "1% 미만" if p < 0.01 else f"{round(p * 100)}%"


def work_groups(statuses: list[UnitStatus], doors: dict[int, DoorPos]) -> list[WorkGroup]:
    """높음·보통인 부품을 역 x 부품 x 상태로 묶는다. 급한 순(상태, 가장 높은 가능성)."""
    groups: dict[tuple, WorkGroup] = {}
    for u in sorted(statuses, key=urgency):
        if u.status not in ("빨강", "노랑"):
            continue
        key = (u.station_id, u.part_type_code, u.status)
        g = groups.get(key)
        if g is None:
            g = groups[key] = WorkGroup(u.station_id, u.part_type_code, u.status, prob=u.prob)
        g.count += 1
        g.expected += u.prob
        if u.door_id is not None:
            g.doors.append(doors[u.door_id])
    for g in groups.values():
        g.doors.sort(key=lambda d: (list(SIDES).index(d.side), d.car, d.position))
    return sorted(groups.values(), key=lambda g: (RANK[g.status], -g.prob, g.station_id, PART_ORDER.index(g.part_type_code)))


def doors_text(g: WorkGroup, sep: str = " / ") -> str:
    """대상 안전문: "상선 1-4, 2-1 / 하선 1-1". 역 장비는 "역 장비"."""
    if not g.doors:
        return "역 장비"
    parts = []
    for side, label in SIDES.items():
        nos = [d.no for d in g.doors if d.side == side]
        if nos:
            parts.append(f"{label} {', '.join(nos)}")
    return sep.join(parts)


def usage_rows(usage: dict[str, tuple[float, float]], fails: dict[str, int]) -> list[tuple[str, float, float, int]]:
    """부품마다 (코드, 내년 주요 부품 교체, 내년 부속 교체, 지난 1년 고장). 다 0인 부품은 뺀다. 순서는 PART_TYPES."""
    out = []
    for code in PART_ORDER:
        full, partial = usage.get(code, (0.0, 0.0))
        f = fails.get(code, 0)
        if full + partial >= 0.5 or f:
            out.append((code, full, partial, f))
    return out
